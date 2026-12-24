# ADR-0116: The browser's "no network" report, and signing out with a change waiting

Status: accepted. Extends point 4 of [ADR-0114](0114-sign-in-and-unknown-addresses.md) from sign-in to sign-out and reading data, and says when the "Not available offline" panel of [ADR-0091](0091-bento-app-shell.md), point 9, appears. Decisions C-UI-OFFLINE-1, C-UI-OFFLINE-2 and C-S10-UI-10.

## Context

Ledger often runs on the same machine as the browser, which may report no network while the server answers. The query library held requests back until the browser reported a network: signing out stayed at "Signing out…", and pages did not load.

## Decision

1. **The report stops no read and no sign-out.** Queries and the sign-out request are sent anyway. A request that fails is shown as failed, and nobody is told they are signed out unless the server said so.
2. **"Not available offline"** appears when the browser reports no network and a request of the page that has nothing to show failed to reach the server. The page loads by itself when the network returns.
3. **Saves do not change.** A save made while the browser reports no network waits and is sent when the network returns.
4. **Signing out while a save waits asks first**, because signing out discards it. "Sign out" in the account menu, "Sign out of this session" on the Sessions page and "Disable your own account" share one dialog: it gives the number of waiting changes, has the focus on Cancel and needs a second press. A request that only reads (a dry run, confirming who you are) is marked `meta.readOnly` and is not counted.
5. **The dialog shows what became of the press.** While the request is out it stays open and keeps its number. A failure is said in it, and it then stays until dismissed, also when the saves have been sent meanwhile; it never says that 0 changes wait, and does not open with an earlier error. A failed sign-out keeps the changes that are still waiting. Once a change the dialog asked about has been sent, it says so: it never reads as saved when it was not. A refusal (a 4xx answer) is named as "not saved". After a lost answer or a 5xx the server may or may not have saved the change, so it reads "was not confirmed as saved", without saying that it was sent. With both kinds, each has its own number. Before any press, the account menu's question closes when nothing waits any more, and nobody is signed out; with nothing waiting, "Sign out" there goes at once.
6. **A save that starts waiting while a sign-out is out** was not asked about, and the request cannot be called back. If the server has not confirmed that save when the sign-out is accepted, the sign-in page says how many changes were not confirmed. The number is held in memory and said once: it is not in the address or the history, so a reload, Back or a later sign-in does not show it again. After disabling your own account it has its own text, without "sign in".

7. **Closing a form while its save waits or is out** (C-S10-UI-10). Every form in a Sheet can be closed at any time, and the question before that says what is true of the save:
   - *Not sent yet* (it waits for the network): "Close without saving?", the change is not saved yet and closing drops it. A dropped save is never sent, whatever happens to the network afterwards, and its values are kept nowhere.
   - *Sent, no answer yet*: "Close this form?", the change was sent and may be saved, closing does not take it back and Ledger will tell the result. It never says that the change is lost. After closing, a notice says that it was saved, was not saved (with the reason) or is not confirmed as saved; the last two stay until dismissed. What the save does for its open form (closing it, going to the bank) no longer happens.
   - *Sent, and the answer was lost* (no answer or a 5xx): the change may be saved, so check before sending it again. This holds until a later try succeeds: a refusal of the second try says nothing about the first. The words say "not confirmed", not that no answer came: a 5xx is an answer. When a second try waits for the network behind such a one, the question says that closing drops the second and that the first may be saved. Closing then fetches the list behind again, so that checking it shows what is there. A setup key is the exception in the notice: nothing changes before a code is confirmed, so it says that the setup was not finished.
   - What cannot be told apart counts as sent: a save is sent from the moment its request is handed to the browser. The words change under an open question when the network returns or the answer comes, the focus is then on staying, and a press meant for the earlier words does nothing.
   - *One save may be saved and a different one waits*: the question says both, that closing drops the waiting one and that the earlier one may be saved.
   - The buttons of the question stay at the bottom of a dialog that has to scroll (320 px at 200 % text).
   - A save that has no answer reads "Not confirmed yet" wherever it is named, since a sent one may be saved already. One label covers a waiting and a sent save; it replaces "Not saved yet" of earlier decisions.
   - A settings page does not take its own secret write for a change made elsewhere: it notes the version each secret write named (`features/settings/own-writes.ts`, dropped with the cache on sign-out). A newer group that differs only in those secrets becomes the version the page's edits are made on, also when the page was left and reopened or the answer was lost. A save that was already on its way when the secret was stored is still refused by the server; the page says that the secret was stored first and asks to save again. It says so only when the secret write was answered as saved or the loaded group shows it; after a lost answer it says that the secret may be stored.
   - After a failure that is not a refusal (no answer, or a 5xx) no screen says that nothing was saved or changed: it says "Not confirmed", that the change may be saved, and to check first. A refusal (4xx) still says "Not saved". This holds for every save, Undo and confirmation, with or without a Sheet (`mayBeSaved` in `lib/saves.ts`).
   - `lib/saves.ts` (`useSave`) knows the state and is the only way such a form reaches the network; the Sheet's guard (ADR-0109) asks.

