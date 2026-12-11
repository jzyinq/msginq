import {
  asBuffer,
  decodeBase64Url,
  encodeBase64Url,
  encodeUtf8,
  getCrypto,
  isRecord,
  keyId,
  parseJsonUtf8,
  requireExactKeys,
  requireIdentifier,
  requireKeyId,
  requireText,
  validatePublicJwk,
} from './invite';
import type { Identity } from './invite';
import { isReactionEmoji } from './emoji';

export interface JoinChallengeFrame {
  readonly v: 1;
  readonly type: 'join-challenge';
  readonly roomId: string;
  readonly inviteId: string;
  readonly challengeId: string;
  readonly guestKeyId: string;
}

export interface SeatReservationFrame {
  readonly v: 1;
  readonly type: 'seat-reservation';
  readonly roomId: string;
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly reservationId: string;
}

export interface MemberFrame {
  readonly v: 1;
  readonly type: 'member';
  readonly roomId: string;
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly memberId: string;
  readonly alias: string;
  readonly reservationId: string;
}

export interface WelcomeFrame {
  readonly v: 1;
  readonly type: 'welcome';
  readonly roomId: string;
  readonly credential: string;
  readonly openingMessage: string;
}

export interface AudienceRequestFrame {
  readonly v: 1;
  readonly type: 'audience-request';
  readonly roomId: string;
  readonly messageId: string;
}
export interface AudienceAssignmentFrame {
  readonly v: 1;
  readonly type: 'audience-assignment';
  readonly roomId: string;
  readonly messageId: string;
  readonly recipients: readonly string[];
  /** The message's place in the conversation, chosen by the creator. */
  readonly order: number;
}
export interface AudienceRejectedFrame {
  readonly v: 1;
  readonly type: 'audience-rejected';
  readonly roomId: string;
  readonly messageId: string;
  readonly reason: 'audience-capacity';
}
/**
 * A message signed by its author, so that anyone in the room can pass it on to
 * the people it was written for.
 */
export interface ChatFrame {
  readonly v: 1;
  readonly type: 'chat';
  readonly roomId: string;
  readonly messageId: string;
  readonly authorMemberId: string;
  /** Member IDs. Empty only for the opening message, which is for everyone. */
  readonly recipients: readonly string[];
  readonly order: number;
  readonly text: string;
}
export interface ChatMessageFrame {
  readonly v: 1;
  readonly type: 'chat-message';
  readonly roomId: string;
  /** The signed chat frame. */
  readonly token: string;
  /** The author's creator-signed membership. Absent for the creator. */
  readonly author?: { readonly credential: string; readonly publicKey: JsonWebKey };
}
/**
 * One person's reaction to a message, signed so that anyone who can see the
 * message can pass it on. The newest `at` for a person and emoji wins.
 */
export interface ReactionFrame {
  readonly v: 1;
  readonly type: 'reaction';
  readonly roomId: string;
  readonly messageId: string;
  readonly reactorMemberId: string;
  readonly emoji: string;
  /** Added, or taken back. */
  readonly on: boolean;
  /** Milliseconds since 1970, by the reactor's clock. */
  readonly at: number;
}
export interface ReactionMessageFrame {
  readonly v: 1;
  readonly type: 'reaction-message';
  readonly roomId: string;
  /** The signed reaction frame. */
  readonly token: string;
  /** The reactor's creator-signed membership. Absent for the creator. */
  readonly author?: { readonly credential: string; readonly publicKey: JsonWebKey };
}
/** The most different emoji on one message. */
export const maxReactionKinds = 10;
/** The most reactions in a room, counting only those that are on. */
export const maxRoomReactions = 256;

/** Asks for messages the sender is entitled to but does not have. */
export interface SyncRequestFrame {
  readonly v: 1;
  readonly type: 'sync-request';
  readonly roomId: string;
  readonly known: readonly string[];
}
export interface SyncDoneFrame {
  readonly v: 1;
  readonly type: 'sync-done';
  readonly roomId: string;
}

export const maxMessageOrder = 1_000_000;
export const maxSyncKnown = 1_000;
function requireRecipients(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > maxRosterMembers) invalid('invalid audience recipients');
  const recipients = value.map((id) => requireIdentifier(id, 'recipient member ID'));
  if (new Set(recipients).size !== recipients.length) invalid('duplicate audience recipient');
  return recipients;
}

function requireMessageOrder(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maxMessageOrder) invalid('invalid message order');
  return value;
}

