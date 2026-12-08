import { test, expect, type BrowserContext, type Page } from '@playwright/test';

async function observeRelay(context: BrowserContext) {
  await context.addInitScript(() => {
    const Original = window.RTCPeerConnection;
    const peers: RTCPeerConnection[] = [];
    window.RTCPeerConnection = class extends Original {
      constructor(config?: RTCConfiguration) {
        super(config);
        peers.push(this);
      }
    };
    Object.defineProperty(window, '__relaySummary', { value: async () => Promise.all(peers.map(async (peer) => {
      const stats = await peer.getStats();
      const transport = [...stats.values()].find((item) => item.type === 'transport' && item.selectedCandidatePairId);
      const pair = transport && stats.get(transport.selectedCandidatePairId);
      return { policy: peer.getConfiguration().iceTransportPolicy,
        local: pair && stats.get(pair.localCandidateId)?.candidateType,
        remote: pair && stats.get(pair.remoteCandidateId)?.candidateType };
    })) });
  });
}

async function invite(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'New single-use invite' }).click();
  const link = await page.getByLabel('Invite link').inputValue();
  await page.getByRole('button', { name: 'Close' }).click();
  return new URL(link).hash;
}

async function send(page: Page, text: string) {
  await page.getByLabel('Message', { exact: true }).pressSequentially(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}

test('two guests exchange messages and old invites end with the creator', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guestA = await browser.newContext();
  const guestB = await browser.newContext();
  let stage = 'setup';
  try {
    await Promise.all([creator, guestA, guestB].map(observeRelay));
    const host = await creator.newPage();
    await host.goto(baseURL!);
    await host.getByLabel('Opening message').fill('Opening 🌱');
    await host.getByRole('button', { name: 'Create conversation' }).click();
    await expect(host.getByText('Waiting for someone to join')).toBeVisible();
    const aLink = await invite(host);
    const bLink = await invite(host);
    expect(aLink).not.toBe(bLink);
    const a = await guestA.newPage();
    const b = await guestB.newPage();
    stage = 'automatic admission';
    await a.goto(`${baseURL}/${aLink}`);
    await expect(a.getByText('Opening 🌱')).toBeVisible({ timeout: 30000 });
    await b.goto(`${baseURL}/${bLink}`);
    await expect(b.getByText('Opening 🌱')).toBeVisible({ timeout: 30000 });
    for (const page of [host, a, b]) {
      await expect.poll(() => page.evaluate(async () => (window as any).__relaySummary())).toEqual(
        expect.arrayContaining([expect.objectContaining({ policy: 'relay', local: 'relay', remote: 'relay' })]),
      );
    }
    await expect.poll(async () => host.locator('aside.person, aside .person').count()).toBe(3);
    const aliases = await host.locator('aside .person strong').allTextContents();
    expect(new Set(aliases).size).toBe(3);
    stage = 'single use';
    const reuse = await guestA.newPage();
    await reuse.goto(`${baseURL}/${aLink}`);
    await expect(reuse.getByRole('heading', { name: 'Invitation already used' })).toBeVisible();
    await expect(reuse.getByText('This invite has already been used. Ask for a new invitation.')).toBeVisible();
    stage = 'guest message';
    await a.bringToFront();
    await send(a, 'Hi **世界** 🙂');
    for (const page of [host, b]) {
      await expect(page.locator('article').filter({ hasText: 'Hi 世界 🙂' }).locator('.bubble strong')).toHaveText('世界', { timeout: 30000 });
    }
    await send(b, 'From B 🧭');
    const bMessage = host.locator('article').filter({ hasText: 'From B 🧭' });
    await expect(bMessage).toBeVisible();
    await expect(a.locator('article').filter({ hasText: 'From B 🧭' })).toBeVisible();
    const aliasB = await bMessage.locator(':scope > strong').textContent();
    expect(await b.locator('aside .person strong').allTextContents()).toContain(aliasB);
    stage = 'background delivery and view';
    // A real second tab, not a visibility API override, backgrounds guest B.
    await reuse.bringToFront();
    const other = await guestB.newPage();
    const cdp = await guestB.newCDPSession(b);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await other.goto('about:blank');
    await other.bringToFront();
    const background = await b.evaluate(() => ({
      visibility: document.visibilityState, focused: document.hasFocus(),
    }));
    expect(background.visibility === 'hidden' || !background.focused).toBe(true);
    stage = 'creator delivery';
    await send(host, 'Receipt **café** 🐈');
    const message = host.locator('article').filter({ hasText: 'Receipt café 🐈' });
    await expect(message.locator('summary')).toContainText('Delivered to everyone', { timeout: 30000 });
    stage = 'background message rendered';
    await expect(b.locator('article').filter({ hasText: 'Receipt café 🐈' }).locator('.bubble strong')).toHaveText('café');
    await message.locator('summary').click();
    stage = 'background recipient delivered';
    await expect(message.getByText(`${aliasB}: Delivered`, { exact: true })).toBeVisible();
    await b.bringToFront();
    stage = 'foreground visibility';
    await expect.poll(() => b.evaluate(() => document.visibilityState)).toBe('visible');
    await expect.poll(() => b.evaluate(() => document.hasFocus())).toBe(true);
    stage = 'foreground viewed receipt';
    await expect(message.getByText(`${aliasB}: Viewed`, { exact: true })).toBeVisible({ timeout: 30000 });
    stage = 'creator confirms shutdown';
    host.once('dialog', (dialog) => dialog.accept());
    await host.getByRole('button', { name: 'End conversation' }).click();
    stage = 'first guest observes closure';
    await expect(a.getByRole('heading', { name: 'Conversation ended' })).toBeVisible();
    stage = 'second guest observes closure';
    await expect(b.getByRole('heading', { name: 'Conversation ended' })).toBeVisible();
    stage = 'creator reloads after closure';
    await host.reload();
    stage = 'old invites report no conversation';
    for (const link of [aLink, bLink]) {
      const old = await creator.newPage();
      await old.goto(`${baseURL}/${link}`);
      await expect(old.getByRole('heading', { name: 'No conversation' })).toBeVisible();
      await expect(old.getByText('This conversation is no longer available.')).toBeVisible();
      await old.close();
    }
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await guestB.close();
    await guestA.close();
    await creator.close();
  }
});

