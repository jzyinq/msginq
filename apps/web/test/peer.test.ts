import { describe, expect, it, vi } from 'vitest';

import {
  createIdentity,
  signFrame,
  type DataFrame,
  type OfferFrame,
  type SignalFrame,
} from '@msginq/protocol';
import {
  createRoomService,
  type Connection,
  type SignalServerMessage,
} from '../../signal/src/rooms';

import {
  createPeer,
  type PeerAuthenticationContext,
  type PeerOptions,
  type RoutedSignal,
} from '../src/rtc/peer';
import { createMesh } from '../src/rtc/mesh';

const relaySdp = [
  'v=0',
  'o=- 1 1 IN IP4 0.0.0.0',
  's=-',
  't=0 0',
  'a=ice-ufrag:ufrag',
  'a=ice-pwd:password',
  'a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
  'a=mid:0',
  'a=candidate:1 1 UDP 1 192.0.2.1 50000 typ relay',
  'a=end-of-candidates',
  '',
].join('\r\n');

class FakeDataChannel {
  public readonly label: string;

  public readonly sent: string[] = [];

  public readyState: RTCDataChannelState = 'connecting';

  public onopen: (() => void) | null = null;

  public onclose: (() => void) | null = null;

  public onmessage: ((event: MessageEvent) => void) | null = null;

  public constructor(label: string) {
    this.label = label;
  }

  public send(value: string): void {
    if (this.readyState !== 'open') {
      throw new Error('channel is not open');
    }
    this.sent.push(value);
  }

  public open(): void {
    this.readyState = 'open';
    this.onopen?.();
  }

  public receive(value: string): void {
    this.onmessage?.({ data: value } as MessageEvent);
  }

  public close(): void {
    this.readyState = 'closed';
    this.onclose?.();
  }
}

class FakePeerConnection {
  public readonly remoteDescriptions: RTCSessionDescriptionInit[] = [];

  public readonly localDescriptions: RTCSessionDescriptionInit[] = [];

  public remoteDescriptionStarted = 0;

  public remoteDescriptionGate: Promise<void> | undefined;

  public createOfferStarted = 0;

  public createOfferGate: Promise<RTCSessionDescriptionInit> | undefined;

  public readonly channel = new FakeDataChannel('room');

  public readonly configuration: RTCConfiguration;

  public connectionState: RTCPeerConnectionState = 'new';

  public iceConnectionState: RTCIceConnectionState = 'new';

  public iceGatheringState: RTCIceGatheringState = 'complete';

  public localDescription: RTCSessionDescriptionInit | null = null;

  public localSdp = relaySdp;

  public ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;

  public onconnectionstatechange: (() => void) | null = null;

  public oniceconnectionstatechange: (() => void) | null = null;

  public onicegatheringstatechange: ((event: Event) => void) | null = null;

  public onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;

  public relaySelected = false;

  public constructor(configuration: RTCConfiguration) {
    this.configuration = configuration;
  }

  public createDataChannel(
    label: string,
    _options?: RTCDataChannelInit,
  ): RTCDataChannel {
    if (label !== this.channel.label) {
      throw new Error('unexpected channel');
    }
    return this.channel as unknown as RTCDataChannel;
  }

  public async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: relaySdp };
  }

  public async createOffer(): Promise<RTCSessionDescriptionInit> {
    if (this.createOfferGate) {
      this.createOfferStarted += 1;
      return this.createOfferGate;
    }
    return { type: 'offer', sdp: relaySdp };
  }

  public async setLocalDescription(
    description: RTCSessionDescriptionInit,
  ): Promise<void> {
    const snapshot = { ...description, sdp: this.localSdp };
    this.localDescription = snapshot;
    this.localDescriptions.push(snapshot);
  }

  public async setRemoteDescription(
    description: RTCSessionDescriptionInit,
  ): Promise<void> {
    if (this.remoteDescriptionGate) {
      this.remoteDescriptionStarted += 1;
      await this.remoteDescriptionGate;
    }
    this.remoteDescriptions.push(description);
  }

  public async getStats(): Promise<RTCStatsReport> {
    const stats = new Map<string, RTCStats>();
    stats.set('pair', {
      id: 'pair',
      type: 'candidate-pair',
      state: this.relaySelected ? 'succeeded' : 'in-progress',
      nominated: this.relaySelected,
      selected: this.relaySelected,
      localCandidateId: 'local',
      remoteCandidateId: 'remote',
    } as unknown as RTCStats);
    stats.set('local', {
      id: 'local',
      type: 'local-candidate',
      candidateType: this.relaySelected ? 'relay' : 'host',
    } as unknown as RTCStats);
    stats.set('remote', {
      id: 'remote',
      type: 'remote-candidate',
      candidateType: this.relaySelected ? 'relay' : 'srflx',
    } as unknown as RTCStats);
    return stats as unknown as RTCStatsReport;
  }

  public close(): void {
    this.connectionState = 'closed';
    this.channel.close();
  }

  public emitConnectionState(): void {
    this.onconnectionstatechange?.();
    this.oniceconnectionstatechange?.();
  }
}

function peerOptions(
  localKeyId: string,
  remoteKeyId: string,
  remotePublicKey: JsonWebKey,
  connection: FakePeerConnection,
  overrides: Partial<PeerOptions> = {},
): PeerOptions {
  return {
    roomId: 'room-1',
    memberId: 'member-1',
    localKeyId,
    remoteKeyId,
    remotePublicKey,
    rosterMember: {
      memberId: 'member-1',
      keyId: remoteKeyId,
      role: 'creator',
    },
    localConnectionId: 'local-socket',
    remoteConnectionId: 'remote-socket',
    iceServers: [{ urls: 'turn:relay.example' }],
    connectionFactory: () => connection as unknown as RTCPeerConnection,
    autoStart: false,
    allowIncomingOffer: true,
    localRole: 'guest',
    remoteRole: 'creator',
    creatorKeyId: remoteKeyId,
    creatorPublicKey: remotePublicKey,
    ...overrides,
  };
}

