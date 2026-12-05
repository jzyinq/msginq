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
