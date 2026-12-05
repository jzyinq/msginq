# Task 5 slice b report

Implemented the v1 bounded conversation frame schemas in `packages/protocol/src/wire.ts`, exported their types from protocol index, and rejected all five frame types from signaling parsing. Parsing enforces exact frame keys via existing `commonFrame`, bounded protocol identifiers, unique maximum-five audience recipient IDs, non-empty chat text up to 8192 UTF-8 bytes, legal receipt status, and boolean typing state. Chat/typing schema contains no author field.

Peer API/auth findings: `PeerSession.send(frame)` and inbound `handleDataFrame` are the data path. Both now require authenticated state; after existing authority verification, inbound and outbound application frames are gated by local/remote role direction. Existing Welcome, closure, and provisional promotion checks remain intact. A provisional creator peer is deliberately fail-closed for ordinary data until its existing `promoteGuest` succeeds; no separate enabling method was added. This slice does not implement target membership or outstanding audience/receipt correlation, which remain explicitly for the next slice as requested.

Focused tests: `packages/protocol/test/wire.test.ts` validates all five shapes, signaling rejection, duplicate/oversized recipient sets, forbidden author, and UTF-8 byte limit.

Verification evidence:
- `npx tsc --noEmit` — exit 0.
- `npm test` — 15 test files passed, 124 tests passed.
- `npm test -- --run packages/protocol/test/wire.test.ts` — 1 file passed, 10 tests passed.

# Task 5 slice c — decision required

No implementation committed. A focused cross-peer audience-request test was written and observed failing because the creator currently does not answer, then removed. The request protocol permits an authenticated guest to submit arbitrarily many distinct message IDs. The brief requires the creator to retain each assignment for stable replay, but does not specify a bound or lifecycle for those creator-side assignments; the 100 pending-send bound is sender-local and cannot enforce a bound against a remote guest. A safe admission/retention policy needs a controller decision before implementing the exchange. Existing task-4 report and untracked research remain untouched.

# Task 5 slice c — audience exchange increment

The controller resolved the capacity question: room-global 4096 lifetime assignments, replay at capacity, explicit `audience-capacity` rejection. Implemented the creator's authenticated guest request handling, immutable cached assignment keyed by author key and message ID, disconnected-member reconnect-window filtering, and the strict data-only creator-to-guest rejection frame. `createAudienceAssignments().assign(authorKeyId, messageId, recipients)` returns the original fixed member-ID list or throws `Error('audience-capacity')`; its `clear()` is called on room cleanup. Local creator sending should use this same room-owned tracker, rather than a second cache, in the continuation.

Focused RED: session request produced no assignment and the new frame was rejected by the parser before implementation. Verification after implementation: focused protocol/audience/peer/session 4 files, 67 tests passed; `npm exec -- vitest run apps/web/test` 6 files, 74 tests passed; `npm test` 16 files, 128 tests passed; `npx tsc --noEmit` and strict explicit web session typecheck passed; `git diff --check` passed.

Continuation: wire guest handling/correlation of assignments and rejections into `send` while preserving draft on rejection; wire creator local send to the room-owned tracker and propagate its capacity error; implement bounded sender queue, same-recipient retry/backpressure, transcript deduplication and authenticated delivery/view receipts with cross-peer tests. Guest session currently ignores assignment/rejection replies and no ordinary `send` API is implemented. Opener and typing remain separate. No offline/server history.

# Task 5 slice d — audience response and initial chat

Implemented `RoomSession.send(text): Promise<void>` with nonblank/8192-byte UTF-8 validation, creator-side immutable audience assignment, guest pending audience correlation established before sending the request, `audience-capacity` rejection, 30-second timeout, terminal cancellation, and a 100 unresolved-send ceiling. A successful assignment appends sender transcript text once and sends `chat-message` only on authenticated, ready owned peers named by the fixed recipient member IDs. Incoming chat is accepted only when addressed to the local member, derives author from the authenticated peer roster participant, and deduplicates by author/member plus message ID. Creator-alone sends reject with `no-audience` without adding transcript content. No signaling fallback, retries, delivery queue, receipts, typing, or opener behavior was added.

