# Task 4 report

## Result

Implemented creator-controlled room-session lifecycle integration.

The browser session now:

- creates and joins rooms through the authenticated signaling flow;
- commits creator-owned admissions, publishes signed welcomes and rosters, and
  keeps invite labels local;
- tracks authenticated presence, liveness challenges, reconnect windows, and
  composer availability;
- preserves an authenticated room during signaling loss, reconnects the same
  tab with the same identity, and re-peers against fresh signaling connection
  generations;
- keeps clean guest departure visible as offline without ending the room;
- sends signed guest departure and creator closure frames, and clears room
  keys, transcript, peers, and transient lifecycle state on terminal
  transitions.

The shared wire and peer layers now validate signed roster, departure,
liveness, and closure frames. The signaling service supports authenticated
guest leave, committed invite retention, creator-resume notifications, and
TURN delivery before peer setup. The browser WebSocket adapter provides the
bounded signaling transport boundary.

## Files

- `.superpowers/sdd/2026-12-05-msginq-mvp/task-4-report.md`
- `apps/signal/src/rooms.ts`
- `apps/signal/test/rooms.test.ts`
- `apps/web/src/index.ts`
- `apps/web/src/room/session.ts`
- `apps/web/src/rtc/mesh.ts`
- `apps/web/src/rtc/peer.ts`
- `apps/web/src/rtc/signaling.ts`
- `apps/web/test/peer.test.ts`
- `apps/web/test/session.test.ts`
- `apps/web/test/signaling.test.ts`
- `packages/protocol/src/index.ts`
- `packages/protocol/src/wire.ts`
- `packages/protocol/test/wire.test.ts`

## TDD evidence

- The lifecycle suite was initially absent because the session API did not
  exist.
- The signaling adapter integration test exposed asynchronous WebSocket
  creation and was corrected to wait for the socket instance.
- The peer integration test exposed the distinction between the remote roster
  member ID and the guest's local membership credential.
- The liveness regression exposed a reconnect timer that was restarted on
  every missed challenge; it now starts one bounded reconnect window.
- Reconnect coverage exposed the need to advance signed roster revisions when
  a guest connection generation changes and to reset revisions on terminal
  session reuse.
- A synchronous signaling-adapter regression exposed that guest admission must
  exist before the initial join command can deliver its challenge.
- The reconnect and signed-control tests passed after the corresponding
  lifecycle, protocol, and signaling changes.

## Verification

- `npm exec -- vitest run apps/web/test/session.test.ts
  apps/web/test/signaling.test.ts apps/web/test/peer.test.ts
  apps/signal/test/rooms.test.ts packages/protocol/test/wire.test.ts` — PASS,
  5 files / 59 tests.
- `npm test` — PASS, 14 files / 94 tests.
- Explicit `tsc --noEmit --strict` check over protocol, web, signaling sources
  and tests — PASS.
- `npm audit --omit=optional` — 0 vulnerabilities.
- `git diff --check` — PASS.

## Fix round 1f — blocked on provisional peer promotion

- Investigation at `5b42c51`: `session.ts` commits on `guest-authenticated`
  with unconditional seat and relay predicates. `rtc/mesh.ts` only accepts
  creator-roster members, and `rtc/peer.ts` requires a creator-signed member
  credential for a remote guest before negotiating.
- The smallest safe component is a separately tracked provisional creator–guest
  peer with reservation verification, data traffic disabled, and an atomic
  promotion to the admitted member after current relay readiness. The guest
  currently receives only `reservationId` in `guest-connected`, not the signed
  reservation token retained by signaling (`rooms.ts`); supplying and verifying
  that token and preserving the live peer during promotion requires coordinated
  signaling, peer and session changes beyond a small session-only fix. Admission
  also signs asynchronously after checking readiness, so ownership/readiness
  must remain valid through commitment.
- No code or tests changed; no test or commit was run. Existing report edits
  remain unstaged. Do not treat socket authentication as relay readiness or
  relax roster checks globally.

