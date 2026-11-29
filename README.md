# go-ledger

Ledger is a personal finance application for one technically comfortable person running it on their own machine. It is written in Go, with SQLite for storage and a React and TypeScript web UI embedded in the same binary, so one process serves the API and the UI.

Ledger's main view is a monthly picture of recurring commitments (services, servers, domains, subscriptions and debt repayments). For each one it shows what is paid, upcoming and overdue; the outlook compares what is still due with the bank balances. Bank accounts, balances and transactions are imported through a pluggable provider; Enable Banking is the first one.

## What the balance comparison means

Ledger shows an **outlook against recorded commitments**. It compares bank balances with the commitments that are still due and that Ledger knows about.

It is **never** a guarantee of money that is safe to spend. Balances can be stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are combined only across one currency, or through an explicit conversion policy. Every figure carries its currency and the time it was last refreshed.

## Features

| Area | What it does | Details |
|---|---|---|
| Monthly view and outlook | Paid, upcoming and overdue commitments per month; an outlook of balances against what is still due, with currency and freshness on every figure | [docs/operations.md](docs/operations.md) |
| Commitments | Recurring commitments with occurrences, categories, labels, buckets, a leeway for late payment, and deferral plans with adjustments | [ADR index](docs/decisions/README.md) |
| Bank import | Accounts, balances and transactions from Enable Banking in either of its two modes (see [below](#connect-a-bank)); provider identifiers and source amounts are kept as received, imports are idempotent | [docs/enable-banking.md](docs/enable-banking.md) |
| Payment matching | Safeguarded automatic confirmation, suggestions, manual matches and manual payments, corrections, reversal, unconfirm. Bank facts and your corrections are stored separately | [docs/rules.md](docs/rules.md), [ADR-0039](docs/decisions/0039-automatic-payment-matching.md) |
| Merchants and organisation | Merchants and aliases, with optional enrichment | [docs/settings.md](docs/settings.md) |
| Currency rates | Locally cached rates (optional, from Frankfurter); converted figures show the rate, its date and age, and a currency without an acceptable rate is excluded and listed | [docs/operations.md](docs/operations.md) |
| Decision providers (optional) | Optional model assist through four adapters (OpenAI, OpenRouter, Anthropic, TypeSafe); off by default. It only suggests payment matches and never confirms one. Categorisation can auto-apply if you opt in (reversible, with a 0.90 confidence floor) | [ADR-0060](docs/decisions/0060-decision-provider-layer.md), [docs/settings.md](docs/settings.md), [docs/typesafe.md](docs/typesafe.md) |
| Sign-in | Password with optional TOTP and recovery codes, optional single sign-on with one OpenID Connect provider, sessions, break-glass recovery | [docs/auth.md](docs/auth.md), [docs/oidc.md](docs/oidc.md) |
| API tokens | Grant-scoped bearer tokens, shown once and stored hashed | [docs/auth.md](docs/auth.md) |
| Management API | Versioned REST API for every configurable object, structured errors, pagination, filtering, served OpenAPI | [OpenAPI](#management-api-and-openapi) |
| Terraform provider | Manages Ledger configuration as code; separate repository | [terraform-provider-ledger](https://github.com/aurimasniekis/terraform-provider-ledger) |
| MCP server | Model Context Protocol over HTTP and stdio, with the Management API's permissions | [docs/mcp.md](docs/mcp.md) |
| Pulse events (optional) | Events published through a transactional outbox; off by default | [docs/events.md](docs/events.md) |
| Users, roles and audit | Administrator and read-only roles; an audit log of changes | [docs/auth.md](docs/auth.md) |
| Accounts and transactions | Screens for imported accounts, balances and transactions; `ledger purge connection` explicitly removes one connection's bank facts | [docs/backup-restore.md](docs/backup-restore.md) |
| Alerts and settings | In-app alerts (optional Pulse channel); `ledger settings` CLI for runtime settings | [docs/settings.md](docs/settings.md) |
| Operations | Metrics, health and readiness, alerts, backup and restore, structured logs | [docs/operations.md](docs/operations.md), [docs/backup-restore.md](docs/backup-restore.md) |

Optional integrations (rates, decision providers, enrichment, OIDC, Pulse) are all off until you enable them. When a provider is unreachable, Ledger keeps working from what it has stored and shows the data as stale, disconnected or failed.

## Install

Ledger v0.1.0 is the first release and is not published yet. Until it is, **building from source is the only working path**: the archives and the container image below appear only with the published release. They have not been produced end to end (the release snapshot, `make release-dry-run`, was not exercised). Release steps and what a release contains are in [docs/release.md](docs/release.md).

### Release archives

Each published release will provide `.tar.gz` archives for linux amd64, linux arm64 and darwin arm64 (pure Go, web UI embedded), a `checksums.txt` file (SHA-256) and SBOMs. Download the archive and `checksums.txt` from the GitHub release, then:

```sh
sha256sum --check --ignore-missing checksums.txt
tar -xzf <archive>.tar.gz
./ledger version
```

### Container image

```sh
# once the image is published:
docker pull docker.io/aurimasniekis/ledger:<version>
```

The image is multi-arch (linux/amd64, linux/arm64), runs as a non-root user and starts `ledger serve` listening on `:8080` with the database at `/data/ledger.db`. Mount a volume at `/data` to keep the data, and set `LEDGER_KEK_VALUE` (or `LEDGER_KEK_FILE`) and, because the image has no host zone, `LEDGER_REPORTING_TIMEZONE` (an IANA name such as `Europe/Vilnius`) for the first start. `latest` follows stable releases only.

### Build from source

You need Go (the version in `go.mod`), make, Node.js 24 and pnpm (see [CONTRIBUTING.md](CONTRIBUTING.md)).

```sh
make web-install   # once: frozen-lockfile pnpm install
make build-full    # build the web UI into internal/web/dist, then bin/ledger with it embedded
bin/ledger version
```

`make build` builds `bin/ledger` without rebuilding the UI; use `build-full` for a binary that serves the web UI.

## Quick start

The commands below use `ledger` for the binary you installed (`bin/ledger` when built from source). `ledger help` lists the commands (it omits `config schema`, which is documented below), and `ledger serve --help` every setting.

**1. Configuration.** Precedence, highest first: flags, environment variables (the real environment, then `.env`), the YAML file, values stored through the Management API (runtime settings only), then defaults. Secrets are only accepted from the environment or from files. A key-encryption key is required; set the reporting time zone explicitly too (otherwise the host's IANA zone is captured on first start, and startup is refused if the host has none).

```sh
export LEDGER_KEK_FILE=/etc/ledger/kek            # or LEDGER_KEK_VALUE; see step 2
export LEDGER_DATABASE_PATH=/var/lib/ledger/ledger.db
export LEDGER_REPORTING_TIMEZONE=Europe/Vilnius   # captured once into the database on first start
```

Check the configuration without starting the server (no network calls): `ledger config check`. A YAML file is passed with `--config <file>` or `LEDGER_CONFIG`; start from [config.example.yaml](config.example.yaml).

**2. Key-encryption key.** The key encrypts stored TOTP secrets and integration secrets written through the settings API. Use a long random value, for example 32 random bytes in base64, and keep it apart from your backups:

```sh
(umask 077; head -c 32 /dev/urandom | base64 > /etc/ledger/kek)
```

Changing the key later makes enrolled authenticators and stored integration secrets unreadable until you recover them ([docs/backup-restore.md](docs/backup-restore.md), [docs/auth.md](docs/auth.md)).

**3. Bootstrap the first user and token.** With `ledger serve` stopped, create the administrator and a root API token in one step, then give the account a password. The token is printed alone on standard output (the summary goes to standard error), so send it straight to your secret store:

```sh
ledger token create --create administrator --root --name bootstrap --expires 2160h admin \
  | your-secret-store put ledger-root-token
printf '%s\n' "$PASSWORD" | ledger auth set-password admin   # reads the first line of standard input
```

The minimum password length is 12 by default. Details and narrower tokens (`--grant resource:action`): [docs/auth.md](docs/auth.md).

**4. Start the server and sign in.**

```sh
ledger serve
```

Open http://127.0.0.1:8080 and sign in as `admin`. You can enrol an authenticator (TOTP) under your account, and require it for everyone with `auth.require_2fa`. The default listener accepts local connections only; put a TLS-terminating reverse proxy in front before exposing it.

### Connect a bank

Ledger reads bank data through [Enable Banking](https://enablebanking.com/). It has two access modes, `app` (unrestricted production) and `developer` (production restricted to accounts you link in the Enable Banking Control Panel). They are Ledger's names, not Enable Banking's, and neither is the sandbox. Each has its own configuration slot and you can enable either or both:

```yaml
banking:
  redirect_url: "https://ledger.example.com/connections/callback"   # also registered at Enable Banking
  enable_banking:
    developer:
      enabled: true
      app_id: "<application id>"
      private_key_file: "/run/secrets/enablebanking-developer.pem"
    # app: the same keys, for an unrestricted production application
```

The private key goes in a file (or the environment), never in the YAML file or a flag. Registering the application, what each mode can see and its limits are in [docs/enable-banking.md](docs/enable-banking.md). Then start a connection from the Connections screen of the web UI, or with `ledger bank connect --application <name> --institution-id <id> --country <CC>` (token needed; `ledger bank help` lists the rest).

Live Enable Banking behaviour has been verified only with fixtures and test doubles, never against a real bank account.

## Configuration

[`config.example.yaml`](config.example.yaml) and [`.env.example`](.env.example) list every key with its default; [`config.schema.json`](config.schema.json) is a JSON Schema (draft 2020-12) of the YAML file for editor validation (`ledger config schema` prints it; secrets are marked and never allowed in the file, each key names its `LEDGER_` variable). All three are generated from the typed configuration by `make config-examples`, and tests fail when they drift. See [ADR-0084](docs/decisions/0084-configuration-json-schema.md).

`ledger config env` prints every key with its variable, default and secrecy. Many product settings are also runtime settings, stored in the database and changed through the Management API without a restart ([docs/settings.md](docs/settings.md)).

## Security notes

- **The management listener is unauthenticated by design.** It serves `/metrics`, `/healthz` and `/readyz` on `http.management_listen` (default `127.0.0.1:9090`). Keep it on loopback or a private network, never on a public interface.
- **Secrets only through the environment or files**: the key-encryption key, the Enable Banking private key, the OIDC client secret, Pulse credentials and provider API keys are never accepted in the YAML file or as a flag, and are not logged.
- API tokens are shown once and stored as a hash. A root token can do everything its owner's role allows: store it in a secret manager and give automation narrower `--grant` tokens ([docs/auth.md](docs/auth.md)).
- Backups hold the same financial data as the database and Ledger does not encrypt them. Encrypt them before they leave the machine.
- Break-glass recovery (`ledger auth recovery-sign-in`, `reset-2fa`) runs on the host with the server stopped and is audited ([docs/auth.md](docs/auth.md), [docs/oidc.md](docs/oidc.md)).

## Operations

`ledger serve` exposes `/metrics` (Prometheus text), `/healthz` (the process is up) and `/readyz` on the management listener. Setting `http.management_listen` to an empty string (in the YAML file or with `--http.management_listen=`) serves them on the main listener instead. `/readyz` gates on the database only: it pings the SQLite store and names the check (`database`: `ok` or `failed`), and optional integrations never affect it. See [ADR-0009](docs/decisions/0009-metrics-and-health.md).

Freshness and degraded states, readiness, the management listener, timeouts and shutdown: [docs/operations.md](docs/operations.md).

Backup, restore and upgrade recovery: [docs/backup-restore.md](docs/backup-restore.md). In short:

```sh
ledger backup --output /safe/place/ledger.db   # verified snapshot; safe while serve is running
ledger restore --force /safe/place/ledger.db   # with serve stopped; flags before the file
```

Run one Ledger process per database. A migration to a newer schema first writes a `.pre-vNNNN-…bak` copy of the database.

## Management API and OpenAPI

The Management API lives under `/api/v1` and covers every configurable object. The OpenAPI description is served by the running server at `/api/v1/openapi.json` and `/api/v1/openapi.yaml`; the source is [internal/httpapi/openapi.yaml](internal/httpapi/openapi.yaml). Authenticate with `Authorization: Bearer <token>`. The `ledger` binary is also a client: `ledger commitments list`, `ledger bank list` and the other commands in `ledger help` call a running server with `--url` and `--token-file` (or `LEDGER_URL` and `LEDGER_TOKEN`). A Go client is in [pkg/ledgerclient](pkg/ledgerclient).

## Terraform provider and MCP

- **Terraform provider**: [aurimasniekis/terraform-provider-ledger](https://github.com/aurimasniekis/terraform-provider-ledger) manages Ledger objects through the Management API. It is released from its own repository. The first provider release and its Registry listing are operator steps that are not done yet.
- **MCP server**: `POST /api/v1/mcp` with a bearer token, or `ledger mcp stdio` for local agents. It has the Management API's permissions and no more. See [docs/mcp.md](docs/mcp.md).

## Development

```sh
make help         # list the targets
make web-install  # once: install frontend dependencies from the lockfile
make check        # fmt-check, vet, lint, test (race), test-nocgo, licences-test, frontend checks, build, workflow-policy
make build-full   # build the web UI into internal/web/dist, then bin/ledger with it embedded
make build        # build bin/ledger
make e2e          # Playwright against the built binary (needs: pnpm exec playwright install chromium)
```

For UI work, `cd web && pnpm dev` runs Vite and proxies `/api` to a Ledger on `127.0.0.1:8080`. Tests are offline: none needs a live bank or model API. [CONTRIBUTING.md](CONTRIBUTING.md) has the workflow and Conventional Commits; significant tradeoffs are recorded as ADRs in [docs/decisions/](docs/decisions/README.md).

## Documentation

| Page | Contents |
|---|---|
| [docs/verification-report.md](docs/verification-report.md) | What is implemented, what was run and what was not, limitations, decision log |
| [docs/decisions/](docs/decisions/README.md) | Architecture decision records |
| [docs/auth.md](docs/auth.md) | Sign-in, TOTP, API tokens, grants, root tokens, break-glass recovery |
| [docs/oidc.md](docs/oidc.md) | Optional single sign-on |
| [docs/enable-banking.md](docs/enable-banking.md) | Enable Banking setup for both modes |
| [docs/rules.md](docs/rules.md) | Matching rules |
| [docs/typesafe.md](docs/typesafe.md) | Optional TypeSafe System One matcher assist |
| [docs/settings.md](docs/settings.md) | Runtime settings |
| [docs/operations.md](docs/operations.md) | Freshness, degraded states, readiness, timeouts, shutdown |
| [docs/backup-restore.md](docs/backup-restore.md) | Backup, restore, upgrade recovery |
| [docs/events.md](docs/events.md) | Pulse event catalog |
| [docs/mcp.md](docs/mcp.md) | MCP server and its tools |
| [docs/release.md](docs/release.md) | Release checklist |
| [docs/design-system.md](docs/design-system.md) | UI design tokens and direction |
| [docs/accessibility.md](docs/accessibility.md), [docs/accessibility-verification.md](docs/accessibility-verification.md) | Accessibility target and verification results |
| [docs/licences.md](docs/licences.md) | Third-party licence inventory |
| [docs/research/](docs/research) | Notes on external provider documentation |
| [docs/plan.md](docs/plan.md) | Early delivery plan, superseded by the verification report |

## Status and known limitations

Version 0.1.0 is the first release; the specified capabilities are implemented as specified, with the open items below. [docs/verification-report.md](docs/verification-report.md) lists what was verified and what was not. Notably:

- The presets named in the original brief were available as titles only. Whether the build meets their original texts is unknown.
- Enable Banking's Terms of Service "Restriction of Use" section was not read, so the limits on developer-mode use are unconfirmed.
- Enable Banking and the optional decision providers have been exercised only with fixtures and test doubles, never against live services.
- The manual keyboard and screen-reader accessibility pass has not been done; only automated checks (axe-core, responsive runs) have run.
- Matching safeguards are safeguards, not proof of payment. Rules and model output only suggest. Duplicate payments are not detected beyond the ambiguity and overpayment checks, and reversal and split transactions have no model beyond one-to-one automatic matching.
- OIDC supports one provider, has no provider logout or claim-to-role mapping, and was tested only against a fake provider.
- Anyone who knows a username can trigger that account's sign-in lockout. The Terraform provider keeps a generated API token in state. Anyone who can push a `v*` tag starts the release workflow; there is no approval gate.
- Token rotation is manual, and the host command cannot list or revoke tokens.
- The management listener is unauthenticated by design (see [Security notes](#security-notes)).
- Several limits and defaults (refresh cooldown, staleness thresholds, caps) are proposals, not measured values.
- Publishing the container image, signed releases and the Terraform Registry listing are operator steps. They were not done, and the release snapshot was not exercised.

## Licence

Apache License 2.0. See [LICENSE](LICENSE). Third-party notices: [NOTICE](NOTICE), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
