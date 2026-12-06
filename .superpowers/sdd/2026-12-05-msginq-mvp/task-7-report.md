# Task 7 slice a — local relay admission smoke

- Baseline `npm run test:e2e`: failed because the script did not exist.
- The first Playwright run without a fixture failed because no base URL existed.
- The first integrated run reached waiting but the test's origin assumption
  failed: invites intentionally use the public app origin. The local smoke now
  takes only the fragment from the popup and navigates to the loopback origin.
- Initial `npm test` discovered the Playwright spec as a Vitest suite: 22 suites
  passed, one failed. Excluding the e2e directory fixed test discovery.
- Final `npm test`: 22 files and 162 tests passed.
- `npm run check --workspace @msginq/web`: zero errors and warnings.
- `npm run build --workspace @msginq/web`: passed.
- `npm run test:e2e`: one passed with installed Google Chrome and real coturn;
  both contexts reported relay policy and relay/relay selected candidates.
- After the run, `docker ps -a --filter label=msginq.e2e` showed no containers.

The fixture uses a unique project label and random local-only credential, host
networking, and loopback listener/relay addresses. It cannot guarantee cleanup
after SIGKILL or a host crash. Its UDP-only loopback smoke is not evidence for
TLS, restrictive networks, mobile browsers, or security review. Cloudflare,
invite-reuse/shutdown, reconnect, and broader privacy tests remain follow-up.
No production credentials, deployment, or production app changes were used.

## Task 7 slice c — hosted Cloudflare TURN issuer

- Exported `createCloudflareTurnIssuer(options): () => Promise<RTCIceServer[]>`
  from `apps/signal/src/turn.ts`. Options are server-only `keyId`, TURN-key
  `keySecret` (not a general API token), and optional injected `fetch`.
- Uses the fixed Cloudflare `generate-ice-servers` endpoint, bearer
  authorization, JSON `{ "ttl": 600 }`, and a 3-second abort deadline. It
  accepts only HTTP 201 and a bounded (64 KiB) JSON response with nonempty
  username/password and both approved relay URLs. STUN and unknown addresses
  are discarded; absent UDP or TLS paths fail closed.
- Any provider, timeout, response-size, or parsing failure is replaced by the
  fixed `Cloudflare TURN credential issuance failed` error, without provider
  body or secret leakage. No room websocket wiring or browser refresh was
  included in this slice.
- Contract reference: https://developers.cloudflare.com/realtime/turn/generate-credentials/
- Stub-fetch tests cover successful request/filtered output, HTTP failure,
  timeout, malformed/missing credentials, missing TLS/UDP paths, and an
  oversized body. Focused tests: 10 passed. Full `npm test`: 22 files / 170
  tests passed. Strict standalone TypeScript check of `apps/signal/src/turn.ts`
  passed.
- `npm run check --workspace @msginq/signal` is unavailable because the signal
  workspace defines no `check` script; the direct strict `tsc` invocation was
  used instead. No `.env.cloudflare.local`, live API request, or deployment
  was accessed.

## Task 7 slice b — two guests

- Added real Chromium/coturn coverage with three isolated contexts: distinct
  invitations and aliases, automatic entry, used-link refusal in another tab,
  Unicode/formatted guest messages, creator delivery to everyone, explicit End,
  and creator refresh with both guests connected. Old invitations show the
  exact No conversation copy after both shutdown paths. All three contexts
  selected relay/relay candidates.
- `npm run test:e2e`: 3 passed (36.9s); fixture cleanup left no labelled
  containers on the preceding run. `npm test`: 22 files / 162 tests passed;
  web check: 0 errors, 0 warnings; web build passed.
- Native headless Chrome did not report the guest tab hidden after another tab
  was brought forward. The initial strict visibility assertion failed.
  Consequently this run did **not** establish background delivery-before-view
  or a focus-caused Viewed transition; the test checks that transition only if
  native visibility and focus actually indicate a background tab. No app API
  was overridden. A browser environment with reliable native focus is still
  needed for that coverage.
- The initial refresh check allowed only 30 seconds and failed; the design has
  liveness plus a reconnect grace period. With a 65-second assertion timeout,
  both guests ended and the old invites were refused. No production code was
  changed. Reconnect, negative TURN, privacy, and Cloudflare remain separate.

## Task 7 hosted relay slice b — RoomService issuer integration