Real-browser/coturn validation, delivery receipts, typing, and UI remain
outside Task 4.

The unrelated untracked `reports/` and `research_notes/` paths were not
modified.

## Fix round 1 — incomplete

The pre-open WebSocket error path now attempts to close its socket before
rejecting. No public interfaces changed. The other review findings remain
unresolved, including exception-safe room teardown; this is not a completed
fix round.

- `npm exec -- vitest run apps/web/test/signaling.test.ts -t 'closes the socket when it fails before opening'`
  — RED: expected closed state 3, observed 0 before the change.
- `npm exec -- vitest run apps/web/test/signaling.test.ts` — PASS, 3 tests.
- `npm exec -- vitest run apps/web/test/session.test.ts apps/web/test/signaling.test.ts apps/web/test/peer.test.ts apps/signal/test/rooms.test.ts packages/protocol/test/wire.test.ts`
  — PASS, 5 files / 60 tests.
- `npm test` — PASS, 14 files / 95 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json`
  — PASS; temporary config extends the repository config and includes
  `packages/**/*.ts` and `apps/**/*.ts`.
- `git diff --check` — PASS.

## Fix round 1a — first Welcome delivery

- Root cause: the provisional guest peer compared the signed guest member ID to
  the creator's remote member ID when no local member ID existed. It now defers
  that comparison until admission while retaining creator signature, room,
  guest key and reservation checks; the session buffers and checks the signed
  member ID against admission. Pre-admission roster/liveness and reconnect
  promotion are gated.
- RED: `npm exec -- vitest run apps/web/test/peer.test.ts -t 'accepts a pinned Welcome for a provisional'` — failed as expected: received `[]` instead of Welcome.
- `npm exec -- vitest run apps/web/test/session.test.ts apps/web/test/signaling.test.ts apps/web/test/peer.test.ts apps/signal/test/rooms.test.ts packages/protocol/test/wire.test.ts` — PASS, 5 files / 63 tests.
- `npm test` — PASS, 14 files / 98 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS. Diff self-reviewed; signaling changes remain untouched and unstaged.
- Controlled peer regression exercises real PeerSession; session ordering and
  mismatch use the existing authenticated peer double. Real-browser validation
  remains outside this fix.

## Fix round 1b — remote guest reservation

- Preserve the verified signed remote member reservation from the roster and pass it independently from the local Welcome reservation; PeerSession checks the remote credential against that remote context.
- RED: `npm exec -- vitest run apps/web/test/peer.test.ts -t 'validates a remote guest reservation independently'` — rejected a valid remote credential as a reservation mismatch.
- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'wires the verified remote roster reservation'` — remote reservation absent from the peer options (the initially hard-coded local reservation assertion was subsequently corrected to read the actual signed Welcome).
- `npm exec -- vitest run apps/web/test/session.test.ts apps/web/test/signaling.test.ts apps/web/test/peer.test.ts apps/signal/test/rooms.test.ts packages/protocol/test/wire.test.ts` — PASS, 5 files / 65 tests.
- `npm test` — PASS, 14 files / 100 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS; targeted diff self-reviewed. Real PeerSession validation uses controlled RTC fakes and independently generated guest and creator identities; session wiring uses the existing peer double. Rebind/async and real-browser validation remain outside this fix.

## Fix round 1c — creator peer replacement

- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'replacement creator'`
  — 2 failed: replacement left the guest `connected` rather than `reconnecting`,
  and left composer availability `true` rather than `false`.
- GREEN: same command — 2 passed. Regression also covers stale readiness,
  repeated replacement without extending the deadline, recovery, and a guest
  signaling reconnect that exercises `rebindPeers` with a never-ready peer.
- `npm exec -- vitest run apps/web/test/session.test.ts apps/web/test/signaling.test.ts apps/web/test/peer.test.ts apps/signal/test/rooms.test.ts packages/protocol/test/wire.test.ts`
  — PASS, 5 files / 68 tests.
- `npm test` — PASS, 14 files / 103 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json`
  — PASS.