export function validateChatText(value: unknown): string {
  // Line breaks and tabs are ordinary message content, such as pasted code.
  if (typeof value !== 'string' || value.length === 0 || encodeUtf8(value).byteLength > 8192 ||
      /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)) {
    invalid('invalid chat text');
  }
  return value;
}
/**
 * Separates the messages that make up the opening: everything the creator
 * wrote before anyone joined. A control character no message may contain, so
 * a message's own line breaks stay inside it.
 */
export const openingSeparator = '\u001e';
export function validateOpeningMessage(value: unknown): string {
  if (typeof value !== 'string' || encodeUtf8(value).byteLength > 8192 ||
      /[\u0000-\u0008\u000b-\u001d\u001f\u007f]/u.test(value)) {
    invalid('invalid welcome opening message');
  }
  return value;
}
export interface ReceiptFrame {
  readonly v: 1;
  readonly type: 'receipt';
  readonly roomId: string;
  readonly messageId: string;
  readonly authorMemberId: string;
  readonly status: 'delivered' | 'viewed';
}
export interface TypingFrame {
  readonly v: 1;
  readonly type: 'typing';
  readonly roomId: string;
  readonly typing: boolean;
}
/**
 * The name a member chose for themself, sent straight to each peer. It is only
 * a label: the member ID still says who someone is.
 */
export interface NicknameFrame {
  readonly v: 1;
  readonly type: 'nickname';
  readonly roomId: string;
  readonly nickname: string;
}

export const maxNicknameLength = 24;
/** Trims the name and rejects empty, overlong or control-character names. */
export function validateNickname(value: unknown): string {
  if (typeof value !== 'string') invalid('invalid nickname');
  const nickname = value.trim().replace(/\s+/gu, ' ');
  if (nickname.length === 0 || [...nickname].length > maxNicknameLength ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(nickname)) {
    invalid('invalid nickname');
  }
  return nickname;
}

export interface OfferFrame {
  readonly v: 1;
  readonly type: 'offer';
  readonly roomId: string;
  readonly attemptId: string;
  readonly fromKeyId: string;
  readonly toKeyId: string;
  readonly fromConnectionId: string;
  readonly toConnectionId: string;
  readonly sdp: string;
}

export interface AnswerFrame {
  readonly v: 1;
  readonly type: 'answer';
  readonly roomId: string;
  readonly attemptId: string;
  readonly fromKeyId: string;
  readonly toKeyId: string;
  readonly fromConnectionId: string;
  readonly toConnectionId: string;
  readonly offerHash: string;
  readonly sdp: string;
}

export interface RoomEndFrame {
  readonly v: 1;
  readonly type: 'room-end';
  readonly roomId: string;
  readonly creatorKeyId: string;
}

export interface RosterMemberFrame {
  readonly memberId: string;
  readonly keyId: string;
  readonly role: 'guest';
  readonly alias: string;
  readonly connectionId: string;
  readonly credential: string;
  readonly publicKey: JsonWebKey;
}

export interface RosterFrame {
  readonly v: 1;
  readonly type: 'roster';
  readonly roomId: string;
  readonly creatorKeyId: string;
  readonly revision: number;
  readonly members: readonly RosterMemberFrame[];
}

export interface RosterDataFrame {
  readonly v: 1;
  readonly type: 'roster';
  readonly roomId: string;
  readonly creatorKeyId: string;
  readonly revision: number;
  readonly credential: string;
}

export interface GuestLeaveFrame {
  readonly v: 1;
  readonly type: 'guest-leave';
  readonly roomId: string;
  readonly guestKeyId: string;
  readonly memberId: string;
}

export interface GuestLeaveDataFrame extends GuestLeaveFrame {
  readonly credential: string;
}

export interface LivenessChallengeFrame {
  readonly v: 1;
  readonly type: 'liveness-challenge';
  readonly roomId: string;
  readonly fromKeyId: string;
  readonly toKeyId: string;
  readonly nonce: string;
}

export interface LivenessChallengeDataFrame extends LivenessChallengeFrame {
  readonly credential: string;
}

export interface LivenessResponseFrame {
  readonly v: 1;
  readonly type: 'liveness-response';
  readonly roomId: string;
  readonly fromKeyId: string;
  readonly toKeyId: string;
  readonly nonce: string;
}

export interface LivenessResponseDataFrame extends LivenessResponseFrame {
  readonly credential: string;
}

export interface SignedRoomEndDataFrame extends RoomEndFrame {
  readonly credential: string;
}

export interface SocketAuthFrame {
  readonly v: 1;
  readonly type: 'socket-auth';
  readonly roomId: string;
  readonly connectionId: string;
  readonly challengeId: string;
  readonly keyId: string;
  readonly role: 'creator' | 'guest';
}

