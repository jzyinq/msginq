export { createMesh } from './rtc/mesh';
export type { Mesh, MeshOptions, MeshRosterMember } from './rtc/mesh';

export { createPeer } from './rtc/peer';
export type {
  PeerAuthenticationContext,
  PeerOptions,
  PeerRole,
  PeerSession,
  RoutedSignal,
} from './rtc/peer';

export { createAdmission } from './room/admission';
export type {
  Admission,
  AdmissionOptions,
  CommitContext,
  ReservationResult,
  Welcome,
} from './room/admission';

export { createRoomSession } from './room/session';
export type {
  Presence,
  RoomComposerView,
  RoomDiagnostics,
  RoomPerson,
  RoomRole,
  RoomSession,
  RoomState,
  RoomTranscriptEntry,
  RoomView,
  SessionDependencies,
} from './room/session';

export { createWebSocketSignaling } from './rtc/signaling';
export type {
  SignalingAdapter,
  SignalingCommand,
  SignalingConnection,
  SignalingMessage,
  WebSocketLike,
  WebSocketSignalingOptions,
} from './rtc/signaling';
