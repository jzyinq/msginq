import { test, expect, type BrowserContext } from '@playwright/test';

async function instrument(context: BrowserContext) {
  await context.addInitScript(() => {
    const peers: RTCPeerConnection[] = [];
    const sockets: WebSocket[] = [];
    const Peer = window.RTCPeerConnection;
    const Socket = window.WebSocket;
    window.RTCPeerConnection = class extends Peer {
      constructor(config?: RTCConfiguration) {
        super(config);
        peers.push(this);
      }
    };
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(url, location.href).pathname === '/signal') sockets.push(this);
      }
    };
    Object.defineProperty(window, '__interrupt', { value: () => {
      sockets.filter((socket) => socket.readyState === WebSocket.OPEN).forEach((socket) => socket.close());
      peers.filter((peer) => peer.connectionState !== 'closed').forEach((peer) => peer.close());
    } });
    Object.defineProperty(window, '__generations', { value: async () => ({
      sockets: sockets.map((socket) => socket.readyState),
      peers: await Promise.all(peers.map(async (peer) => {
        const stats = await peer.getStats();
        const transport = [...stats.values()].find((item) => item.type === 'transport' && item.selectedCandidatePairId);
        const pair = transport && stats.get(transport.selectedCandidatePairId);
        return { state: peer.connectionState, policy: peer.getConfiguration().iceTransportPolicy,
          local: pair && stats.get(pair.localCandidateId)?.candidateType,
          remote: pair && stats.get(pair.remoteCandidateId)?.candidateType };
      })),
    }) });
  });
}

test('admitted guest reconnects in the same tab over a new relay pair', async ({ browser, baseURL }) => {
  test.setTimeout(100_000);
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    await Promise.all(contexts.map(instrument));
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await host.goto(baseURL!);
    await host.getByLabel('Opening message').fill('Reconnect opener');
    await host.getByRole('button', { name: 'Create conversation' }).click();
    await expect(host.getByText('Waiting for someone to join')).toBeVisible();
    await host.getByRole('button', { name: 'New single-use invite' }).click();
    const fragment = new URL(await host.getByLabel('Invite link').inputValue()).hash;
    await host.getByRole('button', { name: 'Close' }).click();
    await guest.goto(`${baseURL}/${fragment}`);
    await expect(guest.getByText('Reconnect opener')).toBeVisible({ timeout: 30000 });
    for (const page of [host, guest]) {
      await expect.poll(async () => (await page.evaluate(async () => (window as any).__generations())).peers)
        .toEqual(expect.arrayContaining([expect.objectContaining({ state: 'connected', policy: 'relay', local: 'relay', remote: 'relay' })]));
    }
    const aliases = await host.locator('aside .person strong').allTextContents();
    expect(aliases).toHaveLength(2);
    const guestAliases = await guest.locator('aside .person strong').allTextContents();
    const hostBefore = await host.evaluate(async () => (window as any).__generations());
    stage = 'interrupt guest signaling and RTC';
    await guest.evaluate(() => (window as any).__interrupt());
    stage = 'new guest signaling and relay generation';
    await expect.poll(async () => guest.evaluate(async () => (window as any).__generations()), { timeout: 40000 })
      .toEqual(expect.objectContaining({
        sockets: expect.arrayContaining([WebSocket.CLOSED, WebSocket.OPEN]),
        peers: expect.arrayContaining([
          expect.objectContaining({ state: 'closed', policy: 'relay' }),
          expect.objectContaining({ state: 'connected', policy: 'relay', local: 'relay', remote: 'relay' }),
        ]),
      }));
    stage = 'new host relay generation';
    await expect.poll(async () => {
      const { peers } = await host.evaluate(async () => (window as any).__generations());
      return { old: peers.slice(0, hostBefore.peers.length), new: peers.slice(hostBefore.peers.length) };
    }, { timeout: 30000 }).toEqual({
      old: expect.arrayContaining([expect.objectContaining({ state: 'closed', policy: 'relay' })]),
      new: expect.arrayContaining([expect.objectContaining({ state: 'connected', policy: 'relay', local: 'relay', remote: 'relay' })]),
    });
    for (const page of [host, guest]) {
      const generations = await page.evaluate(async () => (window as any).__generations());
      expect(generations.peers.every((peer: { policy: string }) => peer.policy === 'relay')).toBe(true);
    }
    stage = 'identity and authenticated delivery';
    expect(await host.locator('aside .person strong').allTextContents()).toEqual(aliases);
    expect(await guest.locator('aside .person strong').allTextContents()).toEqual(guestAliases);
    await expect(guest.getByText('Reconnect opener')).toHaveCount(1);
    await guest.getByLabel('Message', { exact: true }).fill('After reconnect');
    await guest.getByRole('button', { name: 'Send message' }).click();
    await expect(host.locator('article').filter({ hasText: 'After reconnect' })).toBeVisible({ timeout: 30000 });
    await host.getByLabel('Message', { exact: true }).fill('Host after reconnect');
    await host.getByRole('button', { name: 'Send message' }).click();
    await expect(guest.locator('article').filter({ hasText: 'Host after reconnect' })).toBeVisible({ timeout: 30000 });
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