export type SignedFrame =
  | ChatFrame
  | ReactionFrame
  | JoinChallengeFrame
  | SeatReservationFrame
  | MemberFrame
  | WelcomeFrame
  | OfferFrame
  | AnswerFrame
  | RoomEndFrame
  | RosterFrame
  | GuestLeaveFrame
  | LivenessChallengeFrame
  | LivenessResponseFrame
  | SocketAuthFrame;

export type SignalFrame =
  | JoinChallengeFrame
  | SeatReservationFrame
  | OfferFrame
  | AnswerFrame
  | RoomEndFrame
  | SocketAuthFrame;

export type DataFrame =
  | AudienceRequestFrame
  | AudienceAssignmentFrame
  | AudienceRejectedFrame
  | ChatMessageFrame
  | ReactionMessageFrame
  | SyncRequestFrame
  | SyncDoneFrame
  | ReceiptFrame
  | TypingFrame
  | NicknameFrame
  | MemberFrame
  | WelcomeFrame
  | RoomEndFrame
  | SignedRoomEndDataFrame
  | RosterDataFrame
  | GuestLeaveDataFrame
  | LivenessChallengeDataFrame
  | LivenessResponseDataFrame;

interface CompactJws {
  readonly signingInput: Uint8Array;
  readonly payload: Uint8Array;
  readonly signature: Uint8Array;
}

const es256Header = encodeBase64Url(encodeUtf8('{"alg":"ES256"}'));
const hs256Header = encodeBase64Url(encodeUtf8('{"alg":"HS256"}'));
const maxCompactTokenBytes = 256 * 1024;
const maxSdpBytes = 128 * 1024;
const maxWelcomeCredentialBytes = 16 * 1024;
const maxControlCredentialBytes = 64 * 1024;
/** The most people a room holds, its creator included. */
export const maxRoomSize = 12;
const maxRosterMembers = maxRoomSize - 1;

function invalid(message: string): never {
  throw new TypeError(message);
}

function requireCompactTokenSize(
  headerSegment: string,
  payloadSegment: string,
  signatureBytes: number,
): void {
  const signatureSegmentBytes = Math.ceil((signatureBytes * 4) / 3);
  const tokenBytes =
    encodeUtf8(`${headerSegment}.${payloadSegment}`).byteLength +
    1 +
    signatureSegmentBytes;
  if (tokenBytes > maxCompactTokenBytes) {
    invalid('compact JWS exceeds size limit');
  }
}

function parseJson(value: Uint8Array, field: string): unknown {
  try {
    return parseJsonUtf8(value);
  } catch {
    return invalid(`invalid ${field} JSON`);
  }
}

function parseCompactJws(
  token: string,
  expectedAlgorithm: 'ES256' | 'HS256',
  signatureLength: number,
): CompactJws {
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    encodeUtf8(token).byteLength > maxCompactTokenBytes
  ) {
    return invalid('invalid compact JWS');
  }

  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) {
    return invalid('invalid compact JWS');
  }

  const [headerSegment, payloadSegment, signatureSegment] = segments;
  const header = parseJson(decodeBase64Url(headerSegment), 'JWS header');
  if (!isRecord(header)) {
    return invalid('invalid JWS header');
  }
  requireExactKeys(header, ['alg']);
  if (header.alg !== expectedAlgorithm) {
    return invalid('unsupported JWS algorithm');
  }

  const payload = decodeBase64Url(payloadSegment);
  const signature = decodeBase64Url(signatureSegment);
  if (signature.byteLength !== signatureLength) {
    return invalid('invalid JWS signature');
  }

  return {
    signingInput: encodeUtf8(`${headerSegment}.${payloadSegment}`),
    payload,
    signature,
  };
}

function commonFrame(
  input: Record<string, unknown>,
  type: string,
  fields: readonly string[],
): { roomId: string } {
  requireExactKeys(input, ['v', 'type', 'roomId', ...fields]);
  if (input.v !== 1 || input.type !== type) {
    invalid('invalid frame version or type');
  }
  return {
    roomId: requireIdentifier(input.roomId, 'room ID'),
  };
}

