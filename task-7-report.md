# Task 7 review round 1d

## Scope

Expanded privacy assertions for cookies, Cache Storage, service-worker
registrations, and the guest's current location/history state after app-controlled
`history.replaceState`. This does not claim that browser-vendor history was
scrubbed. The history-state assertion checks that the app did not leave its
invite secret in `history.state`.

The two-guest Viewed test disables Chromium's focus emulation through a CDP
session and backgrounds guest B with a real second tab. The test requires the
native condition to be hidden or unfocused, then asserts Delivered while
backgrounded and Viewed after foregrounding. No app or DOM visibility override
is used.

## Verification

Command:

```text
npm run test:e2e -- tests/e2e/privacy.spec.ts tests/e2e/two-guests.spec.ts
```

The runner built the web app successfully and ran four tests. Result: 1 passed,
3 failed, exit code 1. The privacy test failed waiting for the guest to render
the opening message; the first two-guest test failed during automatic admission,
and the second during setup. Therefore the added privacy assertions and the
background Delivered/Viewed assertions were not reached in this run. The native
background condition and foreground transition are not verified. These failures
occurred before the changed assertions and are environment/test blockers, not
evidence of an application behavior defect. No app semantics were changed.

The reconnect test was not modified; it already intentionally interrupts the
actual WebSocket and RTC connection as its stated reconnection setup.

## Final defensive fix wave

- Shared opener validation permits LF only among C0 controls, rejects DEL and
  limits UTF-8 to 8,192 bytes; ordinary chat validation is unchanged. Creator
  entry validates before connecting and retains an invalid draft with inline
  feedback. Admission validates the complete frozen Welcome before commit.
- Terminal cleanup drops the session opener, UI drafts and invitation popup
  material. Reconnect does not perform terminal cleanup. Invitation labels
  are retrieved from admission's existing ID mapping rather than stored with
  duplicate invite URLs.
- Invitation records and unique labels are capped at 256 for the room lifetime;
  committed records and same-key Welcome retry remain in place.
- Focused RED runs demonstrated the original multiline rejection, missing
  capacity bound, invalid Welcome commit, missing entry validation, missing
  label lookup, and retained opener on re-entry. Corresponding focused tests
  passed after fixes.

### Verification

- `npm exec -- vitest run apps/web/test/admission.test.ts apps/web/test/session.test.ts apps/web/test/entry-state.test.ts packages/protocol/test/wire.test.ts`: 4 files, 93 tests passed.
- `npm test`: 23 files, 212 tests passed.
- `npm run test --workspace @msginq/web`: 12 files, 132 tests passed.
- `npm run check --workspace @msginq/web`: zero errors and warnings.
- `npm run build --workspace @msginq/web`: passed.
- `npm exec -- tsc --noEmit` and `npm exec -- tsc --noEmit -p apps/web/tsconfig.json`: passed.
- `git diff --check`: passed. Reviewed scoped diff; controller-owned fixture,
  deployment README, and unrelated reports were not staged.
- Real E2E was not run in this wave; the controller owns the fixture and E2E
  verification. No live provider, credentials, or deployment were used.
