import { test, expect, type BrowserContext, type Page } from './fixtures';
import { openRoom } from './helpers';

const diagnosticMode = process.env.E2E_DIAGNOSTICS === '1';

async function instrument(context: BrowserContext) {
  await context.addInitScript((enableDiagnostics: boolean) => {
    const Original = window.RTCPeerConnection;
    const peers: RTCPeerConnection[] = [];
    const diagnostics = {
      wsEvents: { inbound: {} as Record<string, number>, outbound: {} as Record<string, number> },
      signalingErrors: { inbound: {} as Record<string, number> },
      channelFrames: {
        inbound: {} as Record<string, number>,
        outbound: {} as Record<string, number>,
      },
      peerCount: 0,
      localOffers: 0,
      remoteOffers: 0,
      localAnswers: 0,
      remoteAnswers: 0,
      localCandidateCount: 0,
      localCandidateTypes: {} as Record<string, number>,
      peerStates: [] as string[],
      iceStates: [] as string[],
      gatheringStates: [] as string[],
      iceErrors: [] as number[],
    };
    const allowed = new Set([
      'turn',
      'turn-unavailable',
      'join-challenge',
      'join-proof',
      'socket-auth',
      'authorize',
      'join',
      'proof',
      'welcome',
      'member',
      'roster',
      'offer',
      'answer',
      'signal',
      'room-end',
      'liveness-challenge',
      'liveness-response',
      'guest-connected',
      'guest-authenticated',
      'guest-admitted',
      'invite-used',
      'guest-key-used',
      'turn-unavailable',
      'error',
    ]);
    const safeErrorCodes = new Set([
      'bad-request',
      'forbidden',
      'invite-used',
      'guest-key-used',
      'turn-unavailable',
      'room-full',
      'room-ended',
      'unauthorized',
    ]);
    const channelTypes = new Set(['welcome', 'roster', 'receipt']);
    const countChannelType = (direction: 'inbound' | 'outbound', data: unknown) => {
      if (typeof data !== 'string' || data.length > 256 * 1024) return;
      try {
        const type = JSON.parse(data)?.type;
        if (typeof type === 'string' && channelTypes.has(type)) {
          const counts = diagnostics.channelFrames[direction];
          counts[type] = Math.min((counts[type] ?? 0) + 1, 1000);
        }
      } catch {
        /* Ignore non-JSON channel data without retaining it. */
      }
    };
    const countType = (direction: 'inbound' | 'outbound', data: unknown) => {
      if (typeof data !== 'string' || data.length > 256 * 1024) return;
      try {
        const type = JSON.parse(data)?.type;
        if (typeof type === 'string' && allowed.has(type)) {
          const counts = diagnostics.wsEvents[direction];
          counts[type] = Math.min((counts[type] ?? 0) + 1, 1000);
        }
        if (direction === 'inbound') {
          const message = JSON.parse(data);
          const code = message?.code ?? message?.error;
          if (safeErrorCodes.has(message?.type) || safeErrorCodes.has(code)) {
            const key = safeErrorCodes.has(message?.type) ? message.type : code;
            const counts = diagnostics.signalingErrors.inbound;
            counts[key] = Math.min((counts[key] ?? 0) + 1, 1000);
          }
        }
      } catch {
        /* Ignore non-JSON signaling data without retaining it. */
      }
    };
    if (enableDiagnostics) {
      const OriginalWebSocket = window.WebSocket;
      window.WebSocket = class extends OriginalWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          let isSignal = false;
          try {
            isSignal = new URL(String(url), location.href).pathname === '/signal';
          } catch {
            /* ignore */
          }
          if (isSignal) {
            this.addEventListener('message', (event) => countType('inbound', event.data));
            const originalSend = this.send.bind(this);
            this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
              countType('outbound', typeof data === 'string' ? data : '');
              originalSend(data);
            };
          }
        }
      };
    }
    window.RTCPeerConnection = class extends Original {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        peers.push(this);
        diagnostics.peerCount = peers.length;
        if (!enableDiagnostics) return;
        const createOffer = this.createOffer.bind(this);
        const watchChannel = (channel: RTCDataChannel) => {
          channel.addEventListener('message', (event) => countChannelType('inbound', event.data));
          // The lib declares send() as four overloads; the patch accepts the
          // union the app may pass, so the original gets the same loose shape.
          const originalSend = channel.send.bind(channel) as (
            data: string | ArrayBufferLike | Blob | ArrayBufferView,
          ) => void;
          channel.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
            countChannelType('outbound', typeof data === 'string' ? data : '');
            originalSend(data);
          };
        };
        const createDataChannel = this.createDataChannel.bind(this);
        this.createDataChannel = ((...args: Parameters<RTCPeerConnection['createDataChannel']>) => {
          const channel = createDataChannel(...args);
          watchChannel(channel);
          return channel;
        }) as RTCPeerConnection['createDataChannel'];
        this.addEventListener('datachannel', (event) => watchChannel(event.channel));
        this.createOffer = ((...args: Parameters<RTCPeerConnection['createOffer']>) => {
          diagnostics.localOffers = Math.min(diagnostics.localOffers + 1, 1000);
          return createOffer(...args);
        }) as RTCPeerConnection['createOffer'];
        const createAnswer = this.createAnswer.bind(this);
        this.createAnswer = ((...args: Parameters<RTCPeerConnection['createAnswer']>) => {
          diagnostics.localAnswers = Math.min(diagnostics.localAnswers + 1, 1000);
          return createAnswer(...args);
        }) as RTCPeerConnection['createAnswer'];
        const setRemoteDescription = this.setRemoteDescription.bind(this);
        this.setRemoteDescription = ((description: RTCSessionDescriptionInit) => {
          if (description.type === 'offer') diagnostics.remoteOffers = Math.min(diagnostics.remoteOffers + 1, 1000);
          if (description.type === 'answer') diagnostics.remoteAnswers = Math.min(diagnostics.remoteAnswers + 1, 1000);
          return setRemoteDescription(description);
        }) as RTCPeerConnection['setRemoteDescription'];
        this.addEventListener('icecandidate', (event) => {
          if (!event.candidate) return;
          diagnostics.localCandidateCount = Math.min(diagnostics.localCandidateCount + 1, 1000);
          const type = event.candidate.type;
          if (type && ['host', 'srflx', 'prflx', 'relay'].includes(type)) {
            diagnostics.localCandidateTypes[type] = Math.min((diagnostics.localCandidateTypes[type] ?? 0) + 1, 1000);
          }
        });
        this.addEventListener('connectionstatechange', () => {
          diagnostics.peerStates.push(this.connectionState);
          diagnostics.peerStates = diagnostics.peerStates.slice(-20);
        });
        this.addEventListener('iceconnectionstatechange', () => {
          diagnostics.iceStates.push(this.iceConnectionState);
          diagnostics.iceStates = diagnostics.iceStates.slice(-20);
        });
        this.addEventListener('icegatheringstatechange', () => {
          diagnostics.gatheringStates.push(this.iceGatheringState);
          diagnostics.gatheringStates = diagnostics.gatheringStates.slice(-20);
        });
        this.addEventListener('icecandidateerror', (event) => {
          diagnostics.iceErrors.push(event.errorCode);
          diagnostics.iceErrors = diagnostics.iceErrors.slice(-20);
        });
      }
    };
    if (enableDiagnostics)
      Object.defineProperty(window, '__e2eDiagnostics', {
        value: async () => ({
          ...diagnostics,
          selected: await Promise.all(
            peers.map(async (peer) => {
              const stats = await peer.getStats();
              const transport = [...stats.values()].find(
                (item) => item.type === 'transport' && item.selectedCandidatePairId,
              );
              const pair = transport && stats.get(transport.selectedCandidatePairId);
              return {
                localType: pair && stats.get(pair.localCandidateId)?.candidateType,
                relayProtocol: pair && stats.get(pair.localCandidateId)?.relayProtocol,
                remoteType: pair && stats.get(pair.remoteCandidateId)?.candidateType,
                dtlsState: transport?.dtlsState,
              };
            }),
          ),
          ui: {
            openerVisible: [...document.querySelectorAll('body *')].some(
              (node) => node.textContent?.startsWith('Hello from the opener') && node.getClientRects().length > 0,
            ),
            waitingVisible: [...document.querySelectorAll('body *')].some(
              (node) => node.textContent === 'Waiting for someone to join' && node.getClientRects().length > 0,
            ),
            unableToConnectVisible: [...document.querySelectorAll('body *')].some(
              (node) => node.textContent === 'Unable to connect' && node.getClientRects().length > 0,
            ),
          },
        }),
      });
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
              relayProtocol: pair && stats.get(pair.localCandidateId)?.relayProtocol,
              remote: pair && stats.get(pair.remoteCandidateId)?.candidateType,
            };
          }),
        ),
    });
  }, diagnosticMode);
}

