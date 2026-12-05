# msg.inq.pm MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an account-free disposable chat with single-use invitations, relay-only encrypted group messaging, and per-person delivery and view receipts.

**Architecture:** A static Svelte app runs the room and keeps its data in browser memory. A Node WebSocket service handles introduction and short-lived presence; Cloudflare Realtime TURN routes authenticated, browser-to-browser WebRTC data channels in production, and coturn does so locally. The creator’s tab controls admission, the roster, and room closure.

**Tech Stack:** Svelte 5, TypeScript, Vite, Tailwind CSS, Bits UI, Node.js LTS, `ws`, Cloudflare Realtime TURN, coturn for local tests, Web Crypto, `jose`, Zod, Vitest, and Playwright.

**Spec:** [2026-12-05-msginq-design.md](../specs/2026-12-05-msginq-design.md)

## Global Constraints

- “Start with up to six simultaneous participants: the creator and up to five guests.”
- “Only the creator can generate new invite links.” A valid unused link joins automatically; the room ends when the creator ends it or leaves.
- “Configure relay-only ICE from the first connection through reconnects; never fall back to a direct connection.”
- “Tabs keep drafts, room state, membership keys, and chat history in memory.” The theme preference is independent of the room and may be saved locally.
- “No analytics, session recording, or diagnostics containing chat, secrets, or signaling bodies.” Serve all assets from the app origin.
- Deploy static browser assets read-only and keep their build and publishing credentials out of the signaling and TURN workloads. A compromised signaling service must not be able to replace the browser app.
- “New guests get the welcome and live chat from then on. Other previous messages are not replayed.”
- Product copy: `No conversation`, `This invite has already been used`, `New single-use invite`, `Copy link`, `Delivered to everyone`; keep the people list visible on desktop and mobile.

## Review Focus

1. An interrupted or concurrent invite redemption cannot admit two identities or lock out the first tab after commit — Tasks 1 and 3.
2. No welcome, content, or receipts cross a channel until its signed negotiation and relay-only route both pass validation — Task 3.
3. Backgrounding or losing signaling alone does not close a live room; refreshing the creator cannot revive it — Tasks 2, 4, and 7.
4. An out-of-order receipt, guest departure, or new guest cannot miscount delivery or duplicate text — Task 5.
5. Link previews, pasted formatting, and browser persistence do not transmit or preserve room secrets or plaintext — Tasks 1, 6, and 7.

---

## File map

| Path | Responsibility |
|---|---|
| `package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore` | npm workspaces (`apps/*`, `packages/*`), locked dependencies, shared TypeScript settings, and local artifact exclusions |
| `packages/protocol/src/{index,invite,wire}.ts` | Signed envelopes, invite parsing, and separate signaling / data-channel schemas |
| `apps/signal/src/{index,rooms,turn}.ts` | HTTP/WebSocket entry point, in-memory leases and reservations, local and hosted TURN credential issuance |
| `apps/web/src/rtc/{peer,mesh}.ts` | Authenticated relay-only channel setup and pairwise routing |
| `apps/web/src/room/{admission,session,receipts}.ts` | Invite redemption, creator-controlled room lifetime, roster, transcript, reliable delivery |
| `apps/web/{index.html,vite.config.ts}`, `apps/web/src/{main.ts,App.svelte,app.css}` | Static entry point, top-level screen state, visual tokens and themes |
| `apps/web/src/ui/{Conversation,People,InviteDialog}.svelte`, `apps/web/src/ui/{format,viewed}.ts` | Chat composition, participants, invite popup, safe formatting, and local viewport detection |
| `tests/e2e/{room,privacy}.spec.ts`, `playwright.config.ts`, `deploy/{compose.yml,turnserver.conf,Caddyfile,README.md}` | Browser tests, relay-backed local setup, and deployment runbook |

Each workspace has its own `package.json`. Run unit tests at the root with `npm exec -- vitest run <paths>`. Commit after each green task in the Git workspace chosen for implementation; the current folder has no Git metadata.