Focused full-session fake-peer test confirms guest-to-creator chat, duplicate delivery suppression, and creator-alone send rejection after guest departure. TDD red observed (`guest.send is not a function`) before implementation.

Verification evidence:
- `npm exec -- vitest run apps/web/test/session.test.ts` — 1 file passed, 30 tests passed.
- `npm test` — 16 files passed, 129 tests passed.
- `npx tsc --noEmit` — exit 0.
- `git diff --check` — exit 0.

# Task 5 slice e — ordinary message receipts

Connected `createReceipts` to ordinary outgoing transcript messages. Sender-side audience IDs are registered before handoff; `sent` is recorded only when `peer.send` accepts the frame. Readonly receipt snapshots are exposed on transcript entries. Incoming chat is appended before `delivered` is emitted, deduplicated by authenticated author member ID plus message ID, and duplicates replay the current delivered/viewed state. `RoomSession.markViewed` marks only an existing incoming chat once; receipt state remains in memory and is replayed when the author peer becomes ready. Incoming receipts are accepted only from the active authenticated peer for a known local-authored message and are applied against its exact member ID. No opener, typing, timers, or persistence changes.

Focused RED: both new cross-peer tests failed because transcript entries lacked receipt snapshots and duplicate receipt handling did not exist. Tests cover delivered versus viewed, foreign receipt rejection, and duplicate-message re-acknowledgment without duplicate transcript insertion.

Verification:
- `npm exec -- vitest run apps/web/test/session.test.ts` — 1 file passed, 32 tests passed.
- `npm test` — 16 files passed, 131 tests passed.
- `npx tsc --noEmit` — exit 0.
- `npx tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM --skipLibCheck apps/web/src/room/session.ts` — exit 0.
- `git diff --check` — exit 0.

# Task 5 slice f — bounded retry/expiry increment (partial)

Added a shared 100-entry cap for unresolved audience and delivery sends, a bounded one-second retry cadence for pending/sent fixed recipients on the current authenticated and relay-verified peer, per-message 30-second expiry, and epoch-guarded outgoing timers and receipt-tracker reset on terminal cleanup. Successful acknowledgments remove the outgoing entry when all recipients resolve; false handoffs remain pending. Existing received receipt replay is retained. The guest audience wait and delivery phases occupy one slot at a time.

Focused fake-clock cross-peer tests cover duplicate-free re-acknowledgment, message-specific expiry, backpressure and queue capacity. RED observed for retry and expiry before implementation. Verification: `npm exec -- vitest run apps/web/test/session.test.ts` 35 tests passed; `npm exec -- vitest run apps/web/test` 80 tests passed; `npm test` 134 tests passed; `npx tsc --noEmit`, explicit strict session typecheck, and `git diff --check` passed.

Remaining for slice f: wire definitive guest departure and reconnect-lease expiration to `recipientLeft`, including guest roster propagation and queue release; add focused same-key reconnect, immutable-audience, terminal room reuse and departure/lease tests. This increment retries periodically on a matching reconnected peer but does not yet explicitly test reconnect. Opening receipts and typing remain outside this slice. Pre-existing report changes remain uncommitted; this evidence was appended without replacing them.

# Task 5 slice f2 — definitive departure and server notice hardening

Definitive authenticated guest-leave frames, signaling guest-left notices, and authenticated creator roster omission now mark that stable recipient member ID `not-delivered`; ordinary peer offline/rebind still does not. Server `room-ended` signaling notices fail a pending join but no longer terminally close an admitted session. Added session regressions for a connected guest's signal-only notice and definitive recipient departure.

