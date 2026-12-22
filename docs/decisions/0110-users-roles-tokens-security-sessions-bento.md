# ADR-0110: Users, Roles, API tokens, Security and Sessions on the Bento shell

Status: accepted. Slice S10c of the UI redesign, after [ADR-0109](0109-settings-integrations-bento.md). It changes the layout of `/admin/users`, `/admin/roles`, `/admin/tokens`, `/account/tokens`, `/account/security` and `/account/sessions`, and shows the fields and the operation [ADR-0107](0107-user-security-fields-and-ending-other-sessions.md) added. No API, grant or re-authentication rule changes: they stay as [ADR-0021](0021-users-roles-and-grants.md), [ADR-0026](0026-passwords-sign-in-and-sessions.md), [ADR-0029](0029-api-tokens-and-bootstrap.md), [ADR-0030](0030-totp-recovery-codes-and-required-2fa.md) and [ADR-0033](0033-oidc-single-sign-on.md) decided them. For the layout it replaces what [ADR-0036](0036-auth-and-account-ui.md) says about these screens.

## Decision

1. **Users** is a table (`Records`) with how each user signs in: two-factor, single sign-on and the last sign-in. "Never signed in" stands for a missing time. Edit, Set password and Disable or Enable are in the ⋯ menu; the forms are in the Sheet with the version check and the close guard of ADR-0109.
2. **The server alone decides that an administrator remains.** The page explains it beforehand: when the whole list is loaded and one enabled administrator is left, Disable is off in their menu with the reason, and the Role field says that another role will be refused. While the list is not complete the page claims nothing and shows the server's refusal.
3. **Your own account.** Disabling someone else acts at once with Undo; the focus goes to the notice that holds Undo, because the row can be far down a long list. Disabling yourself signs you out and you cannot undo it, so it asks first. Giving up your own administrator role is explained in the form before it is saved.
4. **Roles** is a matrix from `GET /grants`: a row per area, a column per role, "Read and change", "Read" or "No access". It is neutral, because a permission is not a status. An area this build has no words for keeps its API name and the server's description. Roles are fixed, so nothing on it can be edited.
5. **API tokens.** A row shows two grants and opens the rest in place. Root is flagged. Creating a token is in the Sheet, with Read and Change per area and only what the person's role holds. When nothing is chosen, the message stands above the list and is scrolled into view. If the role changes while the form is open, the form says which chosen grants the token will not have. The token is shown once in the existing dialog. It is held in that page's state only: not in the query cache, the address or the browser's storage.
6. **Security** is three cards with their state in words. The password card says when it was last changed. Unlink is off, with the reason above it, when it is known that single sign-on is the only way in: the account has no password, or password sign-in is turned off. When that is not known the button stays on and the server decides. The setup key is shown only once, so closing its Sheet asks first, says that a new key would be needed, and when replacing, that the authenticator in use keeps working.
7. **Sessions** names the browser and system from the user agent (`lib/user-agent.ts`), only as far as the text says it; the text itself is the tooltip. "End all other sessions" asks first, says that this session stays and that API tokens keep working, and then says how many the server ended. A session that had already ended when the person ends it is taken off the list. Every role has the same page, read-only included (decision C-S10-SESS-1).
8. **Reading without the write grant**: Users and All API tokens say so in a band and offer no control that writes. Without the read grant either, also when someone has just given up their own role, the page says that, asks the server for nothing and shows no list.

## Consequences

- New: `features/admin/areas.ts` (the areas in words, shared by the matrix and the token form), `lib/user-agent.ts`, and `Tag` and `Outcome` in `features/settings/shared.tsx`. The forms of these screens use `useSheetForm`, so they ask before unsaved changes are dropped.
- Tests: `users.test.tsx`, `my-tokens.test.tsx`, `security.test.tsx`, `sessions.test.tsx`, `user-agent.test.ts` and `e2e/admin.spec.ts`. `ADMIN_SHOTS_DIR` receives captures.

## Limits

- A user agent is what the browser says about itself. It is shown to help recognise a session and proves nothing. A browser the list does not know is not named, also when its text claims to be Chrome.
- Whether a user is the only administrator is worked out from the loaded list, which can be out of date. The server's check is the one that counts.