- `git diff --check` — PASS; targeted diff self-reviewed. Broader async epochs,
  teardown, and real-browser validation remain outside this fix.

## Fix round 1d-i — entry ownership

- Added a monotonic room epoch for entry, signaling connection/reconnection,
  terminal invalidation, and rejected signaling callbacks. Pending entry is
  owned before asynchronous setup; terminal resolves it. Delayed stale sockets
  are closed and stale reconnects cannot mutate new-room retry bookkeeping.
- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'settles an abandoned|closes a delayed old socket'` — 2 failed: abandoned entry promises did not settle.
- GREEN: same command — 2 passed.
- `npm exec -- vitest run apps/web/test/session.test.ts apps/web/test/signaling.test.ts apps/web/test/peer.test.ts apps/signal/test/rooms.test.ts packages/protocol/test/wire.test.ts` — PASS, 5 files / 70 tests.
- `npm test` — PASS, 14 files / 105 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS; targeted diff self-reviewed.
- Commit `96f73a8` is unsigned: signing timed out; retried unsigned as required by local signing rules. Per-guest async admission and full teardown exception safety remain for later patches.

## Fix round 1d-ii-a — guest authentication generations

- Added per-guest arrival generations and room/socket/admission/identity currentness checks after asynchronous key-ID, admission commit, and credential verification work. The current participant is re-read before synchronous peer replacement; the verified Welcome is recorded only after currentness checks. Authorization is sent through the captured signaling socket.
- Focused regression: `npm exec -- vitest run apps/web/test/session.test.ts -t 'latest overlapping guest authentication'` — PASS, 1 test. Initial assertion was corrected to inspect the creator-side peer's `remoteConnectionId`.
- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 18 tests.
- `npm test` — PASS, 14 files / 106 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS; implementation diff self-reviewed. Admission commit uses its existing serializer and committed-invite reconnect rebind behavior.

## Fix round 1d-ii-b — stale inbound signaling continuations

- Captured the room epoch and exact signaling connection at signaling-handler
  entry. Delayed socket challenges, guest-introduction/proof processing,
  guest admission verification, join-challenge failure handling, heartbeat
  replies, and post-Welcome liveness startup now check that ownership before
  writing or sending. Guest-introduction/proof paths retain their captured
  admission and only remove the pending entry they still own.
- RED: with the post-signing currentness check removed,
  `npm exec -- vitest run apps/web/test/session.test.ts -t 'old socket challenge'`
  failed: the old connection recorded a second `authenticate` send after it
  had been replaced.
- GREEN: same focused command — PASS, 1 test. The regression delays signing
  on the old socket, replaces the connection, and confirms no stale send.
- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file /
  19 tests.
- `npm test` — PASS, 14 files / 107 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json`
  — PASS.
- `git diff --check` — PASS. Only `apps/web/src/room/session.ts` and
  `apps/web/test/session.test.ts` are included in this fix commit; this report
  and existing signaling files remain unstaged. RTC/data-channel callback
  ownership and admission commit timing remain out of scope.

## Fix round 1d-ii-c — stale RTC/data-channel continuations

- Captured the room epoch and pinned peer identity through asynchronous Welcome
  and roster verification. Each roster credential verification rechecks epoch
  and current creator peer before participant mutations.
- Signed creator rosters retain their immutable room ID and revision across
  signing; they send only if the epoch, revision and peer ownership are still
  current. Signed liveness replies likewise recheck epoch and peer ownership
  after signing.
- RED: with the post-signing liveness ownership check removed,
  `npm exec -- vitest run apps/web/test/session.test.ts -t 'does not send a signed liveness reply after its room is left'`
  failed because the old peer sent a `liveness-response` after leave.
- GREEN: same focused command — PASS.
- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file /
  20 tests.