Verification: `npm exec -- vitest run apps/web/test/session.test.ts` — 37 tests passed; `npx tsc --noEmit` — exit 0. Remaining requested reconnect same-key/immutable-audience and room-reuse regression coverage was not completed in this increment.

# Task 5 slice g — typing

Added the approved Svelte-facing API: `RoomView.typingMembers` is always present and contains `{ memberId, alias }` records from the current participant roster, and `RoomSession.setTyping(typing)` broadcasts transient state over authenticated, relay-verified peer data channels only. Repeated `true` calls are throttled to one broadcast per second; active composing refreshes at that cadence. Incoming state is validated against room, peer, role and current participant, excludes own identity, and expires after three seconds. Typing timers/state are cleared on offline/terminal cleanup. Typing frames are never sent through signaling.

Focused RED: `npm exec -- vitest run apps/web/test/session.test.ts` failed because `typingMembers` was undefined before implementation. GREEN: same command — 1 file passed, 38 tests passed. Full verification: `npm test` — 16 files, 137 tests passed; strict session TypeScript check passed; `git diff --check` passed.

# Task 5 slice h — opener receipts

Opening text now uses the stable `opening:${creatorMemberId}` receipt ID on both room views, with the creator initializing an empty recipient set and growing only that opener audience as each Welcome is handed off. Guests acknowledge delivery after accepting the Welcome into their transcript; opener views are eligible for `markViewed`, and the ordinary authenticated receipt path and receipt replay handle acknowledgements. Empty opening text creates no receipt.

RED: unavailable (the implementation was applied before adding the focused assertion). GREEN: `npm exec -- vitest run apps/web/test/session.test.ts` — 1 file, 38 tests passed, including opener delivered/viewed state.

# Task 5 review round 1a — application frame admission

Peer-local admission starts from an explicit local member ID or, for the initial guest connection, the pinned creator's verified Welcome member credential. Both send and receive gate chat, typing, receipts and audience controls on that state; creator provisional guests remain blocked until promotion. Chat, typing and receipts are bidirectional, while audience controls retain directional restrictions. Session typing accepts authenticated current guest peers.

Focused reproduction before changes: `npx vitest run apps/web/test/peer.test.ts` — 26 passed; prior reported Welcome/room-end/roster failures did not reproduce, so no cause is established. Tests already wait on observable signed-frame delivery for positive cases; some negative assertions use a single microtask, which does not establish completion of cryptographic verification. No assertion was loosened.

RED: `npx vitest run apps/web/test/peer.test.ts -t 'accepts a pinned Welcome for a provisional'` — failed because send remained false after verified Welcome. GREEN and direction checks: `npx vitest run apps/web/test/peer.test.ts apps/web/test/session.test.ts` — 2 files, 64 tests passed. Real PeerSession tests use controlled RTC for creator/guest and guest/guest application frames and provisional admission.

Verification: `npm test` — 16 files, 137 tests passed; `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — exit 0 (config extends repository tsconfig and includes all apps and packages TS); `git diff --check` — exit 0. Targeted diff self-reviewed. Existing task-4 report and untracked paths left untouched.

# Task 5 review round 1b — cohesive receipt state

`not-delivered` is now terminal against late delivered/viewed receipts after recipient departure or expiry; `viewed` remains monotonic over a later delivered receipt. `recipientLeft` returns the messages it resolved, and the session immediately calls `finishDeliveryIfResolved` for those messages so outgoing slots are freed, while other still-pending recipients remain outstanding. Transport-only disconnect/rebind behavior is unchanged.

Openers now use explicit `recordOpening` and opener-scoped `addOpeningRecipient`; ordinary send audiences remain fixed. A successfully handed-off Welcome records `sent` for that guest on the stable opening-message receipt, without resetting prior status. Focused receipt tests cover both departure and expiry terminality, ordinary audience immutability, and opener handoff. Session regression covers immediate capacity release following definitive departure.

RED: `npm exec -- vitest run apps/web/test/receipts.test.ts apps/web/test/session.test.ts` — 3 expected failures: late receipt upgraded `not-delivered` (`expected 1, received 2`), `recordOpening` unavailable, and post-departure send remained `send-queue-full`.

GREEN: `npm exec -- vitest run apps/web/test/receipts.test.ts apps/web/test/session.test.ts` — 2 files passed, 44 tests passed. Full verification: `npm test` — 16 files passed, 139 tests passed; `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — exit 0; `git diff --check` — exit 0.

