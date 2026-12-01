# Security model

## Read this first

Ledger holds your bank balances and transactions, so treat it like any service that stores financial data. It is built for one person on their own machine: the web UI and API listen on `127.0.0.1:8080` by default, and the management listener (`/metrics`, `/healthz`, `/readyz`) on `127.0.0.1:9090`. Put a TLS-terminating reverse proxy in front before exposing the main listener, and read the limits below before you do.

## What Ledger protects

- **Secrets only through the environment or files.** The key-encryption key, the Enable Banking private key, the OIDC client secret, Pulse credentials and provider API keys are never accepted in the YAML file or as a flag, and are not logged.
- **API tokens are shown once and stored as a hash.** A root token can do everything its owner's role allows: store it in a secret manager and give automation narrower `--grant` tokens ([authentication and tokens](/security/auth)).
- **Passwords use Argon2id; TOTP is optional** and can be required for everyone with `auth.require_2fa`, with recovery codes.
- **The key-encryption key (KEK)** encrypts stored TOTP secrets and integration secrets written through the settings API. Keep it apart from your backups.
- **An audit log** records changes. Break-glass recovery (`ledger auth recovery-sign-in`, `reset-2fa`) runs on the host with the server stopped and is audited ([authentication and recovery](/security/auth), [single sign-on](/security/oidc)).
- **Ledger never asks for your bank credentials.** You authorise at your bank.

## What it does not

- **Backups are not encrypted.** They hold the same financial data as the database. Encrypt them before they leave the machine.
- **The management listener is unauthenticated by design.** Keep `http.management_listen` on loopback or a private network, never on a public interface.
- **Anyone who knows a username can trigger that account's sign-in lockout.**
- **Anyone who can push a `v*` tag starts the release workflow.** There is no approval gate.
- **The Terraform provider keeps a generated API token in its state.** Protect the state like a secret.
- **Token rotation is manual,** and the host command cannot list or revoke tokens.

The full list is on the [known limitations](/development/limitations) page.

## Reporting vulnerabilities

Ledger has no separate security policy yet, and [CONTRIBUTING](https://github.com/aurimasniekis/go-ledger/blob/main/CONTRIBUTING.md) does not describe a private channel. Please don't post exploit details in a public issue: open an issue that only asks the maintainer for a private way to report, and share details there.

See also: [Authentication, tokens and recovery](/security/auth) · [Single sign-on (OIDC)](/security/oidc).
