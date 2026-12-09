# msg.inq.pm — disposable live chat

## Revision, 8 December 2026

Where this section differs from the rest of the document, this section applies.

- **No create step.** The start page is the room. The first copied link or sent message opens it on the server. Messages sent before anyone joins form the opening message.
- **One shared link.** A room has a single invite link that admits anyone while the room is open and has space. This stops the creator from learning who used which link, and there are no invite labels. The cost is that a leaked link works until the room ends or the creator chooses **Replace invite link**, which does not affect people already inside.
- **Short links.** A link is `https://msg.inq.pm/#` and 43 characters: a 128-bit fingerprint of the creator's public key and a 128-bit random seed. Browsers derive an invite ID and a secret from the seed. The creator registers the invite ID with signaling, which answers a guest's lookup with the room ID and the creator's key. The guest continues only if the key matches the fingerprint. Signaling never learns the seed or the secret, so it can neither join nor pose as the creator. Replacing the link removes the old invite ID at once.
- **Claims.** Each joining tab appends a random suffix to the link's invite ID. Signaling and the creator bind that claim to one guest key, so admission, seats, and reconnects work as described below. The invite secret still never reaches signaling.
- **Refresh.** A tab keeps its room key, membership and, for the creator, the invite link in session storage, so a refresh returns to the same room as the same person. Messages are never stored. The other people in the room send them back, so a creator who refreshes alone loses the opening message. Leaving or the end of the room clears the storage. A copied tab cannot use the same identity at the same time. Browsers may restore this storage with a reopened tab.
- **Absence.** Phones pause background tabs. Anyone, including the creator, can be unreachable for up to 30 minutes and return to the same room with the messages they missed. A page that is closed or refreshed says so, and then has 30 seconds to come back. After that, a guest's seat is released, or the room ends if it was the creator's page.
- **Without the creator.** Admitted guests keep chatting and can reconnect or refresh while the creator is away. Only the creator can admit people, so newcomers wait. The server tells members who holds a seat and how to reach them. It could lie about that, which can disrupt a room but not read or forge messages.
- **Signed messages.** Authors sign each message together with its audience, and members pass messages on to others in that audience. A participant could therefore prove to someone else what a room key wrote.
- **Message order.** The creator numbers each message when assigning its audience. While the creator is away, the sender uses the next number after those it has seen. Everyone sorts by number, then by message ID. A dishonest participant could misplace their own messages while the creator is away or by ignoring the assigned number.
- **Appearance.** A squared, retro terminal look, following the device setting: “Phosphor” (green on near-black) or “Desktop” (dark green on office-PC gray). The six seats are shown as sockets, and messages form a log beside name tags. The Chakra Petch and Workbench typefaces are served with the app.

## What it’s for

Give colleagues a place to discuss something privately when a one-time message is too limiting. A person opens `msg.inq.pm`, starts a room, writes an opening message, and shares one or more invitation links. There are no accounts. Each guest instance gets a random name scoped to that room, and the creator can see which invite each guest used. The creator keeps the room open in their tab. When the creator leaves, the room ends for everyone and the app cannot reopen it or recover the transcript.

The first release is for small, live, text-based conversations. The chat includes formatted text, basic emoji, online presence, typing indicators, and per-message delivery and view receipts. Reactions, offline delivery, persistent history, accounts, attachments, and voice or video are outside this release.

## Approaches considered

| Approach | Tradeoff |
|---|---|
| Live WebRTC with direct connections and relay fallback | Sends traffic directly when possible, but other participants may learn a participant’s IP address. |
| **Live WebRTC with TURN for every connection** | Preserves browser-to-browser encrypted sessions and hides participants’ connection IPs from each other. A relay is required to talk and can observe network metadata. |
| Expiring encrypted mailbox | Lets a guest read and reply after everyone has left, but requires storing ciphertext and introduces a different room lifecycle. |

The chosen approach is a live room with relay-only WebRTC. The user accepted trusting the code served by `msg.inq.pm`; a separately distributed client is outside this design.

## Room and invitation behavior

