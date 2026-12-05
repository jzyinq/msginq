import {
  createPeer,
  type PeerOptions,
  type PeerSession,
} from './peer';

export interface MeshOptions {
  readonly peers?: readonly PeerOptions[];
  readonly createPeer?: (options: PeerOptions) => PeerSession;
}

export interface Mesh {
  get(memberId: string): PeerSession | undefined;
  add(options: PeerOptions): PeerSession;
  close(): void;
}

export function createMesh(options: MeshOptions = {}): Mesh {
  const sessions = new Map<string, PeerSession>();
  const factory = options.createPeer ?? createPeer;

  const add = (peerOptions: PeerOptions): PeerSession => {
    if (sessions.has(peerOptions.memberId)) {
      throw new Error('member already has a peer session');
    }
    const session = factory(peerOptions);
    sessions.set(peerOptions.memberId, session);
    return session;
  };

  for (const peerOptions of options.peers ?? []) {
    add(peerOptions);
  }

  return {
    get(memberId: string) {
      return sessions.get(memberId);
    },
    add,
    close() {
      for (const session of sessions.values()) {
        session.close();
      }
      sessions.clear();
    },
  };
}