- Interface: `createRoomService({ turnIssuer: () => Promise<RTCIceServer[]> })`
  accepts the issuer exported by `createCloudflareTurnIssuer`; it is mutually
  exclusive with the existing synchronous `turn` coturn fixture. Existing
  `turn` and `turn-unavailable` signal messages are unchanged.
- Issuance is outside the mutation queue and completion is serialized and
  revalidated. It is limited to 32 simultaneous provider calls and one per
  room/key, with no queue. Successful results are cached for 600 seconds
  from request start and reused only with more than 60 seconds remaining;
  failures have a five-second cooldown. Replacement sockets receive no stale
  completion; they can request a cached result after authentication.
- RED: `npx vitest run apps/signal/test/rooms.test.ts -t 'issues hosted TURN asynchronously'`
  failed: expected one `turn` message, received zero.
- GREEN: `npm test` passed 22 files / 175 tests; strict standalone
  `npx tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler apps/signal/src/rooms.ts apps/signal/test/rooms.test.ts`
  passed. Web check passed with zero errors and warnings; web build passed.
- Self-reviewed the scoped diff. No live provider, credentials, deployment,
  browser changes, or production environment loader were used. E2E was not
  run in this slice because its relay fixture launches infrastructure.

## Task 7 hosted relay slice c — browser initial grant

- Interfaces: existing `turn` / `turn-unavailable` messages and injected
  `SessionDependencies.iceServers` remain unchanged. A validated TURN-only
  grant gates peer setup; control admission proceeds while a per-socket,
  epoch-guarded queue holds at most 32 negotiation events. Overflow invalidates
  that socket's queue and fails pending entry without closing healthy channels.
  Stale departed guest connections are removed from the deferred queue.
- RED: `npm test -- apps/web/test/session.test.ts -t 'waits for each delayed TURN grant'`
  failed: expected zero creator peers before a grant, got one.
- RED: `npm test -- apps/web/test/session.test.ts -t 'keeps an initial TURN failure'`
  failed: expected `error` / `turn-unavailable`, got `waiting` after
  `room-opened`.
- RED: `npm test -- apps/web/test/session.test.ts -t 'does not negotiate a deferred guest'`
  failed: expected zero creator peers after guest departure, got one.
- GREEN: `npm test` passed 22 files / 181 tests;
  `npm run check --workspace @msginq/web` reported zero errors and warnings;
  `npx tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler apps/web/src/room/session.ts apps/web/test/session.test.ts`
  passed; `npm run build --workspace @msginq/web` passed; `git diff --check`
  passed. One earlier full run failed `signaling_drop_does_not_close_authenticated_room`
  (`guest` ended); its immediate isolated rerun and subsequent full runs passed.
- Self-reviewed the scoped diff. No live provider, credentials, deployment, or
  environment loader was used. E2E was not run: its fixture launches
  infrastructure. Expiry and refresh remain later slices.

## Task 7 hosted relay slice d — runtime configuration and runbook

- Added `npm run start:signal` and `apps/signal/src/main.ts`; the Node service
  binds `127.0.0.1` by default, serves no web assets, and reports only generic
  startup errors.
- `signalOptionsFromEnv` rejects missing, partial, malformed, or mixed provider
  configuration. Production requires a parseable exact HTTPS Origin plus both
  `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`; provider issuance uses the existing
  server-side Cloudflare issuer as RoomService's `turnIssuer`. Local coturn
  requires distinct `TURN_LOCAL_URLS` and `TURN_LOCAL_SHARED_SECRET` settings.
  The local browser Origin defaults to `http://localhost:5173`.
- Added `deploy/Caddyfile` and `deploy/README.md`: TLS static hosting from a
  separate read-only web dist mount, same-origin `/signal` reverse proxy,
  CSP/referrer policy, no configured request logs, and local secret loading
  guidance. This slice does not publish or deploy.
- RED: initial focused test run failed because `apps/signal/src/runtime.ts`
  did not exist. GREEN: `npm exec -- vitest run apps/signal/test/runtime.test.ts`
  passed 10 tests, including incomplete/mixed configurations and safe errors.
- Verification: `npm test` passed 23 files / 191 tests;
  `npm run check --workspace @msginq/web` reported 0 errors / warnings;
  `npm run build --workspace @msginq/web` passed;
  strict standalone TypeScript check of runtime, entrypoint, and focused tests
  passed; `git diff --check` passed.
