# ADR-0116: The browser's "no network" report, and signing out with a change waiting

Status: accepted. Extends point 4 of [ADR-0114](0114-sign-in-and-unknown-addresses.md) from sign-in to sign-out and reading data, and says when the "Not available offline" panel of [ADR-0091](0091-bento-app-shell.md), point 9, appears. Decisions C-UI-OFFLINE-1 and C-UI-OFFLINE-2.

## Context

Ledger often runs on the same machine as the browser, which may report no network while the server answers. The query library held requests back until the browser reported a network: signing out stayed at "Signing out…", and pages did not load.

## Decision

1. **The report stops no read and no sign-out.** Queries and the sign-out request are sent anyway. A request that fails is shown as failed, and nobody is told they are signed out unless the server said so.
2. **"Not available offline"** appears when the browser reports no network and a request of the page that has nothing to show failed to reach the server. The page loads by itself when the network returns.
3. **Saves do not change.** A save made while the browser reports no network waits and is sent when the network returns.
4. **Signing out while a save waits asks first**, because signing out discards it. "Sign out" in the account menu, "Sign out of this session" on the Sessions page and "Disable your own account" share one dialog: it gives the number of waiting changes, has the focus on Cancel and needs a second press. A request that only reads (a dry run, confirming who you are) is marked `meta.readOnly` and is not counted.
5. **The dialog shows what became of the press.** While the request is out it stays open and keeps its number. A failure is said in it, and it then stays until dismissed, also when the saves have been sent meanwhile; it never says that 0 changes wait, and does not open with an earlier error. A failed sign-out keeps the changes that are still waiting. Once a change the dialog asked about has been sent, it says so: it never reads as saved when it was not. A refusal (a 4xx answer) is named as "not saved". After a lost answer or a 5xx the server may or may not have saved the change, so it reads "was not confirmed as saved", without saying that it was sent. With both kinds, each has its own number. Before any press, the account menu's question closes when nothing waits any more, and nobody is signed out; with nothing waiting, "Sign out" there goes at once.
6. **A save that starts waiting while a sign-out is out** was not asked about, and the request cannot be called back. If the server has not confirmed that save when the sign-out is accepted, the sign-in page says how many changes were not confirmed. The number is held in memory and said once: it is not in the address or the history, so a reload, Back or a later sign-in does not show it again. After disabling your own account it has its own text, without "sign in".

## Limits

- The offline banner, the freshness pill and the actions that are off while offline still follow the browser's report.
- A waiting save lives in the page: a reload or closing the tab loses it, as before.
- A session that ends or expires discards a waiting save without saying which. The page is kept only if something typed on it is unsaved.
- The sign-in page gives only a number of late changes, not which they were, and a reload before reading it loses it.
- A save that was asked about and goes out while the sign-out is on its way may be saved or refused; the sign-in page does not say which.
