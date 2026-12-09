# Browser tests

```sh
npm run test:e2e                          # every spec
npm run test:e2e -- tests/e2e/room.spec.ts  # one spec
```

The tests need Linux, Docker, and Playwright's Chromium, which
`npx playwright install chromium` downloads once. Set `CHROME_PATH` to use another
Chromium-based browser instead. `run.ts` builds the web app, then starts a
coturn container, the signaling server, and a Vite preview of the app, all on
loopback, and runs Playwright against them. coturn uses host networking so that
relay addresses are reachable loopback addresses, and a fresh shared secret for
each run.

Everything is removed afterwards, including on Ctrl+C. If a run is killed, remove
its container by hand: they carry the label `msginq.e2e`.

Playwright records no traces, screenshots, or videos, and its results folder is
deleted after the run.

## Against Cloudflare TURN

To check the hosted relay instead of coturn, put `TURN_KEY_ID` and
`TURN_KEY_API_TOKEN` in an env file that is not committed, and choose a mode:

```sh
MSGINQ_E2E_TURN=cloudflare node --env-file=.env.cloudflare.local --import tsx tests/e2e/run.ts tests/e2e/room.spec.ts
```

`MSGINQ_E2E_TURN=cloudflare-tls` offers the browser only TURN over TLS on port
443, as on a network that blocks UDP, and checks that the selected relay uses
it. The keys stay in the runner process, which issues the TURN credentials. They
are removed from the environment of the build, Docker, and the browser.
