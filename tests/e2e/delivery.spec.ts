import { test, expect, type BrowserContext, type Page } from './fixtures';
import { editor, openRoom } from './helpers';

async function send(page: Page, text: string): Promise<void> {
  await editor(page).fill(text);
  await page.keyboard.press('Enter');
  await expect(editor(page)).toHaveText('');
}

/** Lets a test swallow connection offers, cut live connections, and go offline. */
async function sabotage(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const state = { dropOffers: 0, connections: [] as RTCPeerConnection[], sockets: [] as WebSocket[], offline: false };
    (window as any).__sabotage = state;
    const Connection = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Connection {
      constructor(config?: RTCConfiguration) {
        super(config);
        state.connections.push(this);
      }
    };
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(state.offline ? 'ws://127.0.0.1:9' : url, protocols);
        state.sockets.push(this);
        let admitted = false;
        this.addEventListener('message', (event) => {
          const message = JSON.parse(event.data);
          if (message.type === 'guest-admitted') admitted = true;
          if (admitted && message.type === 'signal' && message.frame?.type === 'offer' && state.dropOffers > 0) {
            state.dropOffers -= 1;
            event.stopImmediatePropagation();
          }
        });
      }
    };
  });
}

async function setOffline(page: Page, offline: boolean): Promise<void> {
  await page.evaluate((value) => {
    const state = (window as any).__sabotage;
    state.offline = value;
    if (value) for (const open of [...state.sockets, ...state.connections]) open.close();
  }, offline);
}

async function roomOfFour(contexts: BrowserContext[], baseURL: string, dropOffers = 0): Promise<Page[]> {
  await Promise.all(contexts.map(sabotage));
  if (dropOffers) {
    for (const context of contexts) {
      await context.addInitScript((count) => {
        (window as any).__sabotage.dropOffers = count;
      }, dropOffers);
    }
  }
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  const link = await openRoom(pages[0], baseURL, 'Delivery opener');
  // Joining together makes guests meet before everyone has the same roster.
  await Promise.all(pages.slice(1).map((page) => page.goto(link)));
  for (const page of pages.slice(1)) await expect(page.getByText('Delivery opener')).toBeVisible({ timeout: 30000 });
  return pages;
}

async function expectEveryoneHas(pages: Page[], texts: string[]): Promise<void> {
  for (const page of pages) {
    for (const text of texts)
      await expect(page.locator('.bubble').getByText(text, { exact: true })).toHaveCount(1, { timeout: 60000 });
  }
  for (const page of pages) await expect(page.getByText(/^Not delivered/)).toHaveCount(0);
}

