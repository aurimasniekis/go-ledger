<p align="center">
  <img src="site/public/logo.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Ledger</h1>

<p align="center">
  <strong>Your recurring commitments, month by month.</strong><br>
  A self-hosted personal finance app that imports your bank accounts and shows which bills are paid, upcoming or overdue.
</p>

<p align="center">
  <a href="https://aurimasniekis.github.io/go-ledger/">Documentation</a> ·
  <a href="https://aurimasniekis.github.io/go-ledger/guide/install">Install</a> ·
  <a href="https://aurimasniekis.github.io/go-ledger/guide/getting-started">First run</a> ·
  <a href="https://aurimasniekis.github.io/go-ledger/development/limitations">Known limitations</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/screenshots/month-hero-dark.webp">
  <img src="site/public/screenshots/month-hero-light.webp" alt="Ledger's monthly view grouped by salary: a domain renewal paid by hand, upcoming payments and an overdue hosting payment carried in with a planned date, with the estimate after each group">
</picture>

> [!IMPORTANT]
> Ledger shows an **outlook against recorded commitments**: it compares bank balances with the commitments that are
> still due and that Ledger knows about. It is **never** a guarantee of money that is safe to spend. Balances can be
> stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are
> combined only across one currency, or through an explicit conversion policy. Every figure carries its currency and
> the time it was last refreshed.

## Why

Recurring bills (hosting, domains, subscriptions, loan repayments) are spread across banks and months. A bank app shows transactions, but not which bill a payment settled, or what is still due.

You record each commitment once. Ledger imports accounts, balances and transactions through a bank-data provider (Enable Banking first). It confirms a match on its own only when the match is unambiguous, and shows the month as paid, upcoming and overdue. Bank facts and your corrections are kept apart, so nothing the bank sent is overwritten.

## How it works

```mermaid
flowchart LR
    B["Your bank<br/>(via Enable Banking)"] -- "accounts, balances,<br/>transactions (read-only)" --> L["Ledger<br/>bank facts · commitments · matches"]
    Y["You<br/>web UI · CLI · API"] -- "record, correct, undo" --> L
    L --> M["Monthly view<br/>paid · upcoming · overdue"]
    L --> O["Outlook<br/>still due vs balances"]
```

1. **Connect a bank.** You authorise at your bank; Ledger never sees your bank credentials.
2. **Record commitments** with an amount, a currency and a schedule.
3. **Ledger imports and matches.** It confirms only exact, unambiguous matches, and everything else waits for review.
4. **Read the month and the outlook**, and correct anything, reversibly.

### Key features

- **Bank data as received**: provider identifiers, source amounts and the time of each fetch are kept as sent, and importing the same data again changes nothing.
- **Recurring commitments**: services, servers, domains, subscriptions and debt repayments, each with an amount, a currency and a schedule. A late payment can be planned for a later date without losing its original due date.
- **Monthly view and outlook**: every figure carries its currency and the time it was last refreshed, and unpaid items planned for this month are carried in from their own month.
- **Expected income and an estimate**: record the salaries you expect and see how each balance goes on until a chosen day, with the lowest day and what each salary pays. Every total opens to its list. Everyday spending is not in it.
- **Careful matching**: automatic confirmation needs an exact amount (or your tolerance, short only), the same currency, a booked transaction, a date within three days and no competing candidate. Everything else is a suggestion in a review queue, and every decision can be corrected or unconfirmed.
- **Visible freshness**: stale, disconnected and failed states are shown, and Ledger keeps working from its own stored data when a bank or rate service is down.
- **Exact money**: decimal amounts, one currency at a time, and conversions that show their rate and date, from locally cached rates.
- **Optional model assist**: off by default, and it only ever suggests matches; it never confirms one.
- **Sign-in**: password with optional TOTP and recovery codes, and optional OpenID Connect single sign-on.
- **Built for automation**: a Management API with OpenAPI, a CLI client, a Terraform provider, an MCP server and optional Pulse events.
- **One Go binary**: SQLite, the web UI embedded, metrics, health, and backup and restore.