- `npm test` — PASS, 14 files / 108 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json`
  — PASS.
- `git diff --check` — PASS. The pre-existing unstaged signaling adapter
  changes and untracked paths are not part of this fix.

## Fix round 1e — exception-safe terminal teardown

- Added a session regression initialized with connected creator/guest state and
  an opening transcript. It forces signaling socket close and peer close to
  throw, then verifies the creator is ended with empty people/transcript and
  accepts a fresh entry.
- RED: focused regression failed because `leave()` propagated the thrown socket
  close error before clearing room state.
- GREEN: `npm exec -- vitest run apps/web/test/session.test.ts -t 'clears room state and permits re-entry'` — PASS.
- Terminal teardown now detaches resources and clears room-owned maps, keys,
  transcript, and timers before best-effort cleanup; each signaling unsubscriber,
  signaling close, mesh close, and terminal listener is attempted independently.
  Leave finalizes in `finally` and only for its captured room epoch.
- The reserved pre-open signaling close fix is included unchanged.
- `npm test` — PASS, 14 files / 109 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS.

## Fix 1f-a — provisional creator-to-guest peer

- Added `pendingGuestReservation` as the exact creator-signed seat-reservation
  token. It is accepted only for a creator-to-guest peer using the guest key ID
  as the provisional `memberId`, with no roster credential. Existing creator
  and guest credentials remain required on their normal paths.
- Authority verification checks reservation signature, room, and guest key;
  normal signed signaling, pinned key IDs, SDP/connection bindings, and relay
  checks remain in force. `PeerSession.promoteGuest(credential)` verifies the
  creator-signed member credential against that reservation (including invite
  and reservation IDs) and exposes the admitted member ID. Provisional data is
  blocked until promotion; only a Welcome with the exact promoted credential
  can then be sent.
- Focused RED: `npm exec -- vitest run apps/web/test/peer.test.ts -t 'requires promotion of a provisional guest'` failed at the unavailable promotion API / rejected Welcome as expected during implementation.
- Focused GREEN: same command — PASS, 1 test. Real `PeerSession` and controlled RTC cover relay-ready negotiation, blocked pre-promotion data, rejected mismatched reservation credential, actual admitted member ID, and exact-credential Welcome.
- `npm exec -- vitest run apps/web/test/peer.test.ts` — PASS, 26 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `npm test` — PASS, 14 files / 110 tests. `git diff --check` — PASS.
- API: optional `PeerSession.promoteGuest(credential: string): Promise<void>`;
  unavailable for ordinary peers and requires a ready provisional peer. The
  guest-side reservation is not added to signaling.

## Fix 1f-b — incremental admission guard only (session wiring incomplete)

- `Admission.commit` rechecks `isSeatApproved(context)` and `isAuthenticatedRelay(context)` after signing and before persisting a new member credential. API unchanged. This guard alone does not defer session admission: session callbacks still return true and the session still commits at socket authentication.
- RED: `npm exec -- vitest run apps/web/test/admission.test.ts -t 'does not consume a reservation when relay readiness is lost'` — FAIL: commit resolved after relay readiness was revoked during signing.
- GREEN: same command — PASS, 1 test. The regression retries the same reservation after restoring readiness.
- `npm test` — PASS, 14 files / 111 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS. Provisional peer session wiring, owner-safe replacement/teardown, and session-level regressions remain unimplemented; do not treat this increment as the requested fix.

## Fix 1f-b — provisional peer session wiring

- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'authorizes a new guest only after its provisional relay peer is ready'` — failed because an `authorize` command was sent before provisional peer readiness.
- GREEN: same focused command — PASS. With pairing suppressed, the test verifies no authorization while the peer is unready, then activates that provisional peer and verifies authorization.
- New guests use a standalone creator-side peer with the exact reservation and connection bindings. Signaling routes to that peer before admission; admission commit rechecks the exact current reservation and ready/authenticated relay. After commit, the same peer is promoted and transferred into the existing direct `peers` and `liveness` maps. Peer callbacks resolve current peer/participant ownership dynamically.
- Replacement and terminal cleanup explicitly close pending/adopted peers; ordinary mesh peers retain existing flow.
- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file / 22 tests.
- `npm test` — PASS, 14 files / 112 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS. Only `apps/web/src/room/session.ts` and `apps/web/test/session.test.ts` are included in the fix commit; this report remains unstaged.