- No real credential file was read, no Cloudflare calls were made, and no
  deployment or publish occurred. Browser grant refresh, negative/reconnect/
  privacy E2E and real-provider probes remain later work.

## Task 7 slice e — local privacy and unreachable relay

- Added isolated Chrome/coturn privacy coverage: a plain HTTP preview precedes
  automatic single-use admission; selected candidate pairs are relay-only;
  synthetic opener, chat and decoded invite secret are checked against
  signaling frames and browser HTTP URLs, headers and bodies without storing payloads.
  The test checks fragment removal, browser storage, safe formatted text and
  blocks/reports third-party HTTP requests.
- In a separate browser context only, replaced the issued relay URLs with an
  unreachable loopback URL while preserving credentials and relay policy.
  The existing app showed “Unable to connect”; the test checks peer creation,
  relay policy, candidate types and absence of the opener. No app fix needed.
- `TMPDIR=/tmp/opencode npm run test:e2e`: 5 passed (56.7s); Vite emitted
  loopback WebSocket ECONNRESET messages during cleanup. Headless Chrome did
  not expose background visibility/focus, so the existing background transition
  assertion was skipped. An earlier run passed both new tests but failed the
  existing two-guests test at creator shutdown; the subsequent full run passed.
  Two initial runs failed the new negative test because the injected TURN
  configuration omitted credentials and Chrome did not create a peer; keeping
  the issued credentials corrected the test setup.
- `npm test`: 23 files, 191 tests passed. No provider, deployment, real
  credentials, or non-local network was used. Reconnect remains a later slice;
  these local checks do not replace security review or real-network testing.

## Task 7 slice f — same-tab local reconnect

- Added constructor instrumentation confined to the E2E contexts. After real
  admission over coturn, the guest closes its `/signal` WebSocket and RTC peer
  without navigation; the test observes the closed and newly connected RTC
  generations on both endpoints, a new open signaling socket, relay-only
  configuration and selected relay/relay candidate types. It checks unchanged
  participant aliases, a single opener, and chat delivery in both directions.
  No fresh invite or reload is used and no candidate addresses are logged.
- `TMPDIR=/tmp/opencode npm run test:e2e -- reconnect.spec.ts`: 1 passed
  (2.2s); `TMPDIR=/tmp/opencode npm run test:e2e`: 6 passed (58.0s).
  Vite logged loopback WebSocket ECONNRESET during cleanup; the existing
  headless background visibility/focus transition was not asserted.
- `npm test`: 23 files and 191 tests passed. No product fix was needed.
  This exercises deliberate browser-side closure against local coturn, not
  arbitrary network failures, managed credential TTL/refresh or a live provider.
  No provider, deployment, or real credentials were used.

## Task 7 hosted relay admission diagnostics

- Added opt-in, test-only diagnostics for the `room.spec.ts` hosted relay probe.
  Enable with `E2E_DIAGNOSTICS=1`; the runner passes this setting to Playwright.
  Diagnostics are emitted only when the room test fails, and only include
  bounded counts of allowlisted `/signal` event types by direction, RTCPeerConnection
  count, local candidate count/types, local/remote offer/answer operation counts,
  capped ICE/peer/gathering state transitions,
  numeric ICE error codes, selected candidate/relay/DTLS states, and UI visibility
  booleans. No raw frames, payloads, token/IDs/URLs, IPs, SDP, text, or raw errors
  are retained or printed. Default runs do not install the diagnostic observers.
- Provider grant (`turn`), admission message type counts (`join`, `join-challenge`,
  `proof`, `authorize`), opaque signaling-envelope counts (`signal`), and
  local/remote offer/answer API operation counts distinguish those phases from
  ICE gathering, ICE connection, DTLS, and selected relay state. Signed
  negotiation token contents are deliberately not decoded.
- `TMPDIR=/tmp/opencode npm run test:e2e -- tests/e2e/room.spec.ts`: passed
  with real local coturn (1 passed).
- Diagnostic path was exercised locally by setting
  `E2E_DIAGNOSTICS=1 E2E_EXPECT_RELAY_PROTOCOL=tls` against UDP-only local
  coturn, intentionally causing the relay-protocol assertion to fail. The
  emitted record showed challenge/proof/authorize, offer/answer operation counts
  (including both candidate selections), relay candidates, UDP, connected ICE
  and DTLS, and opener booleans; output contained no raw credential/frame/IP.
  This expected failure validates reporting, not TLS support.
