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
