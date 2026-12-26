# ADR-0036: Auth and account UI

Status: Accepted (2026-11-21)

## Context

Task A7. The server side of sign-in, sessions, CSRF, re-authentication (ADR-0026), API tokens (ADR-0029),
TOTP, recovery codes and required 2FA (ADR-0030) and users and roles (ADR-0021) exists; this task adds the screens.
Task U1 (the app shell and shared state primitives) is not built yet, so the shell here is deliberately minimal.

## Decision

1. **Where things are.** Feature code lives in `web/src/features/{auth,account,tokens,admin}`. Shared primitives
   are in `web/src/components` (`Field`, `FormError`, `QueryState`, `ConfirmDialog`, `ShowOnceDialog`,
   `ui/dialog`, `ui/input`) and the API client in `web/src/lib/api.ts`.
2. **API client.** `apiFetch` sends `X-CSRF-Token` on every non-GET/HEAD request once a session is known (the token
   comes from sign-in or `GET /auth/session` and is held in memory only), sets the JSON or merge-patch content type, and
   keeps the envelope's `errors[]` and `Retry-After` on `ApiError`. On 403 `reauthentication_required` it asks a
   registered handler (the re-authentication dialog) and, if the password check passes, repeats the request once.
   Declining leaves the action undone and shows the server's message.
3. **Session gate.** `RequireSession` is the layout of every protected page. Signed out goes to `/sign-in` with the
   place the user was going; a session whose `two_factor.enrollment_required` is true is sent to
   `/account/security` and the navigation shows nothing else. Any response with `two_factor_enrollment_required` or
   `unauthenticated` refetches the session, so the gate reacts when the server's view changes. The server remains
   the authority: the gate only avoids screens that would answer 401 or 403.
4. **Field-associated errors.** A `Field` renders a real label and ties its hint and error to the control with
   `aria-describedby` and `aria-invalid`. `splitErrors` maps `errors[]` to request fields (a nested name such as
   `schedule.day` matches its top-level field) and returns whatever matches no field as a form-level message. A
   form-level error is an `role=alert` that takes focus.
5. **Secrets are shown once.** The token and the recovery codes are held in the state of the page that created them
   only while `ShowOnceDialog` is open, and dropped by its Done button. Token creation is a plain call, not a
   mutation, so the response never enters the query cache. The dialog ignores Escape and outside clicks (a stray key
   must not lose something that cannot be shown again), offers Copy and Download, says plainly when copying fails and
   has no way to reopen. TOTP enrolment mutations use `gcTime: 0`.
6. **Pending, failed, stale.** A button shows its pending state and is disabled while a write is in flight; a success
   message appears only after the server answers. `QueryState` shows loading, a failed load with a retry, a failed
   refresh over earlier data (a Stale badge with the time of the last good fetch) and the time of the last update.
7. **Destructive actions.** Disabling or re-enabling a user is reversible, so it needs no confirmation and offers Undo.
   Revoking a token, ending a session, turning 2FA off and replacing recovery codes cannot be undone and go through an
   `AlertDialog` that stays open with the error when the server refuses. Turning 2FA off and replacing recovery codes
   ask in that dialog for a current authenticator code, with a switch to a recovery code, and replacing the
   authenticator asks for it next to the new code (decision D26-1a, ADR-0030 point 13).
8. **QR code.** No QR dependency is added: a QR encoder is not in the dependency list and ADR approval is needed for a
   new library. Enrolment shows the base32 setup key and the `otpauth://` link and says there is nothing to scan.
   Adding a small encoder (with its own ADR note) is the follow-up if a QR code is wanted.
9. **TanStack Form.** Not installed, and not added here. The forms are short (one to four fields); controlled inputs
   plus `Field` and `splitErrors` cover them. Introduce it, with an ADR note, with the first substantial form
   (commitment editing).
10. **Timestamps** are shown in the browser's locale and zone. The reporting timezone (an open decision) applies to
    dates in reports, not to these instants.

