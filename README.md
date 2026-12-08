# msg.inq.pm

Temporary, account-free group chat for up to six people. Everyone joins with the
room's one shared link, and the room ends when its creator leaves. Messages travel on
authenticated, end-to-end encrypted WebRTC data channels. All connections go
through TURN, keeping participants' IP addresses private from each other.

## Local development

Use Node.js 22.12 or later, npm, and Docker Engine on Linux. From the repository
root, run:

```sh
npm run dev
```

This installs dependencies if they are missing or out of date, then starts a
coturn relay that is not exposed to your network, the signaling server, and Vite, and opens
[http://localhost:5173](http://localhost:5173) in your browser. The web app
reloads as you edit; editing signaling code restarts that server.

To try a conversation, click **Copy invite link** and open the link in a private
window or another browser on the same machine. Press Ctrl+C to stop
everything, or run `npm run dev:stop` from another terminal. The stop command
also cleans up after a crashed run.

Set `WEB_PORT` to use another port, or `BROWSER=none` to skip opening a browser. Signaling and coturn pick free ports. The
script always uses local TURN and ignores any Cloudflare credentials in your
shell.

### Tests

```sh
npm test
npm run check --workspace @msginq/web
npm run test:e2e
```

The browser suite starts and cleans up its own coturn, signaling, and web
services. It uses Google Chrome at `/usr/bin/google-chrome` by default; set
`CHROME_PATH` to an alternative Chromium executable if needed.

## Production

Use a Linux x86_64 host with Node.js 22 (22.12+), npm, Docker Engine, and
Compose v2. Point a DNS name at the host and allow inbound TCP 80 and 443 for
Caddy. UDP 443 is optional for HTTP/3. Create a
[Cloudflare Realtime TURN key](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
and supply `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` through the deployment
environment or secret manager. `TURN_KEY_API_TOKEN` means the **secret paired
with that TURN key**, not a general Cloudflare API token.

```sh
npm ci
npm run build --workspace @msginq/web
export APP_DOMAIN=msg.inq.pm  # hostname only, without https://

docker compose -f deploy/compose.yml config -q
docker compose -f deploy/compose.yml up -d
curl -fsS "https://$APP_DOMAIN/healthz"
```

Caddy terminates HTTPS, serves the read-only web build, and proxies `/signal`
and `/healthz` to Node. Keep Node's port private and the long-lived TURN key
server-side. After the health check, open the site and try a two-browser
conversation; a healthy signaling process alone doesn't prove relay connectivity.
Invite links use the origin the app is served from.

See the [deployment runbook](deploy/README.md) for configuration, privacy
checks, and the Safari/mobile and restrictive-network checks required before
public launch.
