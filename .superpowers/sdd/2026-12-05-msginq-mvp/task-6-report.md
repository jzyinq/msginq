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
