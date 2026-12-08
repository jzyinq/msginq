import { describe, expect, it, vi } from 'vitest';

import {
  createIdentity,
  decodeInvite,
  signFrame,
  verifyFrame,
} from '@msginq/protocol';

import {
  createAdmission,
  type CommitContext,
  type AdmissionOptions,
} from '../src/room/admission';

describe('invite admission', () => {
  it('admits several guests through one link and rejects a replaced link', async () => {
    const admission = createAdmission(await creatorOptions(await createIdentity(), {
      isSeatApproved: () => true,
      isAuthenticatedRelay: () => true,
    }));
    const decode = async () => {
      const invite = await decodeInvite(new URL(admission.createInvite().url).hash);
      if (!invite) throw new Error('invite did not decode');
      return invite;
    };
    const link = await decode();
    const join = async (suffix: string, invite = link, guest = createIdentity()) => {
      const identity = await guest;
      const claim = { ...invite, inviteId: `${invite.inviteId}.${suffix}` };
      const challenge = await admission.issueChallenge(claim.inviteId, identity.keyId, suffix);
      const prospect = createAdmission({ role: 'guest', identity, invite: claim });
      await admission.acceptProof(await prospect.acceptChallenge(challenge));
      return admission.commit(claim.inviteId, identity.keyId, suffix);
    };
    const repeat = createIdentity();
    const welcomes = await Promise.all([join('a'), join('b'), join('c', link, repeat)]);
    expect(new Set(welcomes.map((welcome) => welcome.credential)).size).toBe(3);
    await expect(join('a')).rejects.toThrow('invite has already been used');
    await expect(join('d', link, repeat)).rejects.toThrow('guest key has already been used');
    await expect(join('e', { ...link, secret: new Uint8Array(32) })).rejects.toThrow('proof does not match');

    const halfway = await createIdentity();
    await admission.issueChallenge(`${link.inviteId}.f`, halfway.keyId, 'f');
    const replacement = await decode();
    await expect(admission.commit(`${link.inviteId}.f`, halfway.keyId, 'f')).rejects.toThrow('invite is unknown');
    await expect(join('g')).rejects.toThrow('invite is unknown');
    await expect(join('h', replacement)).resolves.toHaveProperty('credential');
  });

  it('bounds unfinished join attempts', async () => {
    const admission = createAdmission(await creatorOptions(await createIdentity()));
    const link = await decodeInvite(new URL(admission.createInvite().url).hash);
    const guest = await createIdentity();
    const attempts = Array.from({ length: 65 }, (_, index) =>
      admission.issueChallenge(`${link!.inviteId}.${index}`, guest.keyId, `socket-${index}`));
    await expect(Promise.all(attempts)).rejects.toThrow('too many join attempts');
  });

  it('rejects invalid welcome before commit and leaves the reservation retryable', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const options = await creatorOptions(creator, { openingMessage: '\r' });
    const admission = createAdmission(options);
    const invite = await decodeInvite(new URL(admission.createInvite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({ role: 'guest', identity: guest, invite });
    const challenge = await admission.issueChallenge(invite.inviteId, guest.keyId, 'socket');
    await admission.acceptProof(await guestAdmission.acceptChallenge(challenge));
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket')).rejects.toThrow();
    (options as { openingMessage: string }).openingMessage = 'valid';
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket')).resolves.toHaveProperty('openingMessage', 'valid');
  });
  it('keeps the reservation retryable when preparation rejects', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const admission = createAdmission(await creatorOptions(creator));
    const invite = await decodeInvite(new URL(admission.createInvite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({ role: 'guest', identity: guest, invite });
    const challenge = await admission.issueChallenge(invite.inviteId, guest.keyId, 'socket');
    await admission.acceptProof(await guestAdmission.acceptChallenge(challenge));
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket',
      async () => { throw new Error('promotion rejected'); })).rejects.toThrow('promotion rejected');
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket'))
      .resolves.toHaveProperty('credential');
  });

  it('does not commit when preparation loses its owner', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const admission = createAdmission(await creatorOptions(creator));
    const invite = await decodeInvite(new URL(admission.createInvite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({ role: 'guest', identity: guest, invite });
    const challenge = await admission.issueChallenge(invite.inviteId, guest.keyId, 'socket');
    await admission.acceptProof(await guestAdmission.acceptChallenge(challenge));
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket',
      async () => () => false)).rejects.toThrow();
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket'))
      .resolves.toHaveProperty('credential');
  });
  async function creatorOptions(
    creator: Awaited<ReturnType<typeof createIdentity>>,
    overrides: Partial<AdmissionOptions> = {},
  ): Promise<AdmissionOptions> {
    return {
      role: 'creator',
      identity: creator,
      roomId: 'room-1',
      baseUrl: 'https://msg.inq.pm/',
      openingMessage: 'Welcome',
      verifyProofContext: () => true,
      isAuthenticatedRelay: () => true,
      isSeatApproved: () => true,
      ...overrides,
    };
  }

  it('does not consume a reservation when relay readiness is lost during credential signing', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    let ready = true;
    const admission = createAdmission(await creatorOptions(creator, {
      isAuthenticatedRelay: () => ready,
    }));
    const invite = await decodeInvite(new URL(admission.createInvite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({ role: 'guest', identity: guest, invite });
    const challenge = await admission.issueChallenge(invite.inviteId, guest.keyId, 'socket');
    await admission.acceptProof(await guestAdmission.acceptChallenge(challenge));

    const originalSign = crypto.subtle.sign.bind(crypto.subtle);
    let release!: () => void;
    let started!: () => void;
    const signing = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(crypto.subtle, 'sign').mockImplementation(async (...args) => {
      started();
      await gate;
      return originalSign(...args);
    });
    const commit = admission.commit(invite.inviteId, guest.keyId, 'socket');
    await signing;
    ready = false;
    release();
    await expect(commit).rejects.toThrow();
    spy.mockRestore();
    ready = true;
    await expect(admission.commit(invite.inviteId, guest.keyId, 'socket')).resolves.toHaveProperty('credential');
  });

  it('verifies a join challenge against the pinned creator before emitting proof', async () => {
    const creator = await createIdentity();
    const otherCreator = await createIdentity();
    const guest = await createIdentity();
    const creatorAdmission = createAdmission(await creatorOptions(creator));
    const inviteLink = creatorAdmission.createInvite();
    const invite = await decodeInvite(new URL(inviteLink.url).hash);
    expect(invite).not.toBeNull();
    if (!invite) throw new Error('invite did not decode');

    const emittedProofs: string[] = [];
    const guestAdmission = createAdmission({
      role: 'guest',
      identity: guest,
      invite,
      emitProof: (proof) => {
        emittedProofs.push(proof);
      },
    });
    const forgedChallenge = await signFrame(otherCreator, {
      v: 1,
      type: 'join-challenge',
      roomId: invite.roomId,
      inviteId: invite.inviteId,
      challengeId: 'forged',
      guestKeyId: guest.keyId,
    });

    await expect(guestAdmission.acceptChallenge(forgedChallenge)).rejects
      .toThrow();
    expect(emittedProofs).toHaveLength(0);
  });

  it('concurrent_claims_commit_once_with_same_key_welcome_retry', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const otherGuest = await createIdentity();
    let relayAuthenticated = false;
    let verifiedProof = '';
    let verifiedConnectionId = '';
    const creatorAdmission = createAdmission(
      await creatorOptions(creator, {
        verifyProofContext: (proof, context) => {
          verifiedProof = proof;
          verifiedConnectionId = context.connectionId;
          return context.connectionId === 'guest-socket-1';
        },
        isAuthenticatedRelay: () => relayAuthenticated,
      }),
    );
    const inviteLink = creatorAdmission.createInvite();
    const invite = await decodeInvite(new URL(inviteLink.url).hash);
    expect(invite).not.toBeNull();
    if (!invite) throw new Error('invite did not decode');

    const guestAdmission = createAdmission({
      role: 'guest',
      identity: guest,
      invite,
    });
    const challenge = await creatorAdmission.issueChallenge(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );
    const proof = await guestAdmission.acceptChallenge(challenge);
    const reservation = await creatorAdmission.acceptProof(proof);
    expect(reservation.connectionId).toBe('guest-socket-1');
    expect(verifiedProof).toBe(proof);
    expect(verifiedConnectionId).toBe('guest-socket-1');

    await expect(
      creatorAdmission.commit(invite.inviteId, guest.keyId),
    ).rejects.toThrow();

    relayAuthenticated = true;
    const [welcome, retry] = await Promise.all([
      creatorAdmission.commit(invite.inviteId, guest.keyId),
      creatorAdmission.commit(invite.inviteId, guest.keyId),
    ]);
    expect(Object.isFrozen(welcome)).toBe(true);
    expect(retry).toEqual(welcome);
    expect(welcome.credential).toEqual(expect.any(String));
    expect(welcome.openingMessage).toBe('Welcome');
    const member = await verifyFrame(welcome.credential, creator.publicKey);
    expect(member).toMatchObject({
      type: 'member',
      inviteId: invite.inviteId,
      guestKeyId: guest.keyId,
    });

    await expect(
      creatorAdmission.commit(invite.inviteId, otherGuest.keyId),
    ).rejects.toThrow();

    const committedTab = createAdmission(await creatorOptions(creator));
    await expect(
      committedTab.commit(invite.inviteId, guest.keyId),
    ).rejects.toThrow();
  });

  it('retries a challenge after proof delivery fails and serializes success', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const creatorAdmission = createAdmission(await creatorOptions(creator));
    const inviteLink = creatorAdmission.createInvite();
    const invite = await decodeInvite(new URL(inviteLink.url).hash);
    expect(invite).not.toBeNull();
    if (!invite) throw new Error('invite did not decode');

    let failDelivery = true;
    let deliveries = 0;
    let releaseDelivery!: () => void;
    const deliveryStarted = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    const guestAdmission = createAdmission({
      role: 'guest',
      identity: guest,
      invite,
      emitProof: async () => {
        deliveries += 1;
        if (failDelivery) {
          throw new Error('signaling disconnected');
        }
        await deliveryStarted;
      },
    });
    const challenge = await creatorAdmission.issueChallenge(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );

    await expect(guestAdmission.acceptChallenge(challenge)).rejects.toThrow(
      'signaling disconnected',
    );
    failDelivery = false;
    const first = guestAdmission.acceptChallenge(challenge);
    const second = guestAdmission.acceptChallenge(challenge);
    await vi.waitFor(() => expect(deliveries).toBe(2));
    releaseDelivery();
    const [firstProof, secondProof] = await Promise.all([first, second]);

    expect(firstProof).toBe(secondProof);
    expect(deliveries).toBe(2);
    await expect(guestAdmission.acceptChallenge(challenge)).rejects.toThrow(
      'already used',
    );
  });

  it('rotates an explicit challenge retry and invalidates the old proof', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const creatorAdmission = createAdmission(await creatorOptions(creator));
    const inviteLink = creatorAdmission.createInvite();
    const invite = await decodeInvite(new URL(inviteLink.url).hash);
    expect(invite).not.toBeNull();
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({
      role: 'guest',
      identity: guest,
      invite,
    });

    const firstChallenge = await creatorAdmission.issueChallenge(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );
    const oldProof = await guestAdmission.acceptChallenge(firstChallenge);
    const retryChallenge = await creatorAdmission.issueChallenge(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );

    expect(retryChallenge).not.toBe(firstChallenge);
    await expect(creatorAdmission.acceptProof(oldProof)).rejects.toThrow();

    const retryProof = await guestAdmission.acceptChallenge(retryChallenge);
    const reservation = await creatorAdmission.acceptProof(retryProof);
    expect(reservation.connectionId).toBe('guest-socket-1');
  });

  it('rejects an initial commit bound to a different current connection', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const checkedContexts: CommitContext[] = [];
    const creatorAdmission = createAdmission(
      await creatorOptions(creator, {
        isSeatApproved: (context) => {
          checkedContexts.push(context);
          return true;
        },
        isAuthenticatedRelay: (context) => {
          checkedContexts.push(context);
          return true;
        },
      }),
    );
    const inviteLink = creatorAdmission.createInvite();
    const invite = await decodeInvite(new URL(inviteLink.url).hash);
    expect(invite).not.toBeNull();
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({
      role: 'guest',
      identity: guest,
      invite,
    });
    const challenge = await creatorAdmission.issueChallenge(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );
    const proof = await guestAdmission.acceptChallenge(challenge);
    await creatorAdmission.acceptProof(proof);

    await expect(
      creatorAdmission.commit(invite.inviteId, guest.keyId, 'guest-socket-2'),
    ).rejects.toThrow();
    expect(checkedContexts).toHaveLength(0);

    await expect(
      creatorAdmission.commit(invite.inviteId, guest.keyId, 'guest-socket-1'),
    ).resolves.toEqual(expect.objectContaining({
      credential: expect.any(String),
    }));
  });

  it('rebinds a committed welcome retry to the current connection', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const contexts: string[] = [];
    const creatorAdmission = createAdmission(
      await creatorOptions(creator, {
        verifyProofContext: (_proof, context) => {
          contexts.push(`proof:${context.connectionId}`);
          return true;
        },
        isSeatApproved: (context) => {
          contexts.push(`seat:${context.connectionId}`);
          return true;
        },
        isAuthenticatedRelay: (context) => {
          contexts.push(`relay:${context.connectionId}`);
          return true;
        },
      }),
    );
    const inviteLink = creatorAdmission.createInvite();
    const invite = await decodeInvite(new URL(inviteLink.url).hash);
    expect(invite).not.toBeNull();
    if (!invite) throw new Error('invite did not decode');
    const guestAdmission = createAdmission({
      role: 'guest',
      identity: guest,
      invite,
    });
    const challenge = await creatorAdmission.issueChallenge(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );
    const proof = await guestAdmission.acceptChallenge(challenge);
    await creatorAdmission.acceptProof(proof);

    const first = await creatorAdmission.commit(
      invite.inviteId,
      guest.keyId,
      'guest-socket-1',
    );
    const retry = await creatorAdmission.commit(
      invite.inviteId,
      guest.keyId,
      'guest-socket-2',
    );

    expect(retry).toEqual(first);
    expect(contexts).toContain('seat:guest-socket-2');
    expect(contexts).toContain('relay:guest-socket-2');
  });
});