- Web workspace check passed with zero errors and warnings; `git diff --check`
  passed. The hosted probe was not run and no credentials were read.

## Task 7 hosted failure fix

- Reduced the default non-trickle ICE gathering deadline from 15s to 4s.
- At deadline, negotiation validates and signs only the current local SDP snapshot. Existing strict relay-only candidate, ICE, and fingerprint checks remain authoritative; an invalid/no-candidate snapshot fails closed. Later candidates are not forwarded or used to mutate the signed frame.
- Preserved early-complete behavior, configurable timeout, and close/cancellation cleanup.
- Added controlled-RTC PeerSession coverage for signing/forwarding a relay snapshot before gathering completes and refusing a snapshot with no candidate.
- No live provider or real credentials used.

Verification: focused peer tests (28 passed); full unit suite (192 passed); `npm run check --workspace @msginq/web` (0 errors, 0 warnings).

## Task 7 hosted relay admission diagnostics follow-up

- Extended only the opt-in `room.spec.ts` diagnostics: signaling event counts
  now include `guest-connected`, `guest-authenticated`, and `guest-admitted`;
  a fixed safe-error allowlist records only counts for approved error names/
  codes. RTCDataChannel instrumentation counts inbound and outbound frames
  whose parsed type is `welcome`, `roster`, or `receipt`. It retains no frame
  content, peer identifiers, URLs, credentials, raw errors, or timing text.
- Verification: `TMPDIR=/tmp/opencode npm run test:e2e -- tests/e2e/room.spec.ts`
  passed (1 test) against the local relay fixture. No hosted rerun, credential
  access, or product changes were made.

## Task 7 hosted TLS readiness race

- Controlled `PeerSession` regression test holds `getStats()` with a promise after the creator channel opens, sends a correctly creator-signed Welcome before readiness is released, then releases relay stats. Before the fix, the focused test failed: `expected [] to deeply equal [Welcome]`. This reproduces the suspected loss in `wireChannel`'s `!ready` drop path.
- On the initial readiness interval only, the pinned incoming channel on a guest peer queues at most two small strings in order: Welcome, then an optional roster. It does not queue application frames. On verified readiness, queued frames pass sequentially through `handleDataFrame`, retaining existing schema, room, role, and signature verification. The buffer is cleared on channel close or peer close; queued frames are discarded if the peer is no longer live/ready or its channel is not open.
- RED: focused readiness-race test failed before implementation because no Welcome reached `onFrame` after readiness was released (`expected [] to deeply equal [Welcome]`).
- GREEN: `npm exec -- vitest run apps/web/test/peer.test.ts -t 'delivers a pinned Welcome received while relay readiness is pending'` — 1 passed.
- Verification: `npm exec -- vitest run apps/web/test/peer.test.ts` — 29 passed; `npm test` — 23 files and 194 tests passed; `npm run check --workspace @msginq/web` — 0 errors / warnings; strict standalone TypeScript check of peer implementation and focused test — exit 0.
- Hosted controller rerun remains with the parent session. No live credentials or provider access used here.

## Task 7 credential refresh slice g1 — server grant validity

- Added server-generated integer `validForMs` to TURN replies. Local grants
  report the ten-minute lifetime minus the current subsecond fraction, matching
  coturn's floor-to-seconds expiry. Hosted issuance and cached replay report the
  remaining duration against the server-side request expiry; replay does not
  restart the full duration. TTL values share the exported TURN lifetime.
- Kept hosted provider work outside the mutation queue and retained existing
  authorization checks before any response, including stale-connection
  completion drops. The existing authenticated `{ type: "refresh" }` path
  remains unchanged.
- Documented the wire shape and duration semantics in the design spec for
  future browser renewal. Updated hosted fixed-clock/cache-replay and exact
  local validity tests.
- RED: focused room suite failed because `validForMs` was undefined for hosted
  and local TURN replies (2 failures).
- GREEN: `npm exec -- vitest run apps/signal/test/rooms.test.ts` — 21 passed;
  `npm test` — 23 files / 194 tests passed;
  `npx tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler apps/signal/src/rooms.ts apps/signal/src/turn.ts apps/signal/test/rooms.test.ts` — exit 0;
  `git diff --check` — exit 0.
