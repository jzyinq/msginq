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

[msg.inq.pm](https://msg.inq.pm) runs on a small VPS behind a Cloudflare Tunnel,
with Cloudflare Realtime TURN as the relay. To deploy what is in your working
copy:

```sh
npm run deploy
```

Restarting the signaling server ends every open room, so the script restarts it
only when its code changed. See the [deployment runbook](deploy/README.md) for
first-time setup, rollback, and privacy checks.
