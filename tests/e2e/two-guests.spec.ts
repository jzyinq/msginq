import { test, expect, type BrowserContext, type Page } from './fixtures';
import { leaveRoom, names, openRoom } from './helpers';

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
    Object.defineProperty(window, '__relaySummary', {
      value: async () =>
        Promise.all(
          peers.map(async (peer) => {
            const stats = await peer.getStats();
            const transport = [...stats.values()].find(
              (item) => item.type === 'transport' && item.selectedCandidatePairId,
            );
            const pair = transport && stats.get(transport.selectedCandidatePairId);
            return {
              policy: peer.getConfiguration().iceTransportPolicy,
              local: pair && stats.get(pair.localCandidateId)?.candidateType,
              remote: pair && stats.get(pair.remoteCandidateId)?.candidateType,
            };
          }),
        ),
    });
  });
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
    const link = new URL(await openRoom(host, baseURL!, 'Opening 🌱')).hash;
    const a = await guestA.newPage();
    const b = await guestB.newPage();
    stage = 'automatic admission';
    await a.goto(`${baseURL}/${link}`);
    await expect(a.getByText('Opening 🌱')).toBeVisible({ timeout: 30000 });
    await b.goto(`${baseURL}/${link}`);
    await expect(b.getByText('Opening 🌱')).toBeVisible({ timeout: 30000 });
    for (const page of [host, a, b]) {
      await expect
        .poll(() => page.evaluate(async () => (window as any).__relaySummary()))
        .toEqual(
          expect.arrayContaining([expect.objectContaining({ policy: 'relay', local: 'relay', remote: 'relay' })]),
        );
    }
    await expect.poll(async () => (await names(host)).length).toBe(3);
    expect(new Set(await names(host)).size).toBe(3);
    stage = 'guest message';
    await a.bringToFront();
    await send(a, 'Hi **世界** 🙂');
    for (const page of [host, b]) {
      await expect(page.locator('article').filter({ hasText: 'Hi 世界 🙂' }).locator('.bubble strong')).toHaveText(
        '世界',
        { timeout: 30000 },
      );
    }
    await send(b, 'From B 🧭');
    const bMessage = host.locator('article').filter({ hasText: 'From B 🧭' });
    await expect(bMessage).toBeVisible();
    await expect(a.locator('article').filter({ hasText: 'From B 🧭' })).toBeVisible();
    const aliasB = await bMessage.locator('.author').textContent();
    await expect(b.locator('article .host').first()).toHaveText('host');
    expect(await names(a)).toContain(aliasB);
    stage = 'background delivery and view';
    // A real second tab, not a visibility API override, backgrounds guest B.
    const other = await guestB.newPage();
    const cdp = await guestB.newCDPSession(b);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await other.goto('about:blank');
    await other.bringToFront();
    const background = await b.evaluate(() => ({
      visibility: document.visibilityState,
      focused: document.hasFocus(),
    }));
    expect(background.visibility === 'hidden' || !background.focused).toBe(true);
    stage = 'creator delivery';
    await send(host, 'Receipt **café** 🐈');
    const message = host.locator('article').filter({ hasText: 'Receipt café 🐈' });
    await expect(message.locator('summary')).toContainText(/Delivered|Seen/, { timeout: 30000 });
    stage = 'background message rendered';
    await expect(b.locator('article').filter({ hasText: 'Receipt café 🐈' }).locator('.bubble strong')).toHaveText(
      'café',
    );
    await message.locator('summary').click();
    stage = 'background recipient delivered';
    await expect(message.getByText(`${aliasB}: Delivered`, { exact: true })).toBeVisible();
    await b.bringToFront();
    stage = 'foreground visibility';
    await expect.poll(() => b.evaluate(() => document.visibilityState)).toBe('visible');
    await expect.poll(() => b.evaluate(() => document.hasFocus())).toBe(true);
    stage = 'foreground viewed receipt';
    await expect(message.getByText(`${aliasB}: Seen`, { exact: true })).toBeVisible({ timeout: 30000 });
    stage = 'creator confirms shutdown';
    await leaveRoom(host);
    stage = 'first guest observes closure';
    await expect(a.getByRole('heading', { name: 'All gone.' })).toBeVisible();
    stage = 'second guest observes closure';
    await expect(b.getByRole('heading', { name: 'All gone.' })).toBeVisible();
    stage = 'creator reloads after closure';
    await host.reload();
    stage = 'old invites report no conversation';
    {
      const old = await creator.newPage();
      await old.goto(`${baseURL}/${link}`);
      await expect(old.getByRole('heading', { name: 'This room is gone' })).toBeVisible();
      await old.close();
    }
  } catch (error) {
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await guestB.close();
    await guestA.close();
    await creator.close();
  }
});
