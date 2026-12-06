# msg.inq.pm

Temporary, account-free group chat for up to six people. Guests join using
single-use links, and the room ends when the creator leaves. Messages travel on
authenticated, end-to-end encrypted WebRTC data channels. All connections go
through TURN, keeping participants' IP addresses private from each other.

## Local development

Use Node.js 22.12 or later, npm, OpenSSL, and Docker Engine on Linux. Run the
commands from the repository root.

```sh
npm ci
```

In the first terminal, start a loopback-only coturn relay and the signaling
server. Use a fresh shell without Cloudflare TURN credentials exported.

```sh
export TURN_LOCAL_SHARED_SECRET="$(openssl rand -hex 32)"
export TURN_LOCAL_URLS='turn:127.0.0.1:3478?transport=udp'

docker run --detach --rm --name msginq-dev-turn --network host \
  --mount "type=bind,src=$PWD/deploy/turnserver.conf,dst=/etc/coturn/turnserver.conf,readonly" \
  coturn/coturn:4.6.3 \
  -c /etc/coturn/turnserver.conf --listening-port=3478 \
  --min-port=49152 --max-port=65535 --realm=msginq-dev.invalid \
  --use-auth-secret --static-auth-secret="$TURN_LOCAL_SHARED_SECRET" \
  --allow-loopback-peers --no-cli --no-tls --no-dtls --no-multicast-peers

npm run start:signal
```

In the second terminal, start Vite with a same-origin WebSocket proxy. The
signaling service listens on `127.0.0.1:8787` and accepts `http://localhost:5173`
as its default browser origin.

```sh
node --input-type=module <<'JS'
import { createServer } from 'vite';

const server = await createServer({
  root: 'apps/web',
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: { '/signal': { target: 'ws://127.0.0.1:8787', ws: true } },
  },
});
await server.listen();
server.printUrls();
JS
```

Open [http://localhost:5173](http://localhost:5173), create a conversation, and
copy a fresh invite. Generated links use `https://msg.inq.pm`; replace that
origin with `http://localhost:5173` and keep the portion starting with `#`
unchanged. Open the resulting link in another browser profile or private window
on the same machine. Stop the servers with Ctrl+C and stop coturn with
`docker stop msginq-dev-turn`. The loopback TURN configuration is local-only.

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
If you use a different hostname, replace the origin in copied invite URLs with
your HTTPS origin and leave the fragment unchanged.

See the [deployment runbook](deploy/README.md) for configuration, privacy
checks, and the Safari/mobile and restrictive-network checks required before
public launch.