- A later full-suite run hit one intermittent existing
  `peer.test.ts` readiness-race failure (193/194); the immediate full-suite
  rerun passed all 194 tests, with strict TypeScript and diff check also passing.
- No browser changes, live credentials, provider calls, or external actions.
# Task 7 credential refresh slice g2

## RED
- Added fake-clock test for proactive refresh at 45 seconds before a 100-second grant, transient `turn-unavailable` preserving the connected composer, and a 5-second retry.
- `cd apps/web && npx vitest run test/session.test.ts` initially failed as expected: no `refresh` command was sent.

## GREEN
- `cd apps/web && npx vitest run test/session.test.ts`: 56 passed.
- `npm run check --workspace @msginq/web`: passed, 0 errors and 0 warnings.
- `npm test`: 194 passed, 1 unrelated failure at `apps/web/test/peer.test.ts:1523` (`delivers a pinned Welcome received while relay readiness is pending`).

## Interfaces and behavior
- A TURN message with positive finite optional `validForMs` starts a timer for `validForMs - 45_000` when over 45 seconds, otherwise half its lifetime. This avoids an immediate loop for short grants.
- Authenticated signaling connection sends `{ type: 'refresh' }`; transient unavailability/send failure retries after 5 seconds while the grant remains valid. Expiry disables new negotiations. Existing injected ICE config and responses without `validForMs` remain supported.
- Timers are scoped to the current signaling generation and cleared on invalidation. Existing peer allocations are not renewed or restarted (g3).

## Task 7 regression stabilization

- Fixed the readiness-race test setup to dispatch `ondatachannel` only when
  the fake channel is not already wired (`!connection.channel.onopen`).
  This handles either identity ordering: an offerer may have its channel
  wired during peer creation, and redispatching that same channel closes it.
  The pending `getStats()` hold and early pinned Welcome assertions are intact.
- Focused test: `npm exec -- vitest run apps/web/test/peer.test.ts -t 'delivers a pinned Welcome received while relay readiness is pending'`
  — 1 passed.
- Peer tests: `npm exec -- vitest run apps/web/test/peer.test.ts` — 29 passed.
- Full suite, run twice: `npm test` — 23 files / 195 tests passed each run.
- `npm run check --workspace @msginq/web` — 0 errors, 0 warnings.
- Strict standalone TypeScript check of `apps/web/src/rtc/peer.ts` and
  `apps/web/test/peer.test.ts` — passed.
- An initial TypeScript invocation used the wrong source path
  (`apps/web/src/room/peer.ts`) and failed with TS6053; corrected invocation
  above passed. `git diff --check` passed.

## Task 7 credential refresh slice g3 — relay credential rotation

### RED
- Added a fake-clock/signaling regression covering identical cached grants,
  rotation after genuinely changed credentials with a ready peer, transcript
  preservation, and an identical grant on the replacement socket.
- `npm exec -- vitest run apps/web/test/session.test.ts -t 'rotates signaling once'`
  failed as expected: no `resume` command was sent after the changed grant.

### GREEN
- The focused regression passed.
- `npm test`: 23 files and 196 tests passed.
- `npm run check --workspace @msginq/web`: 0 errors and 0 warnings.
- Strict standalone TypeScript check of `apps/web/src/room/session.ts` and
  `apps/web/test/session.test.ts` passed.

### Interfaces and behavior
- No interface or wire changes. Validated TURN servers are compared in memory;
  the initial grant establishes the baseline and identical grants do not rotate.
- On the current signaling connection, a changed grant rotates once per room
  epoch only when the room is connected and at least one current peer is ready,
  authenticated, and relay-verified. It uses existing signaling close/reconnect
  and creator resume/rebind; replacement-socket regrant does not loop. Terminal
  cleanup invalidates reconnect through the existing epoch/generation guards.
- Failed renewal, or a changed grant without an active peer, does not initiate a
  rotation. No credentials are logged, and no direct ICE path was added.

## Task 7 credential refresh slice g4 — active local coturn renewal

- Added a deterministic browser renewal regression in `tests/e2e/reconnect.spec.ts`.
  Only the guest context shortens its first received TURN grant's advertised
  `validForMs` to 2.5 seconds using a context-local WebSocket message seam, after
  which native signaling and the real coturn transport remain in use. The
  creator's grant and local fixture credentials/policy are unchanged.