## Fix round 2a — prepare before one-time commit

- RED: `npm exec -- vitest run apps/web/test/admission.test.ts -t 'keeps the reservation retryable when preparation rejects'` failed: commit resolved instead of rejecting when preparation threw.
- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'does not authorize or publish a guest when provisional promotion rejects'` failed: the rejected provisional peer remained ready after publication.
- GREEN: `npm exec -- vitest run apps/web/test/admission.test.ts apps/web/test/session.test.ts` — PASS, 2 files / 34 tests. Covers rejected preparation, stale preparation, rejected promotion, same-peer promotion and peer replacement while signing. The replacement test also passed against the original implementation, so is not independent RED evidence.
- `npm test` — PASS, 14 files / 116 tests.
- `npm exec -- tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS. Report remains unstaged.

## Fix round 2b — provisional timeout and liveness ownership

- Added a one-shot provisional-peer timeout defaulting to the existing 15-second
  liveness/claim window (optional duration injection for tests). Expiry only
  closes/deletes the exact still-pending peer, clears its owned authentication
  retry state, and advances its generation; promotion, replacement, departure,
  and terminal teardown cancel its timeout. Pending guest authentication
  tracking is capped at five entries, independently of adopted healthy peers.
- Signed liveness challenges capture epoch, room ID, exact state and ready peer
  before signing; sends revalidate them and the nonce afterward. Pending nonce
  state is capped at 16 and each nonce expires within the liveness timeout;
  failed sends/signing remove its current nonce.
- RED: No separate pre-fix run recorded for this round's focused regression.
- GREEN: `npm exec -- vitest run apps/web/test/session.test.ts -t 'expires an unadmitted provisional peer'` — PASS, 1 test.
- `npm test` — PASS, 14 files / 117 tests.
- `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS. Only session implementation and test paths are
  committed; this report remains unstaged.

## Fix round 3 — best-effort closure and liveness disposal

- Failed provisional promotion now removes its owned provisional entry before
  best-effort close, making callbacks from that peer no-ops even if close throws.
- Centralized exact-entry liveness disposal; terminal cleanup, guest departure,
  and peer replacement clear every pending nonce timer and nonce. Bounded
  pending-auth eviction invalidates and closes only the exact non-adopted peer,
  clears liveness only when it belongs to that peer, and advances only its
  matching generation. Already-adopted current peers are retained.
- RED: `npx vitest run apps/web/test/session.test.ts -t 'throwing close escape'`
  — failed as expected with an unhandled rejection `Error: close failed` from
  the promotion-failure cleanup.
- GREEN: `npx vitest run apps/web/test/session.test.ts -t 'throwing close escape|pending liveness nonce timers'` — PASS, 2 tests.
- `npm test` — PASS, 14 files / 119 tests.
- `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS. No separate black-box regression forces auth
  eviction beyond the five-seat bound; eviction cleanup is reviewed against the
  exact peer identity guards. This report remains unstaged.

## Fix round 4 — pending authentication eviction

- Pending-auth eviction no longer treats presence in the `peers` map as
  authorization. It advances only the evicted generation it still owns,
  removes and mesh-untracks only an exact current peer, disposes only its
  matching liveness/provisional state, then closes that peer best-effort.
  Participant identity and credential remain intact for a subsequent
  legitimate reconnect.
- `npx vitest run apps/web/test/session.test.ts` — PASS, 1 file / 27 tests.
- `npm test` — PASS, 14 files / 119 tests.
- `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json`
  — PASS.
- `git diff --check` — PASS.
- A separate regression forcing the five-entry auth-eviction path was not
  added; the existing test API has no capacity injection seam, and forcing the
  scenario requires broader controlled multi-guest setup.
