# Task 6 — partial formatting and view utilities

This is an independently green slice, not the Svelte interface. No Vite/Svelte scaffolding, screen, browser rendering, networking or theme changes are included.

API: `formatMessage(input)` returns a data-only text/link tree. It recognizes explicit Markdown-style http(s) links and keeps markup, image syntax, unsafe protocols and other content as text; consumers must interpolate text rather than inject HTML, and use noreferrer for outbound links. `observeViews(root, onView)` observes descendants with `data-message-id` and `data-author-id`; it requires a visible, focused document and an intersection with the root and viewport, refreshes observation on refocus, detects added/removed descendants, and returns cleanup. No persistence or network requests are introduced.

TDD: the specified two-test command first failed with missing `../src/ui/format` and `../src/ui/viewed`. A follow-up refocus test failed because re-observation had not occurred, then passed after implementation.

Verification:
- `npm exec -- vitest run apps/web/test/format.test.ts apps/web/test/viewed.test.ts`: 2 files passed, 2 tests passed.
- `npm exec -- vitest run apps/web/test`: 8 files passed, 96 tests passed.
- `npm test`: 18 files passed, 150 tests passed.
- `npx tsc --noEmit --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM --strict --skipLibCheck apps/web/src/ui/format.ts apps/web/src/ui/viewed.ts`: exit 0.
- `npm run check --workspace @msginq/web`: failed: `Missing script: "check"`; this workspace has no Svelte/tooling setup yet.
- `git diff --check`: exit 0. No browser check was run: no browser UI exists in this slice.

Next: install/configure Svelte 5, Vite, Tailwind and Bits UI with web check script; build a safe interpolated renderer and browser-test it, including noreferrer links and image/HTML payloads; integration-test viewport/focus behavior in a real browser; implement fragment clearing before networking, RoomSession-backed create/join/error/room screens, people/invites/typing/receipts, creator end, and separately persisted system-default theme; then run the brief's complete verification and review. Formatting currently provides text and links only, not the complete rich-text UI. No claim is made that Task 6 is complete.

## Slice b — app scaffolding and entry shell

Added static Svelte 5/Vite/Tailwind/Bits UI tooling and a RoomSession-backed entry shell. The fragment is removed synchronously before mounting; decoding precedes session networking. Theme preference is the only localStorage value. The room body deliberately does not pretend conversation controls are implemented. The next slice can replace the room-body branch with components receiving the current `view: RoomView` and `session: RoomSession`; the creator invite dialog contract remains `{open, label, url, onClose}`. Same-origin `/signal` is used; TURN and full room UI remain later work.

Verification on slice b:
- `npm exec -- vitest run apps/web/test/fragment.test.ts`: initially failed on missing module; after implementation 1 file and 2 tests passed.
- `npm run check --workspace @msginq/web`: 0 errors, 0 warnings.
- `npm run build --workspace @msginq/web`: exit 0, static Vite build.
- `npm test`: 19 files, 152 tests passed.
- `git diff --check`: exit 0.
- No real TURN or browser integration test run; both remain future work.

## Slice c — conversation and people foundation (partial)

Added RoomSession-backed conversation rendering and composer, visible people and presence, creator-only invite labels, receipt details, typing and viewport observation. Inline strong, emphasis and code are data tokens rendered with Svelte interpolation; links retain no-referrer attributes. Draft remains on failed send and is held by App across room-state changes; leave requires confirmation. No timestamp is invented.

TDD: the new inline formatting test failed before implementation and passed afterward. Verification: web tests 9 files / 99 tests; full suite 19 files / 153 tests; Svelte check 0 errors and 0 warnings; Vite build passed; git diff --check passed. Headless Chrome against local Vite rendered the welcome screen; no room/browser integration or TURN was tested.

Self-review: this is not the complete Task 6 interface. Next implement the creator-only Bits UI single-use invite dialog and copy action, add the basic emoji and formatting toolbar, and exercise the conversation, draft protection, receipts and visibility in browser/component tests with a controlled RoomSession. Review responsive room layout against the reference and run the complete verification again. Current component interactions beyond formatting have not received focused automated tests. No invite list, reactions, or new storage were added.

## Slice d — invite and composer controls

Added a creator-only Bits UI single-use invite dialog, with one invite generated per opening, selectable link and copy feedback; existing guest labels remain in People. Added plain-text formatting and emoji toolbar with selection-aware insertion. No invite list, rich HTML, external assets, additional storage, service or TURN configuration was added.

TDD: `npm exec -- vitest run apps/web/test/composer.test.ts` initially failed because the helper was missing; after implementation 1 file and 3 tests passed.

Verification:
- `npm run check --workspace @msginq/web`: 0 errors, 0 warnings.
- `npm run build --workspace @msginq/web`: exit 0, static Vite build.
- `npm test`: 20 files, 156 tests passed.
- `git diff --check`: exit 0.
- Self-reviewed the scoped diff; existing People labels and room controls are retained. No browser smoke or room integration test was run; dialog and toolbar interactions remain unverified in a browser.

## Review fix 1a — entry lifecycle and failure states

RoomSession now publishes creating/joining to existing subscribers. App explicitly renders entry states, retains the creator's opening draft until the room is active, retains a parsed guest invite in memory until admission or a non-retryable result, and retries transient pre-admission failures with a fresh session. Attempt ownership and unmount guards prevent stale updates; rejected launches are caught and old sessions are disposed. Entry failures use user-facing messages, including separate no-conversation and used-invite screens and actionable full/TURN states, without displaying raw protocol errors.

TDD: `npm exec -- vitest run apps/web/test/session.test.ts apps/web/test/entry-state.test.ts` initially failed because entry state was not published and the translation helper did not exist; after implementation 2 files / 52 tests passed.

Verification:
- `npm run check --workspace @msginq/web`: 0 errors, 0 warnings.
- `npm run build --workspace @msginq/web`: exit 0, static Vite build.
- `npm test`: 21 files, 160 tests passed.
- `git diff --check` and `git diff --cached --check`: exit 0.
- Controlled local headless Chrome: redirected only `/signal` WebSocket to a refused loopback port; creator launch and a fresh retry both displayed the connection failure with the opening draft intact and no room controls. An initial uncontrolled attempt reached Vite's WebSocket and remained creating; the controlled test replaced it.
- Self-reviewed the scoped diff. Guest admission/retry and consumed-link screens were not exercised in a browser; no live signaling, TURN, credentials, deployment or publishing were used.

## Review fix 1b — receipt announcements and narrow room actions

Added focused pure receipt presentation formatting: empty opener audiences show “Waiting for guests”; pending zero-handoff messages show “Sending”; handoffs and acknowledgements have distinct summaries; delivery/view counts and individual title-case statuses are explicit. The timeline politely announces message additions only, with typing in a separate polite status region so receipt updates do not repeat unrelated status. Room action buttons now sit in a wrapping flex group.

TDD: `npm exec -- vitest run apps/web/test/receipt-presentation.test.ts` first failed because the formatter module did not exist; after implementation it passed (1 file, 2 tests).

Verification:
- `npm run check --workspace @msginq/web`: 0 errors, 0 warnings.
- `npm run build --workspace @msginq/web`: exit 0.
- `npm test`: 22 files, 162 tests passed.
- `git diff --check`: exit 0.
