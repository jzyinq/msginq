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

## Logs

Each run keeps its logs in `/tmp/msginq-e2e/<time>/` (`E2E_LOG_ROOT` moves it),
with `/tmp/msginq-e2e/latest` pointing at the newest. The last 20 runs are kept.

- `run.log`: everything Playwright printed, failures with their causes included.
- `report.json`: the JSON report.
- `results/<test>/browser.log`: each browser's console, page errors, failed
  requests and signaling socket opens and closes, tagged `ctx0`, `ctx1`… in the
  order the test created them.
- `results/<test>/trace.zip` and `test-failed-*.png`, for failed tests only:
  `npx playwright show-trace <path>` opens the trace.

The rooms are throwaway ones on loopback, but traces do hold their invite links.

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
