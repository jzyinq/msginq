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

Real-browser/coturn validation, delivery receipts, typing, and UI remain
outside Task 4.

The unrelated untracked `reports/` and `research_notes/` paths were not
modified.
