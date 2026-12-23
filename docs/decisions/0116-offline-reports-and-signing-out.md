# ADR-0116: The browser's "no network" report, and signing out with a change waiting

Status: accepted. Extends point 4 of [ADR-0114](0114-sign-in-and-unknown-addresses.md) from sign-in to sign-out and reading data, and says when the "Not available offline" panel of [ADR-0091](0091-bento-app-shell.md), point 9, appears. Decisions C-UI-OFFLINE-1 and C-UI-OFFLINE-2.

## Context

Ledger often runs on the same machine as the browser, which may report no network while the server answers. The query library held requests back until the browser reported a network: signing out stayed at "Signing out…", and pages did not load.

## Decision

1. **The report stops no read and no sign-out.** Queries and the sign-out request are sent anyway. A request that fails is shown as failed, and nobody is told they are signed out unless the server said so.
2. **"Not available offline"** appears when the browser reports no network and a request of the page that has nothing to show failed to reach the server. The page loads by itself when the network returns.
3. **Saves do not change.** A save made while the browser reports no network waits and is sent when the network returns.
4. **Signing out while a save waits asks first**, because signing out discards it. The question gives the number of waiting changes, has the focus on Cancel and needs a second press. It closes when nothing waits any more. A sign-out that fails keeps the changes. With nothing waiting, sign-out goes at once. A request that only reads (a dry run, confirming who you are) is marked `meta.readOnly` and is not counted.

## Limits

- The offline banner, the freshness pill and the actions that are off while offline still follow the browser's report.
- A waiting save lives in the page: a reload or closing the tab loses it, as before.
- A session that ends or expires discards a waiting save without saying which. The page is kept only if something typed on it is unsaved.
- "Sign out of this session" on the Sessions page is an ordinary save and waits for a network.