function parseSignedFrame(input: unknown): SignedFrame {
  if (!isRecord(input)) {
    return invalid('frame must be an object');
  }
  if (typeof input.type !== 'string') {
    return invalid('frame type is required');
  }

  switch (input.type) {
    case 'join-challenge': {
      const { roomId } = commonFrame(input, 'join-challenge', [
        'inviteId',
        'challengeId',
        'guestKeyId',
      ]);
      return {
        v: 1,
        type: 'join-challenge',
        roomId,
        inviteId: requireIdentifier(input.inviteId, 'invite ID'),
        challengeId: requireIdentifier(input.challengeId, 'challenge ID'),
        guestKeyId: requireKeyId(input.guestKeyId, 'guest key ID'),
      };
    }
    case 'seat-reservation': {
      const { roomId } = commonFrame(input, 'seat-reservation', [
        'inviteId',
        'guestKeyId',
        'reservationId',
      ]);
      return {
        v: 1,
        type: 'seat-reservation',
        roomId,
        inviteId: requireIdentifier(input.inviteId, 'invite ID'),
        guestKeyId: requireKeyId(input.guestKeyId, 'guest key ID'),
        reservationId: requireIdentifier(input.reservationId, 'reservation ID'),
      };
    }
    case 'member': {
      const { roomId } = commonFrame(input, 'member', [
        'inviteId',
        'guestKeyId',
        'memberId',
        'alias',
        'reservationId',
      ]);
      return {
        v: 1,
        type: 'member',
        roomId,
        inviteId: requireIdentifier(input.inviteId, 'invite ID'),
        guestKeyId: requireKeyId(input.guestKeyId, 'guest key ID'),
        memberId: requireIdentifier(input.memberId, 'member ID'),
        alias: requireText(input.alias, 'alias', 128),
        reservationId: requireIdentifier(input.reservationId, 'reservation ID'),
      };
    }
    case 'welcome': {
      const { roomId } = commonFrame(input, 'welcome', [
        'credential',
        'openingMessage',
      ]);
      const credential = requireText(
        input.credential,
        'welcome credential',
        maxWelcomeCredentialBytes,
      );
      parseCompactJws(credential, 'ES256', 64);
      const openingMessage = validateOpeningMessage(input.openingMessage);
      return {
        v: 1,
        type: 'welcome',
        roomId,
        credential,
        openingMessage,
      };
    }
    case 'roster': {
      const { roomId } = commonFrame(input, 'roster', [
        'creatorKeyId',
        'revision',
        'members',
      ]);
      const creatorKeyId = requireKeyId(input.creatorKeyId, 'creator key ID');
      if (
        !Number.isSafeInteger(input.revision) ||
        (input.revision as number) < 0
      ) {
        invalid('invalid roster revision');
      }
      if (
        !Array.isArray(input.members) ||
        input.members.length > maxRosterMembers
      ) {
        invalid('invalid roster members');
      }
      const members: RosterMemberFrame[] = [];
      for (const value of input.members) {
        if (!isRecord(value)) {
          invalid('invalid roster member');
        }
        requireExactKeys(value, [
          'memberId',
          'keyId',
          'role',
          'alias',
          'connectionId',
          'credential',
          'publicKey',
        ]);
        if (value.role !== 'guest') {
          invalid('invalid roster member role');
        }
        const credential = requireText(
          value.credential,
          'roster member credential',
          maxWelcomeCredentialBytes,
        );
        parseCompactJws(credential, 'ES256', 64);
        members.push({
          memberId: requireIdentifier(value.memberId, 'roster member ID'),
          keyId: requireKeyId(value.keyId, 'roster member key ID'),
          role: 'guest',
          alias: requireText(value.alias, 'roster member alias', 128),
          connectionId: requireIdentifier(
            value.connectionId,
            'roster member connection ID',
          ),
          credential,
          publicKey: validatePublicJwk(value.publicKey),
        });
      }
      return {
        v: 1,
        type: 'roster',
        roomId,
        creatorKeyId,
        revision: input.revision as number,
        members,
      };
    }
    case 'guest-leave': {
      const { roomId } = commonFrame(input, 'guest-leave', [
        'guestKeyId',
        'memberId',
      ]);
      return {
        v: 1,
        type: 'guest-leave',
        roomId,
        guestKeyId: requireKeyId(input.guestKeyId, 'guest key ID'),
        memberId: requireIdentifier(input.memberId, 'member ID'),
      };
    }
    case 'liveness-challenge': {
      const { roomId } = commonFrame(input, 'liveness-challenge', [
        'fromKeyId',
        'toKeyId',
        'nonce',
      ]);
      return {
        v: 1,
        type: 'liveness-challenge',
        roomId,
        fromKeyId: requireKeyId(input.fromKeyId, 'liveness sender key ID'),
        toKeyId: requireKeyId(input.toKeyId, 'liveness recipient key ID'),
        nonce: requireIdentifier(input.nonce, 'liveness nonce'),
      };
    }
    case 'liveness-response': {
      const { roomId } = commonFrame(input, 'liveness-response', [
        'fromKeyId',
        'toKeyId',
        'nonce',
      ]);
      return {
        v: 1,
        type: 'liveness-response',
        roomId,
        fromKeyId: requireKeyId(input.fromKeyId, 'liveness sender key ID'),
        toKeyId: requireKeyId(input.toKeyId, 'liveness recipient key ID'),
        nonce: requireIdentifier(input.nonce, 'liveness nonce'),
      };
    }
    case 'offer': {
      const { roomId } = commonFrame(input, 'offer', [
        'attemptId',
        'fromKeyId',
        'toKeyId',
        'fromConnectionId',
        'toConnectionId',
        'sdp',
      ]);
      return {
        v: 1,
        type: 'offer',
        roomId,
        attemptId: requireIdentifier(input.attemptId, 'attempt ID'),
        fromKeyId: requireKeyId(input.fromKeyId, 'sender key ID'),
        toKeyId: requireKeyId(input.toKeyId, 'recipient key ID'),
        fromConnectionId: requireIdentifier(
          input.fromConnectionId,
          'sender connection ID',
        ),
        toConnectionId: requireIdentifier(
          input.toConnectionId,
          'recipient connection ID',
        ),
        sdp: requireText(input.sdp, 'SDP', maxSdpBytes, true),
      };
    }
    case 'answer': {
      const { roomId } = commonFrame(input, 'answer', [
        'attemptId',
        'fromKeyId',
        'toKeyId',
        'fromConnectionId',
        'toConnectionId',
        'offerHash',
        'sdp',
      ]);
      const offerHash = requireText(input.offerHash, 'offer hash', 64);
      let hash: Uint8Array;
      try {
        hash = decodeBase64Url(offerHash);
      } catch {
        return invalid('invalid offer hash');
      }
      if (hash.byteLength !== 32) {
        return invalid('invalid offer hash');
      }
      return {
        v: 1,
        type: 'answer',
        roomId,
        attemptId: requireIdentifier(input.attemptId, 'attempt ID'),
        fromKeyId: requireKeyId(input.fromKeyId, 'sender key ID'),
        toKeyId: requireKeyId(input.toKeyId, 'recipient key ID'),
        fromConnectionId: requireIdentifier(
          input.fromConnectionId,
          'sender connection ID',
        ),
        toConnectionId: requireIdentifier(
          input.toConnectionId,
          'recipient connection ID',
        ),
        offerHash,
        sdp: requireText(input.sdp, 'SDP', maxSdpBytes, true),
      };
    }
    case 'room-end': {
      const { roomId } = commonFrame(input, 'room-end', ['creatorKeyId']);
      return {
        v: 1,
        type: 'room-end',
        roomId,
        creatorKeyId: requireKeyId(input.creatorKeyId, 'creator key ID'),
      };
    }
    case 'chat': {
      const { roomId } = commonFrame(input, 'chat', ['messageId', 'authorMemberId', 'recipients', 'order', 'text']);
      return {
        v: 1,
        type: 'chat',
        roomId,
        messageId: requireIdentifier(input.messageId, 'message ID'),
        authorMemberId: requireIdentifier(input.authorMemberId, 'author member ID'),
        recipients: requireRecipients(input.recipients),
        order: requireMessageOrder(input.order),
        // The opening joins several messages, so it may hold their separator.
        text: typeof input.messageId === 'string' && input.messageId.startsWith('opening:') && input.text !== ''
          ? validateOpeningMessage(input.text) : validateChatText(input.text),
      };
    }
    case 'reaction': {
      const { roomId } = commonFrame(input, 'reaction', ['messageId', 'reactorMemberId', 'emoji', 'on', 'at']);
      if (!isReactionEmoji(input.emoji)) invalid('invalid reaction emoji');
      if (typeof input.on !== 'boolean') invalid('invalid reaction state');
      if (typeof input.at !== 'number' || !Number.isSafeInteger(input.at) || input.at < 0) invalid('invalid reaction time');
      return {
        v: 1,
        type: 'reaction',
        roomId,
        messageId: requireIdentifier(input.messageId, 'message ID'),
        reactorMemberId: requireIdentifier(input.reactorMemberId, 'reactor member ID'),
        emoji: input.emoji,
        on: input.on,
        at: input.at,
      };
    }
    case 'socket-auth': {
      const { roomId } = commonFrame(input, 'socket-auth', [
        'connectionId',
        'challengeId',
        'keyId',
        'role',
      ]);
      if (input.role !== 'creator' && input.role !== 'guest') {
        invalid('invalid socket role');
      }
      return {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: requireIdentifier(input.connectionId, 'connection ID'),
        challengeId: requireIdentifier(input.challengeId, 'challenge ID'),
        keyId: requireKeyId(input.keyId, 'socket key ID'),
        role: input.role,
      };
    }
    default:
      return invalid('unsupported frame type');
  }
}