- The test observes the guest's new connected peer generation and subsequent
  creator peer generation, both using relay policy and selected relay/relay
  candidates. It verifies both signaling sockets remain open, aliases and the
  one opener remain stable, and messages resume in each direction. No addresses,
  credentials, or signaling payloads are logged. No production code changed.
- Focused verification: `TMPDIR=/tmp/opencode npm run test:e2e -- reconnect.spec.ts`
  — 2 passed (4.6s), including existing deliberate reconnect coverage.
- Full local E2E: `TMPDIR=/tmp/opencode npm run test:e2e` — 7 passed (1.0m).
  Fixture cleanup logged two Vite WebSocket `ECONNRESET` messages during
  teardown. Headless Chrome could not expose native background visibility/focus;
  that pre-existing transition was not asserted.
- Units: `npm test` — 23 files and 196 tests passed. Web check — 0 errors and
  0 warnings. Web build passed. `git diff --check` passed.
- No live provider, credentials, deployment, or fake transport was used. This
  validates managed renewal/rebind against the local authenticated coturn
  fixture; it is not evidence for hosted provider renewal or restrictive networks.

## Task 7 review round 1a — renewal rotation and validity validation

- Replaced the room-epoch rotation guard with a closure-local guard for each
  current signaling socket. A socket rotates once when a changed grant arrives
  with a healthy relay peer; an identical first/cached grant on its replacement
  does not loop, while a later changed grant can rotate again in the same room.
- `validForMs`, when present, is accepted only as a positive safe integer no
  greater than the 600,000 ms TURN lifetime. Invalid initial grants fail
  closed; an invalid refresh leaves the existing healthy grant and peers intact.
  Legacy grants omitting the field remain accepted.
- Local and hosted signaling durations are now floored and bounded to a
  positive integer no greater than the TURN lifetime, including fractional
  clock values and hosted issuance completing after a clock rollback.
- RED: the second consecutive renewal regression failed before changing the
  rotation guard: expected a second resume, received one.
- Verification: `npm test` — 23 files / 204 tests passed;
  `npm run check --workspace @msginq/web` — 0 errors / warnings;
  `npm run build --workspace @msginq/web` — passed; strict standalone
  TypeScript check of the touched web/signal implementation and tests — passed.
  `git diff --check` — passed.
- No live credentials, provider calls, deployment, or E2E infrastructure used.

## Task 7 review round 1b — bounded Cloudflare issuer deadline

- Added an explicit 3-second deadline race so issuer settlement does not depend
  on injected fetch or response-body reads honoring `AbortSignal`. Timeout still
  aborts the request and best-effort cancels an active reader; cancellation is
  fire-and-forget so it cannot block oversized-response/error cleanup.
- Added stub regressions for fetch that never settles after abort and a stalled
  body read whose cancellation also never settles. Both assert bounded generic
  failure, observed abort, and (for body reads) attempted cancellation. Existing
  success and provider/error tests remain.
- RED: focused regressions failed before the fix by reaching Vitest's 5-second
  test timeout. GREEN: `npm exec -- vitest run apps/signal/test/turn.test.ts -t
  'ignores abort|body reads ignore abort'` — 2 passed.
- Verification: `npm test` — 23 files / 206 tests passed; strict standalone
  TypeScript check of `apps/signal/src/turn.ts` and `apps/signal/test/turn.test.ts`
  passed; `git diff --check` passed.
- No live provider, credentials, deployment, or external infrastructure used.

## Task 7 review round 1c — Compose and local coturn fixtures

- Added `deploy/compose.yml` for a Node 22 signal service and Caddy. Only Caddy
  publishes HTTP/S; Caddy alone mounts web dist read-only; signal source,
  protocol source, and installed dependencies are read-only. Only signal gets
  the Cloudflare TURN key environment variables. No Dockerfile/build context
  includes repository files or secrets.
- Caddy now has explicit exclusive `/signal` and `/healthz` `handle` routes
  before static fallback. Existing CSP/security headers remain; request logging
  stays disabled.
- Added fixture-only `deploy/turnserver.conf` with loopback listener/relay
  settings and reused it from E2E. The fixture still sets randomized listener
  port, relay port range, and secret on invocation.
