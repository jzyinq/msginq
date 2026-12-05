# Task 7 slice a — local relay admission smoke

- Baseline `npm run test:e2e`: failed because the script did not exist.
- The first Playwright run without a fixture failed because no base URL existed.
- The first integrated run reached waiting but the test's origin assumption
  failed: invites intentionally use the public app origin. The local smoke now
  takes only the fragment from the popup and navigates to the loopback origin.
- Initial `npm test` discovered the Playwright spec as a Vitest suite: 22 suites
  passed, one failed. Excluding the e2e directory fixed test discovery.
- Final `npm test`: 22 files and 162 tests passed.
- `npm run check --workspace @msginq/web`: zero errors and warnings.
- `npm run build --workspace @msginq/web`: passed.
- `npm run test:e2e`: one passed with installed Google Chrome and real coturn;
  both contexts reported relay policy and relay/relay selected candidates.
- After the run, `docker ps -a --filter label=msginq.e2e` showed no containers.

The fixture uses a unique project label and random local-only credential, host
networking, and loopback listener/relay addresses. It cannot guarantee cleanup
after SIGKILL or a host crash. Its UDP-only loopback smoke is not evidence for
TLS, restrictive networks, mobile browsers, or security review. Cloudflare,
invite-reuse/shutdown, reconnect, and broader privacy tests remain follow-up.
No production credentials, deployment, or production app changes were used.
