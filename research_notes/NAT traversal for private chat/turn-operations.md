# TURN operations for a private browser text-chat MVP

## Why use relay-only ICE?

### Takeaway

The MVP chose relay-only ICE so chat participants do not learn each other's network IP addresses through WebRTC. The relay forwards browser-to-browser DTLS ciphertext; preventing the signaling service from substituting a peer's DTLS fingerprint requires independent peer authentication.

### Cited findings

- ICE tests candidate pairs to establish connectivity. STUN helps a browser discover its NAT-mapped IP and port; it does not carry the chat traffic. Direct ICE avoids relay bandwidth and the relay detour when it works, but signaling a direct candidate can disclose an address even if the selected path eventually uses TURN. Direct UDP hole punching generally fails when both NATs use endpoint-dependent mappings, and network policy can block UDP entirely. — [RFC 8445 §2](https://www.rfc-editor.org/rfc/rfc8445.html#section-2), [RFC 8656 §1](https://www.rfc-editor.org/rfc/rfc8656.html#section-1), [RFC 8827 §6.4](https://www.rfc-editor.org/rfc/rfc8827.html#section-6.4)
- Set `iceTransportPolicy: "relay"` on **both** browsers from the first connection through any ICE restart. This limits both the candidates exposed to the application and those used for connectivity checks. The browser's policy is the control; simply filtering outgoing trickle candidates or checking that the final route was relayed is insufficient. Verify that signaled SDP and trickle candidates do not carry host/server-reflexive addresses or leak them via related-address fields. An IP from a TURN allocation is still visible to the peer. — [W3C WebRTC candidate policy](https://www.w3.org/TR/webrtc/#rtcicetransportpolicy-enum), [RFC 8827 §6.4](https://www.rfc-editor.org/rfc/rfc8827.html#section-6.4)
- Data channels use SCTP over DTLS over ICE. TURN forwards that DTLS traffic and does not have the session keys for a DTLS association between the authenticated browsers. The TURN operator sees the client's network-facing IP and port, relay allocation and forwarding destinations, and can observe timing and volume. A relay address may also give peers a hint about the relay's location. The signaling/web service generally sees its own clients' HTTP connection IPs and can observe the sessions it coordinates. This is peer IP privacy, with no anonymity promise against infrastructure operators. — [RFC 8835 §3.5](https://www.rfc-editor.org/rfc/rfc8835.html#section-3.5), [RFC 8656 §3](https://www.rfc-editor.org/rfc/rfc8656.html#section-3), [RFC 8827 §6.4](https://www.rfc-editor.org/rfc/rfc8827.html#section-6.4)
- A browser's DTLS certificate is bound to the fingerprint it accepts in the remote SDP. HTTPS/WSS protects delivery to and from the signaling service; it does not establish that the service passed through the peer's fingerprint unchanged. To make fingerprint substitution ineffective, both clients must independently verify a binding between the intended peer/session and the fingerprint (for example via an independently trusted identity key, or comparison through an authenticated out-of-band channel). Fail closed on missing or mismatched verification; verify again if the fingerprint changes. The service can still alter messages or deny service, and an origin that can serve altered client JavaScript can undermine checks implemented by that client. — [RFC 8827 §§4.1–4.3](https://www.rfc-editor.org/rfc/rfc8827.html#section-4.1), [§5.1.4](https://www.rfc-editor.org/rfc/rfc8827.html#section-5.1.4), [§6.1](https://www.rfc-editor.org/rfc/rfc8827.html#section-6.1), [W3C WebRTC confidentiality](https://www.w3.org/TR/webrtc/#confidentiality-of-communications)

### Inferences

- TURN-only intentionally trades away the option of a direct path. When no relay works, show connection failure rather than retry with `"all"`; the latter changes the privacy guarantee.
- Treat authorization to use TURN and authentication of the remote chat peer as separate controls. TURN credentials allow relay allocation; they prove nothing about the remote user's DTLS certificate.

### Gaps

- This research did not inspect the MVP's fingerprint verification. “Signaling cannot successfully swap fingerprints” is a requirement conditional on verification independent of signaling and on trusted client code, not an assurance about the current app.

## Which transports work on restrictive browser networks?

### Takeaway

Offer TURN over UDP for the common path and `turns:turn.example.org:443?transport=tcp` for networks that block UDP or the usual TURN ports. TLS on TCP/443 improves reach but cannot guarantee connectivity on an HTTPS-only network.

### Cited findings

- WebRTC requires browser support for TURN over TCP and over TLS/TCP toward the relay. These transports cover the **browser-to-relay leg**. A standard UDP allocation still carries UDP on the relay-to-peer or relay-to-relay leg. Distinguish `turn:...:443?transport=tcp` (plain TURN over TCP), `turn:...:443?transport=udp` (UDP), and `turns:...:443?transport=tcp` (TURN over TLS/TCP). The outer TLS authenticates the TURN hostname and protects client-to-relay control traffic; it terminates at the relay. Inner DTLS protects the chat all the way to the other browser. — [RFC 8656 §§3.1, 4.1](https://www.rfc-editor.org/rfc/rfc8656.html#section-3.1), [RFC 8835 §§3.4–3.5](https://www.rfc-editor.org/rfc/rfc8835.html#section-3.4), [Cloudflare TURN ports](https://developers.cloudflare.com/realtime/turn/#service-address-and-ports)
- TURN/TLS speaks TURN inside TLS, not HTTP or WebSockets. A managed or enterprise network can still reject it via egress allowlists, proxies or traffic inspection. Proxy support in RFC 8835 is optional; successful HTTPS signaling proves nothing about TURN reachability. TCP/TLS adds connection setup, and TCP retransmission can delay subsequent traffic behind a lost segment. — [RFC 8835 §3.4](https://www.rfc-editor.org/rfc/rfc8835.html#section-3.4), [RFC 8656 §3.1](https://www.rfc-editor.org/rfc/rfc8656.html#section-3.1), [Cloudflare credential guide: testing](https://developers.cloudflare.com/realtime/turn/generate-credentials/#check-that-turn-works)

### Inferences

- For occasional short text messages, the main concern is whether the DataChannel opens promptly and reliably; the added throughput cost of TLS is unlikely to dominate. Compare time-to-open and message round-trip latency on ordinary home Wi-Fi, mobile data, and the actual work/VPN/proxy networks in scope. Force only the TLS/443 URL in a test to prove that path works. A gathered relay candidate is evidence of allocation, not delivery: exchange messages and inspect the selected pair and local `relayProtocol` on both browsers where available. Keep raw addresses and TURN credentials out of telemetry. — [Cloudflare testing guide](https://developers.cloudflare.com/realtime/turn/generate-credentials/#check-that-turn-works), [W3C WebRTC Stats: transport and candidate pairs](https://www.w3.org/TR/webrtc-stats/#transportstats-dict*)

### Gaps

- No target-network measurements or browser interoperability tests were run. There is no defensible universal success rate for TURN/TLS on 443.

## Self-hosted coturn or managed TURN?

### Takeaway

Managed TURN with UDP and explicitly documented `turns:` on TCP/443 is the lower-operations starting point for a tiny MVP. A single coturn VM is reasonable when the users are concentrated near one region and the team wants direct control over the relay operator, placement and logs, with responsibility for outages and maintenance.

### Cited findings

- **Self-hosted coturn:** Use a public relay address with predictable routing. If coturn sits behind cloud NAT, configure `external-ip` and preserve UDP relay ports through the NAT (e.g. port X maps to X). Open the configured listener ports and the UDP allocation range in host/cloud firewalls; opening only `443/tcp` does not expose the allocated UDP sockets. The sample config documents `3478` for UDP/TCP, `5349` for TLS, a configurable TLS port, certificate/key files and the default UDP range `49152–65535`. A separate public IP for TLS/443 is the simplest arrangement if HTTPS already binds that public IP and port; a separate DNS name alone does not free the socket. Sharing a port requires a suitable transport-level front end rather than an HTTP reverse-proxy location. — [coturn sample configuration](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf), [RFC 8656 §3.1](https://www.rfc-editor.org/rfc/rfc8656.html#section-3.1)
- **Authentication and limits:** Require authenticated TURN allocations. With coturn, `use-auth-secret` supports timestamped credentials minted by the application backend using a shared secret; the browser receives only the derived username/password. coturn documents per-user/total allocation quotas, bandwidth limits and destination restrictions. Managed providers similarly issue expiring credentials from a backend-held key via an API. Gate credential issuance on an authorized session or invite, rate-limit it, keep keys server-side, and choose a lifetime that covers the expected chat or test renewal and reconnect. Credential TTL and allocation lifetime are separate; an allocation is stateful and refreshed on its original transport tuple. — [coturn sample configuration](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf), [RFC 8656 §3.2](https://www.rfc-editor.org/rfc/rfc8656.html#section-3.2), [Cloudflare credential guide](https://developers.cloudflare.com/realtime/turn/generate-credentials/), [Twilio NTS integration](https://www.twilio.com/docs/stun-turn)
- **Managed service differences:** Cloudflare documents global anycast entry points and explicitly lists TURN/TLS on `443/tcp`. Twilio documents geographically distributed TURN and backend-issued tokens; its sample lists `turn:...:443?transport=tcp`, which is not evidence that the example endpoint supports `turns:` on 443. Confirm specific endpoints and schemes rather than assuming “TCP/443” means TLS. Cloudflare says standalone usage is metered outbound from Cloudflare to the TURN client; Twilio describes summing client bytes sent and received per TURN session. The units are therefore not interchangeable. — [Cloudflare TURN service](https://developers.cloudflare.com/realtime/turn/), [Twilio NTS](https://www.twilio.com/docs/stun-turn), [Twilio usage FAQ](https://www.twilio.com/docs/stun-turn/faq#faq-how-does-twilio-charge)

### Inferences

- Self-hosting puts DNS, TLS renewal/reload, OS and coturn updates, firewall rules, capacity, abuse response, and incident recovery on the team. Measure allocation failures, saturation, relay bytes and TLS expiry. Restrict relay access to private, link-local and other internal destinations without blocking your own intended public relay addresses. With a single server, its failure or restart can interrupt existing chats; adding another relay gives a recovery path through reconnect/ICE restart, not transparent migration of existing allocations. Managed service offloads relay fleet operations, with ongoing app responsibility for credential issuance, usage monitoring and sensible retry behavior.
- Model actual network egress rather than multiplying character count by a guessed price. For two relayed endpoints on different servers, a packet goes browser A → relay A → relay B → browser B, so both relays forward it; same-host forwarding need not leave the VM. Include signaling separately and account for allocation/control traffic, headers, keepalives and retries. For tiny text traffic, hosting and operational effort may outweigh bandwidth, but compare measured usage with the chosen VM's egress terms or managed meter.
- Measure representative routes before adding regions. A single distant relay can add a detour for both users; anycast can shorten each client's first leg but does not guarantee end-to-end RTT or that packets and records remain in a specified jurisdiction. Treat metadata access and retention as explicit vendor/hosting decisions. Use opaque IDs in TURN credentials and avoid retaining raw IPs, room IDs or full SDP unless needed and covered by the retention policy.

### Gaps

- No provider-specific TURN metadata retention, residency, SLA or all-in pricing conclusion is substantiated here. Confirm current service terms, hosting/network egress rates, and the expected geographic distribution before making a procurement decision.