export function parseSignal(input: unknown): SignalFrame {
  if (isRecord(input) && (
    input.type === 'audience-request' || input.type === 'audience-assignment' || input.type === 'audience-rejected' ||
    input.type === 'chat-message' || input.type === 'reaction-message' || input.type === 'sync-request' || input.type === 'sync-done' || input.type === 'receipt' || input.type === 'typing' ||
    input.type === 'nickname'
  )) return invalid('data-channel frame in signaling input');
  const frame = parseSignedFrame(input);
  if (
    frame.type === 'chat' ||
    frame.type === 'reaction' ||
    frame.type === 'member' ||
    frame.type === 'welcome' ||
    frame.type === 'roster' ||
    frame.type === 'guest-leave' ||
    frame.type === 'liveness-challenge' ||
    frame.type === 'liveness-response'
  ) {
    return invalid('data-channel frame in signaling input');
  }
  return frame;
}

function parseDataEnvelope(input: Record<string, unknown>): DataFrame | undefined {
  const type = input.type;
  if (
    type !== 'room-end' &&
    type !== 'roster' &&
    type !== 'guest-leave' &&
    type !== 'liveness-challenge' &&
    type !== 'liveness-response'
  ) {
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(input, 'credential')) {
    return undefined;
  }
  const credential = requireText(
    input.credential,
    'control credential',
    maxControlCredentialBytes,
  );
  parseCompactJws(credential, 'ES256', 64);
  if (type === 'room-end') {
    const { roomId } = commonFrame(input, 'room-end', [
      'creatorKeyId',
      'credential',
    ]);
    return {
      v: 1,
      type: 'room-end',
      roomId,
      creatorKeyId: requireKeyId(input.creatorKeyId, 'creator key ID'),
      credential,
    };
  }
  if (type === 'roster') {
    const { roomId } = commonFrame(input, 'roster', [
      'creatorKeyId',
      'revision',
      'credential',
    ]);
    if (
      !Number.isSafeInteger(input.revision) ||
      (input.revision as number) < 0
    ) {
      invalid('invalid roster revision');
    }
    return {
      v: 1,
      type: 'roster',
      roomId,
      creatorKeyId: requireKeyId(input.creatorKeyId, 'creator key ID'),
      revision: input.revision as number,
      credential,
    };
  }
  if (type === 'guest-leave') {
    const { roomId } = commonFrame(input, 'guest-leave', [
      'guestKeyId',
      'memberId',
      'credential',
    ]);
    return {
      v: 1,
      type: 'guest-leave',
      roomId,
      guestKeyId: requireKeyId(input.guestKeyId, 'guest key ID'),
      memberId: requireIdentifier(input.memberId, 'member ID'),
      credential,
    };
  }
  const { roomId } = commonFrame(input, type, [
    'fromKeyId',
    'toKeyId',
    'nonce',
    'credential',
  ]);
  const fromKeyId = requireKeyId(input.fromKeyId, 'liveness sender key ID');
  const toKeyId = requireKeyId(input.toKeyId, 'liveness recipient key ID');
  const nonce = requireIdentifier(input.nonce, 'liveness nonce');
  if (type === 'liveness-challenge') {
    return {
      v: 1,
      type: 'liveness-challenge',
      roomId,
      fromKeyId,
      toKeyId,
      nonce,
      credential,
    };
  }
  return {
    v: 1,
    type: 'liveness-response',
    roomId,
    fromKeyId,
    toKeyId,
    nonce,
    credential,
  };
}

