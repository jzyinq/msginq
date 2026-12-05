import { describe, expect, it } from 'vitest';

import {
  createIdentity,
  decodeInvite,
  signFrame,
  verifyFrame,
} from '@msginq/protocol';

import {
  createAdmission,
  type AdmissionOptions,
} from '../src/room/admission';

describe('single-use invite admission', () => {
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

  it('keeps human-readable invite labels unique without putting them in the URL fragment', async () => {
    const creator = await createIdentity();
    const admission = createAdmission(
      await creatorOptions(creator, {
        generateLabel: () => 'Cedar-17',
      }),
    );

    const first = admission.createInvite();
    const second = admission.createInvite();

    expect(second.label).not.toBe(first.label);
    expect(first.url).not.toContain(first.label);
    expect(second.url).not.toContain(second.label);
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
    expect(retry).toEqual(welcome);
    expect(welcome.credential).toEqual(expect.any(String));
    expect(welcome.openingMessage).toBe('Welcome');
    const member = await verifyFrame(welcome.credential, creator.publicKey);
    expect(member).toMatchObject({
      type: 'member',
      inviteId: invite.inviteId,
      guestKeyId: guest.keyId,
    });
    expect(member.type === 'member' ? member.alias : '').not.toContain(
      inviteLink.label,
    );

    await expect(
      creatorAdmission.commit(invite.inviteId, otherGuest.keyId),
    ).rejects.toThrow();

    const committedTab = createAdmission(await creatorOptions(creator));
    await expect(
      committedTab.commit(invite.inviteId, guest.keyId),
    ).rejects.toThrow();
  });
});
