# Task 5 slice b report

Implemented the v1 bounded conversation frame schemas in `packages/protocol/src/wire.ts`, exported their types from protocol index, and rejected all five frame types from signaling parsing. Parsing enforces exact frame keys via existing `commonFrame`, bounded protocol identifiers, unique maximum-five audience recipient IDs, non-empty chat text up to 8192 UTF-8 bytes, legal receipt status, and boolean typing state. Chat/typing schema contains no author field.

Peer API/auth findings: `PeerSession.send(frame)` and inbound `handleDataFrame` are the data path. Both now require authenticated state; after existing authority verification, inbound and outbound application frames are gated by local/remote role direction. Existing Welcome, closure, and provisional promotion checks remain intact. A provisional creator peer is deliberately fail-closed for ordinary data until its existing `promoteGuest` succeeds; no separate enabling method was added. This slice does not implement target membership or outstanding audience/receipt correlation, which remain explicitly for the next slice as requested.

Focused tests: `packages/protocol/test/wire.test.ts` validates all five shapes, signaling rejection, duplicate/oversized recipient sets, forbidden author, and UTF-8 byte limit.

Verification evidence:
- `npx tsc --noEmit` — exit 0.
- `npm test` — 15 test files passed, 124 tests passed.
- `npm test -- --run packages/protocol/test/wire.test.ts` — 1 file passed, 10 tests passed.
