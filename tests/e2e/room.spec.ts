import { test, expect, type BrowserContext } from '@playwright/test';

async function instrument(context: BrowserContext) {
  await context.addInitScript(() => {
    const Original = window.RTCPeerConnection;
    const peers: RTCPeerConnection[] = [];
    window.RTCPeerConnection = class extends Original {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        peers.push(this);
      }
    };
    Object.defineProperty(window, '__relaySummary', {
      value: async () => Promise.all(peers.map(async (peer) => {
        const stats = await peer.getStats();
        const transport = [...stats.values()].find((item) => item.type === 'transport' && item.selectedCandidatePairId);
        const pair = transport && stats.get(transport.selectedCandidatePairId);
        return {
          policy: peer.getConfiguration().iceTransportPolicy,
          local: pair && stats.get(pair.localCandidateId)?.candidateType,
          relayProtocol: pair && stats.get(pair.localCandidateId)?.relayProtocol,
          remote: pair && stats.get(pair.remoteCandidateId)?.candidateType,
        };
      })),
    });
  });
}

test('creator and guest admit over relay and receive the opener', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  let stage = 'instrumentation';
  try {
    await instrument(creator);
    await instrument(guest);
    const first = await creator.newPage();
    stage = 'creator entry and waiting';
    await first.goto(baseURL!);
    await first.getByLabel('Opening message').fill('Hello from the opener');
    await first.getByRole('button', { name: 'Create conversation' }).click();
    await expect(first.getByText('Waiting for someone to join')).toBeVisible();
    stage = 'invite extraction';
    await first.getByRole('button', { name: 'New single-use invite' }).click();
    const invite = await first.getByLabel('Invite link').inputValue();
    const fragment = new URL(invite).hash;
    expect(fragment.length).toBeGreaterThan(1);
    await first.getByRole('button', { name: 'Close' }).click();
    const second = await guest.newPage();
    stage = 'guest admission and opener';
    try { await second.goto(`${baseURL}/${fragment}`); } catch { throw new Error('Guest navigation failed'); }
    await expect(second.getByText('Hello from the opener')).toBeVisible({ timeout: 30000 });
    stage = 'selected relay candidate pairs';
    for (const page of [first, second]) {
      await expect.poll(async () => page.evaluate(async () =>
        (window as any).__relaySummary())).toEqual(
        expect.arrayContaining([expect.objectContaining({ policy: 'relay', local: 'relay', remote: 'relay' })]),
      );
      const summaries = await page.evaluate(async () => (window as any).__relaySummary());
      expect(summaries.every((item: { policy: string }) => item.policy === 'relay')).toBe(true);
      if (process.env.E2E_EXPECT_RELAY_PROTOCOL === 'tls') {
        expect(summaries.some((item: { relayProtocol?: string }) =>
          item.relayProtocol === 'tcp' || item.relayProtocol === 'tls')).toBe(true);
      }
    }
  } catch {
    // Never report browser exception text, URLs, DOM snapshots or SDP.
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await guest.close();
    await creator.close();
  }
});
