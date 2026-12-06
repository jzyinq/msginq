# Local relay smoke

Run `npm install` and `npm run test:e2e` on Linux with Docker and Google Chrome
(`/usr/bin/google-chrome`, or set `CHROME_PATH`). The runner builds the web app,
starts the real signaling service and Vite preview on loopback, and runs an
authenticated coturn container using Docker host networking with both listener
and relay bound to loopback. Docker may need to download `coturn/coturn:4.6.3`.
The shared secret is generated per run and is not a production credential.
The test uses isolated browser contexts and instruments peer connections only
inside those contexts. It checks selected local and remote candidate types.

The fixture removes its uniquely named container after the test, including on
SIGINT/SIGTERM. A forced kill or host crash can prevent cleanup; identify only
its own containers by the `msginq.e2e` label before manually removing them.
Host networking and coturn's relay range require available local UDP ports.
Concurrent runs can contend for ports; this is a local smoke, not a deployment
configuration. The invite's fragment is transplanted to the local origin
because the app intentionally generates its public origin.

No traces, screenshots, videos, server logs, or browser payloads are collected.
Failures report the phase, not browser exception contents. Temporary Playwright
results are removed after the run. The smoke does not replace the remaining
privacy, reconnect, restrictive-network, mobile, or security-review checks.

## Hosted Cloudflare TURN probe

The runner supports opt-in hosted modes without starting Docker/coturn. Provide
`TURN_KEY_ID` and `TURN_KEY_API_TOKEN` through a local env file; never commit it.
Run the existing smoke explicitly:

```sh
MSGINQ_E2E_TURN=cloudflare node --env-file=.env.cloudflare.local --import tsx tests/e2e/run.ts tests/e2e/room.spec.ts
```

For a TLS/TCP/443-only probe (the browser's relay-only policy is unchanged):

```sh
MSGINQ_E2E_TURN=cloudflare-tls node --env-file=.env.cloudflare.local --import tsx tests/e2e/run.ts tests/e2e/room.spec.ts
```

Hosted modes use plain HTTP on loopback for the web fixture. TLS mode filters
issued ICE URLs to Cloudflare's `turns:...:443?transport=tcp` endpoint and checks
the selected local relay protocol, accepting Chromium's `tcp` or `tls` report.
The runner strips provider keys from all subprocess environments (build,
Docker, and Playwright/browser); keys remain only in the runner process for
server-side credential issuance. Hosted probes are for the controller to run;
do not use real credentials during local verification.