Ledger is **not a spending forecast**: it knows only what you recorded and what the bank last sent. The estimate leaves out food, fuel and other everyday spending, so the real balance will be lower. See the [known limitations](https://aurimasniekis.github.io/go-ledger/development/limitations).

## Screenshots

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="site/public/screenshots/outlook-hero-dark.webp"><img src="site/public/screenshots/outlook-hero-light.webp" alt="The outlook: the balance now, the estimated lowest and last day, and a chart of expected salaries and recorded commitments"></picture><br><strong>Outlook against recorded commitments</strong></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="site/public/screenshots/matches-hero-dark.webp"><img src="site/public/screenshots/matches-hero-light.webp" alt="The payment matches review queue"></picture><br><strong>Payment matches waiting for review</strong></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="site/public/screenshots/month-past-hero-dark.webp"><img src="site/public/screenshots/month-past-hero-light.webp" alt="The previous month: rent paid by a bank match, an overdue hosting payment with a planned later date and an overdue insurance premium"></picture><br><strong>Last month: paid, overdue, deferred</strong></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="site/public/screenshots/transactions-hero-dark.webp"><img src="site/public/screenshots/transactions-hero-light.webp" alt="Imported bank transactions"></picture><br><strong>Bank transactions</strong></td>
  </tr>
</table>

Screenshots are the real UI from the offline test harness, with invented data and a simulated bank.

## Quick start

Full guides: [Install](https://aurimasniekis.github.io/go-ledger/guide/install), [First run](https://aurimasniekis.github.io/go-ledger/guide/getting-started) and [Connect a bank](https://aurimasniekis.github.io/go-ledger/guide/enable-banking).

### Docker

Create the administrator before the first start, with the same image version as the server (no downtime, because the server is not running yet):

```sh
docker volume create ledger-data
printf 'administrator password: ' >&2; stty -echo; read -r PASSWORD; stty echo; echo >&2   # POSIX sh: nothing is echoed
printf '%s\n' "$PASSWORD" | docker run --rm -i \
  -v ledger-data:/data \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  -v "$PWD/ledger.kek:/run/secrets/ledger-kek:ro" \
  docker.io/aurimasniekis/ledger:0.1.10 \
  auth set-password --create administrator alice
unset PASSWORD
```

Then start the server:

```sh
docker run -d --name ledger \
  -p 127.0.0.1:8080:8080 \
  -v ledger-data:/data \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  -v "$PWD/ledger.kek:/run/secrets/ledger-kek:ro" \
  docker.io/aurimasniekis/ledger:0.1.10
```

The image runs as uid 65532, so that user must be able to read the key file; [Install](https://aurimasniekis.github.io/go-ledger/guide/install) shows how. Later host commands (a break-glass fix or a token) stop the server, run once, then start it again: see [host commands](https://aurimasniekis.github.io/go-ledger/operators/operations#host-commands-and-the-instance-lock).

### Binary

```sh
# download ledger_0.1.10_linux_amd64.tar.gz and checksums.txt from the v0.1.10 release
sha256sum --check --ignore-missing checksums.txt
tar -xzf ledger_0.1.10_linux_amd64.tar.gz
(umask 077; openssl rand -base64 32 > ledger.kek)
export LEDGER_KEK_FILE="$PWD/ledger.kek"
export LEDGER_REPORTING_TIMEZONE=Europe/Vilnius
./ledger auth set-password --create administrator alice
./ledger serve
```

To build from source, run `make build-full` (Go from `go.mod`, Node.js and pnpm); see [CONTRIBUTING](CONTRIBUTING.md). The server listens on `127.0.0.1:8080`. Put a TLS reverse proxy in front before exposing it.

## Automation

The `ledger` binary is also a client for a running server, so commitments, bank data and configuration can be listed and changed from a script. It needs a token; the [authentication guide](https://aurimasniekis.github.io/go-ledger/security/auth) shows how to create one with only the permissions the script needs.

```sh
export LEDGER_URL=http://127.0.0.1:8080       # the binary is also an API client
export LEDGER_TOKEN=...                       # or --token-file; see ledger help
ledger commitments list
ledger occurrences list --month 2026-12
ledger bank list
```

- **Management API** under `/api/v1`, with OpenAPI served at `/api/v1/openapi.json`.
- **Terraform provider**: [aurimasniekis/terraform-provider-ledger](https://github.com/aurimasniekis/terraform-provider-ledger).
- **MCP server**: `POST /api/v1/mcp` or `ledger mcp stdio`, with the Management API's permissions and no more.

## Documentation

Everything is on the **[documentation website](https://aurimasniekis.github.io/go-ledger/)**:

- **[Get started](https://aurimasniekis.github.io/go-ledger/guide/what-is-ledger)**: what Ledger is, concepts, install, first run, configuration and connecting a bank.
- **[Using Ledger](https://aurimasniekis.github.io/go-ledger/guide/monthly-view)**: the monthly view, the outlook, commitments, payment matches, accounts, suggestions, rates and settings.
- **[Operators](https://aurimasniekis.github.io/go-ledger/operators/operations)**: metrics, health, freshness, backup and restore.
- **[Reference](https://aurimasniekis.github.io/go-ledger/reference/api)**: the API and OpenAPI, the Terraform provider and the MCP server.
- **[Security](https://aurimasniekis.github.io/go-ledger/security/)**: the security model, authentication, tokens, recovery and single sign-on.

[Architecture decisions](docs/decisions/README.md) · [verification report](docs/verification-report.md) · [changelog](CHANGELOG.md)

## Status and limitations

Ledger 0.1.9 is the current published release, 0.1.10 is being prepared; 0.1.0 to 0.1.8 are earlier releases. The published releases are on GitHub and as Docker Hub images. The Terraform provider has a signed v0.1.4 GitHub release; its Registry listing is not done yet. The highest-impact limitations:

- Matching safeguards aren't proof of payment: rules and models only suggest, duplicate payments aren't detected, and matching is one-to-one only.
- Enable Banking and the model providers have been tested only with fixtures, never against live services.
- OIDC supports one provider and was tested only against a fake one.
- The manual accessibility pass hasn't been done.
- Several limits are proposals, not measured values.
- The presets were available as titles only.

The full list, with what was and was not verified: [known limitations](https://aurimasniekis.github.io/go-ledger/development/limitations) and the [verification report](docs/verification-report.md).

## Security

Read the [security model](https://aurimasniekis.github.io/go-ledger/security/) before exposing Ledger. The management listener is unauthenticated by design and must stay on loopback or a private network. There is no separate security policy yet: don't post exploit details in a public issue; the security model page says how to ask for a private channel.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[Apache License 2.0](LICENSE). See also [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