### Task 1: Protocol and invite format

**Files:** Root workspace files; `packages/protocol/package.json`; `packages/protocol/src/{index,invite,wire}.ts`; `packages/protocol/test/{invite,wire}.test.ts`.

**Interfaces:** Export `createIdentity(): Promise<Identity>`, `keyId(key: JsonWebKey): Promise<string>`, `encodeInvite(invite: Invite): string`, `decodeInvite(fragment: string): Invite | null`, `signFrame(identity: Identity, frame: SignedFrame): Promise<string>`, `verifyFrame(token: string, key: JsonWebKey): Promise<SignedFrame>`, `proveInvite(secret: Uint8Array, challengeToken: string, guestKeyId: string): Promise<string>`, `verifyInviteProof(secret: Uint8Array, proof: string, challengeToken: string, guestKeyId: string): Promise<boolean>`, and `parseSignal(input: unknown): SignalFrame` / `parseData(input: unknown): DataFrame`. `Identity` holds an ephemeral private key, the public JWK, and its key ID. `Invite` holds `roomId`, `creatorKey`, `inviteId`, and a 32-byte `secret`.

- [ ] Write `invite_round_trip_and_strict_parsing`: decode a valid fragment; reject extra fields, a private JWK, oversized input and a 31-byte secret. Write `frame_and_proof_bind_context`: a valid signature and proof pass; a different key, message type, room, challenge or guest key ID fails its applicable check. Assert that `parseSignal` rejects a chat or typing frame and never accepts a field named `secret`.
- [ ] Add the npm workspace/test setup and run `npm exec -- vitest run packages/protocol/test`; expect missing exports to fail.
- [ ] Encode `#v1.<base64url UTF-8 JSON>`; require exactly `roomId`, `creatorKey`, `inviteId`, `secret` in the decoded object. Generate IDs from at least 128 random bits and invite secrets from 256 random bits. Use P-256 keys, RFC 7638 thumbprints, and compact JWS with pinned ES256 for signed frames. Reject unexpected algorithms, remote key references and unsupported headers. Use compact JWS HS256 with the raw invite secret for proofs; strictly verify the original signed challenge and guest thumbprint in its payload. Use exact UTF-8 payload bytes, strict versioned schemas, and event-type-specific checks.
- [ ] Run `npm exec -- vitest run packages/protocol/test`; expect all tests to pass. Commit `feat: define disposable room protocol`.

### Task 2: Signaling, slots, and TURN credentials

**Files:** `apps/signal/package.json`; `apps/signal/src/{index,rooms,turn}.ts`; `apps/signal/test/{rooms,turn}.test.ts`.

**Interfaces:** `createRoomService(options: RoomServiceOptions): RoomService`, `RoomService.handle(connection: Connection, frame: SignalFrame): Promise<void>`, `RoomService.disconnect(connectionId: string): void`, `RoomService.sweep(nowMs: number): void`, and `issueTurnConfig(config: TurnConfig, subject: string, nowMs: number): RTCIceServer[]`. Each authenticated socket carries its room-scoped signing identity.

- [ ] Write `server_allocates_room_id`, `pending_claims_and_reconnect_reserve_five_guest_slots`, `unreachable_creator_and_signed_end_stop_admission`, and `restart_does_not_restore_room`. Assert a sixth guest gets `room-full`, retries for the same key use one slot, authenticated end closes routing, and a fresh process cannot resolve or recreate an old room ID. Test valid short-lived TURN credentials with a fixed clock.
- [ ] Run `npm exec -- vitest run apps/signal/test`; expect missing implementations to fail.
- [ ] Serve `/healthz` and same-origin `/signal`; enforce Origin, schema validation, size/rate limits, and bounded connection state. The creator proves possession to open or resume its lease. Require a creator-signed, guest-key-bound reservation before assigning a pending seat; activate it on a separate creator authorization after admission. Apply mutations serially per room, including after asynchronous signature verification. Expire pending claims after 15 seconds and hold reconnecting slots for 30 seconds; heartbeat every 5 seconds. Use a single in-memory signal process for MVP and issue 10-minute coturn credentials with the coturn shared-secret mechanism. Make refresh available during a valid lease and refresh before an ICE restart if needed. Forward only defined signaling frames and avoid logging frame bodies or identifiable room activity.
- [ ] Run `npm exec -- vitest run apps/signal/test`; expect all tests to pass. Commit `feat: add in-memory signaling and TURN access`.

