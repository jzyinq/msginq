import {
  createInvite as createInviteMaterial,
  parseData,
  proveInvite,
  signFrame,
  verifyFrame,
  verifyInviteProof,
  type Identity,
  type Invite,
  type JoinChallengeFrame,
  type MemberFrame,
} from '@msginq/protocol';

const defaultChallengeLifetimeMs = 15_000;
const defaultBaseUrl = 'https://msg.inq.pm/';
const maxOpenClaims = 64;
const maxJoinsPerRoom = 4096;

export interface ReservationResult {
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly reservationId: string;
  readonly connectionId: string;
  readonly token: string;
}

export interface Welcome {
  readonly credential: string;
  readonly openingMessage: string;
}

export interface CommitContext {
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly reservationId: string;
  readonly connectionId: string;
}

export interface AdmissionOptions {
  readonly role: 'creator' | 'guest';
  readonly identity: Identity;
  readonly roomId?: string;
  readonly invite?: Invite;
  readonly baseUrl?: string;
  /** Read at each commit, so a guest receives the message as it is then. */
  readonly openingMessage?: string;
  /** Creator-side only: the link and guests of a room resumed after a reload. */
  readonly restored?: { readonly link: Invite; readonly guestKeyIds: readonly string[] };
  readonly now?: () => number;
  readonly challengeLifetimeMs?: number;
  readonly generateAlias?: () => string;
  readonly emitProof?: (proof: string) => void | Promise<void>;
  readonly verifyProofContext?: (
    proof: string,
    context: CommitContext,
  ) => boolean | Promise<boolean>;
  readonly isAuthenticatedRelay?: (
    context: CommitContext,
  ) => boolean | Promise<boolean>;
  readonly isSeatApproved?: (
    context: CommitContext,
  ) => boolean | Promise<boolean>;
}

export interface Admission {
  /**
   * Creator-side only: make the room's shared link. Any earlier link stops
   * admitting people; members who already joined are unaffected.
   *
   * Guests present a claim ID: the link's invite ID, optionally followed by
   * "." and a random suffix. One link can therefore admit several people while
   * signaling and the creator still bind each claim to a single guest key.
   */
  createInvite(): Promise<{ url: string; invite: Invite }>;
  acceptProof(proof: string): Promise<ReservationResult>;
  commit(
    inviteId: string,
    guestKeyId: string,
    connectionId?: string,
    prepare?: (welcome: Welcome) => Promise<() => boolean>,
  ): Promise<Welcome>;
  /**
   * Guest-side only: verify the ES256 challenge against the creator key before
   * using the invite secret to produce the HS256 proof.
   */
  acceptChallenge(challengeToken: string): Promise<string>;
  /**
   * Creator-side only: bind a challenge to the exact prospect connection
   * before it is sent through the targeted signaling operation.
   */
  issueChallenge(
    inviteId: string,
    guestKeyId: string,
    connectionId: string,
  ): Promise<string>;
}

interface PendingChallenge {
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly connectionId: string;
  readonly token: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  reservation?: ReservationResult;
}

interface InviteState {
  readonly invite: Invite;
  pending?: PendingChallenge;
  committedGuestKeyId?: string;
  welcome?: Welcome;
}

function invalid(message: string): never {
  throw new TypeError(message);
}

function requireIdentifier(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalid(`invalid ${field}`);
  }
  return value;
}

function randomIdentifier(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) throw new Error('Web Crypto is unavailable');
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function nowMs(now: () => number): number {
  const value = now();
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError('invalid admission clock');
  }
  return value;
}

function ensureCreator(role: AdmissionOptions['role']): void {
  if (role !== 'creator') invalid('creator admission is required');
}

function ensureGuest(role: AdmissionOptions['role']): void {
  if (role !== 'guest') invalid('guest admission is required');
}

function withoutFragment(baseUrl: string): string {
  const hash = baseUrl.indexOf('#');
  return hash < 0 ? baseUrl : baseUrl.slice(0, hash);
}

function defaultAlias(): string {
  return `Guest ${randomIdentifier().slice(0, 8)}`;
}

