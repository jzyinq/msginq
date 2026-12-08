# Deployment runbook

| Part | Where it runs |
|---|---|
| HTTPS | Cloudflare, which reaches the server through a tunnel |
| `cloudflared` | On the server itself, as a system service |
| Caddy: web app, security headers, `/signal` and `/healthz` proxy | Docker, on `127.0.0.1:8080` only |
| Signaling | Docker, reachable only by Caddy |
| TURN relay | Cloudflare Realtime TURN |

No web port is open to the internet. Cloudflare sees visitors' addresses and
delivers the app's code, but cannot read messages or the secret part of invite
links.

## Deploying

`npm run deploy` builds everything locally, uploads it to `~/msginq` on the
server, starts the services, and waits for `/healthz`. It deploys your working
copy, so commit and test first.

- Restarting signaling **ends every open room**. The script does it only when the
  signaling code changed, and Compose does it when its settings changed.
- A web-only deploy keeps rooms open. Tabs use the new version after a reload. If
  the message format changed, old and new tabs cannot talk to each other.

To roll back, check out an earlier commit, run `npm ci`, and deploy again.

## First-time setup

1. Create `.env.deploy` in the repository root. Git ignores it.

   ```sh
   DEPLOY_HOST=user@server
   DEPLOY_PORT=22
   APP_DOMAIN=msg.inq.pm
   ```

   The server needs Docker with Compose, `rsync`, and a user in the `docker`
   group who can log in with an SSH key.
2. In Cloudflare, create a tunnel and run its `cloudflared service install`
   command on the server. Add the public hostname with type `HTTP` and URL
   `127.0.0.1:8080`. Cloudflare creates the DNS record.
3. Run `npm run deploy`, then enter the TURN key with the command it prints. The
   key ID and secret are stored in `~/msginq/secrets/turn.env`. Use the secret
   that belongs to the TURN key, not a general Cloudflare API token.
4. Run `npm run deploy` again to start the services.

To replace the TURN key, run `configure.sh` on the server again, then
`docker compose up -d` in `~/msginq`. This ends open rooms.

## Server upkeep

- Update the container images with `docker compose pull && docker compose up -d`
  in `~/msginq`. This can end open rooms.
- `docker compose ps` and `docker compose logs` show the state of the services.

## Privacy

- Do not add access logs, analytics, or request tracing. Caddy's request errors
  are left out of its log because they contain visitors' addresses.
- `Cache-Control: no-transform` stops Cloudflare from rewriting pages or adding
  scripts, and the Content Security Policy blocks any that are added.
- Signaling accepts connections only from the exact app origin, and production
  mode accepts only Cloudflare TURN.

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