const applicationFrames: DataFrame[] = [
  { v: 1, type: 'typing', roomId: 'room-1', typing: true },
  { v: 1, type: 'nickname', roomId: 'room-1', nickname: 'Ana' },
  { v: 1, type: 'chat-message', roomId: 'room-1', token: `eyJhbGciOiJFUzI1NiJ9.e30.${'A'.repeat(86)}` },
  { v: 1, type: 'sync-request', roomId: 'room-1', known: ['m'] },
  { v: 1, type: 'receipt', roomId: 'room-1', messageId: 'm', authorMemberId: 'member-1', status: 'delivered' },
];

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  );
  let binary = '';
  for (const byte of new Uint8Array(digest)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

interface ServerTestConnection extends Connection {
  readonly sent: SignalServerMessage[];
}

function serverConnection(id: string): ServerTestConnection {
  const sent: SignalServerMessage[] = [];
  return {
    id,
    sent,
    send(message) {
      sent.push(message);
    },
  };
}

function serverMessages(
  connection: ServerTestConnection,
  type: string,
): SignalServerMessage[] {
  return connection.sent.filter((message) => message.type === type);
}

async function authenticateRoomSocket(
  service: ReturnType<typeof createRoomService>,
  socket: ServerTestConnection,
  identity: Awaited<ReturnType<typeof createIdentity>>,
  action: 'open' | 'join',
  roomId?: string,
): Promise<string> {
  await service.handle(socket, action === 'open'
    ? { type: 'open', publicKey: identity.publicKey }
    : {
        type: 'join',
        roomId: roomId ?? '',
        inviteId: 'invite-1',
        publicKey: identity.publicKey,
      });
  const challenge = socket.sent.at(-1);
  if (!challenge || challenge.type !== 'socket-challenge') {
    throw new Error('socket challenge was not issued');
  }
  const token = await signFrame(identity, {
    v: 1,
    type: 'socket-auth',
    roomId: String(challenge.roomId),
    connectionId: socket.id,
    challengeId: String(challenge.challengeId),
    keyId: identity.keyId,
    role: action === 'open' ? 'creator' : 'guest',
  });
  await service.handle(socket, { type: 'authenticate', token });
  const connected = serverMessages(
    socket,
    action === 'open' ? 'room-opened' : 'guest-connected',
  ).at(-1);
  if (!connected || typeof connected.roomId !== 'string') {
    throw new Error('socket authentication failed');
  }
  return connected.roomId;
}

async function routedOffer(
  identity: Awaited<ReturnType<typeof createIdentity>>,
  frame: OfferFrame,
  alteredFrame?: SignalFrame,
): Promise<RoutedSignal> {
  const token = await signFrame(identity, frame);
  return {
    token,
    frame: alteredFrame ?? frame,
    roomId: frame.roomId,
    connectionId: frame.toConnectionId,
    sourceConnectionId: frame.fromConnectionId,
  };
}

describe('authenticated relay-only peers', () => {
  it('indexes and closes pair sessions by member ID', () => {
    const closed: string[] = [];
    const mesh = createMesh({
      roster: [
        { memberId: 'member-1', keyId: 'remote-key', role: 'creator' },
      ],
      localRole: 'guest',
      creatorKeyId: 'remote-key',
      creatorPublicKey: {},
      createPeer: (options) => ({
        memberId: options.memberId,
        attemptId: undefined,
        ready: false,
        relayVerified: false,
        authenticated: false,
        acceptSignal: async () => undefined,
        send: () => false,
        close: () => {
          closed.push(options.memberId);
        },
      }),
    });

    const first = mesh.add({
      memberId: 'member-1',
      remoteKeyId: 'remote-key',
      rosterMember: {
        memberId: 'member-1',
        keyId: 'remote-key',
        role: 'creator',
      },
    } as PeerOptions);
    expect(mesh.get('member-1')).toBe(first);
    expect(mesh.get('missing')).toBeUndefined();
    mesh.close();
    expect(closed).toEqual(['member-1']);
    expect(mesh.get('member-1')).toBeUndefined();
  });

  it('does not create a mesh without an authenticated roster context', () => {
    expect(() => createMesh({
      createPeer: () => {
        throw new Error('factory should not run');
      },
    } as never)).toThrow();
  });

  it('admits mesh peers only when they are present in the creator roster', async () => {
    const remote = await createIdentity();
    const mesh = createMesh({
      roster: [
        {
          memberId: 'member-1',
          keyId: remote.keyId,
          role: 'guest',
        },
      ],
      localRole: 'guest',
      creatorKeyId: 'creator-key',
      creatorPublicKey: {},
      createPeer: (options) => ({
        memberId: options.memberId,
        attemptId: undefined,
        ready: false,
        relayVerified: false,
        authenticated: false,
        acceptSignal: async () => undefined,
        send: () => false,
        close: () => undefined,
      }),
    });

    expect(() =>
      mesh.add({
        memberId: 'unknown-member',
        remoteKeyId: remote.keyId,
      } as PeerOptions),
    ).toThrow('peer is not in the creator roster');
    expect(() =>
      mesh.add({
        memberId: 'member-1',
        remoteKeyId: 'different-key',
      } as PeerOptions),
    ).toThrow('peer key does not match the creator roster');
  });

  it('updates the creator roster without replacing unchanged authenticated peers', () => {
    const closed: string[] = [];
    const createPeerForTest = (options: PeerOptions) => ({
      memberId: options.memberId,
      attemptId: undefined,
      ready: true,
      relayVerified: true,
      authenticated: true,
      acceptSignal: async () => undefined,
      send: () => true,
      close: () => {
        closed.push(options.memberId);
      },
    });
    const firstRoster = [{
      memberId: 'member-1',
      keyId: 'remote-key-1',
      role: 'guest' as const,
    }];
    const mesh = createMesh({
      roster: firstRoster,
      localRole: 'creator',
      creatorKeyId: 'creator-key',
      creatorPublicKey: {},
      createPeer: createPeerForTest,
    });
    const first = mesh.add({
      memberId: 'member-1',
      remoteKeyId: 'remote-key-1',
      rosterMember: firstRoster[0],
    } as PeerOptions);

    mesh.updateRoster([
      firstRoster[0],
      { memberId: 'member-2', keyId: 'remote-key-2', role: 'guest' },
    ]);
    expect(mesh.get('member-1')).toBe(first);
    expect(closed).toEqual([]);
    const second = mesh.add({
      memberId: 'member-2',
      remoteKeyId: 'remote-key-2',
      rosterMember: {
        memberId: 'member-2',
        keyId: 'remote-key-2',
        role: 'guest',
      },
    } as PeerOptions);
    expect(mesh.get('member-2')).toBe(second);

    mesh.updateRoster([firstRoster[0]]);
    expect(mesh.get('member-2')).toBeUndefined();
    expect(closed).toEqual(['member-2']);
  });

  it('requires explicit role and roster context for direct peer creation', async () => {
    const local = await createIdentity();
    const remote = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });

    expect(() =>
      createPeer(
        peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
          localRole: undefined,
          remoteRole: undefined,
          creatorKeyId: undefined,
          creatorPublicKey: undefined,
          rosterMember: undefined,
        } as never),
      ),
    ).toThrow();

    expect(() =>
      createPeer(
        peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: remote.keyId,
          creatorPublicKey: remote.publicKey,
          rosterMember: undefined,
        } as never),
      ),
    ).toThrow();
  });

  it('accepts at most one answer for a pending offer', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    let releaseRemoteDescription!: () => void;
    connection.remoteDescriptionGate = new Promise<void>((resolve) => {
      releaseRemoteDescription = resolve;
    });
    let sentOffer: RoutedSignal | undefined;
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        autoStart: true,
        onSignal: (signal) => {
          sentOffer = signal;
        },
      }),
    );
    await vi.waitFor(() => expect(sentOffer).toBeDefined());
    if (!sentOffer?.frame || sentOffer.frame.type !== 'offer') {
      throw new Error('offer was not emitted');
    }
    const answer: SignalFrame = {
      v: 1,
      type: 'answer',
      roomId: 'room-1',
      attemptId: sentOffer.frame.attemptId,
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      offerHash: await hashToken(sentOffer.token),
      sdp: relaySdp,
    };
    const routed = {
      token: await signFrame(remote, answer),
      frame: answer,
      roomId: answer.roomId,
      connectionId: answer.toConnectionId,
      sourceConnectionId: answer.fromConnectionId,
    };

    const resultsPromise = Promise.allSettled([
      peer.acceptSignal(routed),
      peer.acceptSignal(routed),
    ]);
    await vi.waitFor(() => expect(connection.remoteDescriptionStarted).toBe(1));
    releaseRemoteDescription();
    const results = await resultsPromise;
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(connection.remoteDescriptions).toHaveLength(1);
  });

  it('does not install or emit an offer after close invalidates its attempt', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    let releaseOffer!: (offer: RTCSessionDescriptionInit) => void;
    connection.createOfferGate = new Promise((resolve) => {
      releaseOffer = resolve;
    });
    const signals: RoutedSignal[] = [];
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        autoStart: true,
        onSignal: (signal) => {
          signals.push(signal);
        },
      }),
    );

    await vi.waitFor(() => expect(connection.createOfferStarted).toBe(1));
    peer.close();
    releaseOffer({ type: 'offer', sdp: relaySdp });
    await Promise.resolve();

    expect(connection.localDescriptions).toHaveLength(0);
    expect(signals).toHaveLength(0);
    expect(peer.ready).toBe(false);
  });

  it('rejects signaling from a retired connection generation', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        remoteConnectionId: 'remote-current',
      }),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'generation-1',
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-current',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    const routed = await routedOffer(remote, offer);

    await expect(
      peer.acceptSignal({
        ...routed,
        sourceConnectionId: 'remote-retired',
      }),
    ).rejects.toThrow('signaling connection mismatch');
    expect(connection.remoteDescriptions).toHaveLength(0);

    await peer.acceptSignal({
      ...routed,
      sourceConnectionId: 'remote-current',
    });
    expect(connection.remoteDescriptions).toHaveLength(1);
  });

  it('accepts only the exact signed and server-forwarded connection generations', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const service = createRoomService({ now: () => 1_000 });
    const creatorSocket = serverConnection('creator-current');
    const guestSocket = serverConnection('guest-current');
    const roomId = await authenticateRoomSocket(
      service,
      creatorSocket,
      creator,
      'open',
    );
    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'invite-1',
      publicKey: guest.publicKey,
    });
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestSocket.id,
      token: await signFrame(creator, {
        v: 1,
        type: 'seat-reservation',
        roomId,
        inviteId: 'invite-1',
        guestKeyId: guest.keyId,
        reservationId: 'reservation-1',
      }),
    });
    const challenge = guestSocket.sent.at(-1);
    if (!challenge || challenge.type !== 'socket-challenge') {
      throw new Error('guest socket challenge was not issued');
    }
    await service.handle(guestSocket, {
      type: 'authenticate',
      token: await signFrame(guest, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: guestSocket.id,
        challengeId: String(challenge.challengeId),
        keyId: guest.keyId,
        role: 'guest',
      }),
    });
    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await signFrame(creator, {
        v: 1,
        type: 'member',
        roomId,
        inviteId: 'invite-1',
        guestKeyId: guest.keyId,
        memberId: 'member-1',
        alias: 'guest',
        reservationId: 'reservation-1',
      }),
    });

    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId,
      attemptId: 'server-forwarded-attempt',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: creatorSocket.id,
      toConnectionId: guestSocket.id,
      sdp: relaySdp,
    };
    const token = await signFrame(creator, offer);
    await service.handle(creatorSocket, { type: 'signal', token });
    const forwarded = serverMessages(guestSocket, 'signal').at(-1);
    expect(forwarded).toMatchObject({
      roomId,
      token,
      frame: offer,
      connectionId: guestSocket.id,
      sourceConnectionId: creatorSocket.id,
    });
    if (
      !forwarded ||
      typeof forwarded.token !== 'string' ||
      typeof forwarded.connectionId !== 'string' ||
      typeof forwarded.sourceConnectionId !== 'string'
    ) {
      throw new Error('server forwarding metadata is incomplete');
    }

    const makePeer = (remoteConnectionId: string): {
      peer: ReturnType<typeof createPeer>;
      connection: FakePeerConnection;
    } => {
      const connection = new FakePeerConnection({
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: 'turn:relay.example' }],
      });
      return {
        connection,
        peer: createPeer(
          peerOptions(
            guest.keyId,
            creator.keyId,
            creator.publicKey,
            connection,
            {
              roomId,
              identity: guest,
              localConnectionId: guestSocket.id,
              remoteConnectionId,
              localRole: 'guest',
              remoteRole: 'creator',
              creatorKeyId: creator.keyId,
              creatorPublicKey: creator.publicKey,
              reservationId: 'reservation-1',
            },
          ),
        ),
      };
    };
    const routed = {
      token: forwarded.token,
      frame: forwarded.frame as SignalFrame,
      roomId: forwarded.roomId as string,
      connectionId: forwarded.connectionId,
      sourceConnectionId: forwarded.sourceConnectionId,
    };
    expect(routed.frame).toEqual(offer);

    const missingSource = makePeer(creatorSocket.id);
    await expect(
      missingSource.peer.acceptSignal({
        ...routed,
        sourceConnectionId: undefined,
      } as never),
    ).rejects.toThrow();
    expect(missingSource.connection.remoteDescriptions).toHaveLength(0);

    const mismatchedSource = makePeer(creatorSocket.id);
    await expect(
      mismatchedSource.peer.acceptSignal({
        ...routed,
        sourceConnectionId: 'creator-retired',
      }),
    ).rejects.toThrow();
    expect(mismatchedSource.connection.remoteDescriptions).toHaveLength(0);

    const replacedSource = makePeer('creator-reconnected');
    await expect(replacedSource.peer.acceptSignal(routed)).rejects.toThrow();
    expect(replacedSource.connection.remoteDescriptions).toHaveLength(0);

    const currentSource = makePeer(creatorSocket.id);
    await currentSource.peer.acceptSignal(routed);
    expect(currentSource.connection.remoteDescriptions).toHaveLength(1);
  });

  it('requires promotion of a provisional guest before creator data is allowed', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const reservation = await signFrame(creator, {
      v: 1,
      type: 'seat-reservation',
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      reservationId: 'reservation-1',
    });
    const received: DataFrame[] = [];
    const peer = createPeer(peerOptions(creator.keyId, guest.keyId, guest.publicKey, connection, {
      memberId: guest.keyId,
      localRole: 'creator',
      remoteRole: 'guest',
      creatorKeyId: creator.keyId,
      creatorPublicKey: creator.publicKey,
      identity: creator,
      rosterMember: { memberId: guest.keyId, keyId: guest.keyId, role: 'guest' },
      pendingGuestReservation: reservation,
      onFrame: (frame) => { received.push(frame); },
    }));
    const offer: OfferFrame = {
      v: 1, type: 'offer', roomId: 'room-1', attemptId: 'attempt-1',
      fromKeyId: guest.keyId, toKeyId: creator.keyId,
      fromConnectionId: 'remote-socket', toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(guest, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.relayVerified).toBe(true));
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    for (const frame of applicationFrames) expect(peer.send(frame)).toBe(false);
    expect(peer.send({ v: 1, type: 'audience-assignment', roomId: 'room-1', messageId: 'm', recipients: ['member-1'], order: 1 })).toBe(false);
    expect(peer.send({
      v: 1, type: 'roster', roomId: 'room-1', revision: 1,
      creatorKeyId: creator.keyId, credential: 'not-sent',
    })).toBe(false);
    const memberToken = await signFrame(creator, {
      v: 1, type: 'member', roomId: 'room-1', inviteId: 'invite-1',
      guestKeyId: guest.keyId, memberId: 'member-1', alias: 'guest',
      reservationId: 'reservation-1',
    });
    const wrongMember = await signFrame(creator, {
      v: 1, type: 'member', roomId: 'room-1', inviteId: 'invite-1',
      guestKeyId: guest.keyId, memberId: 'member-1', alias: 'guest',
      reservationId: 'other-reservation',
    });
    await expect(peer.promoteGuest?.(wrongMember)).rejects.toThrow();
    await expect(peer.promoteGuest?.(memberToken)).resolves.toBeUndefined();
    expect(peer.memberId).toBe('member-1');
    const welcome = {
      v: 1 as const, type: 'welcome' as const, roomId: 'room-1',
      credential: memberToken, openingMessage: '',
    };
    expect(peer.send({ ...welcome, credential: 'other-token' })).toBe(false);
    expect(peer.send(welcome)).toBe(true);
    expect(peer.send({ v: 1, type: 'audience-assignment', roomId: 'room-1', messageId: 'm', recipients: ['member-1'], order: 1 })).toBe(true);
    expect(peer.send({ v: 1, type: 'audience-request', roomId: 'room-1', messageId: 'm' })).toBe(false);
    for (const frame of applicationFrames) {
      expect(peer.send(frame)).toBe(true);
      connection.channel.receive(JSON.stringify(frame));
    }
    await vi.waitFor(() => expect(received).toEqual(applicationFrames));
  });

  it('does not install an answer after close during signal verification', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    let sentOffer: RoutedSignal | undefined;
    let verificationStarted = false;
    let releaseVerification!: () => void;
    const verificationGate = new Promise<void>((resolve) => {
      releaseVerification = resolve;
    });
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        autoStart: true,
        onSignal: (signal) => {
          sentOffer = signal;
        },
        verifySignal: async (_token, frame) => {
          verificationStarted = true;
          await verificationGate;
          return frame;
        },
      }),
    );
    await vi.waitFor(() => expect(sentOffer).toBeDefined());
    if (!sentOffer?.frame || sentOffer.frame.type !== 'offer') {
      throw new Error('offer was not emitted');
    }
    const answer: SignalFrame = {
      v: 1,
      type: 'answer',
      roomId: 'room-1',
      attemptId: sentOffer.frame.attemptId,
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      offerHash: await hashToken(sentOffer.token),
      sdp: relaySdp,
    };
    const operation = peer.acceptSignal({
      token: await signFrame(remote, answer),
      frame: answer,
      roomId: answer.roomId,
      connectionId: answer.toConnectionId,
      sourceConnectionId: answer.fromConnectionId,
    });
    await vi.waitFor(() => expect(verificationStarted).toBe(true));
    peer.close();
    releaseVerification();

    await expect(operation).rejects.toThrow('peer is closed');
    expect(connection.remoteDescriptions).toHaveLength(0);
  });

  it('cleans the ICE gathering listener and timer on close', async () => {
    vi.useFakeTimers();
    try {
      let local = await createIdentity();
      let remote = await createIdentity();
      if (local.keyId > remote.keyId) {
        [local, remote] = [remote, local];
      }
      const connection = new FakePeerConnection({
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: 'turn:relay.example' }],
      });
      connection.iceGatheringState = 'gathering';
      const peer = createPeer(
        peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
          identity: local,
          autoStart: true,
        }),
      );

      await vi.waitFor(() =>
        expect(connection.onicegatheringstatechange).toEqual(expect.any(Function)),
      );
      expect(vi.getTimerCount()).toBe(1);
      peer.close();
      expect(connection.onicegatheringstatechange).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends the offer soon after the first relay candidate', async () => {
    vi.useFakeTimers();
    try {
      let local = await createIdentity();
      let remote = await createIdentity();
      if (local.keyId > remote.keyId) [local, remote] = [remote, local];
      const connection = new FakePeerConnection({
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: 'turn:relay.example' }],
      });
      connection.iceGatheringState = 'gathering';
      let sentOffer: RoutedSignal | undefined;
      const peer = createPeer(
        peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
          identity: local,
          autoStart: true,
          gatherTimeoutMs: 4_000,
          onSignal: (signal) => { sentOffer = signal; },
        }),
      );
      await vi.waitFor(() => expect(connection.localDescription).toBeDefined());
      await vi.waitFor(() =>
        expect(connection.onicegatheringstatechange).toEqual(expect.any(Function)),
      );
      const candidate = (type: string) => connection.onicecandidate?.({
        candidate: { candidate: `candidate:1 1 udp 1 192.0.2.1 5000 typ ${type} raddr 0.0.0.0` },
      } as RTCPeerConnectionIceEvent);
      candidate('host');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sentOffer).toBeUndefined();
      candidate('relay');
      await vi.advanceTimersByTimeAsync(500);
      await vi.waitFor(() => expect(sentOffer).toBeDefined());
      expect(sentOffer?.frame.type).toBe('offer');
      if (sentOffer?.frame.type === 'offer') {
        expect(sentOffer.frame.sdp).toBe(relaySdp);
      }
      peer.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('signs the validated relay snapshot when gathering reaches its deadline', async () => {
    vi.useFakeTimers();
    try {
      let local = await createIdentity();
      let remote = await createIdentity();
      if (local.keyId > remote.keyId) [local, remote] = [remote, local];
      const connection = new FakePeerConnection({
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: 'turn:relay.example' }],
      });
      connection.iceGatheringState = 'gathering';
      let sentOffer: RoutedSignal | undefined;
      const peer = createPeer(
        peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
          identity: local,
          autoStart: true,
          gatherTimeoutMs: 4_000,
          onSignal: (signal) => { sentOffer = signal; },
        }),
      );
      await vi.waitFor(() => expect(connection.localDescription).toBeDefined());
      await vi.waitFor(() =>
        expect(connection.onicegatheringstatechange).toEqual(expect.any(Function)),
      );
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(sentOffer).toBeDefined());
      expect(sentOffer?.frame.type).toBe('offer');
      if (sentOffer?.frame.type === 'offer') {
        expect(sentOffer.frame.sdp).toBe(relaySdp);
      }
      peer.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails closed at the gathering deadline when the snapshot has no relay candidate', async () => {
    vi.useFakeTimers();
    try {
      let local = await createIdentity();
      let remote = await createIdentity();
      if (local.keyId > remote.keyId) [local, remote] = [remote, local];
      const connection = new FakePeerConnection({
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: 'turn:relay.example' }],
      });
      connection.iceGatheringState = 'gathering';
      connection.localSdp = relaySdp.replace(
        'a=candidate:1 1 UDP 1 192.0.2.1 50000 typ relay\r\n',
        '',
      );
      let signCalled = false;
      const peer = createPeer(
        peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
          identity: local,
          autoStart: true,
          gatherTimeoutMs: 4_000,
          signSignal: async () => { signCalled = true; return 'unused'; },
        }),
      );
      await vi.waitFor(() =>
        expect(connection.onicegatheringstatechange).toEqual(expect.any(Function)),
      );
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(() => expect(connection.iceGatheringState).toBe('gathering'));
      expect(signCalled).toBe(false);
      peer.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not become ready when authentication completes after close', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    let authenticationStarted = false;
    let releaseAuthentication!: (authenticated: boolean) => void;
    const authentication = new Promise<boolean>((resolve) => {
      releaseAuthentication = resolve;
    });
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        authenticatePeer: () => {
          authenticationStarted = true;
          return authentication;
        },
      }),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'auth-close',
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };

    await peer.acceptSignal(await routedOffer(remote, offer));
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(authenticationStarted).toBe(true));
    peer.close();
    releaseAuthentication(true);
    await authentication;
    await Promise.resolve();

    expect(peer.ready).toBe(false);
    expect(peer.authenticated).toBe(false);
  });

  it('rejects an incoming offer from the non-originating side', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    let sentOffer: RoutedSignal | undefined;
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        autoStart: true,
        allowIncomingOffer: false,
        onSignal: (signal) => {
          sentOffer = signal;
        },
      }),
    );
    await vi.waitFor(() => expect(sentOffer).toBeDefined());
    if (!sentOffer?.frame || sentOffer.frame.type !== 'offer') {
      throw new Error('offer was not emitted');
    }
    const unsolicited: OfferFrame = {
      ...sentOffer.frame,
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
    };
    await expect(
      peer.acceptSignal(await routedOffer(remote, unsolicited)),
    ).rejects.toThrow();
    expect(connection.remoteDescriptions).toHaveLength(0);
  });

  it('rejects a replayed offer after installing its attempt', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId < remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
      }),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'attempt-1',
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    const routed = await routedOffer(remote, offer);

    await peer.acceptSignal(routed);
    await expect(peer.acceptSignal(routed)).rejects.toThrow();
    expect(connection.remoteDescriptions).toHaveLength(1);
  });

  it('reject_cross_room_and_stale_descriptions_before_install', async () => {
    const local = await createIdentity();
    const remote = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const peer = createPeer(
      peerOptions(
        local.keyId,
        remote.keyId,
        remote.publicKey,
        connection,
        { attemptId: 'fresh-attempt' },
      ),
    );

    const crossRoom: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'other-room',
      attemptId: 'fresh-attempt',
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await expect(peer.acceptSignal(await routedOffer(remote, crossRoom))).rejects
      .toThrow();

    const stale: OfferFrame = {
      ...crossRoom,
      roomId: 'room-1',
      attemptId: 'old-attempt',
    };
    await expect(peer.acceptSignal(await routedOffer(remote, stale))).rejects
      .toThrow();

    const current: OfferFrame = {
      ...stale,
      attemptId: 'fresh-attempt',
    };
    const alteredSdp = {
      ...current,
      sdp: relaySdp.replace('typ relay', 'typ host'),
    };
    await expect(
      peer.acceptSignal(await routedOffer(remote, current, alteredSdp)),
    ).rejects.toThrow();

    expect(connection.remoteDescriptions).toHaveLength(0);

    const mismatchedKey = await createIdentity();
    const mismatchedConnection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const mismatchedPeer = createPeer(
      peerOptions(
        local.keyId,
        mismatchedKey.keyId,
        remote.publicKey,
        mismatchedConnection,
        { attemptId: 'fresh-attempt' },
      ),
    );
    const mismatchedFrame: OfferFrame = {
      ...current,
      fromKeyId: mismatchedKey.keyId,
    };
    await expect(
      mismatchedPeer.acceptSignal(await routedOffer(remote, mismatchedFrame)),
    ).rejects.toThrow();
    expect(mismatchedConnection.remoteDescriptions).toHaveLength(0);
  });

  it('refuse_application_frames_until_relay_selection_verified', async () => {
    let local = await createIdentity();
    let remote = await createIdentity();
    if (local.keyId > remote.keyId) {
      [local, remote] = [remote, local];
    }
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    let authenticated = false;
    const authenticatePeer = async (
      _context: PeerAuthenticationContext,
    ): Promise<boolean> => authenticated;
    const received: DataFrame[] = [];
    const remoteCredential = await signFrame(local, {
      v: 1,
      type: 'member',
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: remote.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    });
    const peer = createPeer(
      peerOptions(
        local.keyId,
        remote.keyId,
        remote.publicKey,
        connection,
        {
          authenticatePeer,
          identity: local,
          localRole: 'creator',
          remoteRole: 'guest',
          creatorKeyId: local.keyId,
          creatorPublicKey: local.publicKey,
          rosterMember: {
            memberId: 'member-1',
            keyId: remote.keyId,
            role: 'guest',
            credential: remoteCredential,
          },
          reservationId: 'reservation-1',
          onFrame: (receivedFrame) => {
            received.push(receivedFrame);
          },
        },
      ),
    );
    expect(connection.configuration.iceTransportPolicy).toBe('relay');
    const frame: DataFrame = {
      v: 1,
      type: 'member',
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: remote.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    };

    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'attempt-1',
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(remote, offer));
    connection.channel.open();
    expect(peer.send(frame)).toBe(false);

    connection.relaySelected = true;
    connection.connectionState = 'connected';
    connection.iceConnectionState = 'connected';
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.relayVerified).toBe(true));
    expect(peer.send(frame)).toBe(false);

    authenticated = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));
    expect(peer.send(frame)).toBe(true);
    expect(connection.channel.sent).toHaveLength(1);
    connection.channel.receive(JSON.stringify(frame));
    expect(received).toHaveLength(0);
    const rejection: DataFrame = {
      v: 1, type: 'audience-rejected', roomId: 'room-1',
      messageId: 'm1', reason: 'audience-capacity',
    };
    expect(peer.send(rejection)).toBe(true);
    connection.channel.receive(JSON.stringify(rejection));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(received).toHaveLength(0);
  });

  it('verifies Welcome against the pinned creator and makes room-end terminal', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const received: DataFrame[] = [];
    const peer = createPeer(
      peerOptions(
        guest.keyId,
        creator.keyId,
        creator.publicKey,
        connection,
        {
          identity: guest,
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: creator.keyId,
          creatorPublicKey: creator.publicKey,
          reservationId: 'reservation-1',
          localMemberId: 'guest-member',
          onFrame: (frame: DataFrame) => {
            received.push(frame);
          },
        } as never,
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'welcome-attempt',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(creator, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    const member = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      memberId: 'guest-member',
      alias: 'guest',
      reservationId: 'reservation-1',
    };
    const otherCreator = await createIdentity();
    const forgedWelcome: DataFrame = {
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(otherCreator, member),
      openingMessage: 'forged',
    };
    connection.channel.receive(JSON.stringify(forgedWelcome));
    await Promise.resolve();
    expect(received).toHaveLength(0);

    const wrongMemberWelcome: DataFrame = {
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(creator, { ...member, memberId: 'other-member' }),
      openingMessage: 'wrong member',
    };
    connection.channel.receive(JSON.stringify(wrongMemberWelcome));
    const welcome: DataFrame = {
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(creator, member),
      openingMessage: 'Welcome',
    };
    connection.channel.receive(JSON.stringify(welcome));
    await vi.waitFor(() => expect(received).toEqual([welcome]));

    const unsignedEnd: DataFrame = {
      v: 1,
      type: 'room-end',
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
    };
    connection.channel.receive(JSON.stringify(unsignedEnd));
    await Promise.resolve();
    expect(peer.ready).toBe(true);

    const end: DataFrame = {
      ...unsignedEnd,
      credential: await signFrame(creator, unsignedEnd),
    };
    connection.channel.receive(JSON.stringify(end));
    await vi.waitFor(() => expect(peer.ready).toBe(false));
    expect(received).toEqual([welcome, end]);
    expect(peer.send(welcome)).toBe(false);
  });

  it('delivers a pinned Welcome received while relay readiness is pending', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const received: DataFrame[] = [];
    let releaseStats!: (report: RTCStatsReport) => void;
    let statsStarted!: () => void;
    const statsRequested = new Promise<void>((resolve) => {
      statsStarted = resolve;
    });
    const getRelayStats = connection.getStats.bind(connection);
    let holdStats = true;
    connection.getStats = () => {
      if (!holdStats) return getRelayStats();
      statsStarted();
      return new Promise<RTCStatsReport>((resolve) => {
        releaseStats = resolve;
      });
    };
    const peer = createPeer(peerOptions(
      guest.keyId,
      creator.keyId,
      creator.publicKey,
      connection,
      {
        identity: guest,
        localRole: 'guest',
        remoteRole: 'creator',
        creatorKeyId: creator.keyId,
        creatorPublicKey: creator.publicKey,
        reservationId: 'reservation-1',
        localMemberId: 'guest-member',
        onFrame: (frame) => { received.push(frame); },
      },
    ));
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'readiness-race',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(creator, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.relaySelected = true;
    connection.channel.open();
    await statsRequested;
    expect(peer.ready).toBe(false);

    const welcome: DataFrame = {
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(creator, {
        v: 1,
        type: 'member',
        roomId: 'room-1',
        inviteId: 'invite-1',
        guestKeyId: guest.keyId,
        memberId: 'guest-member',
        alias: 'guest',
        reservationId: 'reservation-1',
      }),
      openingMessage: 'Welcome',
    };
    connection.channel.receive(JSON.stringify(welcome));
    holdStats = false;
    releaseStats(await getRelayStats());
    await vi.waitFor(() => expect(peer.ready).toBe(true));
    await vi.waitFor(() => expect(received).toEqual([welcome]));
  });

  it('accepts a pinned Welcome for a provisional guest without substituting the creator member ID', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const received: DataFrame[] = [];
    const peer = createPeer(
      peerOptions(
        guest.keyId,
        creator.keyId,
        creator.publicKey,
        connection,
        {
          identity: guest,
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: creator.keyId,
          creatorPublicKey: creator.publicKey,
          reservationId: 'reservation-1',
          onFrame: (frame: DataFrame) => {
            received.push(frame);
          },
        } as never,
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'welcome-attempt',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(creator, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    for (const frame of applicationFrames) expect(peer.send(frame)).toBe(false);
    expect(peer.send({ v: 1, type: 'audience-request', roomId: 'room-1', messageId: 'm' })).toBe(false);
    connection.channel.receive(JSON.stringify(applicationFrames[0]));

    const member = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      memberId: 'guest-member',
      alias: 'guest',
      reservationId: 'reservation-1',
    };
    const otherCreator = await createIdentity();
    const forgedWelcome: DataFrame = {
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(otherCreator, member),
      openingMessage: 'forged',
    };
    connection.channel.receive(JSON.stringify(forgedWelcome));
    await Promise.resolve();
    expect(received).toHaveLength(0);

    const welcome: DataFrame = {
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(creator, member),
      openingMessage: 'Welcome',
    };
    connection.channel.receive(JSON.stringify(welcome));
    await vi.waitFor(() => expect(received).toEqual([welcome]));
    expect(peer.send({ v: 1, type: 'audience-request', roomId: 'room-1', messageId: 'm' })).toBe(true);
    expect(peer.send({ v: 1, type: 'audience-assignment', roomId: 'room-1', messageId: 'm', recipients: ['member-1'], order: 1 })).toBe(false);
    for (const frame of applicationFrames) {
      expect(peer.send(frame)).toBe(true);
      connection.channel.receive(JSON.stringify(frame));
    }
    await vi.waitFor(() => expect(received).toEqual([welcome, ...applicationFrames]));

    const unsignedEnd: DataFrame = {
      v: 1,
      type: 'room-end',
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
    };
    connection.channel.receive(JSON.stringify(unsignedEnd));
    await Promise.resolve();
    expect(peer.ready).toBe(true);

    const end: DataFrame = {
      ...unsignedEnd,
      credential: await signFrame(creator, unsignedEnd),
    };
    connection.channel.receive(JSON.stringify(end));
    await vi.waitFor(() => expect(peer.ready).toBe(false));
    expect(received).toEqual([welcome, ...applicationFrames, end]);
    expect(peer.send(welcome)).toBe(false);
  });

  it('does not dispatch a creator credential for the wrong reservation', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const received: DataFrame[] = [];
    const peer = createPeer(
      peerOptions(
        guest.keyId,
        creator.keyId,
        creator.publicKey,
        connection,
        {
          identity: guest,
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: creator.keyId,
          creatorPublicKey: creator.publicKey,
          reservationId: 'reservation-1',
          onFrame: (frame: DataFrame) => {
            received.push(frame);
          },
        } as never,
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'welcome-reservation',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(creator, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    const wrongReservation = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-2',
    };
    connection.channel.receive(JSON.stringify({
      v: 1,
      type: 'welcome',
      roomId: 'room-1',
      credential: await signFrame(creator, wrongReservation),
      openingMessage: 'wrong reservation',
    }));
    await Promise.resolve();

    expect(received).toHaveLength(0);
  });

  it('rejects a creator public-key thumbprint mismatch before SDP installation', async () => {
    const guest = await createIdentity();
    const creator = await createIdentity();
    const wrongCreator = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const peer = createPeer(
      peerOptions(
        guest.keyId,
        creator.keyId,
        creator.publicKey,
        connection,
        {
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: creator.keyId,
          creatorPublicKey: wrongCreator.publicKey,
        } as never,
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'wrong-creator-thumbprint',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };

    await expect(
      peer.acceptSignal(await routedOffer(creator, offer)),
    ).rejects.toThrow();
    expect(connection.remoteDescriptions).toHaveLength(0);
  });

  it('validates a remote guest reservation independently of the local guest reservation', async () => {
    const creator = await createIdentity();
    const local = await createIdentity();
    const remote = await createIdentity();
    const credential = await signFrame(creator, {
      v: 1, type: 'member', roomId: 'room-1', inviteId: 'invite-1',
      guestKeyId: remote.keyId, memberId: 'member-1', alias: 'remote',
      reservationId: 'remote-reservation',
    });
    const offer: OfferFrame = {
      v: 1, type: 'offer', roomId: 'room-1', attemptId: 'guest-offer',
      fromKeyId: remote.keyId, toKeyId: local.keyId,
      fromConnectionId: 'remote-socket', toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    const received: DataFrame[] = [];
    const make = (remoteReservationId: string) => {
      const connection = new FakePeerConnection({
        iceTransportPolicy: 'relay', iceServers: [{ urls: 'turn:relay.example' }],
      });
      const peer = createPeer(peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local, localRole: 'guest', remoteRole: 'guest',
        creatorKeyId: creator.keyId, creatorPublicKey: creator.publicKey,
        reservationId: 'local-reservation',
        localMemberId: 'local-member',
        remoteReservationId,
        rosterMember: { memberId: 'member-1', keyId: remote.keyId, role: 'guest', credential },
        onFrame: (frame) => { received.push(frame); },
      }));
      return { peer, connection };
    };
    const valid = make('remote-reservation');
    await valid.peer.acceptSignal(await routedOffer(remote, offer));
    expect(valid.connection.remoteDescriptions).toHaveLength(1);
    if (!valid.connection.channel.onopen) {
      valid.connection.ondatachannel?.({ channel: valid.connection.channel } as unknown as RTCDataChannelEvent);
    }
    valid.connection.channel.open();
    valid.connection.relaySelected = true;
    valid.connection.emitConnectionState();
    await vi.waitFor(() => expect(valid.peer.ready).toBe(true));
    for (const frame of applicationFrames) {
      expect(valid.peer.send(frame)).toBe(true);
      valid.connection.channel.receive(JSON.stringify(frame));
    }
    await vi.waitFor(() => expect(received).toEqual(applicationFrames));
    expect(valid.peer.send({ v: 1, type: 'audience-request', roomId: 'room-1', messageId: 'm' })).toBe(false);
    const invalid = make('wrong-reservation');
    await expect(invalid.peer.acceptSignal(await routedOffer(remote, offer))).rejects.toThrow();
    expect(invalid.connection.remoteDescriptions).toHaveLength(0);
    valid.peer.close();
    invalid.peer.close();
  });

  it('rejects a roster entry without the matching creator-signed credential', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const wrongGuest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const credential = await signFrame(creator, {
      v: 1,
      type: 'member',
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: wrongGuest.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    });
    const peer = createPeer(
      peerOptions(
        creator.keyId,
        guest.keyId,
        guest.publicKey,
        connection,
        {
          identity: creator,
          localRole: 'creator',
          remoteRole: 'guest',
          creatorKeyId: creator.keyId,
          creatorPublicKey: creator.publicKey,
          reservationId: 'reservation-1',
          rosterMember: {
            memberId: 'member-1',
            keyId: guest.keyId,
            role: 'guest',
            credential,
          },
        },
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'wrong-roster-credential',
      fromKeyId: guest.keyId,
      toKeyId: creator.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };

    await expect(
      peer.acceptSignal(await routedOffer(guest, offer)),
    ).rejects.toThrow();
    expect(connection.remoteDescriptions).toHaveLength(0);
  });

  it('refuses room-end and Welcome from a non-creator peer', async () => {
    const local = await createIdentity();
    const remote = await createIdentity();
    const creator = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const received: DataFrame[] = [];
    const remoteCredential = await signFrame(creator, {
      v: 1,
      type: 'member',
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: remote.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    });
    const peer = createPeer(
      peerOptions(local.keyId, remote.keyId, remote.publicKey, connection, {
        identity: local,
        localRole: 'guest',
        remoteRole: 'guest',
        creatorKeyId: creator.keyId,
        creatorPublicKey: creator.publicKey,
        rosterMember: {
          memberId: 'member-1',
          keyId: remote.keyId,
          role: 'guest',
          credential: remoteCredential,
        },
        reservationId: 'reservation-1',
        onFrame: (frame) => {
          received.push(frame);
        },
      }),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'guest-attempt',
      fromKeyId: remote.keyId,
      toKeyId: local.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(remote, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    const end: DataFrame = {
      v: 1,
      type: 'room-end',
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
    };
    connection.channel.receive(JSON.stringify(end));
    await Promise.resolve();

    expect(received).toHaveLength(0);
    expect(peer.ready).toBe(true);
    expect(peer.send(end)).toBe(false);
  });

  it('closes on an authorized room-end without requiring a data listener', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const peer = createPeer(
      peerOptions(
        guest.keyId,
        creator.keyId,
        creator.publicKey,
        connection,
        {
          identity: guest,
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: creator.keyId,
          creatorPublicKey: creator.publicKey,
        },
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'terminal-without-listener',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(creator, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    connection.channel.receive(JSON.stringify({
      v: 1,
      type: 'room-end',
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
      credential: await signFrame(creator, {
        v: 1,
        type: 'room-end',
        roomId: 'room-1',
        creatorKeyId: creator.keyId,
      }),
    }));
    await vi.waitFor(() => expect(peer.ready).toBe(false));
    expect(connection.channel.readyState).toBe('closed');
  });

  it('authenticates roster, departure, liveness, and signed room closure frames', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const connection = new FakePeerConnection({
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'turn:relay.example' }],
    });
    const received: DataFrame[] = [];
    const peer = createPeer(
      peerOptions(
        guest.keyId,
        creator.keyId,
        creator.publicKey,
        connection,
        {
          identity: guest,
          localRole: 'guest',
          remoteRole: 'creator',
          creatorKeyId: creator.keyId,
          creatorPublicKey: creator.publicKey,
          reservationId: 'reservation-1',
          onFrame: (frame) => {
            received.push(frame);
          },
        },
      ),
    );
    const offer: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: 'room-1',
      attemptId: 'task-4-control',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'remote-socket',
      toConnectionId: 'local-socket',
      sdp: relaySdp,
    };
    await peer.acceptSignal(await routedOffer(creator, offer));
    if (!connection.channel.onopen) {
      connection.ondatachannel?.({
        channel: connection.channel,
      } as unknown as RTCDataChannelEvent);
    }
    connection.channel.open();
    connection.relaySelected = true;
    connection.emitConnectionState();
    await vi.waitFor(() => expect(peer.ready).toBe(true));

    const member = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    };
    const roster = {
      v: 1 as const,
      type: 'roster' as const,
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
      revision: 1,
      members: [{
        memberId: member.memberId,
        keyId: guest.keyId,
        role: 'guest' as const,
        alias: member.alias,
        connectionId: 'local-socket',
        credential: await signFrame(creator, member),
        publicKey: guest.publicKey,
      }],
    };
    const rosterFrame = {
      v: 1 as const,
      type: 'roster' as const,
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
      revision: 1,
      credential: await signFrame(creator, roster),
    };
    connection.channel.receive(JSON.stringify(rosterFrame));
    await vi.waitFor(() => expect(received).toEqual([rosterFrame]));

    const challenge = {
      v: 1 as const,
      type: 'liveness-challenge' as const,
      roomId: 'room-1',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      nonce: 'creator-nonce',
    };
    connection.channel.receive(JSON.stringify({
      ...challenge,
      credential: await signFrame(creator, challenge),
    }));
    await vi.waitFor(() =>
      expect(received.at(-1)).toMatchObject({ type: 'liveness-challenge' }),
    );

    const departure = {
      v: 1 as const,
      type: 'guest-leave' as const,
      roomId: 'room-1',
      guestKeyId: guest.keyId,
      memberId: member.memberId,
    };
    expect(peer.send({
      ...departure,
      credential: await signFrame(guest, departure),
    })).toBe(true);

    const end = {
      v: 1 as const,
      type: 'room-end' as const,
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
      credential: await signFrame(creator, {
        v: 1,
        type: 'room-end',
        roomId: 'room-1',
        creatorKeyId: creator.keyId,
      }),
    };
    connection.channel.receive(JSON.stringify(end));
    await vi.waitFor(() => expect(peer.ready).toBe(false));
    expect(received.at(-1)).toEqual(end);
  });
});