### Task 3: Authenticate relay-only channels and redeem invites

**Files:** `apps/web/package.json`; `apps/web/src/rtc/{peer,mesh}.ts`; `apps/web/src/room/admission.ts`; `apps/web/test/{peer,admission}.test.ts`.

**Interfaces:** `createPeer(options: PeerOptions): PeerSession`, returning `acceptSignal(frame: SignalFrame): Promise<void>`, `send(frame: DataFrame): boolean`, and `close(): void`; `createMesh(options: MeshOptions): Mesh`, with `get(memberId: string): PeerSession | undefined` and `close(): void`; `createAdmission(options: AdmissionOptions): Admission`, with `createInvite(): {label: string; url: string}`, `acceptProof(proof: string): Promise<ReservationResult>`, and `commit(inviteId: string, guestKeyId: string): Promise<Welcome>`. `Welcome` contains the guest’s committed membership credential and the opening message or an empty welcome.

- [ ] Write `reject_cross_room_and_stale_descriptions_before_install`, `refuse_application_frames_until_relay_selection_verified`, and `concurrent_claims_commit_once_with_same_key_welcome_retry`. Assert `setRemoteDescription` is never called for rejected descriptions, data send is refused for unverified/non-relay routes, and only the committed tab can retry its welcome.
- [ ] Run `npm exec -- vitest run apps/web/test/peer.test.ts apps/web/test/admission.test.ts`; expect missing APIs to fail.
- [ ] Implement the signed transcript below. Use non-trickle ICE for v1: gather to completion, validate candidate types, and sign the exact SDP. Require relay-only local policy and relay candidates on both sides; gate application frames on the selected candidate pair and authenticated peer. Preserve the same identity across a same-tab reconnect, but use a fresh attempt ID. Use one reliable, ordered data channel per pair; an initial guest channel can carry admission control and the welcome before other room traffic is enabled. Commit the invite’s binding in the creator tab before sending the welcome, then present the committed credential for guest mesh connections; never release committed invites for another key.
- [ ] Run `npm exec -- vitest run apps/web/test/peer.test.ts apps/web/test/admission.test.ts`; expect all tests to pass. Commit `feat: authenticate relay-only rooms and redeem invites`.

#### Signed transcript and replay rules

All payloads include `v: 1`, `type`, and `roomId`. ES256 types are `join-challenge {inviteId, challengeId, guestKeyId}`, `seat-reservation {inviteId, guestKeyId, reservationId}`, `member {inviteId, guestKeyId, memberId, alias, reservationId}`, `offer {attemptId, fromKeyId, toKeyId, sdp}`, `answer {attemptId, fromKeyId, toKeyId, offerHash, sdp}`, and `room-end {creatorKeyId}`. Socket identity proofs additionally bind a fresh service challenge, the socket context, and the key ID. `offerHash` is base64url SHA-256 of the exact offer JWS bytes. The HS256 `join-proof` binds `roomId`, `inviteId`, `guestKeyId`, and the exact `join-challenge` token. Never expose the human-readable invite label on the signaling wire.

