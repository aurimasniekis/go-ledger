# ADR-0117: Somebody else signs in from another tab

Status: accepted. Extends [ADR-0036](0036-auth-and-account-ui.md) (a session that ends under an open page).

## Context

The session cookie belongs to the browser, not to a tab. When another person signed in from a second tab, the first tab's next requests were answered, not refused: no 401 occurred, so the first person's data and typed text stayed on screen until each query reloaded, and what the page still had to send would go out under the second person's session.

## Decision

1. **A page holds one person.** It learns who from the session check or its own sign-in, and forgets on sign-out or an ended session.
2. **Tabs tell each other through the browser's storage.** Under `ledger.person` is the id of the person signed in last: the opaque user id only, no name and nothing typed. It is never cleared: it stays after sign-out until somebody else signs in or the site's data is deleted. It names nobody, but it shows that an account was used in this browser, and the id's time part shows when the account was created. If it can be read but not written, the page stops reading it and tries to remove it: an old id would otherwise replace every new page again, without end.
3. **Every request checks it**, before it is sent and again when its answer arrives. A tab is also told by the `storage` event, so an idle page does not keep showing the first person.
4. **The session check is the second guard.** An answer naming another user is not taken: no data, no CSRF token.
5. **The page is replaced, not cleared.** It is hidden at once and Home is loaded as a new document. This drops the query cache, typed text, open dialogs, notifications, saves waiting for the network and timers together, without a list of them that could miss one. Unsaved-change guards do not ask: the text is not the second person's to keep or discard. The old address is not reopened, as it may hold search text.
6. This takes precedence over a page kept for copying after an ended session (ADR-0036): once another person is signed in, it is dropped.

7. **An address kept for after sign-in is for one person.** That is the way back in the sign-in page's `redirect`, also reached by Back, and a link opened while signed out. The address itself can hold private words (a search).

   **The rule:** when such a sign-in page first shows, its address is given to the person the tab held last and the browser held last; if only one of the two is known it is that one, if neither is it is whoever signs in, and if they are different people it is nobody's. The page's history entry keeps that answer, and anybody else who signs in on that entry, also after Back or a reload, gets Home.

   - A tab remembers the id of the person it held last, in memory and in the tab's own storage (`sessionStorage`, `ledger.tab-person`: the id only). The browser's is the id under `ledger.person`.
   - The entry keeps the owner in its state, never in the address or a log. Each time the sign-in page shows it, the tab takes that owner for the person it held, over any later one, so that the new document single sign-on returns to is checked against it.
   - Somebody else who is signed in while the tab is at any address other than Home (the sign-in page, or the address single sign-on returns to) gets Home loaded instead. A sign-in page whose way back is not theirs goes to Home.

   This narrows the way back of [ADR-0036](0036-auth-and-account-ui.md), and also applies when that other person signs in on this very page. **The accepted price:** somebody who opens their own link while signed out, in a tab or browser last used by another person, lands on Home, also when the browser last held them and only the tab holds somebody earlier. Preferring the browser's person there would give a first person's reloaded tab to whoever signed in since.

The same person signing in again changes nothing, and returns to where they were.

## Limits

- A tab learns of a sign-in when the second tab's app has had the server's answer. A request leaving in the moment between the new cookie and that (longer when the sign-in ends in a redirect, as with single sign-on) can carry the new cookie. A write is refused, as its CSRF token is the old session's. A read in that moment is answered for the new person and can show their data on the first person's page until it is replaced. The client cannot close this: the server would have to be told whom the page holds and refuse a mismatch, which is a task of its own and not part of this decision.
- Whose a way back is comes from what the browser remembers. With no earlier id there (never used, site data deleted, or storage refused), an address opened while signed out goes to whoever signs in. If only the tab's storage is refused, single sign-on can return somebody else to that address, and a reload of a tab at sign-in keeps the owner only through its history entry.
- If the browser refuses storage (reading or writing), or the sign-in did not go through this app, only the session check notices, and other requests made together with it are already on their way under the new session. Their writes are refused in the same way.
- A request already on its way cannot be called back.
- The browser's history of that tab keeps the earlier addresses.
