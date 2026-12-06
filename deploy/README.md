# Hosted signal configuration

The Compose file runs Caddy and the Node signal service. It does not publish or
deploy the app. Caddy alone publishes ports 80/443, terminates HTTPS, and serves
the read-only `apps/web/dist` mount. Node has no published port and cannot see
the web assets; its source and dependencies are read-only mounts. Only Node
receives the Cloudflare TURN key secret. The explicit Caddy `/signal` and
`/healthz` handlers precede the static fallback. Request logging is disabled.
Do not add access logs, tracing, analytics, preview services, or request-body
capture on either workload.

## Compose setup

This reproducible bind-mount setup targets Linux x86_64 with Docker Engine and
Compose v2, and Node.js 22 on the host. Run from the repository root:

```sh
npm ci
npm run build --workspace @msginq/web
export APP_DOMAIN=chat.example.com
export TURN_KEY_ID=...
export TURN_KEY_API_TOKEN=...
docker compose -f deploy/compose.yml config -q
docker compose -f deploy/compose.yml up -d
```

`TURN_KEY_API_TOKEN` is a compatibility name: its value is the **TURN key's
secret**, created for and paired with `TURN_KEY_ID` in the Cloudflare TURN
dashboard. It is not a general or scoped Cloudflare API token. Supply secrets
through the shell or a deployment secret manager; Compose interpolation may
also read the standard `.env`, so never place real credentials in commands,
reports, or source control. The manifest contains no build context, and its
bind mounts do not expose repository `.env*` files to either container.
Rebuild `apps/web/dist` after web changes and restart Caddy as needed. This
manifest is not a production image build or a deployment workflow.

## Local invocation

Use explicit local coturn settings only when intentionally starting the
development service. Keep `.env.cloudflare.local` ignored and never paste its
contents into commands, logs, reports, or source control. Load it only for an
explicit local run:

```sh
node --env-file=.env.cloudflare.local --import tsx apps/signal/src/main.ts
```

For coturn development, set `TURN_LOCAL_URLS` (comma-separated TURN URLs) and
`TURN_LOCAL_SHARED_SECRET` instead. Do not set these alongside Cloudflare
settings. The listener binds to `127.0.0.1` by default; local origin defaults to
`http://localhost:5173`.

## Hosted configuration

Inject secrets through the deployment secret manager; do not use a committed
environment file or a general-purpose API token. Set:

- `SIGNAL_ENV=production`
- `SIGNAL_ORIGIN=https://<exact-app-host>` (the browser Origin, with no path)
- `TURN_KEY_ID=<Cloudflare TURN key ID>`
- `TURN_KEY_API_TOKEN=<secret for the TURN key identified by TURN_KEY_ID>`
- `PORT=8787` (optional)

Despite its compatibility name, `TURN_KEY_API_TOKEN` is the TURN key's secret,
not a general or scoped Cloudflare API token.

Production requires both TURN values and an HTTPS origin. Local coturn and
Cloudflare provider settings are mutually exclusive. Startup rejects missing,
partial, malformed, or mixed provider configuration with a generic message.
The Cloudflare issuer requests short-lived credentials only when an authorized
room flow requests them; never copy credentials into logs.

Set `APP_DOMAIN` to the same hostname as `SIGNAL_ORIGIN` in Caddy's environment.
Expose only Caddy publicly. Keep the web build mount read-only and separate from
the signal process. The Compose service sets `SIGNAL_HOST=0.0.0.0` and does not
publish port 8787; Caddy proxies to it over the Compose bridge network. The
exact Origin check remains enabled.

## Operations and privacy checks

- Monitor Cloudflare TURN usage and service health through provider/admin
  dashboards without capturing TURN passwords, room IDs, signaling frames, or
  request URLs containing session identifiers.
- Check `/healthz` for liveness. It returns only a generic status.
- Verify the browser connects to `wss://<exact-app-host>/signal` and that an
  unrelated Origin is rejected. Caddy must preserve the WebSocket upgrade.
- Confirm generated pages and assets make no remote asset, preview, or
  analytics requests. `connect-src` permits same-origin WSS; all other
  connections are blocked by CSP.

## Release checks on target browsers and networks

- On desktop Safari and physical mobile devices, open a fresh invite, confirm
  the opener and two-way chat, then switch away and back to verify that an
  incoming message is delivered before it is marked viewed.
- Repeat admission and chat on the target VPN or proxy with UDP blocked. In
  WebRTC diagnostics, verify both candidates in the selected pair are relay
  candidates and the local TURN transport uses TLS on port 443. Check again
  after a same-tab reconnect. A TLS-only fixture run on an unrestricted
  network does not cover proxy behavior.
- Record browser/OS versions, network type, and relay candidate/transport
  types. Leave out candidate addresses, credentials, invite URLs, and message
  content.