## A session that ends under an open page (amendment, decision C-S10-SESS-2)

A session can expire, or be ended from another browser, while a page is open. The session query then keeps the
session it had, with the 401 beside it, so the gate reads the error and not only the absence of data. Any request
answered 401 `unauthenticated` makes the client ask for the session again, so every screen notices on its next request
(an idle page notices when it next asks for something, such as on returning to the window). Only that code ends a
session under an open page: a 401 without it, from a proxy for example, leaves the page as it is.

- **Nothing unsaved:** sign-in opens at once, says that the session ended, and returns to the same place. Everything
  loaded for that session is dropped first (the query cache, pending mutations, toasts, announcements to screen
  readers, the CSRF token). The way back is for the same person only: a tab that held somebody else loads Home ([ADR-0117](0117-another-person-in-another-tab.md), point 7).
- **Something unsaved:** the page is kept with a notice that takes the focus, is announced and cannot be closed, in the
  topmost dialog when one is open. The page sends and loads nothing more. It is read-only (text can be read, selected and
  copied; links work; nothing else does), and an open "Close without saving?" or "Leave without saving?" question is
  closed, as is any open menu, popover or the phone's More sheet, which would otherwise lie over the notice. "Sign in
  again", or following any link, leaves for sign-in. The notice says only what applies: that changes were not saved
  (text only typed, a refused save, a change still waiting for the network), that they are not confirmed as saved (a
  save from this page still out, or ended by no answer or a 5xx) or, with each kind on the page, both. Text or a
  choice changed after a save was sent counts as not saved; a save sent again after a password check, or by a second
  button after a refusal, still belongs to its form; that passwords and codes were cleared, and what was taken off the screen. The server's refusal is not repeated in the
  form or as a stale-data line. Locked fields and selects share one quiet look with their text at full strength. From
  `lg` the notice sticks to the top and the page keeps its place when it appears; below `lg` its top is brought into view.
- **Unsaved** means what a leave or close guard reports (ADR-0108, ADR-0109), a field of a form that was edited, or
  text in a Monthly view plan's fee or undo fields or a choice not yet applied in an Organise picker, which report it
  themselves. Search boxes,
  filters and page controls do not count. A choice made only in a custom control (no native field) on a form without a
  guard does not count either. A form that stays open after a save (a settings group, a rule, a commitment) reports its
  own unsaved state, so what was saved does not count; on a commitment this includes a value of the person's own that is
  still offered beside the form after a change made elsewhere.
- **Secrets:** password, code and key fields are emptied at once and do not count. A new token, recovery codes or a
  setup key on screen are removed, and the notice says what to do, by what the server holds at that moment: a token is
  active (revoke it and create a new one), new recovery codes have replaced the older ones (generate new ones), and an
  unconfirmed setup key has changed nothing (start the setup again).
- Nothing typed is put in storage, the URL or a log.

**Known limit:** what was already on the page stays readable until "Sign in again" is pressed or a link is followed, also
after "End all other sessions" elsewhere. Signing in over the kept page, and storing drafts, were not chosen.

## What U1 should take over

The minimal `Shell` in `router.tsx` (header, skip link, `AccountNav`), the `RequireSession` layout, and
`QueryState` / `FormError` as the shared state primitives. `ReauthProvider` should stay inside the signed-in layout.
The navigation needs a small-screen pattern (it only wraps today).

## Open product questions (not decided here)

- Whether re-authentication should also ask for a second factor (ADR-0030).
- Whether a read-only user should see their own username (the user API is administrator-only; the shell shows no name).
- Administrator reset of another user's 2FA, and password-reset by email, do not exist; the host command covers them.
- OIDC sign-in is A6; this UI has no OIDC button.

## Consequences

- Playwright covers only the signed-out screens: the e2e server starts with an empty database, and creating a user
  needs the host CLI with the server stopped. A sign-in e2e needs a seeded database (follow-up).
- The sign-in page cannot tell the user which attempt count is left; it shows the server's `Retry-After` when limited.
