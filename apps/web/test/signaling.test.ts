import { describe, expect, it, vi } from 'vitest';

import { createWebSocketSignaling, type WebSocketLike } from '../src/rtc/signaling';
import { createIdentity, createInvite, decodeInvite, signFrame } from '@msginq/protocol';
import { createRoomSession } from '../src/room/session';
import type { PeerOptions, PeerSession } from '../src/rtc/peer';

class FakeWebSocket implements WebSocketLike {
  public static readonly instances: FakeWebSocket[] = [];

  public readonly sent: string[] = [];

  public readyState = 0;

  public onopen: (() => void) | null = null;

  public onmessage: ((event: { readonly data: unknown }) => void) | null = null;

  public onclose: (() => void) | null = null;

  public onerror: (() => void) | null = null;

  public constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  public send(value: string): void {
    this.sent.push(value);
  }

  public close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  public open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public receive(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

describe('browser signaling adapter', () => {
  it('closes the socket when it fails before opening', async () => {
    const adapter = createWebSocketSignaling({
      url: 'ws://signal.example.test/signal',
      WebSocket: FakeWebSocket,
    });
    const connecting = adapter.connect();
    const socket = FakeWebSocket.instances.at(-1)!;
    socket.onerror?.();
    await expect(connecting).rejects.toThrow('signaling socket failed to open');
    expect(socket.readyState).toBe(3);
  });

  it('keeps WebSocket transport as a bounded command and message boundary', async () => {
    const adapter = createWebSocketSignaling({
      url: 'ws://signal.example.test/signal',
      WebSocket: FakeWebSocket,
    });
    const connectionPromise = adapter.connect();
    const socket = FakeWebSocket.instances.at(-1);
    expect(socket?.url).toBe('ws://signal.example.test/signal');
    socket?.open();
    const connection = await connectionPromise;
    const received: unknown[] = [];
    connection.subscribe((message) => {
      received.push(message);
    });

    await connection.send({
      type: 'join',
      roomId: 'room-1',
      inviteId: 'invite-1',
      publicKey: {},
    });
    expect(socket?.sent).toEqual([
      JSON.stringify({
        type: 'join',
        roomId: 'room-1',
        inviteId: 'invite-1',
        publicKey: {},
      }),
    ]);

    socket?.receive({
      type: 'guest-admitted',
      roomId: 'room-1',
      member: { memberId: 'member-1' },
    });
    expect(received).toEqual([
      {
        type: 'guest-admitted',
        roomId: 'room-1',
        member: { memberId: 'member-1' },
      },
    ]);

    connection.close();
    expect(socket?.readyState).toBe(3);
  });

  it('carries a guest join through the adapter to the authenticated welcome wire', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const { invite, fragment } = await createInvite('room-1', creator.publicKey);
    let peerOptions: PeerOptions | undefined;
    const createPeer = (options: PeerOptions): PeerSession => {
      peerOptions = options;
      let closed = false;
      queueMicrotask(() => options.onReadyChange?.(true));
      return {
        memberId: options.memberId,
        attemptId: 'adapter-test-attempt',
        get ready() {
          return !closed;
        },
        relayVerified: true,
        authenticated: true,
        acceptSignal: async () => undefined,
        send: () => !closed,
        close() {
          if (closed) return;
          closed = true;
          options.onReadyChange?.(false);
        },
      };
    };
    const adapter = createWebSocketSignaling({
      url: 'ws://signal.example.test/signal',
      WebSocket: FakeWebSocket,
    });
    const room = createRoomSession({
      signaling: adapter,
      identity: guest,
      createPeer,
    });
    const previousSockets = FakeWebSocket.instances.length;
    const entering = room.enter(await decodeInvite(fragment));
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(previousSockets));
    const socket = FakeWebSocket.instances.at(-1);
    socket?.open();
    await vi.waitFor(() => expect(socket?.sent).toHaveLength(1));
    expect(JSON.parse(socket?.sent[0] ?? '')).toEqual({ type: 'lookup', inviteId: invite.inviteId });
    socket?.receive({ type: 'invite-found', roomId: invite.roomId, creatorKey: creator.publicKey });
    await entering;
    expect(JSON.parse(socket?.sent[1] ?? '')).toMatchObject({
      type: 'join',
      roomId: invite.roomId,
      inviteId: expect.stringMatching(new RegExp(`^${invite.inviteId}\\..{22}$`)),
    });

    socket?.receive({
      type: 'socket-challenge',
      roomId: invite.roomId,
      connectionId: 'guest-socket',
      challengeId: 'guest-challenge',
      keyId: guest.keyId,
      role: 'guest',
      reservationId: 'reservation-1',
    });
    await vi.waitFor(() => expect(socket?.sent.some((value) => value.includes('"authenticate"'))).toBe(true));
    socket?.receive({
      type: 'turn',
      roomId: invite.roomId,
      servers: [
        {
          urls: ['turns:relay.example.test'],
          username: 'user',
          credential: 'credential',
        },
      ],
    });
    socket?.receive({
      type: 'guest-connected',
      roomId: invite.roomId,
      guestKeyId: guest.keyId,
      reservationId: 'reservation-1',
      creatorConnectionId: 'creator-socket',
    });
    const member = {
      v: 1 as const,
      type: 'member' as const,
      roomId: invite.roomId,
      inviteId: invite.inviteId,
      guestKeyId: guest.keyId,
      memberId: 'member-1',
      alias: 'Guest',
      reservationId: 'reservation-1',
    };
    const credential = await signFrame(creator, member);
    socket?.receive({
      type: 'guest-admitted',
      roomId: invite.roomId,
      guestKeyId: guest.keyId,
      member,
      credential,
    });
    await vi.waitFor(() => expect(peerOptions).toBeDefined());
    expect(peerOptions?.iceServers).toEqual([
      {
        urls: ['turns:relay.example.test'],
        username: 'user',
        credential: 'credential',
      },
    ]);

    const welcome = {
      v: 1 as const,
      type: 'welcome' as const,
      roomId: invite.roomId,
      credential,
      openingMessage: 'Opening',
    };
    await peerOptions?.onFrame?.(welcome);
    expect(room.view()).toMatchObject({
      state: 'connected',
      transcript: [
        {
          authorId: creator.keyId,
          text: 'Opening',
        },
      ],
    });
  });
});