export function parseData(input: unknown): DataFrame {
  if (isRecord(input) && typeof input.type === 'string') {
    const type = input.type;
    if (type === 'chat-message' || type === 'reaction-message') {
      const hasAuthor = Object.prototype.hasOwnProperty.call(input, 'author');
      const { roomId } = commonFrame(input, type, hasAuthor ? ['token', 'author'] : ['token']);
      const token = requireText(input.token, `${type === 'chat-message' ? 'chat' : 'reaction'} token`, maxControlCredentialBytes);
      parseCompactJws(token, 'ES256', 64);
      if (!hasAuthor) return { v: 1, type, roomId, token };
      if (!isRecord(input.author)) invalid('invalid chat author');
      requireExactKeys(input.author, ['credential', 'publicKey']);
      const credential = requireText(input.author.credential, 'author credential', maxWelcomeCredentialBytes);
      parseCompactJws(credential, 'ES256', 64);
      return { v: 1, type, roomId, token, author: { credential, publicKey: validatePublicJwk(input.author.publicKey) } };
    }
    if (type === 'sync-request') {
      const { roomId } = commonFrame(input, type, ['known']);
      if (!Array.isArray(input.known) || input.known.length > maxSyncKnown) invalid('invalid known messages');
      return { v: 1, type, roomId, known: input.known.map((id) => requireIdentifier(id, 'message ID')) };
    }
    if (type === 'sync-done') {
      const { roomId } = commonFrame(input, type, []);
      return { v: 1, type, roomId };
    }
    if (type === 'nickname') {
      const { roomId } = commonFrame(input, type, ['nickname']);
      const nickname = validateNickname(input.nickname);
      if (nickname !== input.nickname) invalid('invalid nickname');
      return { v: 1, type, roomId, nickname };
    }
    if (['audience-request', 'audience-assignment', 'audience-rejected', 'receipt', 'typing'].includes(type)) {
      const { roomId } = commonFrame(input, type, type === 'typing'
        ? ['typing'] : type === 'audience-assignment'
          ? ['messageId', 'recipients', 'order'] : type === 'audience-rejected'
            ? ['messageId', 'reason'] : type === 'receipt'
              ? ['messageId', 'authorMemberId', 'status'] : ['messageId']);
      if (type === 'typing') {
        if (typeof input.typing !== 'boolean') invalid('invalid typing state');
        return { v: 1, type, roomId, typing: input.typing };
      }
      const messageId = requireIdentifier(input.messageId, 'message ID');
      if (type === 'audience-request') return { v: 1, type, roomId, messageId };
      if (type === 'audience-rejected') {
        if (input.reason !== 'audience-capacity') invalid('invalid audience rejection reason');
        return { v: 1, type, roomId, messageId, reason: 'audience-capacity' };
      }
      if (type === 'audience-assignment') {
        return { v: 1, type, roomId, messageId, recipients: requireRecipients(input.recipients), order: requireMessageOrder(input.order) };
      }
      if (type === 'receipt') {
        if (input.status !== 'delivered' && input.status !== 'viewed') invalid('invalid receipt status');
        return { v: 1, type, roomId, messageId, authorMemberId: requireIdentifier(input.authorMemberId, 'author member ID'), status: input.status };
      }
    }
  }
  if (isRecord(input)) {
    const envelope = parseDataEnvelope(input);
    if (envelope) return envelope;
  }
  const frame = parseSignedFrame(input);
  if (
    frame.type !== 'member' &&
    frame.type !== 'welcome' &&
    frame.type !== 'room-end'
  ) {
    return invalid('unsupported data frame type');
  }
  return frame;
}

