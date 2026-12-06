import { test, expect, type BrowserContext } from '@playwright/test';

async function instrument(context: BrowserContext, shortenFirstGrant = false) {
  await context.addInitScript((shortenFirstGrant) => {
    const peers: RTCPeerConnection[] = [];
    const sockets: WebSocket[] = [];
    const Peer = window.RTCPeerConnection;
    const NativeSocket = window.WebSocket;
    let shortened = false;
    window.RTCPeerConnection = class extends Peer {
      constructor(config?: RTCConfiguration) {
        super(config);
        peers.push(this);
      }
    };
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(url, location.href).pathname === '/signal') sockets.push(this);
      }
    };
    if (shortenFirstGrant) {
      const descriptor = Object.getOwnPropertyDescriptor(NativeSocket.prototype, 'onmessage')!;
      Object.defineProperty(window.WebSocket.prototype, 'onmessage', {
        configurable: true,
        enumerable: true,
        get() { return descriptor.get!.call(this); },
        set(handler: ((event: MessageEvent) => void) | null) {
          descriptor.set!.call(this, handler && ((event: MessageEvent) => {
            if (!shortened && typeof event.data === 'string') {
              try {
                const message = JSON.parse(event.data);
                if (message.type === 'turn' && typeof message.validForMs === 'number') {
                  shortened = true;
                  message.validForMs = 2500;
                  handler(new MessageEvent('message', { data: JSON.stringify(message) }));
                  return;
                }
              } catch { /* Leave non-JSON signaling messages unchanged. */ }
            }
            handler(event);
          }));
        },
      });
    }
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
  }, shortenFirstGrant);
}

test('admitted guest reconnects in the same tab over a new relay pair', async ({ browser, baseURL }) => {
  test.setTimeout(100_000);
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    await Promise.all(contexts.map((context) => instrument(context)));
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

test('active guest renews a short TURN grant and rebinds over coturn', async ({ browser, baseURL }) => {
  test.setTimeout(100_000);
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    await Promise.all(contexts.map((context, index) => instrument(context, index === 1)));
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await host.goto(baseURL!);
    await host.getByLabel('Opening message').fill('Renewal opener');
    await host.getByRole('button', { name: 'Create conversation' }).click();
    await expect(host.getByText('Waiting for someone to join')).toBeVisible();
    await host.getByRole('button', { name: 'New single-use invite' }).click();
    const fragment = new URL(await host.getByLabel('Invite link').inputValue()).hash;
    await host.getByRole('button', { name: 'Close' }).click();
    await guest.goto(`${baseURL}/${fragment}`);
    await expect(guest.getByText('Renewal opener')).toBeVisible({ timeout: 30000 });
    for (const page of [host, guest]) {
      await expect.poll(async () => (await page.evaluate(async () => (window as any).__generations())).peers)
        .toEqual(expect.arrayContaining([expect.objectContaining({ state: 'connected', policy: 'relay', local: 'relay', remote: 'relay' })]));
    }
    const hostAliases = await host.locator('aside .person strong').allTextContents();
    const guestAliases = await guest.locator('aside .person strong').allTextContents();
    const hostBefore = await host.evaluate(async () => (window as any).__generations());
    stage = 'proactive guest renewal and relay rebind';
    await expect.poll(async () => guest.evaluate(async () => (window as any).__generations()), { timeout: 40000 })
      .toEqual(expect.objectContaining({
        sockets: expect.arrayContaining([WebSocket.OPEN, WebSocket.OPEN]),
        peers: expect.arrayContaining([
          expect.objectContaining({ state: 'closed', policy: 'relay' }),
          expect.objectContaining({ state: 'connected', policy: 'relay', local: 'relay', remote: 'relay' }),
        ]),
      }));
    await expect.poll(async () => {
      const { peers } = await host.evaluate(async () => (window as any).__generations());
      return peers.slice(hostBefore.peers.length);
    }, { timeout: 30000 }).toEqual(expect.arrayContaining([
      expect.objectContaining({ state: 'connected', policy: 'relay', local: 'relay', remote: 'relay' }),
    ]));
    expect(await host.locator('aside .person strong').allTextContents()).toEqual(hostAliases);
    expect(await guest.locator('aside .person strong').allTextContents()).toEqual(guestAliases);
    await expect(guest.getByText('Renewal opener')).toHaveCount(1);
    stage = 'message delivery after grant renewal';
    await guest.getByLabel('Message', { exact: true }).fill('After renewal');
    await guest.getByRole('button', { name: 'Send message' }).click();
    await expect(host.locator('article').filter({ hasText: 'After renewal' })).toBeVisible({ timeout: 30000 });
    await host.getByLabel('Message', { exact: true }).fill('Host after renewal');
    await host.getByRole('button', { name: 'Send message' }).click();
    await expect(guest.locator('article').filter({ hasText: 'Host after renewal' })).toBeVisible({ timeout: 30000 });
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