1. **Create.** The creator starts a room with an optional opening message. The creator’s tab holds that message in memory and shows it to each guest on admission.
2. **Invite.** Only the creator can generate new invite links. **New single-use invite** opens a small dialog with the URL and a **Copy link** button. Each link admits one guest and has a short, room-unique, human-readable label such as `Cedar-17`, shown in the dialog and later beside the guest’s alias in the creator’s people list. The label is for display; the URL has a separate secret. There is no invite list on the chat screen.
3. **Join.** A browser opening an unused link begins joining automatically, with no approval request to the creator or anyone else. Loading the page alone does not consume the invite. The creator’s tab must be reachable to complete the automatic join. Concurrent attempts can reserve at most one guest identity per link. The creator marks the invite used when it commits that admission over the authenticated channel, then sends the welcome. The same still-open guest tab can retry an interrupted welcome or reconnect; a different tab opening the used link sees **This invite has already been used** while the room is live. A guest who closes or reloads the tab needs a new invite. If the room has ended, any invite shows **No conversation**.
4. **Chat.** A guest can send while some peers are connecting; the sender can see exactly which recipients are still pending. New guests get the welcome and live chat from then on. Other previous messages are not replayed.
5. **Leave or end.** A guest leaving clears that tab’s room state and frees their slot. The room stays open even if the creator is alone. The creator’s **End conversation** action closes the room for everyone. Closing or reloading the creator tab also ends the room, with a short liveness timeout for abrupt disconnects. Guests pause sending if they lose contact with the creator. Only the same still-open creator tab can resume during the reconnect window; once it expires, remaining tabs clear their conversation and close their peer connections. An invite opened after the room ends shows **No conversation**.

Start with up to six simultaneous participants: the creator and up to five guests. Active joins and reconnect reservations count toward the limit. A clean guest departure or an expired guest reservation frees a seat, and an expired reservation cannot be resumed if the room is full.

The first successful holder uses the invite. Single use prevents later reuse; it does not verify who received the original link or prevent a forwarded link from being used first.

Use a familiar chat layout and clear states for waiting, joining, reconnecting, full room, and no conversation. If signaling is unreachable, report that the room cannot be reached. A signaling status never tears down an otherwise working peer connection on its own; already-joined guests use an authenticated end message or loss of the creator’s authenticated presence to determine that their room has ended.

## Presence and typing

- Keep the people list visible in the conversation layout on desktop and mobile. Show a filled circle for **Online** and an outline for **Offline**, with accessible labels. Base presence on authenticated room liveness. A guest who leaves becomes offline immediately when the departure is known; abrupt closures and lost connections are reflected after the liveness timeout. A tab in the background is still online. Do not share whether someone’s tab is visible or focused, or when they last looked at it. Tab focus is evaluated locally only where needed to determine a message’s view receipt.
- Show an alias and “is typing” when a participant starts composing. Send only transient typing state to authenticated peers, with throttling and a short expiry; never send draft text or keystrokes. Clear the indicator on send, blur, departure, or expiry. Keep typing state in memory and off the signaling service.

## Delivery and view receipts

- **Who counts.** The creator’s tab orders guest admissions and departures and keeps the room roster. At send time it assigns a fixed recipient list to the message ID: the other admitted participants, including those still inside their reconnect window. For a guest sender, this is a small control exchange over the existing authenticated channel to the creator. It never goes to the signaling service. A guest admitted later is not added retroactively. For the opening message, each admitted guest is added as they receive the welcome. If the creator is alone, show the opener as waiting for guests and keep other text as a draft until there is an audience.
- **Sent and delivered.** The sender shows **Sending** until the message is handed to at least one intended peer connection. **Sent** means handed to a connection. A recipient acknowledges **Delivered** only after their app accepts the message into its in-memory transcript. The sender shows counts and can open a list of aliases with their individual statuses. Show **Delivered to everyone** only after every intended recipient acknowledges. Online presence does not count as an acknowledgment.
- **Viewed.** A recipient’s app sends **Viewed** once the specific message becomes visible in the viewport while the chat tab is visible and focused. A message received in the background or above the visible chat area remains delivered until displayed. Viewed means the app displayed the message under those conditions; it cannot tell whether the person read it. Receipts go to the message author through authenticated data channels.
- **Incomplete delivery.** Keep a bounded in-memory send queue and retry unacknowledged messages when the same recipient reconnects within the live room. Keep one stable message ID across attempts; recipients deduplicate repeated messages and re-send their latest receipt on duplicate delivery or same-tab reconnection to the author. A recipient who leaves or whose delivery attempt expires stays on that message’s list as **Not delivered** if they never acknowledged it. Reopening an invite gives a new identity and does not inherit pending messages for the old one. Room closure clears queues and receipts along with the transcript.