function identityIsUsable(identity: Identity): void {
  if (
    !identity ||
    typeof identity !== 'object' ||
    !identity.privateKey ||
    identity.privateKey.type !== 'private' ||
    identity.privateKey.algorithm.name !== 'ECDSA' ||
    (identity.privateKey.algorithm as EcKeyAlgorithm).namedCurve !== 'P-256'
  ) {
    invalid('invalid signing identity');
  }
}

export async function signFrame(
  identity: Identity,
  frame: SignedFrame,
): Promise<string> {
  identityIsUsable(identity);
  const expectedKeyId = await keyId(identity.publicKey);
  if (identity.keyId !== expectedKeyId) {
    invalid('identity key ID does not match its public key');
  }

  const normalized = parseSignedFrame(frame);
  const payloadSegment = encodeBase64Url(
    encodeUtf8(JSON.stringify(normalized)),
  );
  requireCompactTokenSize(es256Header, payloadSegment, 64);
  const signingInput = encodeUtf8(`${es256Header}.${payloadSegment}`);
  const signature = new Uint8Array(
    await getCrypto().subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identity.privateKey,
      asBuffer(signingInput),
    ),
  );
  if (signature.byteLength !== 64) {
    invalid('unexpected ES256 signature length');
  }
  return `${es256Header}.${payloadSegment}.${encodeBase64Url(signature)}`;
}

export async function verifyFrame(
  token: string,
  key: JsonWebKey,
): Promise<SignedFrame> {
  const publicKey = validatePublicJwk(key);
  const compact = parseCompactJws(token, 'ES256', 64);
  const frame = parseSignedFrame(parseJson(compact.payload, 'JWS payload'));
  const imported = await getCrypto().subtle.importKey(
    'jwk',
    publicKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const valid = await getCrypto().subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    imported,
    asBuffer(compact.signature),
    asBuffer(compact.signingInput),
  );
  if (!valid) {
    invalid('invalid frame signature');
  }
  return frame;
}

