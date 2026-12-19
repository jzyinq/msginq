import { test, expect, type Browser, type Page } from './fixtures';
import { editor, inviteLink, names, openRoom } from './helpers';

const bubbles = (page: Page) => page.locator('.bubble').allInnerTexts();

async function send(page: Page, text: string): Promise<void> {
  await editor(page).fill(text);
  await page.keyboard.press('Enter');
  await expect(editor(page)).toHaveText('');
}

async function expectEveryoneHas(pages: Page[], texts: string[]): Promise<void> {
  for (const page of pages) await expect.poll(() => bubbles(page), { timeout: 45000 }).toEqual(texts);
}

async function withPages(
  browser: Browser,
  count: number,
  run: (pages: Page[], at: (stage: string) => void) => Promise<void>,
): Promise<void> {
  const contexts = await Promise.all(Array.from({ length: count }, () => browser.newContext()));
  let stage = 'setup';
  try {
    // Pausing a phone's page: nothing runs, and its connections die silently.
    for (const context of contexts) {
      await context.addInitScript(() => {
        const state = { paused: false, sockets: [] as WebSocket[], connections: [] as RTCPeerConnection[] };
        (window as any).__phone = state;
        const Socket = window.WebSocket;
        window.WebSocket = class extends Socket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(state.paused ? 'ws://127.0.0.1:9' : url, protocols);
            state.sockets.push(this);
            this.addEventListener('message', (event) => {
              if (state.paused) event.stopImmediatePropagation();
            });
          }
          send(data: any) {
            if (!state.paused) super.send(data);
          }
        };
        const Connection = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Connection {
          constructor(config?: RTCConfiguration) {
            super(config);
            state.connections.push(this);
          }
        };
      });
    }
    await run(await Promise.all(contexts.map((context) => context.newPage())), (next) => {
      stage = next;
    });
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
}

async function pause(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = (window as any).__phone;
    state.paused = true;
    for (const connection of state.connections) connection.close();
  });
}

async function unpause(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as any).__phone.paused = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

test('host and guests can refresh without losing the conversation', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  await withPages(browser, 4, async ([host, a, b, late], at) => {
    const link = await openRoom(host, baseURL!, 'opener');
    for (const page of [a, b]) {
      await page.goto(link);
      await expect(page.getByText('opener')).toBeVisible({ timeout: 30000 });
    }
    await expect.poll(async () => (await names(b)).length).toBe(3);
    await send(host, 'one');
    await send(a, 'two');
    await send(b, 'three');
    await expectEveryoneHas([host, a, b], ['opener', 'one', 'two', 'three']);
    const people = [await names(a), await names(b)];
    at('host refreshes');
    await host.reload();
    await expectEveryoneHas([host], ['opener', 'one', 'two', 'three']);
    expect((await inviteLink(host)) === link).toBe(true);
    await expect(host.locator('.note')).toHaveCount(0);
    await send(host, 'four');
    at('guest refreshes');
    await expectEveryoneHas([a, b], ['opener', 'one', 'two', 'three', 'four']);
    await a.reload();
    await expectEveryoneHas([a], ['opener', 'one', 'two', 'three', 'four']);
    await send(a, 'five');
    await expectEveryoneHas([host, a, b], ['opener', 'one', 'two', 'three', 'four', 'five']);
    expect([await names(a), await names(b)].map((list) => [...list].sort())).toEqual(
      people.map((list) => [...list].sort()),
    );
    await expect(a.getByRole('button', { name: /earlier message/ })).toHaveCount(0);
    at('both refresh together');
    await Promise.all([host.reload(), a.reload()]);
    await expectEveryoneHas([host, a, b], ['opener', 'one', 'two', 'three', 'four', 'five']);
    at('the link still admits people, who get only the opener');
    await late.goto(link);
    await expectEveryoneHas([late], ['opener']);
    await send(late, 'six');
    await expectEveryoneHas([host, a, b], ['opener', 'one', 'two', 'three', 'four', 'five', 'six']);
  });
});

test('a host who refreshes before anyone has joined keeps the room and its link', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  await withPages(browser, 2, async ([host, guest], at) => {
    const link = await openRoom(host, baseURL!, 'lost with the refresh');
    at('refresh');
    await host.reload();
    await expect(host.getByRole('heading', { name: 'Now send it.' })).toBeVisible();
    expect((await inviteLink(host)) === link).toBe(true);
    await send(host, 'written again');
    await guest.goto(link);
    await expectEveryoneHas([guest, host], ['written again']);
  });
});

test('the room goes on while the host’s phone is asleep', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  await withPages(browser, 4, async ([host, a, b, late], at) => {
    const link = await openRoom(host, baseURL!, 'opener');
    for (const page of [a, b]) {
      await page.goto(link);
      await expect(page.getByText('opener')).toBeVisible({ timeout: 30000 });
    }
    await expect.poll(async () => (await names(b)).length).toBe(3);
    await send(a, 'before');
    await expectEveryoneHas([host, a, b], ['opener', 'before']);
    at('guests keep chatting');
    await pause(host);
    await send(a, 'one');
    await send(b, 'two');
    await expectEveryoneHas([a, b], ['opener', 'before', 'one', 'two']);
    await expect(a.getByText('The host is away.')).toBeVisible({ timeout: 45000 });
    at('a guest refreshes while the host is away');
    await b.reload();
    await expectEveryoneHas([b], ['opener', 'before', 'one', 'two']);
    await send(b, 'three');
    await expectEveryoneHas([a], ['opener', 'before', 'one', 'two', 'three']);
    at('a newcomer waits');
    await late.goto(link);
    await expect(late.getByRole('heading', { name: 'Waiting for the host' })).toBeVisible({ timeout: 10000 });
    at('the host returns');
    await unpause(host);
    await expectEveryoneHas([host], ['opener', 'before', 'one', 'two', 'three']);
    await expectEveryoneHas([late], ['opener']);
    await send(host, 'four');
    await expectEveryoneHas([host, a, b], ['opener', 'before', 'one', 'two', 'three', 'four']);
    await expect(a.getByText('The host is away.')).toHaveCount(0);
  });
});

test('closing the host’s tab ends the room soon, and a copied tab is not the same person', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  await withPages(browser, 2, async ([host, guest], at) => {
    const link = await openRoom(host, baseURL!, 'opener');
    await guest.goto(link);
    await expect(guest.getByText('opener')).toBeVisible({ timeout: 30000 });
    at('copied tab');
    const stored = await host.evaluate(() => sessionStorage.getItem('room')!);
    expect(stored.includes('opener')).toBe(false);
    const copy = await host.context().newPage();
    await copy.addInitScript((value) => sessionStorage.setItem('room', value), stored);
    await copy.goto(baseURL!);
    await expect(copy.getByRole('button', { name: 'Copy invite link' }).first()).toBeVisible();
    await expect(copy.locator('.people')).toHaveCount(0);
    await copy.close();
    await send(host, 'still the host');
    await expectEveryoneHas([guest], ['opener', 'still the host']);
    at('close');
    await host.close({ runBeforeUnload: true });
    await expect(guest.getByRole('heading', { name: 'All gone.' })).toBeVisible({ timeout: 60000 });
    expect(await guest.evaluate(() => sessionStorage.length)).toBe(0);
  });
});
