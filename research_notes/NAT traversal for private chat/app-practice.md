# NAT traversal in Signal, PairDrop, and Matrix/Element

## What does Signal do differently for messages and calls?

### Takeaway

Ordinary Signal messaging uses asynchronous service delivery over client-initiated TLS connections. Signal 1:1 calls can use a direct media path or be forced to relay; group calls use a media forwarding server.

### Cited Findings

- Signal describes ordinary message delivery as the sending client connecting to the service over TLS and submitting the encrypted message with a destination. Sealed Sender changes how the envelope identifies the sender to the service but still hands the envelope to the service for asynchronous delivery. Signal explicitly identifies timing/IP traffic correlation as a separate issue. — [Signal: Sealed Sender](https://signal.org/blog/sealed-sender/)
- Signal says direct 1:1 media can lower latency and expose the caller’s or callee’s IP to the other party. Its **2017** mobile announcement describes attempting direct connections for outgoing calls or incoming calls from address-book contacts, and relaying other incoming calls; it also describes an option to relay all calls. For **Signal Desktop**, the checked source defaults `always-relay-calls` to `false` and passes `hideIp: shouldRelayCalls || isContactUntrusted` alongside the ICE servers to RingRTC; here “untrusted” means `!isSignalConnection(...)`. The Desktop code does not express the older rule as a simple address-book check. — [Signal: Location privacy](https://signal.org/blog/signal-video-calls/#location-privacy); [Desktop: setting default](https://github.com/signalapp/Signal-Desktop/blob/c848ffa463e608096f1d084a215e079c788cfbd5/ts/services/calling.preload.ts#L287-L289); [Desktop: call setup](https://github.com/signalapp/Signal-Desktop/blob/c848ffa463e608096f1d084a215e079c788cfbd5/ts/services/calling.preload.ts#L4407-L4459)
- Signal’s firewall guidance lists `turn3.voip.signal.org`, TCP 443 as required for 1:1 calls, and UDP 3478 in its recommendation for relay-only 1:1 calls. That is reachability guidance, not a promise that 1:1 calls are relayed by default or that media carried on port 443 is HTTPS. — [Signal Support: Firewall and Internet settings](https://support.signal.org/hc/en-us/articles/360007320291-Firewall-and-Internet-settings)
- Signal group calls use a Selective Forwarding Unit (SFU): each client sends media to the SFU, which forwards selected encrypted packets to the other clients. Signal illustrates that the SFU receives packets with client source addresses; call encryption keys travel separately in Signal messages. — [Signal: How to build large-scale end-to-end encrypted group video calls](https://signal.org/blog/how-to-build-encrypted-group-calls/)

### Inferences

- Ordinary chat recipients do not receive the sender’s IP as their transport peer; their connections terminate at the service. That does not prevent the service or its network edge from observing the source address of a client connection, and says nothing about logging, retention, or auxiliary features. Group call recipients similarly get media from an SFU at the network layer. — [Sealed Sender](https://signal.org/blog/sealed-sender/); [Signal SFU packet flow](https://signal.org/blog/how-to-build-encrypted-group-calls/)

### Gaps

- Current iOS and Android 1:1 call trust rules and defaults were not independently verified. Do not extend the 2017 policy or the checked Desktop implementation to all current clients.

## How does PairDrop move data between browsers?

### Takeaway

PairDrop exchanges WebRTC signaling over WebSocket and carries files/text on a WebRTC data channel where supported. The hosted service documents TURN for relayed transfers; the self-hosted default is STUN-only. The optional WebSocket payload mode has a different trigger and privacy model.

### Cited Findings

- The signaling server sends browser ICE configuration; the browser passes it to `RTCPeerConnection`, opens a data channel, and sends SDP/ICE candidates via signaling. PairDrop’s FAQ describes its hosted TURN server relaying files and messages where a direct connection cannot be established. Self-hosting docs instead show a default `iceServers` list with only Google STUN, and allow overriding it using `RTC_CONFIG`. — [PairDrop server: WebSocket configuration](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/server/ws-server.js#L24-L32); [PairDrop browser: channel and candidates](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/public/scripts/network.js#L745-L798); [PairDrop FAQ](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/docs/faq.md#L130-L179); [PairDrop deployment config](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/docs/host-your-own.md#L370-L396)
- `WS_FALLBACK` defaults to `false` and the project docs say it is not used on `pairdrop.net`. The browser chooses `RTCPeer` if both browsers report WebRTC support, and only otherwise chooses `WSPeer` if enabled; the fallback is therefore not a general retry over WebSocket when ICE fails between two WebRTC-capable browsers. The docs explicitly say the server can read payloads sent in this mode. — [PairDrop fallback docs](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/docs/host-your-own.md#L342-L365); [PairDrop peer selection](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/public/scripts/network.js#L1044-L1059)
- STUN can learn a NAT-mapped endpoint for attempting connectivity; TURN can forward data via a relay. ICE checks candidate pairs, including host, server-reflexive and relay candidates as available. PairDrop’s technical doc loosely says a user behind NAT goes through TURN and suggests IPv6 always avoids TURN; neither is a general rule. Reachability is established by checks, and firewall policy still matters with IPv6. — [PairDrop technical doc](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/docs/technical-documentation.md#encryption-webrtc-stun-and-turn); [RFC 8445 §2, ICE overview](https://www.rfc-editor.org/rfc/rfc8445.html#section-2)

### Inferences

- With a direct connection, the other browser can learn the address used for transport. A candidate exchange can also disclose addresses even when the winning pair uses TURN; privacy depends on which candidates were signaled and which connectivity checks are permitted. Browser privacy policy can affect which local addresses are exposed. A specifically relay-only policy is the WebRTC mechanism for keeping endpoint addresses from the remote peer; ordinary TURN availability is not equivalent. The PairDrop server itself has access to the apparent WebSocket client IP and uses IP-based discovery. — [PairDrop browser: candidate signaling](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/public/scripts/network.js#L769-L798); [PairDrop server peer IP handling](https://github.com/schlagmichdoch/PairDrop/blob/7874a7a7fea0bcd951114a9ac02ce52899113e31/server/peer.js#L45-L73); [RFC 8828: WebRTC IP address handling](https://www.rfc-editor.org/rfc/rfc8828.html#section-3); [W3C: `RTCIceTransportPolicy`](https://www.w3.org/TR/webrtc/#rtcicetransportpolicy-enum)

### Gaps

- Hosted ICE configuration and per-browser candidate visibility were not measured. Hosted TURN and WebSocket fallback claims are based on project documentation; no blanket claim about all PairDrop deployments or Snapdrop forks follows.

## How do Matrix messaging, legacy calls, and Element Call differ?

### Takeaway

Matrix room messages go through homeservers on client-initiated HTTP(S) connections. Legacy 1:1 Matrix VoIP uses peer WebRTC and may use TURN. Element Call’s documented MatrixRTC transport uses a LiveKit SFU, with ICE/TURN serving the client-to-SFU connection.

### Cited Findings

- The Matrix Client-Server API specifies JSON over HTTP with HTTPS recommended. Clients submit room events using `PUT /_matrix/client/v3/rooms/{roomId}/send/{eventType}/{txnId}` and receive events using sync (e.g. `GET /_matrix/client/v3/sync`). When more than one homeserver participates, the federation API passes room events between servers. These are server delivery paths even for encrypted room events and direct-message rooms. — [Matrix API standards](https://spec.matrix.org/v1.19/client-server-api/#api-standards); [sending events](https://spec.matrix.org/v1.19/client-server-api/#sending-events-to-a-room); [syncing](https://spec.matrix.org/v1.19/client-server-api/#syncing); [direct messaging](https://spec.matrix.org/v1.19/client-server-api/#direct-messaging); [server-server API](https://spec.matrix.org/v1.19/server-server-api/)
- Legacy Matrix VoIP uses room events for offer/answer and ICE candidates, while media can be peer-to-peer. The homeserver **may** provide TURN credentials via `GET /_matrix/client/v3/voip/turnServer`; that HTTPS request supplies credentials, not media. — [Matrix Voice over IP](https://spec.matrix.org/v1.19/client-server-api/#voice-over-ip); [TURN credential API](https://spec.matrix.org/v1.19/client-server-api/#get_matrixclientv3voipturnserver); [Element engineering: historical 1:1 calls](https://element.io/blog/exploring-matrixrtc-real-time-communication-in-rooms/#advancing-real-time-communication-on-matrix)
- Element’s MatrixRTC description distinguishes room events/session membership from the media transport and identifies LiveKit SFUs as the implemented Element Call media transport. LiveKit documents ICE/UDP, ICE/TCP when UDP fails, and optional TURN/UDP or TURN/TLS; which interfaces and transports are available is deployment-specific. TURN/TLS on TCP 443 remains TURN. — [Element engineering: MatrixRTC transports](https://element.io/blog/exploring-matrixrtc-real-time-communication-in-rooms/#transports-keeping-real-time-communication-decentralised); [LiveKit ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/)

### Inferences

- Ordinary room-message delivery does not expose a sender’s client IP to the recipient through the network path; the sender’s ingress can see its client connection, and federation peers connect to homeservers. Direct legacy calls can disclose peer addresses through ICE/signaling or transport. In the documented SFU-based Element Call path, participants connect to infrastructure and do not receive one another’s client IP as their media packet source. This does not imply the SFU, TURN server or service edge cannot observe client network metadata. — [Matrix client/server path](https://spec.matrix.org/v1.19/client-server-api/#api-standards); [Matrix federation](https://spec.matrix.org/v1.19/server-server-api/); [RFC 8828 IP exposure](https://www.rfc-editor.org/rfc/rfc8828.html#section-3); [Element MatrixRTC media transport](https://element.io/blog/exploring-matrixrtc-real-time-communication-in-rooms/#transports-keeping-real-time-communication-decentralised)

### Gaps

- No client-by-client survey of which Element versions and configurations still select legacy 1:1 calling, and no audit of IP disclosure through unrelated application behavior, logging or operator access.
