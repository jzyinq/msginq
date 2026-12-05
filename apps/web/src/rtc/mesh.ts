import {
  createPeer,
  type PeerOptions,
  type PeerSession,
  type PeerRole,
} from './peer';

export interface MeshRosterMember {
  readonly memberId: string;
  readonly keyId: string;
  readonly role: PeerRole;
  readonly credential?: string;
  readonly publicKey?: JsonWebKey;
}

export interface MeshOptions {
  readonly peers?: readonly PeerOptions[];
  readonly roster: readonly MeshRosterMember[];
  readonly localRole: PeerRole;
  readonly creatorKeyId: string;
  readonly creatorPublicKey: JsonWebKey;
  readonly createPeer?: (options: PeerOptions) => PeerSession;
}

export interface Mesh {
  get(memberId: string): PeerSession | undefined;
  add(options: PeerOptions): PeerSession;
  updateRoster(roster: readonly MeshRosterMember[]): void;
  close(): void;
}

export function createMesh(options: MeshOptions): Mesh {
  let roster = [...options.roster];
  if (
    !Array.isArray(roster) ||
    options.localRole === undefined ||
    options.creatorKeyId === undefined ||
    options.creatorPublicKey === undefined
  ) {
    throw new TypeError('explicit mesh authorization context is required');
  }
  const sessions = new Map<string, PeerSession>();
  const factory = options.createPeer ?? createPeer;

  const add = (peerOptions: PeerOptions): PeerSession => {
    if (sessions.has(peerOptions.memberId)) {
      throw new Error('member already has a peer session');
    }
    const rosterMember = roster.find(
      (member) => member.memberId === peerOptions.memberId,
    );
    if (!rosterMember) {
      throw new Error('peer is not in the creator roster');
    }
    if (rosterMember.keyId !== peerOptions.remoteKeyId) {
      throw new Error('peer key does not match the creator roster');
    }
    if (
      peerOptions.remoteRole !== undefined &&
      peerOptions.remoteRole !== rosterMember.role
    ) {
      throw new Error('peer role does not match the creator roster');
    }
    if (!peerOptions.rosterMember) {
      throw new Error('peer authorization context is required');
    }
    if (
      peerOptions.rosterMember.memberId !== rosterMember.memberId ||
      peerOptions.rosterMember.keyId !== rosterMember.keyId ||
      peerOptions.rosterMember.role !== rosterMember.role ||
      peerOptions.rosterMember.credential !== rosterMember.credential
    ) {
      throw new Error('peer authorization context does not match the creator roster');
    }
    const session = factory({
      ...peerOptions,
      localRole: options.localRole,
      remoteRole: rosterMember.role,
      creatorKeyId: options.creatorKeyId,
      creatorPublicKey: options.creatorPublicKey,
      rosterMember,
    });
    sessions.set(peerOptions.memberId, session);
    return session;
  };

  const updateRoster = (nextRoster: readonly MeshRosterMember[]): void => {
    if (!Array.isArray(nextRoster)) {
      throw new TypeError('mesh roster is required');
    }
    for (const [memberId, session] of sessions) {
      const previous = roster.find((member) => member.memberId === memberId);
      const next = nextRoster.find((member) => member.memberId === memberId);
      if (
        !next ||
        previous?.keyId !== next.keyId ||
        previous?.role !== next.role ||
        previous?.credential !== next.credential ||
        JSON.stringify(previous?.publicKey) !== JSON.stringify(next.publicKey)
      ) {
        session.close();
        sessions.delete(memberId);
      }
    }
    roster = [...nextRoster];
  };

  for (const peerOptions of options.peers ?? []) {
    add(peerOptions);
  }

  return {
    get(memberId: string) {
      return sessions.get(memberId);
    },
    add,
    updateRoster,
    close() {
      for (const session of sessions.values()) {
        session.close();
      }
      sessions.clear();
    },
  };
}
