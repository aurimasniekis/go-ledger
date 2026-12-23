# ADR-0117: Somebody else signs in from another tab

Status: accepted. Extends [ADR-0036](0036-auth-and-account-ui.md) (a session that ends under an open page).

## Context

The session cookie belongs to the browser, not to a tab. When another person signed in from a second tab, the first tab's next requests were answered, not refused: no 401 occurred, so the first person's data and typed text stayed on screen until each query reloaded, and what the page still had to send would go out under the second person's session.

## Decision

1. **A page holds one person.** It learns who from the session check or its own sign-in, and forgets on sign-out or an ended session.
2. **Tabs tell each other through the browser's storage.** Under `ledger.person` is the id of the person signed in last: the opaque user id only, no name and nothing typed.
3. **Every request checks it**, before it is sent and again when its answer arrives. A tab is also told by the `storage` event, so an idle page does not keep showing the first person.
4. **The session check is the second guard.** An answer naming another user is not taken: no data, no CSRF token.
5. **The page is replaced, not cleared.** It is hidden at once and Home is loaded as a new document. This drops the query cache, typed text, open dialogs, notifications, saves waiting for the network and timers together, without a list of them that could miss one. Unsaved-change guards do not ask: the text is not the second person's to keep or discard. The old address is not reopened, as it may hold search text.
6. This takes precedence over a page kept for copying after an ended session (ADR-0036): once another person is signed in, it is dropped.

The same person signing in again changes nothing.

## Limits

- A tab learns of a sign-in when the second tab's app has had the server's answer. A request leaving in the moment between the new cookie and that (longer when the sign-in ends in a redirect, as with single sign-on) can carry the new cookie. A write is refused, as its CSRF token is the old session's.
- If the browser refuses storage, or the sign-in did not go through this app, only the session check notices, and other requests made together with it are already on their way under the new session. Their writes are refused in the same way.
- A request already on its way cannot be called back.
- The browser's history of that tab keeps the earlier addresses.