The creator issues a random challenge for a given join attempt, expires it after 15 seconds, and consumes it on the first successful proof. A retry gets a fresh challenge; a committed invite can only return the already-issued welcome for the same key after authenticated reconnection. Verify `offer` and `answer` against the pinned creator key or the corresponding authorized guest key before passing them to WebRTC, allow only one answer for a pending offer, and reject old attempts after connection replacement. Admit only expected peer pairs from the creator roster; choose the lower key ID to originate peer-to-peer offers. Accept `room-end` only from the pinned creator, and make closure terminal. Before public release, arrange an independent security review of this transcript and the implemented state transitions.

### Task 4: Tie room state to the creator

**Files:** `apps/web/src/room/session.ts`; `apps/web/test/session.test.ts`.

**Interfaces:** `createRoomSession(dependencies: SessionDependencies): RoomSession` with `enter(invite: Invite | null): Promise<void>`, `subscribe(listener: (state: RoomView) => void): () => void`, `invite(): {label: string; url: string}`, and `leave(): Promise<void>`. `RoomView` exposes state, role, people, transcript, and local composer availability.

- [ ] Write `creator_ends_room_with_guests_connected`, `creator_drop_pauses_and_expires`, `signaling_drop_does_not_close_authenticated_room`, and `guest_departure_does_not_end_room`. Use a fake clock and authenticated channel doubles; assert guests clear room state after end/timeout, a healthy creator channel keeps chat alive during signaling loss, and backgrounding changes no presence state.
- [ ] Run `npm exec -- vitest run apps/web/test/session.test.ts`; expect missing session API.
- [ ] Build the in-memory state machine for create, automatic join, welcome, roster changes, reconnect, leave, and end. Have the creator serialize admissions, departures, and roster snapshots on authenticated data channels. Use challenge/response liveness over the authenticated creator connection, measured on the receiver’s clock; pause writes on lost creator connection and end after the reconnect window without fresh authenticated liveness. Publish signed closure over data channels and signaling, and clear keys, drafts, transcript, and queues on terminal transitions. In an isolated guest path, report pending or offline presence without ending the room while the creator remains live.
- [ ] Run `npm exec -- vitest run apps/web/test/session.test.ts`; expect all tests to pass. Commit `feat: enforce creator-controlled room lifetime`.

### Task 5: Messages, receipts, and typing

**Files:** `apps/web/src/room/receipts.ts`; modify `apps/web/src/room/session.ts`; `apps/web/test/receipts.test.ts`.

**Interfaces:** `createReceipts(options: ReceiptOptions): ReceiptTracker`, with `recordSend(messageId: string, fixedRecipients: readonly string[]): void`, `recordReceipt(messageId: string, peerId: string, status: 'delivered' | 'viewed'): void`, `recipientLeft(peerId: string): void`, and `snapshot(messageId: string): MessageReceipts`. Extend `RoomSession` with `send(text: string): Promise<void>`, `markViewed(messageId: string, authorId: string): void`, and `setTyping(typing: boolean): void`.

- [ ] Write `snapshot_counts_two_peers`, `new_guest_does_not_change_old_message_audience`, `reconnect_replays_receipt_without_duplicate_message`, and `expiry_is_not_delivery`. Assert a receipt from an untargeted key does nothing; receiving `viewed` before `delivered` still means viewed; and departure without a receipt never becomes successful delivery.
- [ ] Run `npm exec -- vitest run apps/web/test/receipts.test.ts`; expect missing receipt tracker.
- [ ] Have the creator snapshot the audience exactly once per sender and message ID. Send per recipient, including retry on same-key reconnect. Bound messages to 8 KiB UTF-8, retry queues to 100 messages and 30 seconds, and apply channel backpressure. Accept `Delivered` only after storing the message in the transcript. Deduplicate by author key and message ID and replay latest receipts on duplicate delivery/reconnect. Keep opener recipients updated only as guests receive the welcome. Send transient typing state at most once per second with a 3-second expiry and no draft content.
- [ ] Run `npm exec -- vitest run apps/web/test`; expect all tests to pass. Commit `feat: add private chat delivery, views and typing`.

### Task 6: Build the Svelte screens