test('messages reach everyone after guests miss each other’s first offers', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    const pages = await roomOfFour(contexts, baseURL!, 2);
    stage = 'delivery';
    for (const [index, page] of pages.entries()) await send(page, `early ${index}`);
    stage = 'trouble is visible';
    await expect
      .poll(async () => (await Promise.all(pages.map((page) => page.locator('.trouble').count()))).some(Boolean), {
        timeout: 10000,
      })
      .toBe(true);
    stage = 'everyone catches up';
    await expectEveryoneHas(
      pages,
      pages.map((_, index) => `early ${index}`),
    );
    stage = 'trouble clears';
    for (const page of pages) await expect(page.locator('.trouble')).toHaveCount(0);
    stage = 'details';
    await pages[1].getByRole('button', { name: 'Room menu' }).click();
    await pages[1].getByText('Connection details').click();
    await expect(pages[1].locator('pre')).toContainText('Messages waiting: 0');
    expect(await pages[1].locator('pre').innerText()).not.toMatch(/early|#[\w-]{20}|\d+\.\d+\.\d+\.\d+/);
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('messages sent while connections are down arrive after they recover', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    const pages = await roomOfFour(contexts, baseURL!);
    for (const [index, page] of pages.entries()) await send(page, `before ${index}`);
    await expectEveryoneHas(
      pages,
      pages.map((_, index) => `before ${index}`),
    );
    stage = 'one guest loses every connection';
    // The server connection stays up, so only the peers themselves can recover.
    await pages[1].evaluate(() => {
      for (const connection of (window as any).__sabotage.connections) connection.close();
    });
    for (const index of [0, 2, 3]) await send(pages[index], `during ${index}`);
    await expectEveryoneHas(
      pages,
      [0, 2, 3].map((index) => `during ${index}`),
    );
    stage = 'the recovered guest can send';
    await send(pages[1], 'recovered');
    await expectEveryoneHas(pages, ['recovered']);
    stage = 'the host loses every connection';
    await pages[0].evaluate(() => {
      for (const connection of (window as any).__sabotage.connections) connection.close();
    });
    await expect(pages[2].getByLabel('Message', { exact: true })).toHaveAttribute('data-hint', 'Message', {
      timeout: 30000,
    });
    await send(pages[0], 'host is back');
    await expectEveryoneHas(pages, ['host is back']);
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('guests find each other when the server is slower than the relay', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    for (const context of contexts.slice(1)) {
      await context.addInitScript(() => {
        const Socket = window.WebSocket;
        window.WebSocket = class extends Socket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            this.addEventListener('message', (event) => {
              if (!event.isTrusted) return;
              event.stopImmediatePropagation();
              setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: event.data })), 400);
            });
          }
        };
      });
    }
    const pages = await roomOfFour(contexts, baseURL!);
    stage = 'delivery';
    for (const [index, page] of pages.entries()) await send(page, `slow ${index}`);
    await expectEveryoneHas(
      pages,
      pages.map((_, index) => `slow ${index}`),
    );
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('a late message takes its place and is pointed out', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    await contexts[1].addInitScript(() => {
      (window as any).__hold = true;
      const original = RTCDataChannel.prototype.send as (data: any) => void;
      RTCDataChannel.prototype.send = function (data: any) {
        if (!(window as any).__hold || !String(data).includes('"chat-message"')) original.call(this, data);
      };
    });
    const pages = await roomOfFour(contexts, baseURL!);
    await send(pages[1], 'held back');
    for (let index = 0; index < 25; index += 1) await send(pages[0], `later ${index}`);
    await expectEveryoneHas(pages, ['later 24']);
    await expect(pages[2].getByText('held back')).toHaveCount(0);
    stage = 'late arrival';
    await pages[1].evaluate(() => {
      (window as any).__hold = false;
    });
    await expectEveryoneHas(pages, ['held back']);
    const expected = await pages[1].locator('.bubble').allInnerTexts();
    expect(expected.indexOf('held back')).toBe(expected.indexOf('later 0') - 1);
    for (const page of pages) expect(await page.locator('.bubble').allInnerTexts()).toEqual(expected);
    stage = 'notice';
    await pages[2].bringToFront();
    const notice = pages[2].getByRole('button', { name: 'An earlier message just arrived' });
    await expect(notice).toBeVisible();
    if (process.env.E2E_SHOT) await pages[2].screenshot({ path: process.env.E2E_SHOT });
    await notice.click();
    await expect(pages[2].getByText('held back')).toBeInViewport();
    await expect(notice).toHaveCount(0);
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('people offline for longer than a moment come back to every message in order', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    const pages = await roomOfFour(contexts, baseURL!);
    const order = (page: Page) => page.locator('.bubble').allInnerTexts();
    for (const [index, page] of pages.entries()) await send(page, `before ${index}`);
    await expectEveryoneHas(
      pages,
      pages.map((_, index) => `before ${index}`),
    );
    stage = 'a guest is away for 45 seconds';
    await setOffline(pages[1], true);
    await send(pages[0], 'away 0');
    await send(pages[2], 'away 2');
    await pages[0].waitForTimeout(45_000);
    await send(pages[3], 'away 3');
    await setOffline(pages[1], false);
    await expectEveryoneHas(pages, ['away 0', 'away 2', 'away 3']);
    stage = 'same order for everyone';
    const expected = await order(pages[0]);
    expect(expected.slice(-3)).toEqual(['away 0', 'away 2', 'away 3']);
    for (const page of pages) expect(await order(page)).toEqual(expected);
    stage = 'host and guest go offline and the guest returns first';
    await setOffline(pages[0], true);
    await setOffline(pages[1], true);
    await pages[0].waitForTimeout(2_000);
    await setOffline(pages[1], false);
    await pages[0].waitForTimeout(12_000);
    await setOffline(pages[0], false);
    await expect(pages[1].getByLabel('Message', { exact: true })).toHaveAttribute('data-hint', 'Message', {
      timeout: 45000,
    });
    await send(pages[1], 'both back');
    await expectEveryoneHas(pages, ['both back']);
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
