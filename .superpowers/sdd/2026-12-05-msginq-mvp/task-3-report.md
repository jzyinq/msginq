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

## Fix round 1

The six independent-review P1 findings were fixed without expanding into
multi-role room lifetime work:

- peer close now invalidates every asynchronous negotiation, authentication,
  readiness, and ICE-gathering continuation; close cancels the active gathering
  timer and listener;
- `welcome` is a strict data-channel frame with exact fields, an ES256 compact
  credential bounded to 16 KiB, and an opening message bounded to 8 KiB;
- signaling forwards the authenticated source connection ID, and a peer bound
  to `remoteConnectionId` rejects missing or retired source generations;
- guest challenge proof attempts are serialized per challenge and mark a
  challenge used only after proof delivery succeeds, so a failed delivery can
  retry;
- committed welcome retries accept an optional current `connectionId`, run seat
  and relay checks against that rebinding, and persist the new binding;
- mesh additions are checked against the creator roster, and peer data handling
  verifies creator-pinned welcomes, expected guest keys, creator-only room end,
  and terminal closure.

### Integration interfaces

- `DataFrame` now includes
  `{v: 1, type: 'welcome', roomId, credential, openingMessage}`. Convert a
  committed `Welcome` to this frame before sending it over the authenticated
  creator-to-guest channel. `parseData` is the transport boundary; the peer
  additionally verifies `credential` with the pinned creator key.
- Normal signaling envelopes retain `roomId`, `token`, `frame`, and optional
  recipient `connectionId`, and now carry `sourceConnectionId` from the exact
  authenticated sending socket. Set `PeerOptions.remoteConnectionId` to require
  that source generation on receipt.
- `PeerOptions` accepts `localRole`, `remoteRole`, `creatorKeyId`, and
  `creatorPublicKey`. `MeshOptions.roster` contains `{memberId, keyId, role}`
  entries and is checked before a session is created.
- `Admission.commit(inviteId, guestKeyId, connectionId?)` uses the optional
  current authenticated signaling connection for committed welcome retries.

### TDD evidence

- RED: peer close tests exposed an ICE listener/timer leak and authentication
  state being restored after close.
- RED: admission retry tests exposed early challenge consumption and reuse of
  the original committed connection binding.
- RED: protocol and signaling tests exposed the missing bounded Welcome schema
  and missing signaling source-generation envelope.
- RED: peer role tests exposed unverified Welcome delivery, non-creator room
  closure acceptance, and roster bypass; a further close-during-verification
  regression exposed answer installation after close.
- GREEN: each regression was rerun after its focused implementation, followed
  by the full suite.

### Fix-round verification

- `npm exec -- vitest run apps/web/test/peer.test.ts apps/web/test/admission.test.ts`
  — PASS, 2 files / 20 tests.
- `npm test` — PASS, 12 files / 68 tests.
- Explicit strict TypeScript check over protocol, web, and signaling sources
  and tests — PASS.
- `npm audit --omit=optional` — 0 vulnerabilities.
- `git diff --check` — PASS.

The unrelated untracked `reports/` and `research_notes/` paths were not
modified.

## Fix round 2

The four remaining review findings were fixed without adding room lifecycle,
deployment, credentials, or UI behavior:

- offer and answer payloads now carry signed `fromConnectionId` and
  `toConnectionId` values; the peer requires both IDs in the routed envelope,
  checks them against its local and expected remote generations, and never
  uses the recipient ID as a source fallback;
- the signaling service checks signed source and target generations against the
  authenticated source socket and current recipient socket, and forwards the
  original token plus bounded `connectionId` and `sourceConnectionId` routing
  metadata;
- a second `issueChallenge` call for the same unconsumed guest/socket pair is
  an explicit retry and rotates the signed challenge, invalidating proofs made
  for the old token while preserving concurrent proof idempotence for one
  valid token;
- initial commit context must match the reservation socket before seat and
  relay callbacks run; committed same-key retries retain their current-socket
  rebinding checks;
- direct peers and meshes now require explicit role, creator-key, connection,
  and roster context; creator public-key thumbprints and creator-signed guest
  roster credentials are verified before negotiation is installed or data is
  dispatched; Welcome credentials additionally bind room, guest key, member,
  and reservation, and room-end remains creator-only and terminal.

### Round-2 integration interfaces

- `OfferFrame` and `AnswerFrame` contain
  `fromConnectionId` and `toConnectionId` alongside the existing key and
  attempt bindings. The sender signs its own current connection ID and the
  exact recipient generation.
- The normal server forwarding message is
  `{type: 'signal', roomId, token, frame, connectionId, sourceConnectionId}`.
  `sourceConnectionId` is server-authenticated routing metadata, not peer
  identity: clients must still verify the original `token`, key IDs, attempt,
  and signed connection IDs. A web signaling adapter should submit only
  `{type: 'signal', token, connectionId}` from `onSignal`; it must not echo
  untrusted envelope metadata as authentication.
- `PeerOptions` requires `localConnectionId`, `remoteConnectionId`,
  `localRole`, `remoteRole`, `creatorKeyId`, `creatorPublicKey`, and a
  matching `rosterMember`. A guest roster entry carries its creator-signed
  member `credential`. A guest Welcome path also requires `reservationId`.
  `MeshOptions` requires the same creator context and a non-optional roster.
- `Admission.issueChallenge` rotates an unconsumed challenge when explicitly
  called again for the same guest/socket. `Admission.commit(..., connectionId)`
  rejects an initial connection mismatch; after commitment, a same-key retry
  may rebind only after the current seat and authenticated-relay checks pass.

### Round-2 TDD evidence

- RED: protocol, admission, peer, and mesh regressions failed respectively on
  missing signed connection generations, challenge replay, ignored initial
  commit context, and implicit role/roster authority.
- RED: a wrong creator thumbprint, wrong reservation credential, wrong
  creator-signed roster credential, and actual-server missing/mismatched/
  replaced source envelopes were rejected by the new tests before the fixes.
- GREEN: the focused suites passed after each implementation group, including
  the cross-layer server-to-peer forwarding test.

### Round-2 verification

- `npm exec -- vitest run apps/web/test/peer.test.ts apps/web/test/admission.test.ts`
  — PASS, 2 files / 28 tests.
- `npm exec -- vitest run apps/web/test/peer.test.ts apps/web/test/admission.test.ts packages/protocol/test/wire.test.ts apps/signal/test/rooms.test.ts`
  — PASS, 4 files / 49 tests.
- `npm test` — PASS, 12 files / 77 tests.
- Explicit strict TypeScript check over protocol, web, and signaling sources
  and tests — PASS.
- `npm audit --omit=optional` — 0 vulnerabilities.
- `git diff --check` — PASS.

The unrelated untracked `reports/` and `research_notes/` paths were not
modified.