**Files:** Vite and Svelte entry files and `apps/web/src/ui/*` in the file map; `apps/web/test/{format,viewed}.test.ts`.

**Interfaces:** `formatMessage(input: string): readonly MessagePart[]`; `observeViews(root: HTMLElement, onView: (messageId: string, authorId: string) => void): () => void`; `InviteDialog` takes `{open, label, url, onClose}`. `App.svelte` subscribes to `RoomSession`; read and clear the URL fragment before starting networking.

- [ ] Write `unsafe_content_never_creates_html_or_remote_images` and `view_requires_focus_and_message_visibility`. Assert raw markup is rendered as text; unsafe link protocols do not become links; focus without viewport visibility and viewport visibility without focus each produce zero view receipts.
- [ ] Run `npm exec -- vitest run apps/web/test/format.test.ts apps/web/test/viewed.test.ts`; expect missing utilities.
- [ ] Implement create and room screens, reversible light/dark switch, automatic guest join and failure states, always-visible people list, and creator-only Bits UI invite dialog. Render an allowlisted format tree through Svelte with no raw HTML, embedded resources or preview fetches. Display receipts below the sender’s messages and show the recipient breakdown on demand. Use a visible, focused tab and viewport intersection to emit `Viewed`, re-evaluating the current viewport when focus returns. Apply the mockup’s outlines, hard shadows and palette locally.
- [ ] Run `npm exec -- vitest run apps/web/test` and `npm run check --workspace @msginq/web`; expect green tests and no Svelte or TypeScript errors. Commit `feat: build the Svelte chat interface`.

### Task 7: Validate the complete app over TURN

**Files:** `tests/e2e/{room,privacy}.spec.ts`, `playwright.config.ts`, `deploy/{compose.yml,turnserver.conf,Caddyfile,README.md}`; update TURN issuance in `apps/signal/src/{index,rooms,turn}.ts` and `apps/signal/test/turn.test.ts`; root test scripts.

**Interfaces:** `npm run test:e2e` starts against the local relay-backed environment. Browser tests use isolated contexts and actual coturn, not a bypass for the relay requirement.

- [ ] Write `single_use_invites_and_creator_shutdown`, `background_receives_before_viewing`, `same_tab_reconnect_keeps_relay_only`, `turn_unavailable_never_uses_direct_path`, and `preview_and_chat_do_not_persist_secrets`. Assert the exact used/ended screen copy, distinct aliases, relay candidate pairs before and after reconnect, no direct messaging when TURN is unavailable, no signaling payloads containing chat or invite secrets, and no persisted room data or third-party requests. Include a creator refresh while guests are still connected.
- [ ] Run `npm run test:e2e`; document the missing local relay setup or failing checks before configuring it.
- [ ] Keep authenticated coturn in the local test fixture. For hosted environments add a Cloudflare credential issuer alongside it. Use the `generate-ice-servers` endpoint, with a server-only key ID and secret, a bounded request timeout, and validated relay URLs for UDP and TLS on port 443. Issue and refresh credentials only for authorized room connections; bound issuance and reject provider failures without a direct fallback. Test the API contract with stubbed success and failure responses; no live provider key in automated tests.
- [ ] Wire up the HTTPS static app and WebSocket upgrade with Cloudflare TURN as the hosted relay. Mount the built web assets read-only in the serving workload, without sharing that mount or deployment credentials with signaling or TURN. Configure CSP and `Referrer-Policy: no-referrer`. Document credential setup, usage monitoring, log minimization, and checks for restrictive networks and mobile browsers.
- [ ] Run `npm test`, `npm run check --workspace @msginq/web`, `npm run build --workspace @msginq/web`, and `npm run test:e2e`; expect zero failures. Verify actual Safari/mobile and a UDP-blocked network with the runbook. Do not mark the app ready for public use until security review and the real-network checks are recorded. Commit `test: validate encrypted chat through coturn`.
