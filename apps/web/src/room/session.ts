import {
  createIdentity,
  decodeInvite,
  exportIdentity,
  importIdentity,
  isReactionEmoji,
  keyId,
  maxMessageOrder,
  maxSyncKnown,
  openingSeparator,
  resolveInvite,
  signFrame,
  validateChatText,
  validateNickname,
  validateOpeningMessage,
  maxRoomSize,
  verifyFrame,
  type ChatFrame,
  type ChatMessageFrame,
  type DataFrame,
  type Identity,
  type Invite,
  type InviteLink,
  type MemberFrame,
  type ReactionFrame,
  type ReactionMessageFrame,
  type RosterDataFrame,
  type RosterFrame,
  type RosterMemberFrame,
  type SignalFrame,
} from '@msginq/protocol';

import { createAdmission, type Admission, type ReservationResult, type Welcome } from './admission';
import { createAudienceAssignments, type AudienceAssignment } from './audience';
import { defaultNames, hostName, nicknameKey, nicknameProblem, type NicknameProblem } from './nickname';
import { createReceipts, type MessageReceipts } from './receipts';
import { createReactions, type MessageReaction, type ReactionProblem } from './reactions';
import { createMesh, type Mesh, type MeshRosterMember } from '../rtc/mesh';
import { createPeer, type PeerOptions, type PeerSession } from '../rtc/peer';
import { type SignalingAdapter, type SignalingConnection, type SignalingMessage } from '../rtc/signaling';

const defaultLivenessIntervalMs = 5_000;
const defaultLivenessTimeoutMs = 15_000;
// The signaling server holds seats and the room itself for the same time.
const defaultReconnectWindowMs = 30 * 60_000;
// The server sends a heartbeat every 5 seconds.
const silentServerMs = 25_000;
// How long to wait for the creator to place a message before doing it locally.
const assignmentTimeoutMs = 3_000;
const resendTicks = 3;
// Stands in for a connection ID until the server names the current one.
const unknownConnection = 'away';
const defaultBaseUrl = 'https://msg.inq.pm/';
const maxReceivedMessages = 4096;
// Reactions to messages this tab does not have yet.
const maxPendingReactions = 256;
// Covers relay setup on both sides. A shorter limit could abandon a slow
// connection that is about to succeed.
const defaultPairTimeoutMs = 12_000;
const maxConnectionEvents = 50;
const maxEarlyOffers = 8;

export type RoomState =
  | 'idle'
  | 'creating'
  | 'joining'
  | 'waiting'
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'full'
  | 'no-conversation'
  | 'ended'
  | 'error';

export type RoomRole = 'creator' | 'guest' | null;
export type Presence = 'online' | 'offline' | 'pending';

export interface RoomPerson {
  readonly memberId: string;
  readonly keyId: string;
  readonly alias: string;
  readonly role: 'creator' | 'guest';
  readonly presence: Presence;
  /** Not connected to the server either, such as a phone showing another app. */
  readonly away: boolean;
  /** Gone for good, as opposed to briefly offline. */
  readonly left: boolean;
  readonly typing: boolean;
}

export interface RoomTranscriptEntry {
  readonly id: string;
  readonly authorId: string;
  readonly text: string;
  readonly kind: 'opening' | 'chat';
  /** Place in the conversation, the same for everyone. The opening comes first. */
  readonly order: number;
  /** Arrived after messages that come later in the conversation. */
  readonly late?: boolean;
  readonly receipts?: MessageReceipts | null;
  /** Emoji people reacted with, by member ID. Names come from `people`, so renames show at once. */
  readonly reactions?: readonly MessageReaction[];
  /**
   * The messages in the opening. What the creator wrote before anyone joined
   * arrives as one opening, so each of those messages takes its own reactions.
   */
  readonly parts?: readonly OpeningPart[];
}

export interface OpeningPart {
  /** The opening's ID, a colon and the message's number from 0. Messages are only ever added, so numbers stay put. */
  readonly id: string;
  readonly text: string;
  readonly reactions?: readonly MessageReaction[];
}

export interface RoomComposerView {
  readonly available: boolean;
}

export interface RoomView {
  readonly state: RoomState;
  readonly role: RoomRole;
  /** This tab's own member ID, once it has one. */
  readonly selfId?: string;
  readonly people: readonly RoomPerson[];
  readonly transcript: readonly RoomTranscriptEntry[];
  readonly composer: RoomComposerView;
  readonly composerAvailable: boolean;
  /** Whether the signaling server, which introduces people, is reachable. */
  readonly serverOnline: boolean;
  readonly typingMembers: readonly { readonly memberId: string; readonly alias: string }[];
  readonly error?: string;
}

/**
 * What a tab keeps to return to its room after a reload: keys and membership,
 * never messages.
 */
export interface SavedRoom {
  readonly v: 1;
  readonly role: 'creator' | 'guest';
  readonly roomId: string;
  readonly key: JsonWebKey;
  readonly creatorKey: JsonWebKey;
  /** The creator's invite link. */
  readonly link?: string;
  /** A guest's claim ID and membership. */
  readonly claim?: string;
  readonly credential?: string;
  readonly openingSealed: boolean;
  readonly revision: number;
  readonly order: number;
  readonly members: readonly { readonly credential: string; readonly publicKey: JsonWebKey; readonly left: boolean }[];
  /** Names people chose for themselves, this tab's own included, by member ID. */
  readonly nicknames?: Readonly<Record<string, string>>;
}

export interface SessionDependencies {
  /** Called when the saved state changes, and with null when the room is over. */
  readonly onSave?: (saved: SavedRoom | null) => void;
  readonly signaling: SignalingAdapter;
  readonly identity?: Identity;
  readonly createIdentity?: () => Promise<Identity>;
  readonly openingMessage?: string;
  readonly baseUrl?: string;
  /** For tests. */
  readonly fetch?: typeof fetch;
  readonly iceServers?: readonly RTCIceServer[];
  readonly now?: () => number;
  readonly createPeer?: (options: PeerOptions) => PeerSession;
  readonly livenessIntervalMs?: number;
  readonly livenessTimeoutMs?: number;
  readonly reconnectWindowMs?: number;
  readonly provisionalPeerTimeoutMs?: number;
  readonly pairTimeoutMs?: number;
}

/** Connection facts for troubleshooting. Contains no keys, addresses, or messages. */
export interface RoomDiagnostics {
  readonly state: RoomState;
  readonly server: 'connected' | 'disconnected';
  readonly waitingMessages: number;
  readonly people: readonly {
    readonly alias: string;
    readonly presence: Presence;
    readonly transport: string;
    readonly relayed: boolean;
    readonly attempts: number;
    readonly lastHeardSeconds?: number;
  }[];
  readonly events: readonly { readonly at: number; readonly text: string }[];
}

export interface RoomSession {
  enter(invite: InviteLink | null): Promise<void>;
  /** Returns to a room after a reload. A guest also needs the invite it used. */
  restore(saved: SavedRoom, invite: InviteLink | null): Promise<void>;
  subscribe(listener: (state: RoomView) => void): () => void;
  /** The room's shared link. */
  invite(): { url: string };
  /** Stops the current link from admitting people and returns a new one. */
  replaceInvite(): Promise<{ url: string }>;
  leave(): Promise<void>;
  /** Tells the server, synchronously, that the page is being closed or reloaded. */
  closing(): void;
  /** Checks connections at once, for a page that was in the background. */
  wake(): void;
  view(): RoomView;
  diagnostics(): RoomDiagnostics;
  send(text: string): Promise<void>;
  /**
   * Uploads an image to the room's server and returns its address. Anyone with
   * the address can open the image until the room ends; it is not encrypted.
   */
  uploadImage(image: Blob): Promise<string>;
  markViewed(messageId: string, authorId: string): void;
  setTyping(typing: boolean): void;
  /**
   * Renames this tab's member for everyone; past messages follow. Returns why
   * the name cannot be used, if it cannot.
   */
  setNickname(nickname: string): NicknameProblem | undefined;
  /**
   * Adds or takes back this tab's reaction to a message, for everyone who can
   * see the message. Returns which limit stops it, if one does.
   */
  react(messageId: string, emoji: string, on: boolean): Promise<ReactionProblem | undefined>;
}

interface Participant {
  readonly memberId: string;
  readonly keyId: string;
  readonly role: 'creator' | 'guest';
  alias: string;
  credential?: string;
  publicKey: JsonWebKey;
  connectionId?: string;
  reservationId?: string;
  presence: Presence;
}

interface PendingGuest {
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly connectionId: string;
  readonly publicKey: JsonWebKey;
  reservation?: ReservationResult;
}

interface LivenessState {
  readonly peer: PeerSession;
  readonly remoteKeyId: string;
  readonly pending: Set<string>;
  readonly pendingTimers: Map<string, ReturnType<typeof setTimeout>>;
  lastReceivedAt: number;
}

function invalid(message: string): never {
  throw new TypeError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
    invalid(`invalid ${field}`);
  }
  return value;
}

function numberValue(value: unknown, field: string): number {
  if (!Number.isFinite(value) || typeof value !== 'number' || value < 0) {
    invalid(`invalid ${field}`);
  }
  return value;
}

function boundedDuration(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result <= 0 || result > 24 * 60 * 60 * 1000) {
    throw new RangeError('invalid session duration');
  }
  return result;
}

function parseIceServers(value: unknown): RTCIceServer[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    invalid('invalid TURN servers');
  }
  return value.map((entry) => {
    if (!isRecord(entry)) invalid('invalid TURN server');
    const rawUrls = entry.urls;
    const urls =
      typeof rawUrls === 'string' ? [rawUrls] : Array.isArray(rawUrls) ? rawUrls : invalid('invalid TURN server URLs');
    if (
      urls.length === 0 ||
      urls.length > 8 ||
      urls.some(
        (url) => typeof url !== 'string' || url.length === 0 || url.length > 2048 || !/^turns?:[^\s]+$/u.test(url),
      )
    ) {
      invalid('invalid TURN server URLs');
    }
    const username = entry.username;
    const credential = entry.credential;
    if (
      (username !== undefined && (typeof username !== 'string' || username.length > 512)) ||
      (credential !== undefined && (typeof credential !== 'string' || credential.length > 512))
    ) {
      invalid('invalid TURN server credentials');
    }
    return {
      urls: [...urls],
      ...(username === undefined ? {} : { username }),
      ...(credential === undefined ? {} : { credential }),
    };
  });
}

/** Why an image could not be uploaded, such as image-room-full. */
export class ImageUploadError extends Error {
  public constructor(public readonly reason: string) {
    super(`image upload failed: ${reason}`);
  }
}

function randomIdentifier(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) throw new Error('Web Crypto is unavailable');
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

/** `used` holds name keys, so a generated name never echoes a chosen one. */
function pickGuestName(used: ReadonlySet<string>): string {
  const offset = globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % defaultNames.length;
  for (let round = 1; ; round += 1) {
    for (let index = 0; index < defaultNames.length; index += 1) {
      const name = defaultNames[(offset + index) % defaultNames.length];
      const alias = round === 1 ? name : `${name} ${round}`;
      if (!used.has(nicknameKey(alias))) return alias;
    }
  }
}

function peerKey(localKeyId: string, remoteKeyId: string): string {
  return `${localKeyId}\u0000${remoteKeyId}`;
}

function isMessageType(message: SignalingMessage, type: string): boolean {
  return message.type === type;
}

function objectMessage(message: SignalingMessage, field: string): Record<string, unknown> {
  const value = message[field];
  if (!isRecord(value)) invalid(`invalid signaling ${field}`);
  return value;
}

export function createRoomSession({ openingMessage, ...dependencies }: SessionDependencies): RoomSession {
  return createRoomSessionInternal(dependencies, openingMessage ?? '');
}

