# Sign in and two-factor

Ledger has its own accounts. The first one is created on the host with `ledger auth set-password --create administrator <username>` (see [getting started](/guide/getting-started)).

<Shot name="sign-in" alt="The Ledger sign-in screen with username and password fields" />

On a narrow screen the same page reflows to one column:

<Shot name="sign-in-mobile" alt="The sign-in screen on a 390 pixel wide phone" :width="390" :height="844" />

## Methods

| Method | Notes |
| --- | --- |
| Password | Hashed with Argon2id; 12 bytes minimum by default and no composition rules. |
| Password plus TOTP or a recovery code | Optional per account, required for everyone with `auth.require_2fa`. |
| OpenID Connect | Optional, one provider, off by default. See [authentication and OIDC](/security/auth). |
| Recovery sign-in link | One use and short-lived, issued on the host when every other method fails. |
| API token | For automation only. It is a bearer token, never a session. |

Sessions end after 30 minutes idle or 12 hours in total by default. Sensitive actions (credential changes, token creation) ask for a fresh password check. Failed sign-ins are limited per username and per client address.

## Two-factor authentication

Under **Account → Security** you can enrol an authenticator app (TOTP) and receive recovery codes. Keep the codes somewhere safe: they are shown once. Lost both? The host can run `ledger auth reset-2fa` for a user, with `ledger serve` stopped.

<Shot name="security" alt="The account security screen with two-factor enrolment" />

See [authentication and OIDC](/security/auth) for API tokens, grants and break-glass recovery.
