# ADR-0114: Sign-in and "Page not found" on the Bento shell

Status: accepted. The last slice of the UI redesign, after [ADR-0113](0113-bank-connections-bento.md). It changes the layout and the words of the pages somebody without a session sees, and where an unknown address leads. How passwords, codes, sessions, rate limits and CSRF are checked does not change: that stays as [ADR-0026](0026-passwords-sign-in-and-sessions.md), [ADR-0030](0030-totp-recovery-codes-and-required-2fa.md), [ADR-0033](0033-oidc-single-sign-on.md) and [ADR-0036](0036-auth-and-account-ui.md) decided it. Decision C-UI-SIGNIN-1.

## Decision

1. **An unknown address is behind the session gate like every other.** Signed out, it leads to sign-in and back; the "Page not found" page is only for somebody signed in. Before, an unknown address said so to anybody while a known one asked for a sign-in, which told the two apart. Until there is a session the tab title is "Ledger" for both. A session confined to two-factor enrolment is led to enrolment from an unknown address too.
2. **One frame** (`SignedOutPage`) for the first step, the second step and a session check that failed: brand, then one card with a heading, at most one message about the attempt, and the form. It says nothing about the version, the host, the banks or the accounts, and does not hint whether an account exists.
3. **The way back is judged in one place** (`safeRedirect` in `lib/way-back.ts`): the path as a browser resolves it, with every encoding undone, must stay inside Ledger, else it is Home. The server judges `return_to` as before. With passwords off it now also reads `redirect`, which the UI writes, through the same check, so a reload keeps the way back.
4. **Requests go out even when the browser reports no network**, for the session check, the ways to sign in and the sign-in itself: Ledger often runs on the same machine. The card says that the device is offline.
5. **A refused password has one text**, written in the UI: whatever the server's words, it does not say which part was wrong. The focus returns to the refused field with its text selected. A rate limit or a connection problem has the focus on its message.
6. **A recovery code field is not `one-time-code`**: a password manager would put the six digits there. Six digits do not send themselves, because five wrong tries use up the sign-in.
7. **The recovery-link page** has the same look and still no script. The server renders it without the UI, so its colours are copies of those in `index.css`, and a test compares them. It follows the system's theme, not the one chosen in Ledger.

## Limits

- Point 1 hides nothing from somebody who reads the public script files, which contain every route.
- The server's answer to an address with a file extension (a JSON 404, the same for everybody) does not change.
- A failure at the provider returns to sign-in without the way back, as before.
- Tried with Chromium only. No real password manager, phone autofill, screen reader or identity provider was used.