function createRoomSessionInternal(
  dependencies: Omit<SessionDependencies, 'openingMessage'>,
  openingMessage: string,
): RoomSession {
  if (!dependencies.signaling || typeof dependencies.signaling.connect !== 'function') {
    invalid('signaling adapter is required');
  }
  const now = dependencies.now ?? (() => Date.now());
  const livenessIntervalMs = boundedDuration(dependencies.livenessIntervalMs, defaultLivenessIntervalMs);
  const livenessTimeoutMs = boundedDuration(dependencies.livenessTimeoutMs, defaultLivenessTimeoutMs);
  const provisionalPeerTimeoutMs = boundedDuration(dependencies.provisionalPeerTimeoutMs, defaultLivenessTimeoutMs);
  const pairTimeoutMs = boundedDuration(dependencies.pairTimeoutMs, defaultPairTimeoutMs);
  const reconnectWindowMs = boundedDuration(dependencies.reconnectWindowMs, defaultReconnectWindowMs);
  const peerFactory = dependencies.createPeer ?? createPeer;
  let initialIceServers: RTCIceServer[] = [];
  try {
    if (dependencies.iceServers?.length) initialIceServers = parseIceServers(dependencies.iceServers);
  } catch {
    // Invalid injected configuration must not bypass a server grant.
  }

  let identity: Identity | undefined = dependencies.identity;
  let role: RoomRole = null;
  let roomId: string | undefined;
  let creatorKeyId: string | undefined;
  let invite: Invite | undefined;
  let admission: Admission | undefined;
  let signaling: SignalingConnection | undefined;
  let unsubscribeSignaling: (() => void) | undefined;
  let unsubscribeSignalingClose: (() => void) | undefined;
  let signalingGeneration = 0;
  let roomEpoch = 0;
  let signalingRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let signalingReconnectInFlight = false;
  let lastTickAt: number | undefined;
  let relayCredentialGrant: RTCIceServer[] | undefined;
  let clearDeferredSignaling: (() => void) | undefined;
  let mesh: Mesh | undefined;
  let iceServers = initialIceServers;
  let negotiationsAllowed = iceServers.length > 0;
  let rebindingPeers = false;
  let localConnectionId: string | undefined;
  let needsPeerRebind = false;
  let creatorConnectionId: string | undefined;
  let localReservationId: string | undefined;
  let localMember: MemberFrame | undefined;
  let pendingWelcome: Extract<DataFrame, { type: 'welcome' }> | undefined;
  let pendingRoster: RosterDataFrame | undefined;
  let savedKey: JsonWebKey | undefined;
  let lastSaved = '';
  let restoredLink: Invite | undefined;
  // Until the first reply after a reload, old messages are not "late".
  let restoring = false;
  let highestOrder = 0;
  // Who the server can reach. Undefined until it says so on this connection.
  let reachable: Map<string, string | null> | undefined;
  let heartbeatAt: number | undefined;
  let introduced = false;
  let dropSignaling: (() => void) | undefined;
  let openingSignature: Promise<void> | undefined;
  let deliveryTimer: ReturnType<typeof setInterval> | undefined;
  let deliveryTick = 0;
  let roomTerminal = false;
  let enterResolve: (() => void) | undefined;
  let enterReject: ((reason: unknown) => void) | undefined;
  let livenessTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let rosterRevision = 0;
  let receivedRosterRevision = -1;
  let openingTranscriptAdded = false;
  // Set once a guest may have received the opening message.
  let openingSealed = false;
  let inviteUrl: string | undefined;
  // What the server needs to lead guests from the current link to this room.
  let currentInviteId: string | undefined;
  let view: RoomView = {
    state: 'idle',
    role: null,
    people: [],
    transcript: [],
    composer: { available: false },
    composerAvailable: false,
    serverOnline: true,
    typingMembers: [],
  };
  const listeners = new Set<(state: RoomView) => void>();
  const typingExpiry = new Map<string, ReturnType<typeof setTimeout>>();
  let typingThrottle: ReturnType<typeof setTimeout> | undefined;
  let typingActive = false;
  // Chosen names by member ID. The signed alias stays as the fallback.
  const nicknames = new Map<string, string>();
  const displayName = (participant: Participant): string => nicknames.get(participant.memberId) ?? participant.alias;
  // Everyone else's names, chosen and default, including people who left.
  const namesBesides = (memberId: string): string[] =>
    [...participants.values()].flatMap((participant) =>
      participant.memberId === memberId ? [] : [participant.alias, displayName(participant)],
    );
  const participants = new Map<string, Participant>();
  const audienceAssignments = createAudienceAssignments();
  let receipts = createReceipts();
  let reactions = createReactions();
  let pendingReactions: ReactionMessageFrame[] = [];
  // One reaction at a time, so that quick clicks are signed in order.
  let reactionQueue: Promise<unknown> = Promise.resolve();
  interface SignedChat {
    readonly frame: ChatFrame;
    readonly token: string;
    readonly author?: ChatMessageFrame['author'];
  }
  // Every message this tab has, signed, so that it can be passed on.
  const history = new Map<string, SignedChat>();
  const verifiedMembers = new Map<string, MemberFrame>();
  const syncedPeers = new WeakSet<PeerSession>();
  const outgoing = new Map<string, Map<string, { peer: PeerSession; tick: number }>>();
  const pendingSends = new Map<
    string,
    {
      resolve: (assignment: AudienceAssignment) => void;
      reject: (error: Error) => void;
    }
  >();
  const receivedMessages = new Set<string>();
  const receivedReceiptStatus = new Map<string, 'delivered' | 'viewed'>();
  const disconnectedAt = new Map<string, number>();
  const pairAttempts = new Map<string, { startedAt: number; count: number; established: boolean }>();
  // Offers can arrive before the roster that introduces their sender.
  const earlyOffers = new Map<string, SignalingMessage>();
  const connectionEvents: { at: number; text: string }[] = [];
  const logConnection = (text: string): void => {
    connectionEvents.push({ at: Date.now(), text });
    if (connectionEvents.length > maxConnectionEvents) connectionEvents.shift();
  };
  const pendingGuests = new Map<string, PendingGuest>();
  const reservations = new Map<string, ReservationResult>();
  const peers = new Map<string, PeerSession>();
  const provisionalPeers = new Map<
    string,
    {
      peer: PeerSession;
      participant: Participant;
      message: SignalingMessage;
      reservation: ReservationResult;
      generation: number;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();
  const pendingGuestAuthentications = new Map<
    string,
    {
      peer: PeerSession;
      message: SignalingMessage;
      generation: number;
    }
  >();
  const liveness = new Map<string, LivenessState>();
  const welcomeByGuest = new Map<string, Welcome>();
  const welcomeSent = new Set<string>();
  const guestAuthenticationGeneration = new Map<string, number>();
  const ownsPeer = (peer: PeerSession): boolean => [...liveness.values()].some((state) => state.peer === peer);
  const setPendingGuestAuthentication = (
    keyIdValue: string,
    pending: { peer: PeerSession; message: SignalingMessage; generation: number },
  ): void => {
    pendingGuestAuthentications.delete(keyIdValue);
    if (pendingGuestAuthentications.size >= maxRoomSize - 1) {
      const oldest = pendingGuestAuthentications.keys().next().value;
      if (oldest !== undefined) {
        const evicted = pendingGuestAuthentications.get(oldest);
        pendingGuestAuthentications.delete(oldest);
        if (evicted) {
          if (guestAuthenticationGeneration.get(oldest) === evicted.generation) {
            guestAuthenticationGeneration.set(oldest, evicted.generation + 1);
          }
          const currentPeerKey = peerKey(identity?.keyId ?? '', oldest);
          if (peers.get(currentPeerKey) === evicted.peer) {
            peers.delete(currentPeerKey);
            const participant = participants.get(oldest);
            if (participant && mesh) {
              try {
                mesh.updateRoster(rosterForMesh().filter((member) => member.memberId !== participant.memberId));
                mesh.updateRoster(rosterForMesh());
              } catch {
                /* eviction cleanup is best effort */
              }
            }
          }
          if (liveness.get(oldest)?.peer === evicted.peer) disposeLiveness(oldest, evicted.peer);
          const provisional = provisionalPeers.get(oldest);
          if (provisional?.peer === evicted.peer) {
            provisionalPeers.delete(oldest);
            clearTimeout(provisional.timeout);
          }
          try {
            evicted.peer.close();
          } catch {
            /* eviction cleanup is best effort */
          }
        }
      }
    }
    pendingGuestAuthentications.set(keyIdValue, pending);
  };

  const ownMemberId = (): string | undefined => (role === 'creator' ? identity?.keyId : localMember?.memberId);
  const creatorPublicKey = (): JsonWebKey | undefined =>
    role === 'creator' ? identity?.publicKey : invite?.creatorKey;
  const peerOf = (participant: Participant | undefined): PeerSession | undefined => {
    const peer = participant && identity ? peers.get(peerKey(identity.keyId, participant.keyId)) : undefined;
    return peer?.ready && peer.authenticated && peer.relayVerified && ownsPeer(peer) ? peer : undefined;
  };

  const currentTime = (): number => numberValue(now(), 'session clock');
  const disposeLiveness = (keyIdValue: string, expectedPeer?: PeerSession): void => {
    const state = liveness.get(keyIdValue);
    if (!state || (expectedPeer && state.peer !== expectedPeer)) return;
    liveness.delete(keyIdValue);
    for (const timer of state.pendingTimers.values()) clearTimeout(timer);
    state.pendingTimers.clear();
    state.pending.clear();
  };

  const inRoom = (state: RoomState): boolean =>
    ['waiting', 'connected', 'reconnecting'].includes(state) && ownMemberId() !== undefined;

  // Absent people count: their messages are delivered when they return.
  const composerAvailable = (state: RoomState): boolean =>
    inRoom(state) &&
    ((role === 'creator' && state === 'waiting' && !openingSealed) || audienceFor(identity?.keyId).length > 0);

  // The creator's roster decides who has left. A broken connection between two
  // guests does not.
  const hasLeft = (participant: Participant): boolean =>
    participant.role === 'guest' && participant.keyId !== identity?.keyId && participant.connectionId === undefined;

  const audienceFor = (senderKeyId: string | undefined): string[] =>
    [...participants.values()]
      .filter(
        (member) =>
          member.keyId !== senderKeyId &&
          !hasLeft(member) &&
          (member.role === 'creator' || member.credential !== undefined),
      )
      .map((member) => member.memberId);

  const save = (): void => {
    if (
      !dependencies.onSave ||
      !savedKey ||
      !roomId ||
      !role ||
      roomTerminal ||
      (role === 'creator' ? !inviteUrl : !localMember)
    )
      return;
    const saved: SavedRoom = {
      v: 1,
      role,
      roomId,
      key: savedKey,
      creatorKey: creatorPublicKey()!,
      ...(role === 'creator'
        ? { link: inviteUrl }
        : {
            claim: invite?.inviteId,
            credential: participants.get(identity?.keyId ?? '')?.credential,
          }),
      openingSealed,
      revision: rosterRevision,
      order: highestOrder,
      members: [...participants.values()].flatMap((member) =>
        member.role === 'guest' && member.keyId !== identity?.keyId && member.credential
          ? [{ credential: member.credential, publicKey: member.publicKey, left: hasLeft(member) }]
          : [],
      ),
      ...(nicknames.size ? { nicknames: Object.fromEntries(nicknames) } : {}),
    };
    const encoded = JSON.stringify(saved);
    if (encoded === lastSaved) return;
    lastSaved = encoded;
    dependencies.onSave(saved);
  };

  const publish = (nextState: RoomState = view.state, error?: string): void => {
    const people = [...participants.values()].map((participant) => ({
      memberId: participant.memberId,
      keyId: participant.keyId,
      alias: displayName(participant),
      role: participant.role,
      presence: participant.presence,
      away: participant.presence !== 'online' && reachable?.get(participant.keyId) === null,
      left: hasLeft(participant),
      typing: typingExpiry.has(participant.keyId),
    }));
    const available = composerAvailable(nextState);
    const selfId = role === 'creator' ? identity?.keyId : localMember?.memberId;
    view = {
      state: nextState,
      role,
      ...(selfId ? { selfId } : {}),
      people,
      transcript: view.transcript.map(({ reactions: _, ...entry }) => {
        const reactedTo = (id: string) => {
          const reacted = reactions.forMessage(id);
          return reacted.length ? { reactions: reacted } : {};
        };
        return {
          ...entry,
          ...(receipts.snapshot(entry.id) ? { receipts: receipts.snapshot(entry.id) } : {}),
          ...(entry.parts
            ? { parts: entry.parts.map(({ reactions: __, ...part }) => ({ ...part, ...reactedTo(part.id) })) }
            : reactedTo(entry.id)),
        };
      }),
      composer: { available },
      composerAvailable: available,
      serverOnline: signaling !== undefined,
      typingMembers: [...participants.values()]
        .filter((person) => typingExpiry.has(person.keyId))
        .map((person) => ({ memberId: person.memberId, alias: displayName(person) })),
      ...(error ? { error } : {}),
    };
    save();
    for (const listener of [...listeners]) listener(view);
  };

  const setState = (nextState: RoomState, error?: string): void => {
    publish(nextState, error);
  };

  /** The opening as shown: one text, and each message in it as a part that takes its own reactions. */
  const openingFields = (openingId: string, raw: string): Pick<RoomTranscriptEntry, 'text' | 'parts'> => {
    const messages = raw.split(openingSeparator);
    return { text: messages.join('\n'), parts: messages.map((text, index) => ({ id: `${openingId}:${index}`, text })) };
  };

  const addOpeningTranscript = (memberId: string, openingMessage: string): void => {
    if (openingTranscriptAdded || openingMessage.length === 0) return;
    openingTranscriptAdded = true;
    const openingId = `opening:${memberId}`;
    receivedMessages.add(`${memberId}\u0000${openingId}`);
    if (role === 'creator') receipts.recordOpening(openingId);
    view = {
      ...view,
      transcript: [
        {
          id: openingId,
          authorId: memberId,
          ...openingFields(openingId, openingMessage),
          kind: 'opening',
          order: 0,
          ...(receipts.snapshot(openingId) ? { receipts: receipts.snapshot(openingId) } : {}),
        },
        ...view.transcript,
      ],
    };
  };

  /** Messages written before anyone has joined become the opening message. */
  const extendOpening = (memberId: string, messageText: string): void => {
    const combined = openingMessage ? `${openingMessage}${openingSeparator}${messageText}` : messageText;
    try {
      validateOpeningMessage(combined);
    } catch {
      throw new Error('invalid-text');
    }
    openingMessage = combined;
    addOpeningTranscript(memberId, combined);
    view = {
      ...view,
      transcript: view.transcript.map((entry) =>
        entry.kind === 'opening' ? { ...entry, ...openingFields(entry.id, combined) } : entry,
      ),
    };
    publish();
  };

  const setPresence = (keyIdValue: string, presence: Presence): void => {
    const participant = participants.get(keyIdValue);
    if (!participant || participant.presence === presence) return;
    participant.presence = presence;
    logConnection(`${participant.alias}: ${presence}`);
    if (presence === 'offline') {
      const timer = typingExpiry.get(keyIdValue);
      if (timer) clearTimeout(timer);
      typingExpiry.delete(keyIdValue);
    }
    if (presence === 'offline' && !disconnectedAt.has(keyIdValue)) {
      disconnectedAt.set(keyIdValue, currentTime());
    } else if (presence === 'online') {
      clearDisconnectMarker(keyIdValue);
    }
    const nextState =
      role === 'guest' && keyIdValue === creatorKeyId && presence === 'offline' && view.state === 'connected'
        ? 'reconnecting'
        : view.state;
    publish(nextState);
  };

  const closeReconnectTimer = (): void => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const startCreatorReconnect = (): void => {
    setState('reconnecting');
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      if (view.state === 'reconnecting') terminal(signaling === undefined);
    }, reconnectWindowMs);
  };

  const clearRoomState = (lost: boolean): void => {
    openingMessage = '';
    for (const timer of typingExpiry.values()) clearTimeout(timer);
    typingExpiry.clear();
    if (typingThrottle) clearTimeout(typingThrottle);
    typingThrottle = undefined;
    typingActive = false;
    nicknames.clear();
    if (deliveryTimer) clearInterval(deliveryTimer);
    deliveryTimer = undefined;
    outgoing.clear();
    receipts = createReceipts();
    reactions = createReactions();
    pendingReactions = [];
    for (const pending of [...pendingSends.values()]) pending.reject(new Error('room-ended'));
    pendingSends.clear();
    history.clear();
    verifiedMembers.clear();
    openingSignature = undefined;
    highestOrder = 0;
    restoring = introduced = false;
    restoredLink = undefined;
    reachable = undefined;
    heartbeatAt = undefined;
    savedKey = undefined;
    if (lastSaved) dependencies.onSave?.(null);
    lastSaved = '';
    receivedMessages.clear();
    receivedReceiptStatus.clear();
    const closingMesh = mesh;
    mesh = undefined;
    if (livenessTimer) {
      clearInterval(livenessTimer);
      livenessTimer = undefined;
      lastTickAt = undefined;
    }
    closeReconnectTimer();
    for (const pending of provisionalPeers.values()) {
      clearTimeout(pending.timeout);
      try {
        pending.peer.close();
      } catch {
        // Continue terminal cleanup independently of peer teardown.
      }
    }
    for (const keyIdValue of liveness.keys()) disposeLiveness(keyIdValue);
    provisionalPeers.clear();
    pendingGuestAuthentications.clear();
    peers.clear();
    participants.clear();
    audienceAssignments.clear();
    disconnectedAt.clear();
    pairAttempts.clear();
    earlyOffers.clear();
    connectionEvents.length = 0;
    pendingGuests.clear();
    reservations.clear();
    welcomeByGuest.clear();
    welcomeSent.clear();
    guestAuthenticationGeneration.clear();
    admission = undefined;
    invite = undefined;
    roomId = undefined;
    creatorKeyId = undefined;
    localConnectionId = undefined;
    needsPeerRebind = false;
    creatorConnectionId = undefined;
    localReservationId = undefined;
    localMember = undefined;
    pendingWelcome = undefined;
    pendingRoster = undefined;
    rosterRevision = 0;
    receivedRosterRevision = -1;
    identity = undefined;
    openingTranscriptAdded = false;
    openingSealed = false;
    inviteUrl = undefined;
    currentInviteId = undefined;
    role = null;
    view = {
      state: 'ended',
      role: null,
      people: [],
      transcript: [],
      composer: { available: false },
      composerAvailable: false,
      serverOnline: true,
      typingMembers: [],
      ...(lost ? { error: 'connection-lost' } : {}),
    };
    try {
      for (const listener of [...listeners]) {
        try {
          listener(view);
        } catch {
          // A notification failure must not interrupt terminal cleanup.
        }
      }
    } finally {
      try {
        closingMesh?.close();
      } catch {
        // All room state is already detached and cleared.
      }
    }
  };

  /** Closes this tab's copy of the room. `lost` means the room may go on without it. */
  const terminal = (lost = false): void => {
    if (roomTerminal) return;
    roomTerminal = true;
    clearDeferredSignaling?.();
    clearDeferredSignaling = undefined;
    negotiationsAllowed = false;
    roomEpoch += 1;
    signalingGeneration += 1;
    signalingReconnectInFlight = false;
    resolveEnter();
    if (signalingRetryTimer) {
      clearTimeout(signalingRetryTimer);
      signalingRetryTimer = undefined;
    }
    const unsubscribe = unsubscribeSignaling;
    unsubscribeSignaling = undefined;
    const unsubscribeClose = unsubscribeSignalingClose;
    unsubscribeSignalingClose = undefined;
    const closingSignaling = signaling;
    signaling = undefined;
    try {
      unsubscribe?.();
    } catch {
      // Continue attempting independent teardown operations.
    }
    try {
      unsubscribeClose?.();
    } catch {
      // Continue attempting independent teardown operations.
    }
    try {
      closingSignaling?.close();
    } catch {
      // Room state must be cleared even when the transport refuses to close.
    }
    clearRoomState(lost);
  };

  const rejectEnter = (reason: unknown): void => {
    const reject = enterReject;
    enterResolve = undefined;
    enterReject = undefined;
    reject?.(reason);
  };

  const resolveEnter = (): void => {
    const resolve = enterResolve;
    enterResolve = undefined;
    enterReject = undefined;
    resolve?.();
  };

  const rosterEntries = (): RosterMemberFrame[] =>
    [...participants.values()]
      .filter(
        (
          participant,
        ): participant is Participant & {
          credential: string;
          connectionId: string;
        } =>
          participant.role === 'guest' &&
          participant.credential !== undefined &&
          participant.connectionId !== undefined,
      )
      .map((participant) => ({
        memberId: participant.memberId,
        keyId: participant.keyId,
        role: 'guest',
        alias: participant.alias,
        connectionId: participant.connectionId,
        credential: participant.credential,
        publicKey: participant.publicKey,
      }));

  const rosterForMesh = (): MeshRosterMember[] =>
    [...participants.values()]
      .filter(
        (participant) =>
          participant.keyId !== identity?.keyId &&
          participant.connectionId !== undefined &&
          (participant.role === 'creator' || participant.credential !== undefined),
      )
      .map((participant) => ({
        memberId: participant.memberId,
        keyId: participant.keyId,
        role: participant.role,
        ...(participant.credential ? { credential: participant.credential } : {}),
        publicKey: participant.publicKey,
      }));

  const updateMeshRoster = (): void => {
    mesh?.updateRoster(rosterForMesh());
  };

  const sendSignal = async (signal: { readonly token: string; readonly connectionId: string }): Promise<void> => {
    await signaling?.send({
      type: 'signal',
      token: signal.token,
      connectionId: signal.connectionId,
    });
  };

  const sendRoster = async (peer: PeerSession): Promise<void> => {
    if (!identity || !roomId || role !== 'creator' || !peer.ready) return;
    const epoch = roomEpoch;
    const creatorIdentity = identity;
    const rosterRoomId = roomId;
    const revision = rosterRevision;
    const frame: RosterFrame = {
      v: 1,
      type: 'roster',
      roomId: rosterRoomId,
      creatorKeyId: creatorIdentity.keyId,
      revision,
      members: rosterEntries(),
    };
    const credential = await signFrame(creatorIdentity, frame);
    if (
      epoch !== roomEpoch ||
      roomTerminal ||
      roomId !== rosterRoomId ||
      rosterRevision !== revision ||
      !ownsPeer(peer) ||
      !peer.ready
    )
      return;
    peer.send({
      v: 1,
      type: 'roster',
      roomId: rosterRoomId,
      creatorKeyId: creatorIdentity.keyId,
      revision,
      credential,
    });
  };

  const sendWelcome = async (participant: Participant, peer: PeerSession): Promise<void> => {
    if (
      role !== 'creator' ||
      participant.role !== 'guest' ||
      !identity ||
      !peer.ready ||
      welcomeSent.has(participant.keyId)
    ) {
      return;
    }
    const welcome = welcomeByGuest.get(participant.keyId);
    if (!welcome) return;
    if (
      peer.send({
        v: 1,
        type: 'welcome',
        roomId: roomId as string,
        credential: welcome.credential,
        openingMessage: welcome.openingMessage,
      })
    ) {
      welcomeSent.add(participant.keyId);
      participant.presence = 'online';
      const openingText = openingMessage || welcome.openingMessage;
      if (openingText.length > 0) {
        const openingId = `opening:${participants.get(identity.keyId)?.memberId ?? identity.keyId}`;
        receipts.recordOpening(openingId);
        receipts.addOpeningRecipient(openingId, participant.memberId);
        receipts.recordHandoff(openingId, participant.memberId);
      }
      if (view.state === 'waiting' || view.state === 'joining') {
        addOpeningTranscript(
          participants.get(identity.keyId)?.memberId ?? identity.keyId,
          openingMessage || welcome.openingMessage,
        );
      }
      setState('connected');
    }
  };

  const handleReadyChange = (participant: Participant, peer: PeerSession, ready: boolean): void => {
    if (roomTerminal || liveness.get(participant.keyId)?.peer !== peer) return;
    if (ready) {
      clearDisconnectMarker(participant.keyId);
      const state = liveness.get(participant.keyId);
      if (state) state.lastReceivedAt = currentTime();
      setPresence(participant.keyId, 'online');
      sendReceiptsTo(participant);
      sendNickname(participant);
      requestSync(participant);
      if (
        role === 'guest' &&
        localMember !== undefined &&
        participant.role === 'creator' &&
        view.state === 'reconnecting'
      ) {
        closeReconnectTimer();
        participant.presence = 'online';
        setState('connected');
      }
      if (role === 'creator') {
        void sendWelcome(participant, peer);
        void sendRoster(peer);
      }
      for (const messageId of outgoing.keys()) deliver(messageId);
      return;
    }
    if (rebindingPeers) return;
    if (!disconnectedAt.has(participant.keyId)) disconnectedAt.set(participant.keyId, currentTime());
    setPresence(participant.keyId, 'offline');
    if (role === 'guest' && participant.role === 'creator' && view.state !== 'ended') {
      startCreatorReconnect();
    }
  };

  const handlePeerFrame = async (participant: Participant, peer: PeerSession, frame: DataFrame): Promise<void> => {
    if (roomTerminal || !roomId || frame.roomId !== roomId || liveness.get(participant.keyId)?.peer !== peer) return;
    const epoch = roomEpoch;
    const current = (): boolean =>
      epoch === roomEpoch && !roomTerminal && liveness.get(participant.keyId)?.peer === peer;
    if (frame.type === 'room-end') {
      terminal();
      return;
    }
    if (frame.type === 'welcome') {
      if (!identity || role !== 'guest' || !invite) return;
      let member: Awaited<ReturnType<typeof verifyFrame>>;
      try {
        member = await verifyFrame(frame.credential, invite.creatorKey);
      } catch {
        return;
      }
      if (!current()) return;
      if (
        member.type !== 'member' ||
        member.roomId !== roomId ||
        member.guestKeyId !== identity.keyId ||
        (localMember !== undefined && member.memberId !== localMember.memberId)
      ) {
        return;
      }
      if (!localMember) {
        pendingWelcome = frame;
        return;
      }
      addOpeningTranscript(creatorKeyId ?? participant.memberId, frame.openingMessage);
      void acceptPendingReactions(current);
      if (frame.openingMessage.length > 0) {
        sendReceivedReceipt(
          `opening:${creatorKeyId ?? participant.memberId}`,
          creatorKeyId ?? participant.memberId,
          'delivered',
        );
      }
      participant.presence = 'online';
      setState('connected');
      const state = liveness.get(participant.keyId);
      if (state) state.lastReceivedAt = currentTime();
      return;
    }
    if (role === 'guest' && !localMember) {
      // The creator's messages can overtake the server's word of admission.
      if (frame.type === 'roster' && participant.role === 'creator') pendingRoster = frame;
      return;
    }
    if (frame.type === 'typing') {
      if (
        !roomId ||
        frame.roomId !== roomId ||
        participants.get(participant.keyId) !== participant ||
        !peer.authenticated ||
        !peer.relayVerified ||
        !ownsPeer(peer)
      )
        return;
      const oldTimer = typingExpiry.get(participant.keyId);
      if (oldTimer) clearTimeout(oldTimer);
      if (frame.typing) {
        const key = participant.keyId;
        const epoch = roomEpoch;
        typingExpiry.set(
          key,
          setTimeout(() => {
            if (epoch !== roomEpoch || participants.get(key) !== participant) return;
            typingExpiry.delete(key);
            publish(view.state);
          }, 3_000),
        );
      } else {
        typingExpiry.delete(participant.keyId);
      }
      publish(view.state);
      return;
    }
    if (frame.type === 'nickname') {
      if (
        !roomId ||
        frame.roomId !== roomId ||
        participants.get(participant.keyId) !== participant ||
        !peer.authenticated ||
        !peer.relayVerified ||
        !ownsPeer(peer)
      )
        return;
      if (
        nicknames.get(participant.memberId) === frame.nickname ||
        nicknameProblem(frame.nickname, namesBesides(participant.memberId))
      )
        return;
      nicknames.set(participant.memberId, frame.nickname);
      publish(view.state);
      return;
    }
    if (frame.type === 'audience-request') {
      if (
        role !== 'creator' ||
        participant.role !== 'guest' ||
        !participant.credential ||
        participants.get(participant.keyId) !== participant ||
        !peer.ready ||
        !peer.authenticated ||
        !peer.relayVerified
      )
        return;
      try {
        const assigned = audienceAssignments.assign(
          participant.keyId,
          frame.messageId,
          audienceFor(participant.keyId),
          highestOrder,
        );
        highestOrder = Math.max(highestOrder, assigned.order);
        peer.send({ v: 1, type: 'audience-assignment', roomId, messageId: frame.messageId, ...assigned });
      } catch {
        peer.send({ v: 1, type: 'audience-rejected', roomId, messageId: frame.messageId, reason: 'audience-capacity' });
      }
      return;
    }
    if (frame.type === 'audience-assignment' || frame.type === 'audience-rejected') {
      if (role !== 'guest' || participant.role !== 'creator') return;
      const pending = pendingSends.get(frame.messageId);
      if (!pending) return;
      if (frame.type === 'audience-rejected') pending.reject(new Error(frame.reason));
      else pending.resolve(frame);
      return;
    }
    if (frame.type === 'chat-message') {
      await acceptChat(frame, current);
      return;
    }
    if (frame.type === 'reaction-message') {
      await acceptReaction(frame, current);
      return;
    }
    if (frame.type === 'sync-request') {
      // A newcomer drops a name sent before its admission is confirmed, and
      // asks for a sync only after that, so the name goes again with the reply.
      sendNickname(participant);
      await answerSync(participant, peer, frame.known);
      return;
    }
    if (frame.type === 'sync-done') {
      syncedPeers.add(peer);
      restoring = false;
      return;
    }
    if (frame.type === 'receipt') {
      const known = view.transcript.find(
        (entry) => entry.id === frame.messageId && entry.authorId === frame.authorMemberId,
      );
      if (
        frame.authorMemberId !== ownMemberId() ||
        !known ||
        known.authorId !== ownMemberId() ||
        participants.get(participant.keyId) !== participant ||
        !peer.authenticated ||
        !peer.relayVerified ||
        !ownsPeer(peer)
      )
        return;
      if (known.kind === 'opening') receipts.addOpeningRecipient(frame.messageId, participant.memberId);
      receipts.recordReceipt(frame.messageId, participant.memberId, frame.status);
      finishDeliveryIfResolved(frame.messageId);
      publish(view.state);
      return;
    }
    if (frame.type === 'roster') {
      await applyRoster(frame, participant, peer, epoch);
      return;
    }
    if (frame.type === 'guest-leave') {
      if (role !== 'creator') return;
      const departing = participants.get(frame.guestKeyId);
      if (!departing || departing.memberId !== frame.memberId) return;
      await removeGuest(departing);
      return;
    }
    if (frame.type === 'liveness-challenge') {
      const state = liveness.get(participant.keyId);
      if (state) state.lastReceivedAt = currentTime();
      setPresence(participant.keyId, 'online');
      if (!identity) return;
      const response = {
        v: 1 as const,
        type: 'liveness-response' as const,
        roomId,
        fromKeyId: identity.keyId,
        toKeyId: participant.keyId,
        nonce: frame.nonce,
      };
      const credential = await signFrame(identity, response);
      if (!current()) return;
      peer.send({
        ...response,
        credential,
      });
      return;
    }
    if (frame.type === 'liveness-response') {
      const state = liveness.get(participant.keyId);
      if (state?.pending.has(frame.nonce)) {
        state.pending.delete(frame.nonce);
        clearTimeout(state.pendingTimers.get(frame.nonce));
        state.pendingTimers.delete(frame.nonce);
        state.lastReceivedAt = currentTime();
        setPresence(participant.keyId, 'online');
        if (role === 'guest' && participant.role === 'creator' && view.state === 'reconnecting') {
          closeReconnectTimer();
          setState('connected');
        }
      }
    }
  };

  const appendChat = ({ messageId, authorMemberId, text: messageText, order }: ChatFrame): boolean => {
    const key = `${authorMemberId}\u0000${messageId}`;
    if (receivedMessages.has(key)) {
      return true;
    }
    if (receivedMessages.size >= maxReceivedMessages) return false;
    receivedMessages.add(key);
    highestOrder = Math.max(highestOrder, order);
    const entry = { id: messageId, authorId: authorMemberId, text: messageText, kind: 'chat' as const, order };
    // People who write while the creator is away can pick the same number.
    const compare = (a: RoomTranscriptEntry, b: RoomTranscriptEntry): number =>
      a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const late = !restoring && view.transcript.some((other) => compare(other, entry) > 0);
    view = { ...view, transcript: [...view.transcript, { ...entry, ...(late ? { late } : {}) }].sort(compare) };
    publish(view.state);
    return true;
  };

  /** Checks who signed a passed-on message or reaction: the creator, or a member the creator admitted. */
  const verifyAuthored = async (
    message: ChatMessageFrame | ReactionMessageFrame,
    isCurrent: () => boolean,
  ): Promise<
    { authorId: string; member?: MemberFrame; frame: Awaited<ReturnType<typeof verifyFrame>> } | undefined
  > => {
    const creatorKey = creatorPublicKey();
    if (!creatorKey || !creatorKeyId || !roomId) return undefined;
    let authorId = creatorKeyId;
    let member: MemberFrame | undefined;
    try {
      if (message.author) {
        member = verifiedMembers.get(message.author.credential);
        if (!member) {
          const verified = await verifyFrame(message.author.credential, creatorKey);
          if (verified.type !== 'member' || verified.roomId !== roomId) return undefined;
          member = verified;
          if (!isCurrent()) return undefined;
          verifiedMembers.set(message.author.credential, verified);
        }
        if ((await keyId(message.author.publicKey)) !== member.guestKeyId) return undefined;
        authorId = member.memberId;
      }
      const frame = await verifyFrame(message.token, message.author?.publicKey ?? creatorKey);
      return { authorId, ...(member ? { member } : {}), frame };
    } catch {
      return undefined;
    }
  };

  /** Someone who came and went while this tab was away. */
  const rememberMember = (member: MemberFrame | undefined, author: ChatMessageFrame['author']): void => {
    if (!member || !author || participants.has(member.guestKeyId)) return;
    participants.set(member.guestKeyId, {
      memberId: member.memberId,
      keyId: member.guestKeyId,
      role: 'guest',
      alias: member.alias,
      credential: author.credential,
      publicKey: author.publicKey,
      presence: 'offline',
    });
  };

  /** Checks a message's author and audience. It may come from anyone in the room. */
  const acceptChat = async (message: ChatMessageFrame, isCurrent: () => boolean): Promise<void> => {
    const verified = await verifyAuthored(message, isCurrent);
    if (!verified || !creatorKeyId) return;
    const { authorId, member, frame } = verified;
    const own = ownMemberId();
    if (!isCurrent() || !own || frame.type !== 'chat' || frame.roomId !== roomId || frame.authorMemberId !== authorId)
      return;
    const existing = history.get(frame.messageId);
    if (existing && existing.frame.authorMemberId !== authorId) return;
    const opening = frame.messageId === `opening:${creatorKeyId}`;
    if (
      opening
        ? !!member || frame.order !== 0 || frame.recipients.length > 0
        : frame.order === 0 || (authorId !== own && !frame.recipients.includes(own))
    )
      return;
    rememberMember(member, message.author);
    if (opening) {
      if (role === 'creator') openingMessage = frame.text;
      addOpeningTranscript(authorId, frame.text);
      publish();
    } else {
      if (authorId === own) receipts.recordSend(frame.messageId, frame.recipients);
      if (!appendChat(frame)) return;
    }
    if (!existing)
      history.set(frame.messageId, {
        frame,
        token: message.token,
        ...(message.author ? { author: message.author } : {}),
      });
    if (authorId !== own) sendReceivedReceipt(frame.messageId, authorId, 'delivered');
    await acceptPendingReactions(isCurrent);
  };

  /**
   * Who can see what a reaction is for: a message's author and audience, or
   * everyone for a message in the opening. Undefined if this tab does not have it.
   */
  const audienceOfMessage = (messageId: string): readonly string[] | 'everyone' | undefined => {
    const opening = view.transcript.find((entry) => entry.kind === 'opening');
    if (opening && messageId.startsWith(`${opening.id}:`)) {
      const line = messageId.slice(opening.id.length + 1);
      return /^(?:0|[1-9]\d{0,3})$/u.test(line) && Number(line) < (opening.parts?.length ?? 0) ? 'everyone' : undefined;
    }
    const entry = view.transcript.find((item) => item.id === messageId);
    const message = history.get(messageId)?.frame;
    return entry?.kind === 'chat' && message ? [message.authorMemberId, ...message.recipients] : undefined;
  };

  /** Checks a reaction's signer and that they can see the message. It may come from anyone in the room. */
  const acceptReaction = async (message: ReactionMessageFrame, isCurrent: () => boolean): Promise<void> => {
    const verified = await verifyAuthored(message, isCurrent);
    if (!verified || !isCurrent() || !ownMemberId()) return;
    const { authorId, member, frame } = verified;
    if (frame.type !== 'reaction' || frame.roomId !== roomId || frame.reactorMemberId !== authorId) return;
    const audience = audienceOfMessage(frame.messageId);
    if (!audience) {
      // The message may still be on its way.
      if (
        pendingReactions.length < maxPendingReactions &&
        !pendingReactions.some((pending) => pending.token === message.token)
      )
        pendingReactions.push(message);
      return;
    }
    if (audience !== 'everyone' && !audience.includes(authorId)) return;
    rememberMember(member, message.author);
    if (reactions.apply({ frame, token: message.token, ...(message.author ? { author: message.author } : {}) })) {
      publish(view.state);
    }
  };

  /** Tries waiting reactions again once a message arrives; those still without theirs wait on. */
  const acceptPendingReactions = async (isCurrent: () => boolean): Promise<void> => {
    if (!pendingReactions.length) return;
    const waiting = pendingReactions;
    pendingReactions = [];
    for (const message of waiting) {
      if (!isCurrent()) return;
      await acceptReaction(message, isCurrent);
    }
  };

  const reactionMessage = ({
    token,
    author,
  }: {
    token: string;
    author?: ReactionMessageFrame['author'];
  }): ReactionMessageFrame => ({
    v: 1,
    type: 'reaction-message',
    roomId: roomId!,
    token,
    ...(author ? { author } : {}),
  });

  const react = (messageId: string, emoji: string, on: boolean): Promise<ReactionProblem | undefined> => {
    const run = async (): Promise<ReactionProblem | undefined> => {
      const own = ownMemberId();
      const audience = audienceOfMessage(messageId);
      if (
        roomTerminal ||
        !identity ||
        !roomId ||
        !own ||
        !inRoom(view.state) ||
        !isReactionEmoji(emoji) ||
        !audience ||
        (audience !== 'everyone' && !audience.includes(own))
      )
        return undefined;
      const previous = reactions.latest(messageId, own, emoji);
      if ((previous?.on ?? false) === on) return undefined;
      const frame: ReactionFrame = {
        v: 1,
        type: 'reaction',
        roomId,
        messageId,
        reactorMemberId: own,
        emoji,
        on,
        at: Math.max(Math.floor(currentTime()), (previous?.at ?? -1) + 1),
      };
      const problem = reactions.problem(frame);
      if (problem) return problem;
      const epoch = roomEpoch;
      const token = await signFrame(identity, frame);
      if (epoch !== roomEpoch || roomTerminal) return undefined;
      const self = participants.get(identity.keyId);
      const signed = {
        frame,
        token,
        ...(role === 'guest' && self?.credential
          ? { author: { credential: self.credential, publicKey: self.publicKey } }
          : {}),
      };
      if (!reactions.apply(signed)) return reactions.problem(frame);
      publish(view.state);
      // Straight to those who can see the message; anyone away gets it when they sync.
      for (const participant of participants.values()) {
        if (
          participant.keyId === identity.keyId ||
          (audience !== 'everyone' && !audience.includes(participant.memberId))
        )
          continue;
        peerOf(participant)?.send(reactionMessage(signed));
      }
      return undefined;
    };
    const result = reactionQueue.then(run);
    reactionQueue = result.catch(() => undefined);
    return result;
  };

  /** The opening goes into the history once it is final, so that it can be passed on. */
  const signOpening = (): Promise<void> => {
    if (role !== 'creator' || !openingSealed || !openingMessage || !identity || !roomId) return Promise.resolve();
    const epoch = roomEpoch;
    const frame: ChatFrame = {
      v: 1,
      type: 'chat',
      roomId,
      messageId: `opening:${identity.keyId}`,
      authorMemberId: identity.keyId,
      recipients: [],
      order: 0,
      text: openingMessage,
    };
    if (history.has(frame.messageId)) return Promise.resolve();
    openingSignature ??= signFrame(identity, frame)
      .then((token) => {
        if (epoch === roomEpoch) history.set(frame.messageId, { frame, token });
      })
      .finally(() => {
        openingSignature = undefined;
      });
    return openingSignature;
  };

  const sendNickname = (participant: Participant): void => {
    const own = ownMemberId();
    const nickname = own === undefined ? undefined : nicknames.get(own);
    const peer = peerOf(participant);
    if (!peer || !roomId || nickname === undefined) return;
    peer.send({ v: 1, type: 'nickname', roomId, nickname });
  };

  const setNickname = (input: string): NicknameProblem | undefined => {
    const own = ownMemberId();
    if (roomTerminal || !identity || !roomId || own === undefined || !inRoom(view.state)) return undefined;
    const problem = nicknameProblem(input, namesBesides(own));
    if (problem) return problem;
    const nickname = validateNickname(input);
    if (nicknames.get(own) === nickname) return undefined;
    nicknames.set(own, nickname);
    for (const participant of participants.values()) {
      if (participant.keyId !== identity.keyId) sendNickname(participant);
    }
    publish(view.state);
    return undefined;
  };

  const requestSync = (participant: Participant): void => {
    const peer = peerOf(participant);
    if (!peer || !roomId || !ownMemberId() || syncedPeers.has(peer)) return;
    peer.send({ v: 1, type: 'sync-request', roomId, known: [...history.keys()].slice(-maxSyncKnown) });
  };

  const answerSync = async (participant: Participant, peer: PeerSession, known: readonly string[]): Promise<void> => {
    if (participant.role === 'guest' && !participant.credential) return;
    await signOpening();
    const skip = new Set(known);
    const missing = [...history.values()]
      .filter(
        ({ frame }) =>
          !skip.has(frame.messageId) &&
          (frame.order === 0 ||
            frame.authorMemberId === participant.memberId ||
            frame.recipients.includes(participant.memberId)),
      )
      .sort((a, b) => a.frame.order - b.frame.order);
    for (const [index, { token, author }] of missing.entries()) {
      // Long histories go in batches, so that the channel's buffer cannot overflow.
      if (index % 50 === 49) await new Promise((resolve) => setTimeout(resolve, 50));
      if (
        !roomId ||
        peerOf(participant) !== peer ||
        !peer.send({ v: 1, type: 'chat-message', roomId, token, ...(author ? { author } : {}) })
      )
        return;
    }
    // Every reaction to a message they can see, taken-back ones too, so that late copies cannot undo them.
    const visible = reactions.all().filter(({ frame }) => {
      const audience = audienceOfMessage(frame.messageId);
      return audience === 'everyone' || (audience?.includes(participant.memberId) ?? false);
    });
    for (const [index, reaction] of visible.entries()) {
      if (index % 50 === 49) await new Promise((resolve) => setTimeout(resolve, 50));
      if (!roomId || peerOf(participant) !== peer || !peer.send(reactionMessage(reaction))) return;
    }
    sendReceiptsTo(participant);
    if (roomId) peer.send({ v: 1, type: 'sync-done', roomId });
  };

  const sendReceiptsTo = (participant: Participant): void => {
    const prefix = `${participant.memberId}\u0000`;
    for (const [key, status] of receivedReceiptStatus) {
      if (key.startsWith(prefix)) sendReceivedReceipt(key.slice(prefix.length), participant.memberId, status);
    }
  };

  const sendReceivedReceipt = (messageId: string, authorId: string, status: 'delivered' | 'viewed'): void => {
    const key = `${authorId}\u0000${messageId}`;
    const previous = receivedReceiptStatus.get(key);
    if (previous === 'viewed') status = 'viewed';
    receivedReceiptStatus.set(key, status);
    const recipient = [...participants.values()].find((item) => item.memberId === authorId);
    const peer = recipient && identity ? peers.get(peerKey(identity.keyId, recipient.keyId)) : undefined;
    if (peer?.ready && peer.authenticated && ownsPeer(peer)) {
      peer.send({ v: 1, type: 'receipt', roomId: roomId!, messageId, authorMemberId: authorId, status });
    }
  };

  const markViewed = (messageId: string, authorId: string): void => {
    const entry = view.transcript.find((item) => item.id === messageId && item.authorId === authorId);
    if (
      !entry ||
      (entry.kind !== 'chat' && entry.kind !== 'opening') ||
      entry.authorId !== authorId ||
      authorId === ownMemberId()
    )
      return;
    const key = `${authorId}\u0000${messageId}`;
    if (receivedReceiptStatus.get(key) === 'viewed') return;
    sendReceivedReceipt(messageId, authorId, 'viewed');
  };

  const finishDeliveryIfResolved = (messageId: string): void => {
    const snapshot = receipts.snapshot(messageId);
    if (!snapshot || snapshot.recipients.some(({ status }) => status === 'pending' || status === 'sent')) return;
    outgoing.delete(messageId);
    if (!outgoing.size && deliveryTimer) {
      clearInterval(deliveryTimer);
      deliveryTimer = undefined;
    }
  };

  const setTyping = (typing: boolean): void => {
    if (roomTerminal || !identity || !roomId || !inRoom(view.state)) return;
    if (!typing && !typingActive) return;
    typingActive = typing;
    if (!typing && typingThrottle) {
      clearTimeout(typingThrottle);
      typingThrottle = undefined;
    }
    const broadcast = (): void => {
      if (!identity || !roomId || roomTerminal) return;
      const epoch = roomEpoch;
      const room = roomId;
      const localKeyId = identity.keyId;
      for (const participant of participants.values()) {
        if (participant.keyId === localKeyId || participant.presence !== 'online') continue;
        const target = peers.get(peerKey(localKeyId, participant.keyId));
        if (
          target?.ready &&
          target.authenticated &&
          target.relayVerified &&
          ownsPeer(target) &&
          epoch === roomEpoch &&
          roomId === room
        ) {
          target.send({ v: 1, type: 'typing', roomId: room, typing });
        }
      }
      if (typing && typingActive) {
        typingThrottle = setTimeout(() => {
          typingThrottle = undefined;
          if (typingActive) broadcast();
        }, 1_000);
      }
    };
    if (!typing || !typingThrottle) broadcast();
  };

  const markRecipientLeft = (memberId: string): void => {
    for (const messageId of receipts.recipientLeft(memberId)) {
      finishDeliveryIfResolved(messageId);
    }
  };

  const clearDisconnectMarker = (keyIdValue: string): void => {
    disconnectedAt.delete(keyIdValue);
  };

  const deliver = (messageId: string): void => {
    const attempts = outgoing.get(messageId);
    const message = history.get(messageId);
    if (!attempts || !message || !roomId || roomTerminal) return;
    let changed = false;
    for (const { peerId: memberId, status } of receipts.snapshot(messageId)?.recipients ?? []) {
      if (status !== 'pending' && status !== 'sent') continue;
      const peer = peerOf([...participants.values()].find((item) => item.memberId === memberId));
      const last = attempts.get(memberId);
      if (!peer || (last?.peer === peer && deliveryTick - last.tick < resendTicks)) continue;
      const { token, author } = message;
      if (peer.send({ v: 1, type: 'chat-message', roomId, token, ...(author ? { author } : {}) })) {
        attempts.set(memberId, { peer, tick: deliveryTick });
        if (status === 'pending') {
          receipts.recordHandoff(messageId, memberId);
          changed = true;
        }
      }
    }
    if (changed) publish(view.state);
  };

  const startDelivery = async (
    messageId: string,
    messageText: string,
    { recipients, order }: AudienceAssignment,
  ): Promise<void> => {
    const authorMemberId = ownMemberId();
    const self = identity && participants.get(identity.keyId);
    if (!identity || !roomId || !authorMemberId || recipients.length === 0) throw new Error('no-audience');
    const epoch = roomEpoch;
    const frame: ChatFrame = {
      v: 1,
      type: 'chat',
      roomId,
      messageId,
      authorMemberId,
      recipients,
      order,
      text: messageText,
    };
    const token = await signFrame(identity, frame);
    if (epoch !== roomEpoch || roomTerminal) throw new Error('room-ended');
    receipts.recordSend(messageId, recipients);
    if (!appendChat(frame)) throw new Error('message-capacity');
    history.set(messageId, {
      frame,
      token,
      ...(role === 'guest' && self?.credential
        ? { author: { credential: self.credential, publicKey: self.publicKey } }
        : {}),
    });
    // Keep trying until every recipient has the message or has left the room.
    outgoing.set(messageId, new Map());
    deliveryTimer ??= setInterval(() => {
      deliveryTick += 1;
      for (const id of [...outgoing.keys()]) deliver(id);
    }, 1_000);
    deliver(messageId);
    setTyping(false);
  };

  /** Without the creator, the sender places its own message after all it has seen. */
  const placeLocally = (): AudienceAssignment => ({
    recipients: audienceFor(identity?.keyId),
    order: Math.min(highestOrder + 1, maxMessageOrder),
  });

  const requestAssignment = (messageId: string): Promise<AudienceAssignment> => {
    const requestRoomId = roomId!;
    const request = (): boolean => {
      const creator = peerOf(participants.get(creatorKeyId ?? ''));
      return (
        !!creator &&
        participants.get(creatorKeyId!)?.presence === 'online' &&
        creator.send({ v: 1, type: 'audience-request', roomId: requestRoomId, messageId })
      );
    };
    return new Promise((resolve, reject) => {
      const settle = (finish: () => void): void => {
        clearTimeout(timer);
        clearInterval(retry);
        pendingSends.delete(messageId);
        finish();
      };
      const timer = setTimeout(() => settle(() => resolve(placeLocally())), assignmentTimeoutMs);
      const retry = setInterval(request, 1_000);
      pendingSends.set(messageId, {
        resolve: (assignment) => settle(() => resolve(assignment)),
        reject: (error) => settle(() => reject(error)),
      });
      if (!request()) settle(() => resolve(placeLocally()));
    });
  };

  const uploadImage = async (image: Blob): Promise<string> => {
    const connection = signaling;
    if (!connection || !inRoom(view.state)) throw new ImageUploadError('offline');
    const requestId = randomIdentifier();
    const ticket = await new Promise<string>((resolve, reject) => {
      const finish = (outcome: () => void): void => {
        clearTimeout(timer);
        unsubscribe();
        stopClose();
        outcome();
      };
      const timer = setTimeout(() => finish(() => reject(new ImageUploadError('offline'))), 10_000);
      const stopClose = connection.onClose(() => finish(() => reject(new ImageUploadError('offline'))));
      const unsubscribe = connection.subscribe((message) => {
        if (message.requestId !== requestId) return;
        if (isMessageType(message, 'upload-ticket') && typeof message.ticket === 'string') {
          const value = message.ticket;
          finish(() => resolve(value));
        } else if (isMessageType(message, 'upload-refused')) {
          finish(() => reject(new ImageUploadError(String(message.reason))));
        }
      });
      connection.send({ type: 'upload', requestId }).catch(() => finish(() => reject(new ImageUploadError('offline'))));
    });
    const base = dependencies.baseUrl ?? defaultBaseUrl;
    const response = await (dependencies.fetch ?? fetch)(new URL('/i', base), {
      method: 'POST',
      headers: { 'x-upload-ticket': ticket, 'content-type': image.type || 'application/octet-stream' },
      body: image,
    }).catch(() => {
      throw new ImageUploadError('offline');
    });
    const result: unknown = await response.json().catch(() => ({}));
    const field = (name: string): unknown =>
      typeof result === 'object' && result !== null ? (result as Record<string, unknown>)[name] : undefined;
    const id = field('id');
    if (!response.ok || typeof id !== 'string' || !/^[A-Za-z0-9_-]{22}$/u.test(id)) {
      throw new ImageUploadError(String(field('error') ?? 'failed'));
    }
    return new URL(`/i/${id}`, base).href;
  };

  const send = async (messageText: string): Promise<void> => {
    try {
      validateChatText(messageText);
    } catch {
      throw new Error('invalid-text');
    }
    if (!messageText.trim()) {
      throw new Error('invalid-text');
    }
    if (!roomTerminal && role === 'creator' && identity && view.state === 'waiting' && !openingSealed) {
      extendOpening(identity.keyId, messageText);
      return;
    }
    if (roomTerminal || !identity || !roomId || !inRoom(view.state)) throw new Error('inactive-room');
    if (receivedMessages.size >= maxReceivedMessages) throw new Error('message-capacity');
    if (audienceFor(identity.keyId).length === 0) throw new Error('no-audience');
    const messageId = randomIdentifier();
    await startDelivery(
      messageId,
      messageText,
      role === 'creator'
        ? audienceAssignments.assign(identity.keyId, messageId, audienceFor(identity.keyId), highestOrder)
        : await requestAssignment(messageId),
    );
  };

  const addPeer = (participant: Participant): PeerSession | undefined => {
    if (
      !mesh ||
      !identity ||
      !roomId ||
      !localConnectionId ||
      !participant.connectionId ||
      participant.keyId === identity.keyId
    ) {
      return undefined;
    }
    const key = peerKey(identity.keyId, participant.keyId);
    const existing = peers.get(key);
    if (existing) return existing;
    if (!negotiationsAllowed || reachable?.get(participant.keyId) === null) return undefined;
    updateMeshRoster();
    // Declared before the options below because their closures reference it;
    // assigned exactly once, after createPeerSession returns.
    // eslint-disable-next-line prefer-const
    let session: PeerSession;
    const options: PeerOptions = {
      roomId,
      memberId: participant.memberId,
      localKeyId: identity.keyId,
      remoteKeyId: participant.keyId,
      remotePublicKey: participant.publicKey,
      rosterMember: {
        memberId: participant.memberId,
        keyId: participant.keyId,
        role: participant.role,
        ...(participant.credential ? { credential: participant.credential } : {}),
      },
      localConnectionId,
      remoteConnectionId: participant.connectionId,
      iceServers,
      identity,
      localMemberId: role === 'guest' ? localMember?.memberId : undefined,
      reservationId: role === 'guest' ? localReservationId : participant.reservationId,
      remoteReservationId: participant.reservationId,
      localRole: role as 'creator' | 'guest',
      remoteRole: participant.role,
      creatorKeyId: creatorKeyId as string,
      creatorPublicKey: role === 'creator' ? (identity.publicKey as JsonWebKey) : (invite?.creatorKey as JsonWebKey),
      allowIncomingOffer: true,
      onSignal: sendSignal,
      onFrame: (frame) => handlePeerFrame(participant, session, frame),
      onReadyChange: (ready) => {
        handleReadyChange(participant, session, ready);
        const pending = pendingGuestAuthentications.get(participant.keyId);
        if (ready && pending?.peer === session) {
          void admitAuthenticatedGuest(pending.message, session);
        }
      },
    };
    session = mesh.add(options);
    peers.set(key, session);
    liveness.set(participant.keyId, {
      peer: session,
      remoteKeyId: participant.keyId,
      pending: new Set(),
      pendingTimers: new Map(),
      lastReceivedAt: currentTime(),
    });
    pairAttempts.set(participant.keyId, {
      startedAt: currentTime(),
      count: (pairAttempts.get(participant.keyId)?.count ?? 0) + 1,
      established: false,
    });
    const early = earlyOffers.get(participant.keyId);
    earlyOffers.delete(participant.keyId);
    if (early) void acceptPeerSignal(session, early).catch(() => {});
    return session;
  };

  const acceptPeerSignal = (peer: PeerSession, message: SignalingMessage): Promise<void> =>
    peer.acceptSignal({
      token: message.token as string,
      frame: message.frame as unknown as SignalFrame,
      roomId: message.roomId as string,
      connectionId: message.connectionId as string,
      sourceConnectionId: message.sourceConnectionId as string,
    });

  const detachPeer = (participant: Participant): void => {
    if (!disconnectedAt.has(participant.keyId)) disconnectedAt.set(participant.keyId, currentTime());
    const key = peerKey(identity?.keyId ?? '', participant.keyId);
    if (role === 'guest' && participant.role === 'creator' && localMember && peers.has(key)) {
      participant.presence = 'pending';
      startCreatorReconnect();
    }
    peers.get(key)?.close();
    peers.delete(key);
    disposeLiveness(participant.keyId);
    mesh?.updateRoster(rosterForMesh().filter((member) => member.memberId !== participant.memberId));
    participant.presence = 'pending';
  };

  const replacePeer = (participant: Participant): void => {
    const pending = provisionalPeers.get(participant.keyId);
    if (pending) {
      provisionalPeers.delete(participant.keyId);
      clearTimeout(pending.timeout);
      if (peers.get(peerKey(identity?.keyId ?? '', participant.keyId)) !== pending.peer) {
        try {
          pending.peer.close();
        } catch {
          // A stale peer must not prevent replacement.
        }
      }
    }
    const wasRebinding = rebindingPeers;
    rebindingPeers = true;
    try {
      detachPeer(participant);
    } finally {
      rebindingPeers = wasRebinding;
    }
  };

  const rebuildPeer = (participant: Participant): void => {
    const pending = pendingGuestAuthentications.get(participant.keyId);
    replacePeer(participant);
    if (role === 'creator') welcomeSent.delete(participant.keyId);
    updateMeshRoster();
    const peer = addPeer(participant);
    if (peer && pending) setPendingGuestAuthentication(participant.keyId, { ...pending, peer });
    logConnection(`${participant.alias}: connection attempt ${pairAttempts.get(participant.keyId)?.count ?? 1}`);
    publish();
  };

  /** Replaces connections that never came up or went silent. */
  const repairPeers = (): void => {
    if (!identity || !negotiationsAllowed || !signaling) return;
    for (const participant of [...participants.values()]) {
      if (
        participant.keyId === identity.keyId ||
        participant.connectionId === undefined ||
        (participant.role === 'guest' && !participant.credential)
      )
        continue;
      // A live link works without the server, but a new one cannot be made.
      if (reachable?.get(participant.keyId) === null && !peerOf(participant)) continue;
      const peer = peers.get(peerKey(identity.keyId, participant.keyId));
      let attempt = pairAttempts.get(participant.keyId);
      if (peer && !attempt) {
        // A guest admitted just now arrives with a connection of its own.
        attempt = { startedAt: currentTime(), count: 1, established: peer.ready };
        pairAttempts.set(participant.keyId, attempt);
      }
      const lastReceivedAt = liveness.get(participant.keyId)?.lastReceivedAt ?? 0;
      if (peer?.ready && currentTime() - lastReceivedAt <= livenessTimeoutMs) {
        if (attempt) {
          attempt.startedAt = currentTime();
          attempt.established = true;
        }
        continue;
      }
      // The side with the lower key sends offers. The other waits longer, so
      // that it does not abandon an offer it is still answering.
      const limit = attempt?.established ? Math.min(livenessIntervalMs, pairTimeoutMs) : pairTimeoutMs;
      const patience = identity.keyId < participant.keyId ? limit : limit * 2;
      if (peer && attempt && currentTime() - attempt.startedAt < patience) continue;
      rebuildPeer(participant);
    }
  };

  /** Accepts a new offer from someone whose previous connection here is dead. */
  const acceptOffer = async (remoteKeyId: string, message: SignalingMessage): Promise<void> => {
    const participant = participants.get(remoteKeyId);
    const peer = identity ? peers.get(peerKey(identity.keyId, remoteKeyId)) : undefined;
    const frame = message.frame as Record<string, unknown>;
    if (!peer) {
      if (earlyOffers.size >= maxEarlyOffers && !earlyOffers.has(remoteKeyId)) {
        earlyOffers.delete(earlyOffers.keys().next().value as string);
      }
      earlyOffers.set(remoteKeyId, message);
      return;
    }
    const superseded = peer.attemptId !== undefined && peer.attemptId !== frame.attemptId;
    if (
      superseded &&
      !peer.ready &&
      participant &&
      participant.publicKey &&
      participant.connectionId === message.sourceConnectionId
    ) {
      try {
        const verified = await verifyFrame(message.token as string, participant.publicKey);
        if (verified.type !== 'offer' || verified.attemptId !== frame.attemptId) return;
      } catch {
        return;
      }
      if (!identity || peers.get(peerKey(identity.keyId, remoteKeyId)) !== peer || peer.ready) return;
      earlyOffers.set(remoteKeyId, message);
      rebuildPeer(participant);
      return;
    }
    await acceptPeerSignal(peer, message);
  };

  const rebindPeers = (): void => {
    const current = [...participants.values()].filter(
      (participant) => participant.keyId !== identity?.keyId && participant.connectionId !== undefined,
    );
    const wasRebinding = rebindingPeers;
    rebindingPeers = true;
    try {
      for (const participant of current) {
        detachPeer(participant);
        if (role === 'creator') {
          welcomeSent.delete(participant.keyId);
        }
      }
      updateMeshRoster();
      for (const participant of current) {
        addPeer(participant);
      }
    } finally {
      rebindingPeers = wasRebinding;
    }
  };

  const broadcastRoster = async (): Promise<void> => {
    if (role !== 'creator') return;
    for (const peer of peers.values()) {
      await sendRoster(peer);
    }
  };

  /** A guest's view of another guest leaving. */
  const forgetGuest = (participant: Participant): void => {
    markRecipientLeft(participant.memberId);
    replacePeer(participant);
    participant.presence = 'offline';
    participant.connectionId = undefined;
  };

  /** Follows the server's list of who holds a place and how to reach them. */
  const applyPresence = (message: SignalingMessage): void => {
    if (message.roomId !== roomId || !identity || !Array.isArray(message.members)) return;
    reachable = new Map(
      message.members.flatMap((member: unknown) =>
        isRecord(member) && typeof member.keyId === 'string'
          ? [[member.keyId, typeof member.connectionId === 'string' ? member.connectionId : null] as const]
          : [],
      ),
    );
    if (!ownMemberId()) return;
    for (const participant of [...participants.values()]) {
      if (
        participant.role === 'guest' &&
        participant.keyId !== identity.keyId &&
        participant.credential &&
        participant.connectionId !== undefined &&
        !reachable.has(participant.keyId)
      ) {
        if (role === 'creator') void removeGuest(participant);
        else forgetGuest(participant);
      }
    }
    connectReachable();
    publish();
  };

  const connectReachable = (): void => {
    if (!reachable || !identity || !ownMemberId()) return;
    let moved = false;
    for (const participant of [...participants.values()]) {
      const connectionId = reachable.get(participant.keyId);
      if (
        !connectionId ||
        participant.keyId === identity.keyId ||
        participant.connectionId === undefined ||
        (participant.role === 'guest' && !participant.credential)
      )
        continue;
      if (participant.connectionId !== connectionId) {
        replacePeer(participant);
        participant.connectionId = connectionId;
        if (participant.role === 'creator') creatorConnectionId = connectionId;
        if (role === 'creator') {
          welcomeSent.delete(participant.keyId);
          rosterRevision += 1;
          moved = true;
        }
      }
      createMeshForRole();
      addPeer(participant);
    }
    if (moved) void broadcastRoster();
  };

  const applyRoster = async (
    frame: RosterDataFrame,
    creatorParticipant: Participant,
    peer: PeerSession,
    epoch: number,
  ): Promise<void> => {
    if (role !== 'guest' || !invite || !identity || frame.revision <= receivedRosterRevision) {
      return;
    }
    let roster: Awaited<ReturnType<typeof verifyFrame>>;
    try {
      roster = await verifyFrame(frame.credential, invite.creatorKey);
    } catch {
      return;
    }
    if (epoch !== roomEpoch || roomTerminal || liveness.get(creatorParticipant.keyId)?.peer !== peer) return;
    if (
      roster.type !== 'roster' ||
      roster.roomId !== roomId ||
      roster.creatorKeyId !== creatorKeyId ||
      roster.revision !== frame.revision
    ) {
      return;
    }
    const reservationIds = new Map<string, string>();
    for (const entry of roster.members) {
      let member: Awaited<ReturnType<typeof verifyFrame>>;
      try {
        member = await verifyFrame(entry.credential, invite.creatorKey);
      } catch {
        return;
      }
      if (epoch !== roomEpoch || roomTerminal || liveness.get(creatorParticipant.keyId)?.peer !== peer) return;
      if (
        member.type !== 'member' ||
        member.roomId !== roomId ||
        member.memberId !== entry.memberId ||
        member.guestKeyId !== entry.keyId ||
        member.alias !== entry.alias
      ) {
        return;
      }
      reservationIds.set(entry.keyId, member.reservationId);
    }
    // A newer roster may have been applied while this one was verified.
    if (!identity || frame.revision <= receivedRosterRevision) return;
    receivedRosterRevision = frame.revision;
    for (const entry of roster.members) {
      if (entry.keyId === identity.keyId) continue;
      const existing = participants.get(entry.keyId);
      // The server knows current connections first, above all while the creator is away.
      const connectionId =
        reachable?.get(entry.keyId) ??
        (reachable?.has(entry.keyId) ? existing?.connectionId : undefined) ??
        entry.connectionId;
      if (existing && existing.connectionId !== undefined && existing.connectionId !== connectionId) {
        replacePeer(existing);
      }
      const participant: Participant = existing ?? {
        memberId: entry.memberId,
        keyId: entry.keyId,
        role: 'guest',
        alias: entry.alias,
        publicKey: entry.publicKey,
        presence: 'pending',
      };
      participant.alias = entry.alias;
      participant.publicKey = entry.publicKey;
      participant.credential = entry.credential;
      participant.reservationId = reservationIds.get(entry.keyId);
      participant.connectionId = connectionId;
      participant.presence = existing?.presence ?? 'pending';
      participants.set(entry.keyId, participant);
      addPeer(participant);
    }
    for (const [keyIdValue, participant] of participants) {
      if (
        participant.role === 'guest' &&
        keyIdValue !== identity.keyId &&
        !reservationIds.has(keyIdValue) &&
        participant.connectionId !== undefined
      ) {
        forgetGuest(participant);
      }
    }
    if (creatorParticipant.presence !== 'online') {
      creatorParticipant.presence = 'online';
    }
    publish(view.state);
  };

  const removeGuest = async (participant: Participant): Promise<void> => {
    markRecipientLeft(participant.memberId);
    if (participant.presence === 'offline' && participant.connectionId === undefined) return;
    participant.presence = 'offline';
    participant.connectionId = undefined;
    const departingPeerKey = peerKey(identity?.keyId ?? '', participant.keyId);
    const departingProvisional = provisionalPeers.get(participant.keyId);
    departingProvisional?.peer.close();
    provisionalPeers.delete(participant.keyId);
    if (departingProvisional) clearTimeout(departingProvisional.timeout);
    peers.get(departingPeerKey)?.close();
    peers.delete(departingPeerKey);
    disposeLiveness(participant.keyId);
    pairAttempts.delete(participant.keyId);
    logConnection(`${participant.alias}: left`);
    rosterRevision += 1;
    updateMeshRoster();
    setState(audienceFor(identity?.keyId).length ? 'connected' : 'waiting');
    await broadcastRoster();
  };

  const tickLiveness = (): void => {
    if (roomTerminal || !identity || !roomId || (role === 'guest' && !localMember)) return;
    const current = currentTime();
    const sinceLastTick = current - (lastTickAt ?? current);
    lastTickAt = current;
    if (role === 'guest' && sinceLastTick >= reconnectWindowMs) {
      // Timers stop while a device sleeps. After this long the seat is gone,
      // so waiting to reconnect would be pointless.
      terminal(true);
      return;
    }
    if (role === 'creator') {
      // Someone gone this long has closed their own copy of the room too.
      for (const participant of [...participants.values()]) {
        const disconnected = disconnectedAt.get(participant.keyId);
        if (
          participant.role === 'guest' &&
          participant.connectionId !== undefined &&
          participant.presence !== 'online' &&
          disconnected !== undefined &&
          current - disconnected >= reconnectWindowMs
        )
          void removeGuest(participant);
      }
      // Guests ignore a roster they already have, so repeating it is harmless
      // and makes up for one that was lost.
      void broadcastRoster();
    }
    if (heartbeatAt !== undefined && current - heartbeatAt > silentServerMs) reconnectNow();
    repairPeers();
    for (const participant of participants.values()) requestSync(participant);
    const epoch = roomEpoch;
    const tickRoomId = roomId;
    for (const [keyIdValue, state] of liveness) {
      const peer = state.peer;
      if (!peer.ready) continue;
      if (current - state.lastReceivedAt > livenessTimeoutMs) {
        setPresence(state.remoteKeyId, 'offline');
        if (role === 'guest' && state.remoteKeyId === creatorKeyId) {
          startCreatorReconnect();
        }
        continue;
      }
      const challenge = {
        v: 1 as const,
        type: 'liveness-challenge' as const,
        roomId,
        fromKeyId: identity.keyId,
        toKeyId: state.remoteKeyId,
        nonce: randomIdentifier(),
      };
      while (state.pending.size >= 16) {
        const oldest = state.pending.values().next().value;
        if (oldest === undefined) break;
        state.pending.delete(oldest);
        clearTimeout(state.pendingTimers.get(oldest));
        state.pendingTimers.delete(oldest);
      }
      state.pending.add(challenge.nonce);
      state.pendingTimers.set(
        challenge.nonce,
        setTimeout(() => {
          state.pending.delete(challenge.nonce);
          state.pendingTimers.delete(challenge.nonce);
        }, livenessTimeoutMs),
      );
      void signFrame(identity, challenge)
        .then((credential) => {
          if (
            epoch === roomEpoch &&
            !roomTerminal &&
            tickRoomId === roomId &&
            liveness.get(keyIdValue) === state &&
            state.peer === peer &&
            peer.ready &&
            state.pending.has(challenge.nonce)
          ) {
            if (!peer.send({ ...challenge, credential }) && liveness.get(keyIdValue) === state) {
              state.pending.delete(challenge.nonce);
              clearTimeout(state.pendingTimers.get(challenge.nonce));
              state.pendingTimers.delete(challenge.nonce);
            }
          }
        })
        .catch(() => {
          state.pending.delete(challenge.nonce);
          clearTimeout(state.pendingTimers.get(challenge.nonce));
          state.pendingTimers.delete(challenge.nonce);
        });
    }
  };

  const startLiveness = (): void => {
    if (livenessTimer) return;
    livenessTimer = setInterval(tickLiveness, livenessIntervalMs);
  };

  const createMeshForRole = (): void => {
    if (mesh || !identity || !roomId || !creatorKeyId || !role) return;
    mesh = createMesh({
      roster: rosterForMesh(),
      localRole: role,
      creatorKeyId,
      creatorPublicKey: role === 'creator' ? identity.publicKey : (invite?.creatorKey as JsonWebKey),
      createPeer: peerFactory,
    });
  };

  const acceptGuestIntroduction = async (
    message: SignalingMessage,
    isCurrent: () => boolean,
    socket: SignalingConnection,
  ): Promise<void> => {
    if (role !== 'creator' || !admission || !identity) return;
    if (typeof message.roomId !== 'string' || message.roomId !== roomId) return;
    const admittedBy = admission;
    const ownerIdentity = identity;
    const inviteId = text(message.inviteId, 'invite ID');
    const guestKeyId = text(message.guestKeyId, 'guest key ID');
    const connectionId = text(message.connectionId, 'connection ID');
    const publicKey = objectMessage(message, 'publicKey') as JsonWebKey;
    let actualKeyId: string;
    try {
      actualKeyId = await keyId(publicKey);
    } catch {
      return;
    }
    if (!isCurrent() || admission !== admittedBy || identity !== ownerIdentity) return;
    if (actualKeyId !== guestKeyId) return;
    const pending: PendingGuest = {
      inviteId,
      guestKeyId,
      connectionId,
      publicKey,
    };
    if (!isCurrent() || admission !== admittedBy || identity !== ownerIdentity) return;
    pendingGuests.set(connectionId, pending);
    try {
      const token = await admittedBy.issueChallenge(inviteId, guestKeyId, connectionId);
      if (
        !isCurrent() ||
        admission !== admittedBy ||
        identity !== ownerIdentity ||
        pendingGuests.get(connectionId) !== pending
      )
        return;
      await socket.send({
        type: 'challenge',
        connectionId,
        token,
      });
    } catch {
      if (pendingGuests.get(connectionId) === pending) {
        pendingGuests.delete(connectionId);
      }
    }
  };

  const acceptGuestProof = async (
    message: SignalingMessage,
    isCurrent: () => boolean,
    socket: SignalingConnection,
  ): Promise<void> => {
    if (role !== 'creator' || !admission) return;
    if (typeof message.roomId !== 'string' || message.roomId !== roomId) return;
    const admittedBy = admission;
    const connectionId = text(message.connectionId, 'connection ID');
    const pending = pendingGuests.get(connectionId);
    if (!pending || typeof message.token !== 'string') return;
    try {
      const reservation = await admittedBy.acceptProof(message.token);
      if (!isCurrent() || admission !== admittedBy || pendingGuests.get(connectionId) !== pending) return;
      pending.reservation = reservation;
      reservations.set(pending.guestKeyId, reservation);
      await socket.send({
        type: 'reserve',
        connectionId,
        token: reservation.token,
      });
    } catch {
      if (pendingGuests.get(connectionId) === pending) {
        pendingGuests.delete(connectionId);
      }
    }
  };

  const admitAuthenticatedGuest = async (message: SignalingMessage, readyPeer?: PeerSession): Promise<void> => {
    if (role !== 'creator' || !admission || !identity) return;
    if (typeof message.roomId !== 'string' || message.roomId !== roomId) return;
    const guestKeyId = text(message.guestKeyId, 'guest key ID');
    const connectionId = text(message.connectionId, 'connection ID');
    const epoch = roomEpoch;
    const socket = signaling;
    const admittedBy = admission;
    const admittedIdentity = identity;
    const generation = readyPeer
      ? (provisionalPeers.get(guestKeyId)?.generation ?? guestAuthenticationGeneration.get(guestKeyId) ?? 0)
      : (guestAuthenticationGeneration.get(guestKeyId) ?? 0) + 1;
    if (!readyPeer) guestAuthenticationGeneration.set(guestKeyId, generation);
    const isCurrent = (): boolean =>
      epoch === roomEpoch &&
      !roomTerminal &&
      socket === signaling &&
      negotiationsAllowed &&
      admittedBy === admission &&
      admittedIdentity === identity &&
      guestAuthenticationGeneration.get(guestKeyId) === generation;
    const existing = participants.get(guestKeyId);
    const publicKey = isRecord(message.publicKey)
      ? (message.publicKey as JsonWebKey)
      : (existing?.publicKey ?? pendingGuests.get(connectionId)?.publicKey);
    if (!publicKey) return;
    try {
      const actualKeyId = await keyId(publicKey);
      if (!isCurrent() || actualKeyId !== guestKeyId) return;
    } catch {
      return;
    }
    const currentParticipant = participants.get(guestKeyId);
    const connectionChanged = currentParticipant?.connectionId !== connectionId;
    const existingReservation = reservations.get(guestKeyId);
    const pending =
      pendingGuests.get(connectionId) ??
      (currentParticipant && existingReservation
        ? {
            inviteId: existingReservation.inviteId,
            guestKeyId,
            connectionId,
            publicKey,
            reservation: existingReservation,
          }
        : undefined);
    const reservation = pending?.reservation ?? reservations.get(guestKeyId);
    if (!pending || !reservation || reservation.guestKeyId !== guestKeyId) return;
    let provisional = provisionalPeers.get(guestKeyId);
    if (currentParticipant?.credential && currentParticipant.connectionId !== connectionId) {
      pendingGuestAuthentications.delete(guestKeyId);
      replacePeer(currentParticipant);
      currentParticipant.connectionId = connectionId;
      currentParticipant.presence = 'pending';
      const peer = addPeer(currentParticipant);
      if (!peer) return;
      setPendingGuestAuthentication(guestKeyId, { peer, message, generation });
      if (!readyPeer || peer !== readyPeer || !peer.ready || !peer.relayVerified || !peer.authenticated) return;
    }
    if (!currentParticipant?.credential) {
      if (
        !provisional ||
        provisional.generation !== generation ||
        provisional.participant.connectionId !== connectionId
      ) {
        provisional?.peer.close();
        const participant: Participant = {
          memberId: guestKeyId,
          keyId: guestKeyId,
          role: 'guest',
          alias: 'Guest',
          publicKey,
          connectionId,
          reservationId: reservation.reservationId,
          presence: 'pending',
        };
        // Same as above: options closures reference peer before its single
        // assignment.
        // eslint-disable-next-line prefer-const
        let peer!: PeerSession;
        const options: PeerOptions = {
          roomId: roomId as string,
          memberId: guestKeyId,
          localKeyId: admittedIdentity.keyId,
          remoteKeyId: guestKeyId,
          remotePublicKey: publicKey,
          rosterMember: { memberId: guestKeyId, keyId: guestKeyId, role: 'guest' },
          localConnectionId: localConnectionId as string,
          remoteConnectionId: connectionId,
          iceServers,
          identity: admittedIdentity,
          pendingGuestReservation: reservation.token,
          localRole: 'creator',
          remoteRole: 'guest',
          creatorKeyId: admittedIdentity.keyId,
          creatorPublicKey: admittedIdentity.publicKey,
          allowIncomingOffer: true,
          onSignal: sendSignal,
          onFrame: (frame) => {
            const active = provisionalPeers.get(guestKeyId);
            if (active?.peer === peer && peers.get(peerKey(admittedIdentity.keyId, guestKeyId)) === peer) {
              const actual = participants.get(guestKeyId);
              if (actual) void handlePeerFrame(actual, peer, frame);
            }
          },
          onReadyChange: (ready) => {
            const active = provisionalPeers.get(guestKeyId);
            if (active?.peer !== peer || !isCurrent()) return;
            const adopted = peers.get(peerKey(admittedIdentity.keyId, guestKeyId));
            const participant = participants.get(guestKeyId);
            if (adopted === peer && participant) {
              handleReadyChange(participant, peer, ready);
            } else if (ready) {
              void admitAuthenticatedGuest(active.message, peer);
            }
          },
        };
        peer = peerFactory(options);
        const entry = {
          peer,
          participant,
          message,
          reservation,
          generation,
          timeout: undefined as unknown as ReturnType<typeof setTimeout>,
        };
        entry.timeout = setTimeout(() => {
          if (
            provisionalPeers.get(guestKeyId) !== entry ||
            peers.get(peerKey(admittedIdentity.keyId, guestKeyId)) === peer
          )
            return;
          provisionalPeers.delete(guestKeyId);
          if (pendingGuestAuthentications.get(guestKeyId)?.peer === peer) {
            pendingGuestAuthentications.delete(guestKeyId);
          }
          if (guestAuthenticationGeneration.get(guestKeyId) === generation) {
            guestAuthenticationGeneration.set(guestKeyId, generation + 1);
          }
          try {
            peer.close();
          } catch {
            /* stale peer cleanup is best effort */
          }
        }, provisionalPeerTimeoutMs);
        provisional = entry;
        provisionalPeers.set(guestKeyId, provisional);
      }
      if (
        !readyPeer ||
        provisional.peer !== readyPeer ||
        !readyPeer.ready ||
        !readyPeer.relayVerified ||
        !readyPeer.authenticated
      )
        return;
    }
    if (currentParticipant?.credential) {
      if (!readyPeer) {
        const peer = peers.get(peerKey(admittedIdentity.keyId, guestKeyId));
        if (peer && currentParticipant.connectionId === connectionId) {
          readyPeer = peer;
          setPendingGuestAuthentication(guestKeyId, { peer, message, generation });
        }
      }
      const retry = pendingGuestAuthentications.get(guestKeyId);
      if (
        !retry ||
        retry.peer !== readyPeer ||
        !readyPeer?.ready ||
        !readyPeer.relayVerified ||
        !readyPeer.authenticated ||
        currentParticipant.connectionId !== connectionId ||
        !isCurrent()
      )
        return;
      pendingGuestAuthentications.delete(guestKeyId);
      rosterRevision += 1;
      await socket?.send({
        type: 'authorize',
        token: currentParticipant.credential,
      });
      if (!isCurrent()) return;
      await broadcastRoster();
      return;
    }
    const activeProvisional = provisional;
    const ownsProvisional = (): boolean =>
      isCurrent() &&
      !!activeProvisional &&
      !!readyPeer &&
      provisionalPeers.get(guestKeyId) === activeProvisional &&
      activeProvisional.peer === readyPeer &&
      activeProvisional.generation === generation &&
      activeProvisional.participant.connectionId === connectionId &&
      activeProvisional.reservation === reservation &&
      readyPeer.ready &&
      readyPeer.relayVerified &&
      readyPeer.authenticated;
    let preparedMember: Awaited<ReturnType<typeof verifyFrame>> | undefined;
    let committed = false;
    try {
      const welcome = await admittedBy.commit(reservation.inviteId, guestKeyId, connectionId, async (candidate) => {
        if (!ownsProvisional()) throw new Error('provisional peer is stale');
        const member = await verifyFrame(candidate.credential, admittedIdentity.publicKey);
        if (!ownsProvisional() || member.type !== 'member') {
          throw new Error('provisional peer is stale');
        }
        if (!readyPeer?.promoteGuest) throw new Error('peer cannot be promoted');
        await readyPeer.promoteGuest(candidate.credential);
        if (!ownsProvisional()) throw new Error('provisional peer is stale');
        preparedMember = member;
        return ownsProvisional;
      });
      committed = true;
      const member = preparedMember;
      if (!ownsProvisional() || !member || member.type !== 'member') return;
      const latestParticipant = participants.get(guestKeyId);
      const rosterChanged = !latestParticipant || connectionChanged || latestParticipant.connectionId !== connectionId;
      if (latestParticipant) {
        replacePeer(latestParticipant);
        welcomeSent.delete(guestKeyId);
      }
      const participant: Participant = {
        memberId: member.memberId,
        keyId: guestKeyId,
        role: 'guest',
        alias: member.alias,
        credential: welcome.credential,
        publicKey,
        connectionId,
        reservationId: reservation.reservationId,
        presence: 'pending',
      };
      welcomeByGuest.set(guestKeyId, welcome);
      participants.set(guestKeyId, participant);
      pendingGuestAuthentications.delete(guestKeyId);
      if (!currentParticipant?.credential && activeProvisional) {
        clearTimeout(activeProvisional.timeout);
        peers.set(peerKey(admittedIdentity.keyId, guestKeyId), activeProvisional.peer);
        provisionalPeers.set(guestKeyId, {
          ...activeProvisional,
          participant,
        });
        liveness.set(guestKeyId, {
          peer: activeProvisional.peer,
          remoteKeyId: guestKeyId,
          pending: new Set(),
          pendingTimers: new Map(),
          lastReceivedAt: currentTime(),
        });
        handleReadyChange(participant, activeProvisional.peer, true);
      }
      if (rosterChanged) rosterRevision += 1;
      updateMeshRoster();
      createMeshForRole();
      updateMeshRoster();
      if (!activeProvisional || currentParticipant?.credential) addPeer(participant);
      await socket?.send({
        type: 'authorize',
        token: welcome.credential,
      });
      if (!isCurrent()) return;
      await broadcastRoster();
    } catch {
      if (!committed) openingSealed = welcomeByGuest.size > 0;
      if (!committed && activeProvisional && provisionalPeers.get(guestKeyId) === activeProvisional) {
        provisionalPeers.delete(guestKeyId);
        clearTimeout(activeProvisional.timeout);
        try {
          activeProvisional.peer.close();
        } catch {
          /* failed peer cleanup is best effort */
        }
      }
      return;
    }
  };

  const registerInvite = async (): Promise<void> => {
    // After an outage, the link is registered again when the room resumes.
    await signaling?.send({ type: 'invite', inviteId: currentInviteId }).catch(() => {});
  };

  const makeInvite = async (): Promise<string> => {
    const epoch = roomEpoch;
    const created = await admission!.createInvite();
    if (epoch !== roomEpoch) throw new Error('room-ended');
    inviteUrl = created.url;
    currentInviteId = created.invite.inviteId;
    save();
    await registerInvite();
    return created.url;
  };

  /** Asks the server which room a link leads to, and checks the answer. */
  const lookUpInvite = (connection: SignalingConnection, link: InviteLink): Promise<Invite | undefined> =>
    new Promise((resolve, reject) => {
      const unsubscribe = connection.subscribe((message) => {
        const found = isMessageType(message, 'invite-found');
        if (!found && !['invite-unknown', 'room-ended', 'rate-limited'].includes(String(message.type))) return;
        unsubscribe();
        if (found) {
          resolveInvite(link, message.roomId, message.creatorKey).then(resolve, () => {
            setState('error', 'invite-mismatch');
            resolveEnter();
            resolve(undefined);
          });
          return;
        }
        // The message handler reports an ended room.
        if (isMessageType(message, 'invite-unknown')) {
          setState('error', 'invite-unknown');
          resolveEnter();
        }
        resolve(undefined);
      });
      connection.send({ type: 'lookup', inviteId: link.inviteId }).catch(reject);
    });

  const handleSignal = async (message: SignalingMessage): Promise<void> => {
    const epoch = roomEpoch;
    const socket = signaling;
    const isCurrent = (): boolean => epoch === roomEpoch && !roomTerminal && socket === signaling;
    if (!isCurrent() || !socket) return;
    if (view.state === 'creating' || view.state === 'joining') {
      logConnection(`Server: ${String(message.type).slice(0, 40)}`);
    }
    if (isMessageType(message, 'socket-challenge')) {
      const challengeRoomId = text(message.roomId, 'room ID');
      if (!identity || !signaling) return;
      if (roomId === undefined && role === 'creator') {
        roomId = challengeRoomId;
      }
      if (!roomId) return;
      const connectionId = text(message.connectionId, 'connection ID');
      const challengeId = text(message.challengeId, 'challenge ID');
      const challengeKeyId = text(message.keyId, 'key ID');
      const challengeRole = message.role;
      if (challengeRoomId !== roomId || challengeKeyId !== identity.keyId || challengeRole !== role) {
        return;
      }
      if (localConnectionId !== undefined && localConnectionId !== connectionId) {
        needsPeerRebind = true;
      }
      localConnectionId = connectionId;
      const token = await signFrame(identity, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId,
        challengeId,
        keyId: identity.keyId,
        role: role as 'creator' | 'guest',
      });
      if (!isCurrent()) return;
      await socket.send({ type: 'authenticate', token });
      return;
    }
    if (isMessageType(message, 'room-opened') || isMessageType(message, 'room-resumed')) {
      if (!identity || role !== 'creator') return;
      const resumed = isMessageType(message, 'room-resumed');
      const openedRoomId = text(message.roomId, 'room ID');
      const openedCreatorKeyId = text(message.creatorKeyId, 'creator key ID');
      if (openedCreatorKeyId !== identity.keyId) {
        rejectEnter(new Error('creator key mismatch'));
        return;
      }
      roomId = openedRoomId;
      creatorKeyId = identity.keyId;
      if (!admission) {
        admission = createAdmission({
          role: 'creator',
          identity,
          roomId,
          baseUrl: dependencies.baseUrl ?? defaultBaseUrl,
          get openingMessage() {
            openingSealed = true;
            return openingMessage;
          },
          generateAlias: () =>
            pickGuestName(
              new Set(
                [...participants.values()].flatMap((participant) =>
                  [participant.alias, displayName(participant)].map(nicknameKey),
                ),
              ),
            ),
          ...(restoredLink
            ? {
                restored: {
                  link: restoredLink,
                  guestKeyIds: [...participants.values()]
                    .filter((member) => member.role === 'guest')
                    .map((member) => member.keyId),
                },
              }
            : {}),
          verifyProofContext: () => true,
          isSeatApproved: (context) => {
            const reservation = reservations.get(context.guestKeyId);
            return (
              !!reservation &&
              reservation.inviteId === context.inviteId &&
              reservation.reservationId === context.reservationId &&
              (reservation.connectionId === context.connectionId ||
                participants.get(context.guestKeyId)?.credential !== undefined)
            );
          },
          isAuthenticatedRelay: (context) => {
            const currentPeer = provisionalPeers.get(context.guestKeyId);
            const retryPeer = pendingGuestAuthentications.get(context.guestKeyId)?.peer;
            const peer =
              currentPeer?.participant.connectionId === context.connectionId &&
              currentPeer.reservation.reservationId === context.reservationId
                ? currentPeer.peer
                : retryPeer;
            return !!peer && peer.ready && peer.relayVerified && peer.authenticated;
          },
        });
      }
      const creatorParticipant = participants.get(identity.keyId);
      if (creatorParticipant) {
        creatorParticipant.presence = 'online';
      } else {
        participants.set(identity.keyId, {
          memberId: identity.keyId,
          keyId: identity.keyId,
          role: 'creator',
          alias: hostName(identity.keyId),
          publicKey: identity.publicKey,
          presence: 'online',
        });
      }
      createMeshForRole();
      if (inviteUrl) void registerInvite();
      else {
        await makeInvite();
        if (!isCurrent()) return;
      }
      if (!resumed) {
        addOpeningTranscript(identity.keyId, openingMessage);
      } else {
        rebindPeers();
        needsPeerRebind = false;
      }
      setState('waiting');
      startLiveness();
      resolveEnter();
      return;
    }
    if (isMessageType(message, 'guest-introduction')) {
      await acceptGuestIntroduction(message, isCurrent, socket);
      return;
    }
    if (isMessageType(message, 'join-proof')) {
      await acceptGuestProof(message, isCurrent, socket);
      return;
    }
    if (isMessageType(message, 'join-challenge')) {
      if (role !== 'guest' || !admission || typeof message.token !== 'string') {
        return;
      }
      try {
        const admittedBy = admission;
        await admittedBy.acceptChallenge(message.token);
      } catch {
        if (!isCurrent()) return;
        setState('offline', 'Join could not be completed');
      }
      return;
    }
    if (isMessageType(message, 'guest-authenticated')) {
      await admitAuthenticatedGuest(message);
      return;
    }
    if (isMessageType(message, 'guest-connected')) {
      if (role !== 'guest' || !identity || !creatorKeyId) return;
      if (typeof message.roomId !== 'string' || message.roomId !== roomId) {
        return;
      }
      if (typeof message.guestKeyId !== 'string' || message.guestKeyId !== identity.keyId) {
        return;
      }
      if (typeof message.creatorConnectionId === 'string') {
        creatorConnectionId = message.creatorConnectionId;
        reachable?.set(creatorKeyId, creatorConnectionId);
      }
      localReservationId = typeof message.reservationId === 'string' ? message.reservationId : localReservationId;
      if (roomId && creatorConnectionId) {
        const creatorParticipant = participants.get(creatorKeyId);
        if (!creatorParticipant) {
          participants.set(creatorKeyId, {
            memberId: creatorKeyId,
            keyId: creatorKeyId,
            role: 'creator',
            alias: hostName(creatorKeyId),
            publicKey: invite?.creatorKey as JsonWebKey,
            connectionId: creatorConnectionId,
            presence: 'pending',
          });
        } else if (creatorParticipant.connectionId !== creatorConnectionId) {
          replacePeer(creatorParticipant);
          creatorParticipant.connectionId = creatorConnectionId;
          creatorParticipant.presence = 'pending';
        }
        updateMeshRoster();
        createMeshForRole();
        const creator = participants.get(creatorKeyId);
        if (creator && !peers.has(peerKey(identity.keyId, creatorKeyId))) {
          addPeer(creator);
        }
        if (needsPeerRebind && participants.has(identity.keyId)) {
          rebindPeers();
          needsPeerRebind = false;
        }
      }
      return;
    }
    if (isMessageType(message, 'guest-admitted')) {
      if (role !== 'guest' || !identity || !invite) return;
      const member = objectMessage(message, 'member') as unknown as MemberFrame;
      const credential = typeof message.credential === 'string' ? message.credential : undefined;
      if (!credential) return;
      let verified: Awaited<ReturnType<typeof verifyFrame>>;
      try {
        verified = await verifyFrame(credential, invite.creatorKey);
      } catch {
        return;
      }
      if (!isCurrent() || !negotiationsAllowed) return;
      if (
        verified.type !== 'member' ||
        verified.roomId !== roomId ||
        verified.guestKeyId !== identity.keyId ||
        member.memberId !== verified.memberId
      ) {
        return;
      }
      localMember = verified;
      localReservationId = verified.reservationId;
      introduced = false;
      participants.set(identity.keyId, {
        memberId: verified.memberId,
        keyId: identity.keyId,
        role: 'guest',
        alias: verified.alias,
        credential,
        publicKey: identity.publicKey,
        connectionId: localConnectionId,
        reservationId: verified.reservationId,
        presence: 'pending',
      });
      if (creatorKeyId && creatorConnectionId) {
        const creatorParticipant = participants.get(creatorKeyId);
        if (creatorParticipant) {
          creatorParticipant.connectionId = creatorConnectionId;
          creatorParticipant.presence = 'pending';
        }
      }
      createMeshForRole();
      updateMeshRoster();
      if (needsPeerRebind) {
        rebindPeers();
        needsPeerRebind = false;
      } else if (creatorKeyId) {
        const creatorParticipant = participants.get(creatorKeyId);
        if (creatorParticipant) {
          const creatorPeer = addPeer(creatorParticipant);
          if (creatorPeer && pendingWelcome) {
            const welcome = pendingWelcome;
            pendingWelcome = undefined;
            await handlePeerFrame(creatorParticipant, creatorPeer, welcome);
            if (!isCurrent()) return;
          }
          if (creatorPeer && pendingRoster) {
            const roster = pendingRoster;
            pendingRoster = undefined;
            await handlePeerFrame(creatorParticipant, creatorPeer, roster);
            if (!isCurrent()) return;
          }
        }
      }
      if (!isCurrent()) return;
      connectReachable();
      for (const participant of participants.values()) requestSync(participant);
      publish();
      startLiveness();
      return;
    }
    if (isMessageType(message, 'presence')) {
      applyPresence(message);
      return;
    }
    if (isMessageType(message, 'reservation-required')) {
      // Normal for a newcomer. For a member it means the place was given up.
      if (localMember) terminal(true);
      else introduced = true;
      return;
    }
    if (isMessageType(message, 'signal')) {
      if (
        typeof message.token !== 'string' ||
        !isRecord(message.frame) ||
        typeof message.roomId !== 'string' ||
        typeof message.connectionId !== 'string' ||
        typeof message.sourceConnectionId !== 'string'
      ) {
        return;
      }
      const frame = message.frame;
      const remoteKeyId = frame.fromKeyId === identity?.keyId ? frame.toKeyId : frame.fromKeyId;
      if (typeof remoteKeyId !== 'string' || !identity) return;
      const provisional = provisionalPeers.get(remoteKeyId)?.peer;
      if (frame.type === 'offer' && !(provisional && !peers.has(peerKey(identity.keyId, remoteKeyId)))) {
        await acceptOffer(remoteKeyId, message);
        return;
      }
      const peer = peers.get(peerKey(identity.keyId, remoteKeyId)) ?? provisional;
      if (peer) await acceptPeerSignal(peer, message);
      return;
    }
    if (isMessageType(message, 'guest-left')) {
      if (role !== 'creator') return;
      if (typeof message.roomId !== 'string' || message.roomId !== roomId) {
        return;
      }
      const guestKeyId = text(message.guestKeyId, 'guest key ID');
      const participant = participants.get(guestKeyId);
      if (!participant) return;
      if (typeof message.connectionId === 'string' && participant.connectionId !== message.connectionId) return;
      await removeGuest(participant);
      return;
    }
    if (isMessageType(message, 'room-ended')) {
      if (view.state === 'joining') {
        setState('no-conversation', 'No conversation');
        resolveEnter();
      } else if (
        ![...participants.values()].some(
          (participant) =>
            (role === 'creator' || participant.role === 'creator') &&
            participant.presence === 'online' &&
            peerOf(participant),
        )
      ) {
        // The notice is unsigned, so a live link to the creator outranks it.
        terminal();
      }
      return;
    }
    if (isMessageType(message, 'heartbeat')) {
      heartbeatAt = currentTime();
      if (isCurrent()) await socket.send({ type: 'heartbeat' });
      return;
    }
    if (isMessageType(message, 'room-not-found')) {
      setState('no-conversation', 'No conversation');
      resolveEnter();
      return;
    }
    // The creator gets these as replies about someone else's attempt to join.
    if (
      role === 'creator' &&
      ['room-full', 'connection-limit', 'invite-used', 'guest-key-used', 'seat-expired'].some((type) =>
        isMessageType(message, type),
      )
    )
      return;
    if (isMessageType(message, 'room-full') || isMessageType(message, 'connection-limit')) {
      setState('full', 'Room is full');
      resolveEnter();
      return;
    }
    if (
      isMessageType(message, 'invite-used') ||
      isMessageType(message, 'guest-key-used') ||
      isMessageType(message, 'seat-expired')
    ) {
      setState('error', String(message.type));
      resolveEnter();
      return;
    }
    if (isMessageType(message, 'creator-unavailable')) {
      if (view.state === 'joining') {
        // Keep knocking until the creator is back.
        setState('joining', 'host-away');
        retryJoin(3_000);
      } else if (role === 'guest' && view.state !== 'connected') {
        setState('reconnecting', 'Creator is unavailable');
      }
      return;
    }
    if (typeof message.type === 'string' && message.type.endsWith('error')) {
      setState('error', message.type);
      resolveEnter();
    }
  };

  const retryJoin = (delayMs: number): void => {
    const epoch = roomEpoch;
    dropSignaling?.();
    localConnectionId = undefined;
    if (signalingRetryTimer) clearTimeout(signalingRetryTimer);
    signalingRetryTimer = setTimeout(() => {
      if (epoch !== roomEpoch) return;
      signalingRetryTimer = undefined;
      scheduleSignalingReconnect();
    }, delayMs);
  };

  const reconnectNow = (): void => {
    if (!roomId || roomTerminal || !inRoom(view.state)) return;
    dropSignaling?.();
    if (signalingRetryTimer) clearTimeout(signalingRetryTimer);
    signalingRetryTimer = undefined;
    publish();
    scheduleSignalingReconnect();
  };

  let reconnectSignaling = async (): Promise<void> => undefined;

  const scheduleSignalingReconnect = (): void => {
    if (roomTerminal || !roomId || !identity || !role || signalingRetryTimer || signalingReconnectInFlight) {
      return;
    }
    void reconnectSignaling();
  };

  const connectSignaling = async (epoch: number): Promise<SignalingConnection> => {
    const connection = await dependencies.signaling.connect();
    if (epoch !== roomEpoch || roomTerminal) {
      connection.close();
      throw new Error('room session is closed');
    }
    unsubscribeSignaling?.();
    unsubscribeSignalingClose?.();
    clearDeferredSignaling?.();
    const generation = ++signalingGeneration;
    signaling = connection;
    reachable = undefined;
    heartbeatAt = undefined;
    iceServers = [...initialIceServers];
    negotiationsAllowed = iceServers.length > 0;
    const deferred: SignalingMessage[] = [];
    let invalidated = false;
    let draining = false;
    clearDeferredSignaling = () => {
      invalidated = true;
      deferred.length = 0;
      negotiationsAllowed = false;
      clearRefreshTimers();
    };
    const current = (): boolean =>
      epoch === roomEpoch && generation === signalingGeneration && signaling === connection && !roomTerminal;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let grantExpiresAt: number | undefined;
    let rotatedForGrant = false;
    const clearRefreshTimers = (): void => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (refreshRetryTimer) clearTimeout(refreshRetryTimer);
      if (expiryTimer) clearTimeout(expiryTimer);
      refreshTimer = undefined;
      refreshRetryTimer = undefined;
      expiryTimer = undefined;
    };
    const requestRefresh = (): void => {
      if (!current() || grantExpiresAt === undefined) return;
      if (currentTime() >= grantExpiresAt) {
        negotiationsAllowed = false;
        return;
      }
      void connection.send({ type: 'refresh' }).catch(() => {
        if (!current()) return;
        refreshRetryTimer = setTimeout(requestRefresh, 5_000);
      });
    };
    const scheduleRefresh = (validForMs: number): void => {
      clearRefreshTimers();
      grantExpiresAt = currentTime() + validForMs;
      // Refresh 45s early for long grants; for short grants, refresh halfway through.
      const delay = validForMs > 45_000 ? validForMs - 45_000 : validForMs / 2;
      refreshTimer = setTimeout(requestRefresh, Math.max(1, delay));
      expiryTimer = setTimeout(() => {
        if (current() && grantExpiresAt !== undefined && currentTime() >= grantExpiresAt) {
          negotiationsAllowed = false;
        }
      }, validForMs);
    };
    const failGrant = (): void => {
      clearDeferredSignaling?.();
      if (view.state !== 'connected') {
        setState('error', 'turn-unavailable');
        resolveEnter();
      }
    };
    const run = (message: SignalingMessage): void => {
      void handleSignal(message).catch((error: unknown) => {
        if (!current()) return;
        if (view.state === 'creating' || view.state === 'joining') rejectEnter(error);
      });
    };
    const drain = async (): Promise<void> => {
      if (draining) return;
      draining = true;
      try {
        while (current() && !invalidated && deferred.length) {
          await handleSignal(deferred.shift()!);
        }
      } finally {
        draining = false;
      }
    };
    const unsubscribeMessages = connection.subscribe((message) => {
      if (!current()) return;
      if (isMessageType(message, 'turn-unavailable') && message.roomId === roomId) {
        if (grantExpiresAt !== undefined && currentTime() < grantExpiresAt) {
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = undefined;
          if (refreshRetryTimer) clearTimeout(refreshRetryTimer);
          refreshRetryTimer = setTimeout(requestRefresh, 5_000);
          return;
        }
        failGrant();
        return;
      }
      if (isMessageType(message, 'turn')) {
        if (invalidated || message.roomId !== roomId) return;
        try {
          if (
            message.validForMs !== undefined &&
            (typeof message.validForMs !== 'number' ||
              !Number.isSafeInteger(message.validForMs) ||
              message.validForMs <= 0 ||
              message.validForMs > 600_000)
          ) {
            failGrant();
            return;
          }
          const nextIceServers = parseIceServers(message.servers);
          const previousGrant = relayCredentialGrant;
          const credentialsChanged =
            previousGrant !== undefined &&
            (previousGrant.length !== nextIceServers.length ||
              previousGrant.some((server, index) => {
                const next = nextIceServers[index];
                const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
                const nextUrls = Array.isArray(next.urls) ? next.urls : [next.urls];
                return (
                  server.username !== next.username ||
                  server.credential !== next.credential ||
                  urls.length !== nextUrls.length ||
                  urls.some((url, urlIndex) => url !== nextUrls[urlIndex])
                );
              }));
          relayCredentialGrant = nextIceServers;
          iceServers = nextIceServers;
          negotiationsAllowed = true;
          if (typeof message.validForMs === 'number') {
            scheduleRefresh(message.validForMs);
          }
          if (
            credentialsChanged &&
            view.state === 'connected' &&
            [...peers.values()].some(
              (peer) => peer.ready && peer.authenticated && peer.relayVerified && ownsPeer(peer),
            ) &&
            !rotatedForGrant
          ) {
            rotatedForGrant = true;
            connection.close();
            return;
          }
        } catch {
          failGrant();
          return;
        }
        void drain().catch(() => {
          if (current()) failGrant();
        });
        return;
      }
      if (
        isMessageType(message, 'guest-left') &&
        message.roomId === roomId &&
        typeof message.guestKeyId === 'string' &&
        typeof message.connectionId === 'string'
      ) {
        let matches =
          pendingGuests.has(message.connectionId) ||
          participants.get(message.guestKeyId)?.connectionId === message.connectionId ||
          provisionalPeers.get(message.guestKeyId)?.participant.connectionId === message.connectionId;
        for (let index = deferred.length - 1; index >= 0; index--) {
          const item = deferred[index];
          if (
            (isMessageType(item, 'guest-authenticated') &&
              item.guestKeyId === message.guestKeyId &&
              item.connectionId === message.connectionId) ||
            (isMessageType(item, 'signal') && item.sourceConnectionId === message.connectionId)
          ) {
            deferred.splice(index, 1);
            matches = true;
          }
        }
        if (matches) {
          pendingGuests.delete(message.connectionId);
          guestAuthenticationGeneration.set(
            message.guestKeyId,
            (guestAuthenticationGeneration.get(message.guestKeyId) ?? 0) + 1,
          );
        }
      }
      if (invalidated && isMessageType(message, 'room-opened')) return;
      const needsGrant =
        isMessageType(message, 'guest-connected') ||
        isMessageType(message, 'guest-authenticated') ||
        isMessageType(message, 'guest-admitted') ||
        isMessageType(message, 'room-resumed') ||
        isMessageType(message, 'signal');
      if (needsGrant && message.roomId !== roomId) return;
      if (needsGrant && (invalidated || iceServers.length === 0 || draining)) {
        if (invalidated) return;
        if (deferred.length >= 32) failGrant();
        else deferred.push(message);
        return;
      }
      run(message);
    });
    const detach = (): void => {
      clearDeferredSignaling?.();
      unsubscribeMessages();
      unsubscribeClose();
      if (signaling === connection) signaling = undefined;
      logConnection('Server: disconnected');
      if (unsubscribeSignaling === unsubscribeMessages) {
        unsubscribeSignaling = undefined;
      }
      if (unsubscribeSignalingClose === unsubscribeClose) {
        unsubscribeSignalingClose = undefined;
      }
      dropSignaling = undefined;
      heartbeatAt = undefined;
    };
    // A dead socket can take minutes to report that it closed.
    dropSignaling = () => {
      if (signaling !== connection) return;
      detach();
      try {
        connection.close();
      } catch {
        /* it is already unusable */
      }
    };
    const unsubscribeClose = connection.onClose(() => {
      if (epoch !== roomEpoch || generation !== signalingGeneration) return;
      detach();
      // An authenticated peer channel is the room authority. A signaling
      // outage is only an introduction/reconnect outage and must not tear it
      // down.
      if (view.state === 'joining' && introduced) {
        // The creator has not answered yet.
        retryJoin(1_000);
      } else if (view.state === 'creating' || view.state === 'joining') {
        setState('offline', 'Signaling is unavailable');
        resolveEnter();
      } else {
        publish();
        scheduleSignalingReconnect();
      }
    });
    unsubscribeSignaling = unsubscribeMessages;
    unsubscribeSignalingClose = unsubscribeClose;
    return connection;
  };

  reconnectSignaling = async (): Promise<void> => {
    if (signalingReconnectInFlight || roomTerminal || !roomId || !identity || !role) {
      return;
    }
    signalingReconnectInFlight = true;
    const epoch = roomEpoch;
    const currentRole = role;
    const currentRoomId = roomId;
    const currentIdentity = identity;
    const currentInvite = invite;
    if (signalingRetryTimer) {
      clearTimeout(signalingRetryTimer);
      signalingRetryTimer = undefined;
    }
    let connected = false;
    try {
      const connection = await connectSignaling(epoch);
      if (epoch !== roomEpoch) return;
      if (currentRole === 'creator') {
        await connection.send({
          type: 'resume',
          roomId: currentRoomId,
          publicKey: currentIdentity.publicKey,
        });
      } else if (currentInvite) {
        await connection.send({
          type: 'join',
          roomId: currentInvite.roomId,
          inviteId: currentInvite.inviteId,
          publicKey: currentIdentity.publicKey,
        });
      }
      if (epoch === roomEpoch) {
        connected = true;
        logConnection('Server: connected');
        publish();
      }
    } catch {
      // The authenticated peer channel remains authoritative while signaling
      // reconnects. Retry without changing the room to a terminal state.
    } finally {
      // A room change resets this state elsewhere; a stale epoch must not.
      if (epoch === roomEpoch) {
        signalingReconnectInFlight = false;
        if (!connected && !roomTerminal) {
          signalingRetryTimer = setTimeout(() => {
            if (epoch !== roomEpoch) return;
            signalingRetryTimer = undefined;
            scheduleSignalingReconnect();
          }, livenessIntervalMs);
        }
      }
    }
  };

  const enter = (nextInvite: InviteLink | null): Promise<void> => {
    if (view.state !== 'idle' && view.state !== 'ended') {
      return Promise.reject(new Error('room session is already active'));
    }
    if (!nextInvite) {
      try {
        validateOpeningMessage(openingMessage);
      } catch (error) {
        return Promise.reject(error);
      }
    }
    const epoch = ++roomEpoch;
    const ready = new Promise<void>((resolve, reject) => {
      enterResolve = resolve;
      enterReject = reject;
    });
    roomTerminal = false;
    relayCredentialGrant = undefined;
    view = {
      state: nextInvite ? 'joining' : 'creating',
      role: nextInvite ? 'guest' : 'creator',
      people: [],
      transcript: [],
      composer: { available: false },
      composerAvailable: false,
      serverOnline: true,
      typingMembers: [],
    };
    role = nextInvite ? 'guest' : 'creator';
    invite = undefined;
    roomId = undefined;
    iceServers = [...initialIceServers];
    publish(view.state);
    void (async () => {
      const currentIdentity =
        identity ?? (dependencies.createIdentity ? await dependencies.createIdentity() : await createIdentity());
      if (epoch !== roomEpoch) return;
      identity = currentIdentity;
      if (dependencies.onSave) savedKey = await exportIdentity(currentIdentity);
      if (epoch !== roomEpoch) return;
      creatorKeyId = undefined;
      let connection: SignalingConnection;
      try {
        connection = await connectSignaling(epoch);
      } catch {
        if (epoch !== roomEpoch) return;
        setState('offline', 'Signaling is unavailable');
        resolveEnter();
        return;
      }
      if (epoch !== roomEpoch) return;
      if (nextInvite) {
        const resolved = await lookUpInvite(connection, nextInvite);
        if (epoch !== roomEpoch || !resolved) return;
        // A claim of its own keeps guests who share the link apart.
        const claim = { ...resolved, inviteId: `${resolved.inviteId}.${randomIdentifier()}` };
        const currentCreatorKeyId = await keyId(resolved.creatorKey);
        if (epoch !== roomEpoch) return;
        invite = claim;
        roomId = resolved.roomId;
        creatorKeyId = currentCreatorKeyId;
        admission = createAdmission({
          role: 'guest',
          identity: currentIdentity,
          invite: claim,
          emitProof: async (proof) => {
            if (epoch === roomEpoch) {
              const currentConnection = signaling;
              await currentConnection?.send({ type: 'proof', token: proof });
            }
          },
        });
        await connection.send({
          type: 'join',
          roomId: claim.roomId,
          inviteId: claim.inviteId,
          publicKey: currentIdentity.publicKey,
        });
        if (epoch !== roomEpoch) return;
        startLiveness();
        resolveEnter();
      } else {
        await connection.send({
          type: 'open',
          publicKey: currentIdentity.publicKey,
        });
      }
    })().catch((error: unknown) => {
      if (epoch === roomEpoch) rejectEnter(error);
    });
    return ready;
  };

  const restore = async (saved: SavedRoom, nextInvite: InviteLink | null): Promise<void> => {
    if (view.state !== 'idle' && view.state !== 'ended') throw new Error('room session is already active');
    const creator = saved.role === 'creator';
    const decoded = creator && saved.link ? await decodeInvite(new URL(saved.link).hash) : nextInvite;
    if (!decoded || (!creator && (!saved.claim || !saved.credential))) throw new Error('saved room is unusable');
    const link = await resolveInvite(decoded, saved.roomId, saved.creatorKey);
    const epoch = ++roomEpoch;
    const restoredIdentity = await importIdentity(saved.key);
    const restoredCreatorKeyId = await keyId(link.creatorKey);
    const memberOf = async (credential: string): Promise<MemberFrame> => {
      const member = await verifyFrame(credential, link.creatorKey);
      if (member.type !== 'member' || member.roomId !== saved.roomId) throw new Error('saved room is unusable');
      return member;
    };
    const self = creator ? undefined : await memberOf(saved.credential!);
    const members = await Promise.all(
      saved.members.map(async (entry) => ({ ...entry, member: await memberOf(entry.credential) })),
    );
    if (epoch !== roomEpoch) return;
    if (creator ? restoredIdentity.keyId !== restoredCreatorKeyId : self?.guestKeyId !== restoredIdentity.keyId) {
      throw new Error('saved room is unusable');
    }
    roomTerminal = false;
    relayCredentialGrant = undefined;
    identity = restoredIdentity;
    savedKey = saved.key;
    role = saved.role;
    roomId = saved.roomId;
    creatorKeyId = restoredCreatorKeyId;
    rosterRevision = saved.revision + 1;
    highestOrder = saved.order;
    openingSealed = saved.openingSealed;
    nicknames.clear();
    for (const [memberId, nickname] of Object.entries(saved.nicknames ?? {})) {
      try {
        nicknames.set(memberId, validateNickname(nickname));
      } catch {
        // A damaged name falls back to the signed alias.
      }
    }
    openingMessage = '';
    openingTranscriptAdded = false;
    restoring = true;
    iceServers = [...initialIceServers];
    participants.set(creatorKeyId, {
      memberId: creatorKeyId,
      keyId: creatorKeyId,
      role: 'creator',
      alias: hostName(creatorKeyId),
      publicKey: link.creatorKey,
      presence: creator ? 'online' : 'offline',
      ...(creator ? {} : { connectionId: unknownConnection }),
    });
    if (self) {
      invite = { ...link, inviteId: saved.claim! };
      localMember = self;
      localReservationId = self.reservationId;
      creatorConnectionId = unknownConnection;
      participants.set(identity.keyId, {
        memberId: self.memberId,
        keyId: identity.keyId,
        role: 'guest',
        alias: self.alias,
        credential: saved.credential,
        publicKey: identity.publicKey,
        connectionId: unknownConnection,
        reservationId: self.reservationId,
        presence: 'pending',
      });
    } else {
      inviteUrl = saved.link;
      currentInviteId = link.inviteId;
      restoredLink = link;
    }
    for (const { member, credential, publicKey, left } of members) {
      participants.set(member.guestKeyId, {
        memberId: member.memberId,
        keyId: member.guestKeyId,
        role: 'guest',
        alias: member.alias,
        credential,
        publicKey,
        reservationId: member.reservationId,
        presence: 'offline',
        ...(left ? {} : { connectionId: unknownConnection }),
      });
      if (!creator || left) continue;
      reservations.set(member.guestKeyId, {
        inviteId: member.inviteId,
        guestKeyId: member.guestKeyId,
        reservationId: member.reservationId,
        connectionId: unknownConnection,
        token: '',
      });
      welcomeByGuest.set(member.guestKeyId, { credential, openingMessage: '' });
    }
    view = { ...view, role, transcript: [] };
    setState('reconnecting');
    startLiveness();
    void reconnectSignaling();
  };

  const leave = async (): Promise<void> => {
    if (roomTerminal) return;
    const epoch = roomEpoch;
    try {
      if (!identity || !roomId || !role) {
        return;
      }
      if (role === 'creator') {
        const frame = {
          v: 1 as const,
          type: 'room-end' as const,
          roomId,
          creatorKeyId: identity.keyId,
        };
        const credential = await signFrame(identity, frame);
        for (const peer of peers.values()) {
          peer.send({ ...frame, credential });
        }
        try {
          await signaling?.send({
            type: 'signal',
            token: credential,
          });
        } catch {
          // The authenticated data-channel closure remains authoritative.
        }
        return;
      }
      const creator = creatorKeyId ? peers.get(peerKey(identity.keyId, creatorKeyId)) : undefined;
      const memberId = localMember?.memberId;
      if (creator && memberId) {
        const frame = {
          v: 1 as const,
          type: 'guest-leave' as const,
          roomId,
          guestKeyId: identity.keyId,
          memberId,
        };
        creator.send({
          ...frame,
          credential: await signFrame(identity, frame),
        });
      }
      try {
        await signaling?.send({ type: 'leave' });
      } catch {
        // Local terminal cleanup is independent of signaling availability.
      }
    } finally {
      if (epoch === roomEpoch && !roomTerminal) terminal();
    }
  };

  return {
    enter,
    subscribe(listener) {
      listeners.add(listener);
      listener(view);
      return () => listeners.delete(listener);
    },
    invite() {
      if (role !== 'creator' || !admission) {
        throw new Error('only the creator can create invitations');
      }
      if (!inviteUrl) throw new Error('the room is not open yet');
      return { url: inviteUrl };
    },
    async replaceInvite() {
      if (role !== 'creator' || !admission) {
        throw new Error('only the creator can create invitations');
      }
      return { url: await makeInvite() };
    },
    restore,
    closing() {
      void signaling?.send({ type: 'closing' }).catch(() => {});
    },
    wake() {
      if (!inRoom(view.state)) return;
      // Two missed heartbeats are enough after a pause.
      if (!signaling || (heartbeatAt !== undefined && currentTime() - heartbeatAt > 12_000)) reconnectNow();
      tickLiveness();
    },
    leave,
    send,
    uploadImage,
    markViewed,
    setTyping,
    setNickname,
    react,
    view() {
      return view;
    },
    diagnostics() {
      return {
        state: view.state,
        server: signaling ? 'connected' : 'disconnected',
        waitingMessages: outgoing.size + pendingSends.size,
        people: [...participants.values()]
          .filter((participant) => participant.keyId !== identity?.keyId && !hasLeft(participant))
          .map((participant) => {
            const peer = peers.get(peerKey(identity?.keyId ?? '', participant.keyId));
            const heard = liveness.get(participant.keyId)?.lastReceivedAt;
            return {
              alias: participant.alias,
              presence: participant.presence,
              transport: peer?.transportState ?? 'none',
              relayed: peer?.relayVerified ?? false,
              attempts: pairAttempts.get(participant.keyId)?.count ?? 1,
              ...(peer?.ready && heard !== undefined
                ? { lastHeardSeconds: Math.round((currentTime() - heard) / 1000) }
                : {}),
            };
          }),
        events: [...connectionEvents],
      };
    },
  };
}
