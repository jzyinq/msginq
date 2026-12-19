import { test, expect, type BrowserContext } from './fixtures';
import { leaveRoom, openRoom } from './helpers';

test('preview and chat do not expose or persist room secrets', async ({ browser, baseURL, request }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const opener = 'SYNTHETIC_PRIVATE_OPENING_9347';
  const message = 'SYNTHETIC_PRIVATE_CHAT_7642 **bold** <img src="https://privacy-probe.invalid/pixel">';
  let secret = '';
  let fragment = '';
  let frames = 0;
  let leaked = false;
  let thirdParty = false;
  const inspect = (value: string) => {
    if (
      value.includes(opener) ||
      value.includes(message) ||
      (secret && value.includes(secret)) ||
      (fragment && value.includes(fragment))
    )
      leaked = true;
  };
  const monitor = async (context: BrowserContext) => {
    await context.addInitScript(() => {
      const Original = window.RTCPeerConnection;
      const peers: RTCPeerConnection[] = [];
      window.RTCPeerConnection = class extends Original {
        constructor(config?: RTCConfiguration) {
          super(config);
          peers.push(this);
        }
      };
      Object.defineProperty(window, '__relayMetadata', {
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
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      inspect(url);
      inspect(route.request().postData() ?? '');
      inspect(JSON.stringify(route.request().headers()));
      if (new URL(url).origin !== new URL(baseURL!).origin) {
        thirdParty = true;
        await route.abort();
      } else await route.continue();
    });
    context.on('page', (page) =>
      page.on('websocket', (socket) => {
        inspect(socket.url());
        socket.on('framesent', ({ payload }) => {
          frames++;
          inspect(String(payload));
        });
        socket.on('framereceived', ({ payload }) => {
          frames++;
          inspect(String(payload));
        });
      }),
    );
  };
  try {
    await Promise.all(contexts.map(monitor));
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    fragment = new URL(await openRoom(host, baseURL!, opener)).hash;
    expect(fragment).toHaveLength(44);
    // The random half of the link. The other half is a fingerprint of a public key.
    secret = fragment.slice(24);
    const response = await request.get(`${baseURL}/${fragment}`);
    expect(response.ok()).toBe(true);
    await guest.goto(`${baseURL}/${fragment}`);
    await expect(guest.getByText(opener)).toBeVisible({ timeout: 30000 });
    for (const page of [host, guest]) {
      await expect
        .poll(() => page.evaluate(async () => (window as any).__relayMetadata()))
        .toEqual(
          expect.arrayContaining([expect.objectContaining({ policy: 'relay', local: 'relay', remote: 'relay' })]),
        );
    }
    await guest.getByLabel('Message', { exact: true }).pressSequentially(message);
    await guest.getByRole('button', { name: 'Send message' }).click();
    const bubble = host.locator('article').filter({ hasText: 'SYNTHETIC_PRIVATE_CHAT_7642' }).locator('.bubble');
    await expect(bubble.locator('strong')).toHaveText('bold', { timeout: 30000 });
    await expect(bubble).toContainText('<img src="https://privacy-probe.invalid/pixel">');
    await expect(bubble.locator('img')).toHaveCount(0);
    for (const [index, page] of [host, guest].entries()) {
      const storage = await page.evaluate(async () => ({
        local: Object.keys(localStorage),
        session: { ...sessionStorage },
        databases: await indexedDB.databases(),
        cacheNames: await caches.keys(),
        serviceWorkers: await navigator.serviceWorker.getRegistrations(),
      }));
      expect(storage.local).toEqual([]);
      // The tab keeps its key and membership to survive a refresh, never messages.
      expect(Object.keys(storage.session)).toEqual(['room']);
      expect(storage.session.room.includes('SYNTHETIC')).toBe(false);
      expect(storage.databases).toEqual([]);
      expect(await contexts[index].cookies()).toEqual([]);
      expect(storage.cacheNames).toEqual([]);
      expect(storage.serviceWorkers).toEqual([]);
    }
    // The guest's link stays in the address bar so that a refresh joins again.
    // Leaving removes it, and the creator's address bar never holds it.
    expect(await host.evaluate(() => location.hash)).toBe('');
    expect(await guest.evaluate(() => location.hash === new URL(location.href).hash && history.state)).toBeNull();
    await leaveRoom(guest);
    await expect(guest.getByRole('heading', { name: 'You’ve left.' })).toBeVisible();
    expect(await guest.evaluate(() => location.href)).toBe(`${baseURL}/`);
    expect(await guest.evaluate(() => sessionStorage.length)).toBe(0);
    expect(await guest.locator('body').innerText()).not.toContain('SYNTHETIC');
    expect(frames).toBeGreaterThan(0);
    expect(leaked).toBe(false);
    expect(thirdParty).toBe(false);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('unreachable TURN never permits a direct path and joining fails', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    await contexts[1].addInitScript(() => {
      const Original = window.RTCPeerConnection;
      const peers: RTCPeerConnection[] = [];
      const candidates: string[] = [];
      window.RTCPeerConnection = class extends Original {
        constructor(config?: RTCConfiguration) {
          super({
            ...config,
            iceServers: config?.iceServers?.map((server) => ({
              ...server,
              urls: 'turn:127.0.0.1:1?transport=udp',
            })),
          });
          peers.push(this);
          this.addEventListener('icecandidate', (event) => {
            if (event.candidate) candidates.push(event.candidate.type ?? 'unknown');
          });
        }
      };
      Object.defineProperty(window, '__iceMetadata', {
        value: () => ({
          policies: peers.map((peer) => peer.getConfiguration().iceTransportPolicy),
          candidates,
        }),
      });
    });
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    const fragment = new URL(await openRoom(host, baseURL!, 'Unreachable relay sentinel')).hash;
    await guest.goto(`${baseURL}/${fragment}`);
    await expect(guest.getByRole('alert')).toBeVisible({ timeout: 40000 });
    await expect(guest.getByRole('heading', { name: 'Couldn’t get in' })).toBeVisible();
    await expect(guest.getByText('Unreachable relay sentinel')).toHaveCount(0);
    const metadata = await guest.evaluate(() => (window as any).__iceMetadata());
    expect(metadata.policies.length).toBeGreaterThan(0);
    expect(metadata.policies.every((policy: string) => policy === 'relay')).toBe(true);
    expect(metadata.candidates.every((candidate: string) => candidate === 'relay')).toBe(true);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