8. **Saving again after a lost answer.** A form names the version its values were loaded at, so when the first save was stored and its answer lost, the server refuses the second one for a newer version. That is not a change made elsewhere:
   - The form keeps what it sent on which version, only while that save has no answer. After a refusal for a newer version it compares the loaded object with it, member by member and by value (3h is 3h0m0s, 810.5 is 810.50).
   - Everything that was sent is there: "Your earlier save was stored." What the person typed after it stays in the form and is not sent by itself. What else changed is listed as made elsewhere.
   - Anything that was sent is missing or different: refused and listed as before. A value that was typed and not sent is never taken for the form's own.
   - A value put back to what it was before the lost save still counts as a change until a save is accepted on the same version: it is sent, on the version the form holds, and so either saved or refused and then compared as above. Each save without an answer counts by itself, however many there were: any of them may be what Ledger holds. Without this the form would call the value unchanged while Ledger holds another one.
   - Until the latest values are here the form says that the change is perhaps its own, not whose it is.
   - The settings pages, the commitment form with End and its Undo, the forms of a user, a bank application, a decision provider, a decision task and a matching rule, renaming a category, label, bucket or merchant, and "Mark paid" follow this. `lib/saves.ts` (`Unanswered`) holds the rule. Forms that load their object again after every failure (the plan of a later payment, purposes, transfer marks) already name the version their earlier save made.

## Limits

- The offline banner, the freshness pill and the actions that are off while offline still follow the browser's report.
- A waiting save lives in the page: a reload or closing the tab loses it, as before.
- A save whose form was closed is followed by the page: a reload or closing the tab before the answer loses the notice, not the save.
- After a lost answer to a secret write, somebody else writing that same secret, and nothing else, in the same step cannot be told apart from it. The page's next save is then accepted; it does not send the secret, so their value stays.
- Somebody else storing exactly the values a form sent, after its own save was lost on the way, reads as the form's own save (point 8). The stored values are the same either way.
- A setting that came from the default, changed by a save that never arrived and then put back, is stored when the put-back is accepted: its source becomes `api` and it no longer follows the default (point 8).
- A save that wrote a secret cannot be found again, because the server never shows one: after a lost answer the next save of that form still says that it changed elsewhere (point 8).
- The date from which changed terms of a commitment apply is not part of the commitment, so it is not compared (point 8). A date typed after the lost save, when the terms are already stored, stays in the form and cannot be applied: saving says that there is nothing to save. It goes with the next change of the terms.
- A rename of a bank application is not found again: its name is its address, so the next save says that no bank application has the old name (point 8).
- A request that never reached Ledger (the server is down) looks the same as one whose answer was lost, so it reads "may be saved". So does a save that waits for a confirmation of who you are.
- An API token created after its form was closed is announced without its secret, which can be shown only once: revoke it and create another.
- A session that ends or expires discards a waiting save without saying which. The page is kept only if something typed on it is unsaved.
- The sign-in page gives only a number of late changes, not which they were, and a reload before reading it loses it.
- A save that was asked about and goes out while the sign-out is on its way may be saved or refused; the sign-in page does not say which.