test('creator refresh ends a room with both guests connected', async ({ browser, baseURL }) => {
  test.setTimeout(100_000);
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    const [host, a, b] = await Promise.all(contexts.map((context) => context.newPage()));
    await host.goto(baseURL!);
    await host.getByLabel('Opening message').fill('Refresh opener');
    await host.getByRole('button', { name: 'Create conversation' }).click();
    await expect(host.getByText('Waiting for someone to join')).toBeVisible();
    const links = [await invite(host), await invite(host)];
    await a.goto(`${baseURL}/${links[0]}`);
    await expect(a.getByText('Refresh opener')).toBeVisible({ timeout: 30000 });
    await b.goto(`${baseURL}/${links[1]}`);
    await expect(b.getByText('Refresh opener')).toBeVisible({ timeout: 30000 });
    stage = 'refresh with connected guests';
    await host.reload();
    await expect(a.getByRole('heading', { name: 'Conversation ended' })).toBeVisible({ timeout: 65000 });
    await expect(b.getByRole('heading', { name: 'Conversation ended' })).toBeVisible({ timeout: 65000 });
    stage = 'old invites after refresh';
    for (const link of links) {
      const old = await contexts[0].newPage();
      await old.goto(`${baseURL}/${link}`);
      await expect(old.getByRole('heading', { name: 'No conversation' })).toBeVisible();
      await expect(old.getByText('This conversation is no longer available.')).toBeVisible();
      await old.close();
    }
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