function serialize<T>(state: { mutation: Promise<void> }, task: () => Promise<T>): Promise<T> {
  const run = state.mutation.then(task, task);
  state.mutation = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function createAdmission(options: AdmissionOptions): Admission {
  if (!options.identity || typeof options.identity !== 'object') {
    invalid('identity is required');
  }
  const now = options.now ?? (() => Date.now());
  const challengeLifetimeMs =
    options.challengeLifetimeMs ?? defaultChallengeLifetimeMs;
  if (
    !Number.isInteger(challengeLifetimeMs) ||
    challengeLifetimeMs <= 0 ||
    challengeLifetimeMs > 120_000
  ) {
    invalid('invalid challenge lifetime');
  }

  let roomId: string;
  if (options.role === 'creator') {
    roomId = requireIdentifier(options.roomId, 'room ID');
  } else {
    if (!options.invite) invalid('invite is required');
    roomId = options.invite.roomId;
  }

  let link: Invite | undefined = options.restored?.link;
  const claims = new Map<string, InviteState>();
  const committedGuestKeys = new Set<string>(options.restored?.guestKeyIds);
  const usedChallengeIds = new Set<string>();
  const challengeAttempts = new Map<string, Promise<string>>();
  const serial = { mutation: Promise.resolve() };

  const createInvite = async (): Promise<{ url: string; invite: Invite }> => {
    ensureCreator(options.role);
    const { invite, fragment } = await createInviteMaterial(roomId, options.identity.publicKey);
    link = invite;
    for (const [claimId, state] of claims) {
      if (!state.committedGuestKeyId) claims.delete(claimId);
    }
    const base = withoutFragment(options.baseUrl ?? defaultBaseUrl);
    return { url: `${base}${fragment}`, invite };
  };

  const openClaim = (claimId: string, guestKeyId: string): InviteState => {
    const existing = claims.get(claimId);
    if (existing) return existing;
    if (!link || (claimId !== link.inviteId && !claimId.startsWith(`${link.inviteId}.`))) {
      throw new Error('invite is unknown');
    }
    if (committedGuestKeys.has(guestKeyId)) throw new Error('guest key has already been used');
    const currentNow = nowMs(now);
    for (const [id, state] of claims) {
      if (!state.committedGuestKeyId && (!state.pending || state.pending.expiresAt <= currentNow)) {
        claims.delete(id);
      }
    }
    if (committedGuestKeys.size >= maxJoinsPerRoom ||
        [...claims.values()].filter((claim) => !claim.committedGuestKeyId).length >= maxOpenClaims) {
      throw new Error('too many join attempts');
    }
    const state: InviteState = { invite: link };
    claims.set(claimId, state);
    return state;
  };

  const issueChallenge = (
    inviteId: string,
    guestKeyId: string,
    connectionId: string,
  ): Promise<string> =>
    serialize(serial, async () => {
      ensureCreator(options.role);
      requireIdentifier(inviteId, 'invite ID');
      requireIdentifier(guestKeyId, 'guest key ID');
      requireIdentifier(connectionId, 'connection ID');
      const state = openClaim(inviteId, guestKeyId);
      if (state.committedGuestKeyId) {
        if (state.committedGuestKeyId === guestKeyId) {
          throw new Error('invite is already committed');
        }
        throw new Error('invite has already been used');
      }
      const current = state.pending;
      const currentNow = nowMs(now);
      if (current && current.expiresAt > currentNow) {
        if (
          current.guestKeyId === guestKeyId &&
          current.connectionId === connectionId &&
          current.reservation
        ) {
          throw new Error('join challenge was already consumed');
        }
        if (
          current.guestKeyId !== guestKeyId ||
          current.connectionId !== connectionId
        ) {
          throw new Error('invite has a pending claim');
        }
        // A second explicit issue is a retry: rotate the challenge so a proof
        // made for a lost delivery can never authorize the new attempt.
      }

      const challenge: JoinChallengeFrame = {
        v: 1,
        type: 'join-challenge',
        roomId,
        inviteId,
        challengeId: randomIdentifier(),
        guestKeyId,
      };
      const token = await signFrame(options.identity, challenge);
      state.pending = {
        inviteId,
        guestKeyId,
        connectionId,
        token,
        issuedAt: currentNow,
        expiresAt: currentNow + challengeLifetimeMs,
      };
      return token;
    });

  const acceptChallenge = async (challengeToken: string): Promise<string> => {
    ensureGuest(options.role);
    const invite = options.invite;
    if (!invite) throw new Error('invite is required');
    const verified = await verifyFrame(challengeToken, invite.creatorKey);
    if (
      verified.type !== 'join-challenge' ||
      verified.roomId !== invite.roomId ||
      verified.inviteId !== invite.inviteId ||
      verified.guestKeyId !== options.identity.keyId
    ) {
      throw new Error('join challenge is not for this invite');
    }
    const existingAttempt = challengeAttempts.get(verified.challengeId);
    if (existingAttempt) {
      return existingAttempt;
    }
    if (usedChallengeIds.has(verified.challengeId)) {
      throw new Error('join challenge was already used');
    }
    const attempt = (async (): Promise<string> => {
      const proof = await proveInvite(
        invite.secret,
        challengeToken,
        options.identity.keyId,
      );
      await options.emitProof?.(proof);
      usedChallengeIds.add(verified.challengeId);
      return proof;
    })();
    challengeAttempts.set(verified.challengeId, attempt);
    try {
      return await attempt;
    } finally {
      if (challengeAttempts.get(verified.challengeId) === attempt) {
        challengeAttempts.delete(verified.challengeId);
      }
    }
  };

  const acceptProof = (proof: string): Promise<ReservationResult> =>
    serialize(serial, async () => {
      ensureCreator(options.role);
      if (typeof proof !== 'string' || proof.length === 0) {
        invalid('proof is required');
      }
      const currentNow = nowMs(now);
      for (const state of claims.values()) {
        const pending = state.pending;
        if (!pending || state.committedGuestKeyId) continue;
        if (pending.expiresAt <= currentNow) {
          state.pending = undefined;
          continue;
        }
        if (pending.reservation) {
          continue;
        }
        const valid = await verifyInviteProof(
          state.invite.secret,
          proof,
          pending.token,
          pending.guestKeyId,
        );
        if (!valid) continue;

        const context: CommitContext = {
          inviteId: pending.inviteId,
          guestKeyId: pending.guestKeyId,
          reservationId: randomIdentifier(),
          connectionId: pending.connectionId,
        };
        if (
          !options.verifyProofContext ||
          !(await options.verifyProofContext(proof, context))
        ) {
          state.pending = undefined;
          throw new Error('proof connection context was not approved');
        }
        const token = await signFrame(options.identity, {
          v: 1,
          type: 'seat-reservation',
          roomId,
          inviteId: context.inviteId,
          guestKeyId: context.guestKeyId,
          reservationId: context.reservationId,
        });
        const reservation: ReservationResult = {
          ...context,
          token,
        };
        pending.reservation = reservation;
        return reservation;
      }
      throw new Error('proof does not match a pending challenge');
    });

  const commit = (
    inviteId: string,
    guestKeyId: string,
    connectionId?: string,
    prepare?: (welcome: Welcome) => Promise<() => boolean>,
  ): Promise<Welcome> =>
    serialize(serial, async () => {
      ensureCreator(options.role);
      requireIdentifier(inviteId, 'invite ID');
      requireIdentifier(guestKeyId, 'guest key ID');
      if (connectionId !== undefined) {
        requireIdentifier(connectionId, 'connection ID');
      }
      const state = claims.get(inviteId);
      if (!state) throw new Error('invite is unknown');
      if (state.committedGuestKeyId) {
        if (state.committedGuestKeyId !== guestKeyId || !state.welcome) {
          throw new Error('invite has already been used');
        }
        const pending = state.pending;
        if (!pending?.reservation) {
          throw new Error('committed invitation has no reservation');
        }
        const context = pending.reservation;
        const currentContext =
          connectionId === undefined || connectionId === context.connectionId
            ? context
            : { ...context, connectionId };
        if (
          (options.isSeatApproved &&
            !(await options.isSeatApproved(currentContext))) ||
          (options.isAuthenticatedRelay &&
            !(await options.isAuthenticatedRelay(currentContext)))
        ) {
          throw new Error('authenticated relay and approved seat are required');
        }
        if (!options.isSeatApproved || !options.isAuthenticatedRelay) {
          throw new Error('authenticated relay and approved seat are required');
        }
        const prepared = await prepare?.(state.welcome);
        if (!(await options.isSeatApproved(currentContext)) ||
            !(await options.isAuthenticatedRelay(currentContext)) ||
            (prepared && !prepared())) {
          throw new Error('authenticated relay and approved seat are required');
        }
        pending.reservation = currentContext;
        return state.welcome;
      }

      const pending = state.pending;
      if (
        !pending ||
        !pending.reservation ||
        pending.guestKeyId !== guestKeyId
      ) {
        throw new Error('approved reservation is required');
      }
      const context = pending.reservation;
      if (
        connectionId !== undefined &&
        connectionId !== context.connectionId
      ) {
        throw new Error('commit connection context does not match reservation');
      }
      if (!options.isSeatApproved || !(await options.isSeatApproved(context))) {
        throw new Error('approved seat is required');
      }
      if (
        !options.isAuthenticatedRelay ||
        !(await options.isAuthenticatedRelay(context))
      ) {
        throw new Error('authenticated relay is required');
      }

      const alias =
        options.generateAlias?.() ?? defaultAlias();
      const member: MemberFrame = {
        v: 1,
        type: 'member',
        roomId,
        inviteId,
        guestKeyId,
        memberId: randomIdentifier(),
        alias: requireIdentifier(alias, 'member alias'),
        reservationId: context.reservationId,
      };
      const credential = await signFrame(options.identity, member);
      const welcome: Welcome = Object.freeze({
        credential,
        openingMessage: options.openingMessage ?? '',
      });
      parseData({ v: 1, type: 'welcome', roomId, ...welcome });
      const prepared = await prepare?.(welcome);
      if (!(await options.isSeatApproved(context)) ||
          !(await options.isAuthenticatedRelay(context)) ||
          (prepared && !prepared())) {
        throw new Error('authenticated relay and approved seat are required');
      }
      state.committedGuestKeyId = guestKeyId;
      committedGuestKeys.add(guestKeyId);
      state.welcome = welcome;
      return welcome;
    });

  return {
    createInvite,
    acceptProof,
    commit,
    acceptChallenge,
    issueChallenge,
  };
}
