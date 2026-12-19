# msginq

Temporary, account-free, end-to-end encrypted group chat in the browser.

**Use it at [msg.inq.pm](https://msg.inq.pm).**

A room holds up to twelve people. Everyone joins with the
room's one shared link, and the room ends when its creator leaves. Messages travel on
authenticated, end-to-end encrypted WebRTC data channels. All connections go
through TURN, keeping participants' IP addresses private from each other.

## How it works

- **Links.** An invite link is `https://msg.inq.pm/#` plus 43 characters: a
  fingerprint of the creator's public key and a random seed. Browsers derive an
  invite ID and a secret from the seed. Signaling only ever sees the invite ID,
  so it can neither join a room nor pose as its creator. **Replace invite link**
  stops the old one working at once.
- **Admission.** Only the creator's tab admits people. It checks each guest's
  proof of the invite secret and signs their membership, which signaling and
  the other members verify against the creator's key.
- **Messages.** Members sign every WebRTC offer and answer, so signaling cannot
  slip itself into a connection. Authors sign each message together with its
  audience, and members pass messages on to others in that audience. The
  creator numbers messages; everyone sorts by that number.
- **Reactions.** A reaction is signed like a message and goes only to the
  people who can see that message, who pass it on to anyone who was away. A
  message takes up to 10 different emoji, and a room up to 256 reactions.
- **Absence and refresh.** A tab keeps its keys and membership, never messages,
  in session storage, so a refresh returns to the same room as the same person.
  The others send back what it missed. Anyone can be unreachable for up to 30
  minutes. A closed page has 30 seconds to come back, after which a guest's seat
  is released, or the room ends if it was the creator's.
- **Images.** A pasted or dropped image is shrunk and stripped of metadata in
  the browser, then uploaded to signaling with a single-use ticket that only a
  seated member can get. It is **not** end-to-end encrypted: signaling keeps it
  in memory until the room ends, and anyone with its `/i/…` link can open it
  until then. Limits: 4 MB per image, 100 MB per room, 700 MB in all. Links to
  images elsewhere load only when the reader clicks, because the image's host
  would see their IP address.
- **Trust.** Signaling knows who holds a seat and can disrupt a room, but cannot
  read or forge messages. It can see pasted images. TURN sees connection
  addresses and timing. Everyone trusts the code served by msg.inq.pm.

## Local development

Use Node.js 26 or later, npm, and Docker Engine on Linux. From the repository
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
npm run format:check
npm run lint
npm run typecheck
npm run test:e2e
```

`npm run format` rewrites TypeScript, JavaScript, Svelte and CSS files in the
project's style with Prettier; `npm run format:check` only reports files that
differ. `npm run typecheck` runs every project through `tsc` and the web app through
`svelte-check`; the old `npm run check --workspace @msginq/web` still works and
is part of it. The browser suite starts and cleans up its own coturn, signaling, and web
services. Before its first run, download its browser with
`npx playwright install chromium`. See [the browser tests](tests/e2e/README.md).

GitHub Actions runs `format:check`, `lint`, `typecheck`, and `test` on every push
and pull request; the browser suite stays a local gate.

In Claude Code, a hook in `.claude/` runs the format and lint checks on changed
files whenever Claude finishes, and hands it any problems to fix.

## Production

[msg.inq.pm](https://msg.inq.pm) runs on a small VPS behind a Cloudflare Tunnel,
with Cloudflare Realtime TURN as the relay. Deploys are manual, run from a local
checkout; pushing to GitHub does not deploy. To deploy what is in your working
copy:

```sh
npm run deploy
```

The script runs `npm run typecheck` and `npm test` first and stops if either
fails. Restarting the signaling server ends every open room, so the script
restarts it only when its code changed. See the [deployment runbook](deploy/README.md)
for first-time setup, rollback, and privacy checks.

## License

[MIT](LICENSE)