```text
Private room · 2 online            New invite · End conversation
● Moss Heron       ○ Amber Otter · Mint-42
● Silver Finch · Cedar-17

You          [opening message] Can we talk through the rollout?
             Delivered 2/2 · Viewed 1/2
Amber Otter  Yes. Start with the retry behavior?

Silver Finch is typing…
[ Write a message… ]                               [ Send ]
```

## Technology

- **Web app:** Svelte 5, TypeScript, and Vite. Ship a static client; this single-screen app does not need server rendering or SvelteKit for the MVP.
- **UI:** Tailwind CSS and Svelte components using the neobrutalist preview as the visual reference. Use native controls where they fit; [Bits UI](https://bits-ui.com/) is a Svelte option when a component needs more interaction or accessibility behavior. The React components from neobrutalism.dev are a reference for styling, not a dependency.
- **Signaling and relay:** Node.js with TypeScript and `ws` for signaling; [Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/turn/) for hosted rooms, and coturn for local development and browser tests. Share control-message schemas between the browser and signaling service and validate messages at runtime. Keep room state in memory.

## Architecture

- **Browser app:** serves from `https://msg.inq.pm`. Tabs keep drafts, room state, membership keys, and chat history in memory. There is one reliable, ordered WebRTC data channel per authenticated peer pair. The creator tab automatically validates invites and controls the room’s lifetime.
- **Signaling service:** a small WebSocket service for introduction, presence, and room capacity. At creation it assigns a fresh room ID and associates it with the creator’s public key; the create path never accepts a caller-selected room ID. It keeps short-lived room, socket, and slot state in memory and forwards signed control messages. It admits bounded pending joins and reserves guest seats for creator-authorized credentials. It stops routing new joins on signed room closure or expiry of the creator’s presence lease. It never accepts chat payloads, typing or focus activity, or invitation secrets. It can disrupt introductions and see connection metadata, routing IDs, and public membership credentials, including aliases and opaque invite IDs. Browsers independently verify peers and never treat signaling presence as proof of membership or of the creator’s liveness.
- **TURN relay:** carries all WebRTC traffic, using short-lived credentials and bounded allocations. In hosted environments, signaling requests [ephemeral TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/) from Cloudflare only for authorized room connections and keeps the long-lived TURN key server-side. Configure [relay-only ICE](https://www.w3.org/TR/webrtc/#rtcicetransportpolicy-enum) from the first connection through reconnects; never fall back to a direct connection. Offer TURN over UDP and a TURN-over-TLS path on port 443 for restrictive networks. Verify that supported browsers only advertise and use relay candidates and do not expose original addresses in candidate metadata, as specified by [JSEP’s ICE candidate policy](https://www.rfc-editor.org/rfc/rfc9429.html#section-3.5.3).

The signaling `turn` reply carries `{ type: "turn", roomId, servers, validForMs }`.
`validForMs` is a server-generated positive integer duration remaining until
the grant expires (not a credential or an absolute timestamp). Cached hosted
grants report their actual remaining duration. A browser renewal may use this
duration to schedule an authenticated `{ type: "refresh" }` request; the server
still authorizes every refresh against the current socket and room claim.

For six members there are at most fifteen pairwise connections. Each sender fans out to the message’s fixed set of intended recipients. Ordering on a data channel is per sender; there is no server timeline. Messages and receipts carry IDs, validated types, and bounded payloads. Identify the sender or acknowledging recipient by their authenticated channel, and accept a receipt only for a message that targeted that identity. Keep receipt state monotonic so duplicate or reordered acknowledgments do not move a message back to an earlier status.

Already-established channels can keep working during a signaling interruption while the creator is still reachable over WebRTC. If the signaling process loses its in-memory room state, the app does not resurrect that record. New joins and reconnections that need signaling then require a fresh room.

On **End conversation**, the creator sends a signed end message to guests over their data channels and to signaling before clearing its own room state. A guest ends the room locally on a valid end message or after a short timeout without authenticated liveness from the creator. An interrupted creator connection pauses the conversation during that grace period. Guest-to-guest connections cannot keep the room alive on their own, and an already-ended room cannot be resumed.

## Invitation and channel authentication

[WebRTC data channels](https://www.rfc-editor.org/rfc/rfc8831.html) use DTLS for encryption. An untrusted signaling service can substitute a DTLS fingerprint if clients accept unsigned session descriptions. The invite and room membership therefore authenticate the negotiation; TURN is a transport relay and does not terminate peer DTLS.

- The creator generates a room-scoped signing identity in the browser and pins its public key in each invitation. Each link carries the room ID, creator public key, opaque invite ID, and a high-entropy invite secret in its URL fragment. Read the fragment locally, remove it from the current URL, and never send the invite secret to signaling. The creator keeps invite secrets, labels, and redemption state in memory.
- On join, the guest tab makes its own room-scoped membership key. The creator signs a fresh challenge scoped to the room and invite; the guest proves possession of the invite secret with a standard MAC that also binds its membership public key. The creator tab validates the proof automatically and serializes redemption per invite. A pending claim expires if admission does not commit; a committed claim stays bound to its first guest key even if that guest leaves. The creator assigns a random alias and signs a guest credential binding the guest key, alias, and invite ID to the room. A same-tab retry uses the same guest key and does not allocate another seat. Signaling and peers verify the public credential back to the pinned creator key, and the guest proves possession of its membership key.
- Every endpoint signs its exact WebRTC descriptions, which include its DTLS fingerprint. Signatures also bind sender and intended recipient, room, message type, and fresh negotiation context. Authenticate candidate updates for that same negotiation if trickle ICE is used. Reject replayed or mismatched signaling and complete authentication before sending the welcome, chat data, or activity. The welcome travels only from the creator to the guest on an authenticated encrypted channel. End messages and creator liveness checks are scoped to this room and authenticated by the creator; stale liveness proofs cannot extend the room.
- Use standard browser cryptography and standard signed encodings with strict algorithm and role checks. Specify the exact transcript and replay rules in the implementation plan and put them through security review before publishing the app. No separate message encryption scheme is needed over the authenticated data channels.

## Privacy and abuse boundaries

- Participants get pseudonyms and do not learn each other’s IPs from the chat connection. Human-readable invite labels appear only in the creator’s UI. Peers can inspect opaque invite IDs in the signed credentials they verify. The app host sees site requests, signaling sees room membership and connection metadata, and TURN sees relay allocations, connection IPs, and traffic timing.
- The delivered web app and participants’ devices can see plaintext. A participant can copy, photograph, or otherwise retain a message. The app promises no retained transcript, not deletion of copies made outside it.
- Render a limited formatting subset with no raw HTML, embedded remote images, automatic previews, or third-party assets. Outbound links are explicit clicks and suppress referrer information. No analytics, session recording, or diagnostics containing chat, secrets, or signaling bodies. The website and its proxies should not persist invitation data or identifiable room activity in routine access logs.
- Use basic limits on room creation, invitation attempts, message sizes, and relay allocation. TURN credentials authorize relay resource use, not conversation membership.

## Acceptance criteria

- Two guests opening separate single-use links join automatically with distinct aliases. Both see the opening message and can exchange formatted text and emoji. The creator sees each guest’s invite label. Two tabs trying the same link cannot both join; a same-tab reconnect succeeds, while reopening a used link in a different tab shows the used-invite screen. Fetching the page for a link preview does not consume the invite.
- Only the creator can open the new-invite dialog. It shows the generated URL and can copy it; the chat screen has no invite list.
- A different room’s credential, an invalid invite proof, or stale or altered negotiation is rejected before content is sent.
- The selected ICE candidate pair is relay-only on supported browsers, including on reconnect. A network without reachable TURN shows a connection failure. The app never tries a direct path.
- Guests leaving does not end a room with a live creator. When the creator ends the room, guests’ chat closes and the same invite shows **No conversation**. Closing or refreshing the creator tab has the same result after the liveness timeout, even if guests keep their tabs open. Refreshing a tab does not restore its local transcript. The app does not persist transcripts or private keys, and neither appears in requests to the services.
- Switching away from a connected chat tab leaves its online circle unchanged and sends no focus or visibility update. A guest leaving or losing room connectivity beyond the liveness timeout shows as offline. Typing in the composer still shows a transient indicator to other peers, with no draft text in the event and no typing events sent through signaling.
- With two intended recipients, an acknowledgment from one shows **Delivered 1/2** until the other acknowledges. A message received in a background tab is delivered but not viewed; bringing it into the viewport of the focused tab records it as viewed. A short same-tab reconnect can complete delivery without a duplicate message. If the recipient leaves, the original message still shows that recipient as undelivered; a later join does not change its audience.
- The signaling and TURN services see the expected metadata but cannot read chat content. Rendering hostile chat text neither executes embedded code nor makes third-party requests.

Browser support targets, exact resource limits, deployment tooling, and visual details are implementation decisions. Validate the relay path on desktop, mobile, and a restrictive network before calling the design ready for public use.