interface JoinProofPayload {
  readonly v: 1;
  readonly type: 'join-proof';
  readonly roomId: string;
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly challengeToken: string;
}

function parseChallengeToken(token: string): JoinChallengeFrame {
  const compact = parseCompactJws(token, 'ES256', 64);
  const frame = parseSignedFrame(parseJson(compact.payload, 'challenge payload'));
  if (frame.type !== 'join-challenge') {
    invalid('challenge token is not a join challenge');
  }
  return frame;
}

function parseJoinProof(
  token: string,
): { readonly compact: CompactJws; readonly payload: JoinProofPayload } {
  const compact = parseCompactJws(token, 'HS256', 32);
  const input = parseJson(compact.payload, 'proof payload');
  if (!isRecord(input)) {
    return invalid('invalid proof payload');
  }
  requireExactKeys(input, [
    'v',
    'type',
    'roomId',
    'inviteId',
    'guestKeyId',
    'challengeToken',
  ]);
  if (input.v !== 1 || input.type !== 'join-proof') {
    return invalid('invalid proof payload');
  }
  return {
    compact,
    payload: {
      v: 1,
      type: 'join-proof',
      roomId: requireIdentifier(input.roomId, 'room ID'),
      inviteId: requireIdentifier(input.inviteId, 'invite ID'),
      guestKeyId: requireKeyId(input.guestKeyId, 'guest key ID'),
      challengeToken: requireText(
        input.challengeToken,
        'challenge token',
        maxCompactTokenBytes,
      ),
    },
  };
}

async function hmacKey(
  secret: Uint8Array,
  usage: 'sign' | 'verify',
): Promise<CryptoKey> {
  if (secret.byteLength !== 32) {
    invalid('invite secret must be 32 bytes');
  }
  return getCrypto().subtle.importKey(
    'raw',
    asBuffer(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/**
 * Creates the guest's HS256 proof for a creator-issued challenge.
 *
 * This helper deliberately does not authenticate the ES256 challenge
 * signature: the guest must first call `verifyFrame(challengeToken,
 * pinnedCreatorKey)`. The creator must later call `verifyInviteProof` with
 * the exact pending challenge token it issued.
 */
export async function proveInvite(
  secret: Uint8Array,
  challengeToken: string,
  guestKeyId: string,
): Promise<string> {
  if (!(secret instanceof Uint8Array) || secret.byteLength !== 32) {
    invalid('invite secret must be 32 bytes');
  }
  const challenge = parseChallengeToken(challengeToken);
  const guestId = requireKeyId(guestKeyId, 'guest key ID');
  if (challenge.guestKeyId !== guestId) {
    invalid('guest key ID does not match challenge');
  }

  const payload: JoinProofPayload = {
    v: 1,
    type: 'join-proof',
    roomId: challenge.roomId,
    inviteId: challenge.inviteId,
    guestKeyId: guestId,
    challengeToken,
  };
  const payloadSegment = encodeBase64Url(
    encodeUtf8(JSON.stringify(payload)),
  );
  requireCompactTokenSize(hs256Header, payloadSegment, 32);
  const signingInput = encodeUtf8(`${hs256Header}.${payloadSegment}`);
  const key = await hmacKey(secret, 'sign');
  const signature = new Uint8Array(
    await getCrypto().subtle.sign('HMAC', key, asBuffer(signingInput)),
  );
  return `${hs256Header}.${payloadSegment}.${encodeBase64Url(signature)}`;
}

/**
 * Verifies a proof against the creator's stored pending challenge token.
 *
 * The caller remains responsible for validating that `challengeToken` was
 * signed by the pinned creator with `verifyFrame` before using this result.
 */
export async function verifyInviteProof(
  secret: Uint8Array,
  proof: string,
  challengeToken: string,
  guestKeyId: string,
): Promise<boolean> {
  try {
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 32) {
      return false;
    }
    const challenge = parseChallengeToken(challengeToken);
    const guestId = requireKeyId(guestKeyId, 'guest key ID');
    const parsed = parseJoinProof(proof);
    if (
      parsed.payload.challengeToken !== challengeToken ||
      parsed.payload.roomId !== challenge.roomId ||
      parsed.payload.inviteId !== challenge.inviteId ||
      parsed.payload.guestKeyId !== guestId ||
      challenge.guestKeyId !== guestId
    ) {
      return false;
    }

    const key = await hmacKey(secret, 'verify');
    return await getCrypto().subtle.verify(
      'HMAC',
      key,
      asBuffer(parsed.compact.signature),
      asBuffer(parsed.compact.signingInput),
    );
  } catch {
    return false;
  }
}