- Documented Linux x86_64 / Docker Engine / Compose v2 and host Node 22
  provisioning (`npm ci`, web build), Compose usage, and clarified that
  `TURN_KEY_API_TOKEN` means the TURN key's secret paired with `TURN_KEY_ID`,
  not a general/scoped Cloudflare API token. Renamed misleading local
  `apiToken` variables to `keySecret`.
- Verification: dummy-only
  `APP_DOMAIN=example.invalid TURN_KEY_ID=dummy-key-id
  TURN_KEY_API_TOKEN=dummy-turn-key-secret docker compose --env-file /dev/null
  -f deploy/compose.yml config -q` passed; `npm test` passed 23 files / 206
  tests; web check reported 0 errors / warnings; web build passed.
- `git diff --check` and scoped diff review run; Caddy binary unavailable for
  `caddy validate`. No E2E fixture, live provider, real env file, publish, or
  deployment was run.

## Privacy and receipt coverage

- `ea8a56f` checks cookies, Cache Storage, service workers, and the guest's
  app-controlled current URL and history state. It does not claim that the
  browser's own history was scrubbed.
- The two-guest test disables Playwright's focus emulation on one guest and
  switches tabs. It asserts Delivered while the guest is unfocused and Viewed
  after real focus returns. It need not become hidden to qualify as unfocused.
- The first full run had six local admission failures. `-n` disabled loading
  coturn configuration and the follow-up use of `--config=...` was unsupported
  by coturn 4.6.3. Replacing both with `-c <path>` loaded the loopback config.
  The focused privacy/two-guest suite subsequently passed all four cases.

## Final defensive fix wave and controller verification

- `a7aa9d3` validates the opener before room entry and the complete Welcome
  before committing admission. The opener accepts LF and up to 8,192 UTF-8
  bytes; ordinary chat validation is unchanged.
- Terminal cleanup drops opener, draft, and invite popup references. The creator
  retains up to 256 invite records for the room lifetime, preserving used-invite
  detection. Labels are looked up by invite ID without retaining duplicate URLs.
- Focused RED tests covered multiline rejection, invalid Welcome commit, missing
  creator-entry validation, invite capacity/lookup, and opener retention. After
  the changes, the focused suite passed 93 tests; the controller reran all 212
  unit tests, Svelte diagnostics, and root and web TypeScript checks successfully.
- Real Chromium/coturn suite: 7/7, including new multiline opener, native
  focus-driven receipts, privacy assertions and active grant renewal. One
  earlier run after the coturn fix failed at creator shutdown; that case then
  passed three focused repeats and the final full run. Some runs logged Vite
  WebSocket resets during teardown without failing.
- Live Cloudflare smoke on the final production code admitted guests and
  delivered a multiline opener with relay/relay routes: regular mode 3/3,
  TLS/443-only mode 3/3. Only the test parent loaded the server credentials.
- Dummy Compose validation and networkless Caddy syntax validation passed. A
  private Docker-network smoke with no published ports verified static HTTPS
  routing, security headers, `/healthz`, and a same-origin WebSocket upgrade.
- Physical Safari/mobile and target UDP-blocked VPN/proxy verification remain
  release gates. The local reconnect test deliberately interrupts real WS/RTC;
  it does not simulate an arbitrary external network loss. No public deployment.

## Task 7 final review — one-shot invitation handoff

- Replaced the module-level invitation string prop with a one-shot consumer.
  Synchronous fragment capture and history scrub remain before mounting; the
  first App mount consumes the value and clears the private mutable closure
  before decode/autojoin begins. Subsequent calls return an empty string.
- Added a focused consumer regression (RED: missing export; GREEN: 3 fragment
  tests passed). The privacy E2E now uses `BrowserContext.cookies()` for each
  context, covering HttpOnly cookies as well as script-readable cookies.
- Verification: focused privacy E2E — 2 passed; full local E2E — 7 passed;
  `npm test` — 23 files / 213 tests passed; web Svelte check — 0 errors /
  warnings; web production build passed; `git diff --check` passed.
- Source review confirms synchronous scrub-before-mount/signaling ordering and
  unchanged autojoin/retry flow. This is a source-level reference-lifetime
  correction, not a claim of JavaScript heap or physical memory erasure.
- No live provider, credentials, deployment, or non-local network used.
