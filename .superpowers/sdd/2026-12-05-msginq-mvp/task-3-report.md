# Task 3 report

## Result

Implemented relay-only authenticated peer sessions, mesh lifecycle management,
and creator-side single-use invite admission.

The peer path:

- injects signaling-provided ICE servers and forces `iceTransportPolicy:
  "relay"`;
- gathers non-trickle SDP, validates relay-only candidates, signs the exact
  descriptions, and verifies routed signaling against the pinned remote key;
- binds attempts, room IDs, peer keys, connection IDs, and offer hashes before
  installing descriptions;
- allows one reliable ordered data channel per pair and gates data frames on a
  selected relay pair plus peer authentication;
- rejects cross-room, stale, altered, replayed, and duplicate negotiation.

The admission path:

- keeps invite labels local and out of invite fragments and signed frames;
- binds a fresh creator challenge to one guest key and signaling connection;
- verifies the guest proof against the exact pending challenge;
- serializes reservation and commit mutations;
- requires approved seat and authenticated relay checks before signing the
  membership credential;
- returns the same committed welcome only for the committed guest key.

## Files

- `apps/web/package.json`
- `apps/web/src/index.ts`
- `apps/web/src/rtc/peer.ts`
- `apps/web/src/rtc/mesh.ts`
- `apps/web/src/room/admission.ts`
- `apps/web/test/peer.test.ts`
- `apps/web/test/admission.test.ts`
- `package-lock.json`

## TDD evidence

- RED: the initial focused web run failed because the new web modules were
  missing.
- RED: the concurrent answer regression exposed that the pending-answer guard
  needed to be set before asynchronous description installation.
- RED: the replayed-offer regression exposed missing answerer-side attempt
  replay state.
- GREEN: the focused peer/admission suite passed after each corresponding
  implementation change.

## Verification

Final command results are recorded below:

- `npm exec -- vitest run apps/web/test/peer.test.ts apps/web/test/admission.test.ts`
  — PASS, 2 files / 9 tests.
- `npm test` — PASS, 12 files / 56 tests.
- Explicit strict TypeScript check over the web source and tests — PASS.
- `npm audit --omit=optional` — 0 vulnerabilities.
- `git diff --check` — PASS.

Provider credentials, Cloudflare integration, UI, persistence, and full room
lifetime behavior remain outside this task.