test('creator and guest admit over relay and receive the opener', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  let stage = 'instrumentation';
  let first: Page | undefined;
  let second: Page | undefined;
  try {
    await instrument(creator);
    await instrument(guest);
    first = await creator.newPage();
    stage = 'creator entry and waiting';
    const opener = 'Hello from the opener\nSecond line 🌱';
    const invite = await openRoom(first, baseURL!, opener);
    stage = 'invite extraction';
    expect(new URL(invite).origin).toBe(new URL(baseURL!).origin);
    const fragment = new URL(invite).hash;
    expect(fragment.length).toBeGreaterThan(1);
    second = await guest.newPage();
    stage = 'guest admission and opener';
    try {
      await second.goto(`${baseURL}/${fragment}`);
    } catch {
      throw new Error('Guest navigation failed');
    }
    const bubble = second.locator('.bubble').filter({ hasText: 'Hello from the opener' });
    await expect(bubble).toBeVisible({ timeout: 30000 });
    expect(await bubble.textContent()).toBe(opener);
    stage = 'selected relay candidate pairs';
    for (const page of [first, second]) {
      await expect
        .poll(async () => page.evaluate(async () => (window as any).__relaySummary()))
        .toEqual(
          expect.arrayContaining([expect.objectContaining({ policy: 'relay', local: 'relay', remote: 'relay' })]),
        );
      const summaries = await page.evaluate(async () => (window as any).__relaySummary());
      expect(summaries.every((item: { policy: string }) => item.policy === 'relay')).toBe(true);
      if (process.env.E2E_EXPECT_RELAY_PROTOCOL === 'tls') {
        expect(
          summaries.some(
            (item: { relayProtocol?: string }) => item.relayProtocol === 'tcp' || item.relayProtocol === 'tls',
          ),
        ).toBe(true);
      }
    }
  } catch {
    // Never report browser exception text, URLs, DOM snapshots or SDP.
    if (diagnosticMode) {
      const reports = await Promise.all(
        [first, second].map(async (page) =>
          page ? page.evaluate(async () => (await (window as any).__e2eDiagnostics?.()) ?? null) : null,
        ),
      );
      console.error('E2E bounded diagnostics:', JSON.stringify(reports));
    }
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await guest.close();
    await creator.close();
  }
});
