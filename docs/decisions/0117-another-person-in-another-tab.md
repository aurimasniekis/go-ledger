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

8. **The server refuses a request made for another person.** The browser's storage hears of a sign-in only after the second tab's app has had the answer, so the client alone cannot close that gap. Once a page holds a person, its requests name them in `X-Ledger-User` (the opaque user id). One check, before any handler and before the two-factor, CSRF and grant checks, refuses a request made with a session cookie whose user is not the one named: 409 `signed_in_user_changed`. Nothing is read or changed, and the page treats it as point 5: it is replaced, so a refused save is never reported, and not as one that may be saved. The header grants nothing: it can only refuse. Any value but the session's user id is refused, also an empty, malformed or repeated one. Without the header, and with an API token, requests work as before. Sign-out is checked too: with an earlier id it signs nobody out, and the page is replaced, so the first person's data leaves the screen at once. Only the session read ignores it, so that a page holding an earlier id can still learn who is signed in; sign-in needs no credentials and is not checked. The header's value is not logged.

9. **The same person's earlier CSRF token is replaced on refusal.** When the same person signs out and in again in another tab, this page still holds the token of the earlier session, and its next write is refused: 403 `csrf_failed`, before anything is read or changed. The page then reads its own session, the only place a token is taken from, and, if that names the person it holds and gives a different token, sends that one request once more. Writes refused together share one read, and each is sent again at most once. The second try names the person again (point 8), so a change of person after the read still ends in 409, and it may ask for the password as any request may. Another person's token is not taken (point 4). Server checks are unchanged.

   "Nothing was changed, try again" is said only when the session could not be read (no answer within 10 s counts as that, so a refused save does not wait without end or go out long after) or the second try was refused for its token too. A second try whose answer is lost or is a server error is reported like any other save whose answer was lost. A read that gives the same token leaves the server's refusal as it is: it is about something else, such as the request's origin.

## Limits

- A tab learns of a sign-in when the second tab's app has had the server's answer. Until then the first page stays on screen, and its next request is refused (point 8). A request names nobody before the page holds a person, and the session read is answered for whoever is signed in (point 4).
- Whose a way back is comes from what the browser remembers. With no earlier id there (never used, site data deleted, or storage refused), an address opened while signed out goes to whoever signs in. If only the tab's storage is refused, single sign-on can return somebody else to that address, and a reload of a tab at sign-in keeps the owner only through its history entry.
- If the browser refuses storage (reading or writing), or the sign-in did not go through this app, nothing tells the idle page: it stays on screen until its next request, which is refused (point 8, sign-out included) or is the session check.
- A tab takes the owner of a sign-in page it goes Back to, so a later page in the same tab can be given to that owner. Example: a second person signs in with single sign-on from a first person's link and opens a search of their own; their session ends; in that tab somebody goes Back to the first person's sign-in page; the first person signs in and out in another tab; in the first tab somebody goes Forward to the second person's search and the first person signs in. That search then opens for them, with their own data.
- A request already on its way cannot be called back.
- The browser's history of that tab keeps the earlier addresses.