# Task 5 review round 1c — audience expiry and pending request retry

Local creator sends and creator-handled guest audience requests now share one audience selector. It excludes the sender, requires an online authenticated active peer or a disconnection timestamp still within the monotonic reconnect lease, and includes the local creator correctly in guest assignments. Expired disconnections are no longer treated as recipients merely because a timestamp remains present. Existing assignment snapshots remain immutable.

Guest audience requests remain pending for their original 30-second deadline and retry at one-second cadence using the same message ID. Retries target only the current authenticated, relay-verified creator peer; ready creator reconnection triggers a retry. Temporary false/backpressure results leave the request pending. Resolve, reject, timeout, and terminal cleanup cancel timers. Creator assignment deduplication replays the original assignment for a repeated request. No signaling frames were added.

Focused RED: before implementation, `npm exec -- vitest run apps/web/test/session.test.ts -t 'retries a dropped audience assignment'` timed out because the lost response was never retried. GREEN: retry test verifies stable request ID after a dropped assignment; lease test verifies an offline guest is excluded after expiry while another guest remains connected.

Verification: `npm exec -- vitest run apps/web/test/session.test.ts` — 41 tests passed; `npm test` — 16 files, 141 tests passed; `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — exit 0; `git diff --check` — exit 0.
# Task 5 review round 1d

## Changes

- Transcript receipt and viewed lookups now match both author member ID and
  message ID. Incoming chat duplicate state continues to use that composite
  identity, and duplicate delivery re-acknowledges through the original sender
  participant.
- Room received-message dedup state is capped at 4096 composite identities.
  At capacity a new identity is discarded without acknowledgement; an existing
  duplicate remains acknowledged. Opening transcript identities are counted in
  the same per-room set, which is cleared with the room's dedup state.
- Local chat submission uses the protocol chat-frame validator before message
  assignment, queueing, sending, or transcript insertion.

## TDD evidence

- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'rejects invalid chat controls before sending'`
  — failed as expected: invalid `U+0001` text resolved instead of rejecting.
- GREEN: `npm exec -- vitest run apps/web/test/session.test.ts -t 'rejects invalid chat controls|bounded dedup set|rejects foreign receipts'`
  — PASS, 3 focused tests.
- RED: with the dedup cap temporarily disabled,
  `npm exec -- vitest run apps/web/test/session.test.ts -t 'bounded dedup set'`
  — failed as expected: overflow identity was inserted.
- GREEN: restored 4096 cap; same command — PASS.

## Verification

- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file /
  43 tests.
- `npm test` — PASS, 16 files / 143 tests.
- `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json`
  — PASS.
- `git diff --check` — PASS.

# Task 5 round 3 — expired lease on reconnect

When a peer became ready, `handleReadyChange` directly removed the disconnect timestamp before the one-second outgoing retry tick could observe that its lease had expired. The next retry then treated the old fixed-audience message as eligible again. Presence updates also cleared disconnect timestamps, so both marker-removal paths now use `clearDisconnectMarker`: it resolves pending/sent receipts as `not-delivered` if the elapsed lease is expired, then clears the marker. In-lease reconnects retain the existing retry/cancellation behavior and may receive future messages as a current connected participant.

## TDD evidence

- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'does not revive an expired outgoing message'` — failed as expected: receipt was `sent`, expected `not-delivered`, when the peer became ready 2,001 ms into a 2,000 ms lease and before the retry timer fired.
- GREEN: `npm exec -- vitest run apps/web/test/session.test.ts -t 'does not revive an expired outgoing message|retries an unacknowledged message after stable-member reconnect'` — PASS, 2 tests. Covers no revived old handoff after expiry and preserved pre-expiry retry.

## Verification

- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file / 48 tests.
- `npm test` — PASS, 16 files / 148 tests.
- `npx tsc --noEmit` — PASS.
- `npx tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM --skipLibCheck apps/web/src/room/session.ts` — PASS.
- `git diff --check` — PASS.

# Task 5 round 2 — targeted lease, capacity, and duplicate receipt fixes

## Changes

- Retry passes now check the recipient's recorded disconnect timestamp against the same `reconnectWindowMs` lease used by audience selection. At expiry, unresolved recipient status is finalized as `not-delivered`; resolution removes the outgoing entry and frees queue capacity. The check is made immediately before every attempted handoff, so a reconnect timer tick cannot send past the deadline.
- `send` rejects with `message-capacity` before assignment/request when the bounded received-message set is full. Guest assignment replies repeat the check before delivery/transcript handoff, covering capacity consumed while awaiting the audience response.
- Duplicate chat insertion no longer sends an acknowledgment from `appendChat`; the chat handler emits exactly one acknowledgment, whose receipt helper preserves the latest per-message state (`viewed` over `delivered`).

## TDD evidence

- RED attempt for the lease regression first asserted a retry while the peer was disconnected. It failed as expected because no ready peer can accept a send; that expectation was invalid for the scenario, so the test was corrected to advance the injected clock to lease expiry and verify terminal receipt status and no subsequent retry frame.
- GREEN: `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file / 47 tests, including the corrected 2-second lease regression and one-replay duplicate assertion.
- The transcript-cap branches are guarded by existing fixed bound checks, but no capacity-saturation regression was added in this increment.

## Verification

- `npm test` — PASS, 16 files / 147 tests.
- `npx tsc --noEmit` — PASS.
- `npx tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM --skipLibCheck apps/web/src/room/session.ts` — PASS.
- `git diff --check` — PASS.

# Task 5 review round 1e — typing state consistency and send cleanup

`RoomPerson.typing` now derives from the same authenticated per-participant expiry map as the always-present `typingMembers`. Repeated `setTyping(false)` is a no-op unless a start is active, avoiding redundant stop frames. An accepted creator send or guest audience assignment clears local typing immediately; rejected sends leave typing untouched. The existing all-peer data-channel broadcast supports creator-to-guest and guest-to-guest typing where authenticated mesh peers exist. Offline and terminal cleanup retain the existing indicator/timer clearing behavior.

Focused TDD:
- RED: `npm exec -- vitest run apps/web/test/session.test.ts -t 'broadcasts throttled typing|clears local typing after an accepted send'` — 2 tests failed as expected: `RoomPerson.typing` remained false while the participant was typing, and successful send left the remote indicator set.
- GREEN: same command — 1 file passed, 2 focused tests passed.

Verification:
- `npm test` — PASS, 16 files / 144 tests.
- `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS.

# Task 5 review round 1f — regression coverage

Added session fake-peer regressions for a stable-member signaling reconnect with an unacknowledged message retry (one transcript entry and eventual author receipt), re-acknowledging a duplicate with the latest `viewed` receipt to its author, a later guest receiving neither an old fixed-audience message nor an audience receipt, and clearing transcript/message state when a terminal creator session is reused. Existing focused retry and roster reset tests were extended rather than duplicating coverage. No production defect was exposed; reconnect retry uses existing bounded retry behavior. Real coturn/browser reconnect remains Task 7 scope.

Verification:
- `npm exec -- vitest run apps/web/test/session.test.ts` — PASS, 1 file / 46 tests.
- `npm test` — PASS, 16 files / 146 tests.
- `npx tsc --noEmit --strict -p /tmp/opencode/msginq-round1-tsconfig.json` — PASS.
- `git diff --check` — PASS.
