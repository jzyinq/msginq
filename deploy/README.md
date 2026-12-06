# Hosted signal configuration (Task 7 slice D)

This slice supplies configuration and an operational runbook; it does not
deploy or publish the app. Build the web workspace and serve only
`apps/web/dist` from Caddy as a read-only mount. Run the Node signal process
separately, without access to the static volume. The Caddyfile terminates HTTPS,
routes same-origin `/signal` WebSocket upgrades to Node, and does not enable
request logging. Do not add access logs, tracing, analytics, preview services,
or request-body capture on either workload.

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
- `TURN_KEY_API_TOKEN=<scoped Cloudflare TURN API token>`
- `PORT=8787` (optional)

Production requires both TURN values and an HTTPS origin. Local coturn and
Cloudflare provider settings are mutually exclusive. Startup rejects missing,
partial, malformed, or mixed provider configuration with a generic message.
The Cloudflare issuer requests short-lived credentials only when an authorized
room flow requests them; never copy credentials into logs.

Set `APP_DOMAIN` to the same hostname as `SIGNAL_ORIGIN` in Caddy's environment.
Expose only Caddy publicly. Keep the web build mount read-only and separate from
the signal process. For a container-private network, set `SIGNAL_HOST=0.0.0.0`
on the signal container and attach it only to that private network; do not
publish port 8787. The default runtime binds loopback, and the exact Origin
check remains enabled.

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
- Validate Safari/mobile operation and UDP-blocked networks separately before
  public launch. Those browser/network and real-provider checks are not part of
  this configuration-only slice.
