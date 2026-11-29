# go-ledger

Ledger is a personal finance application for one technically comfortable person running it on their own machine. It is written in Go, with SQLite for storage and a React and TypeScript web UI embedded in the same binary.

Ledger's main view is a monthly picture of recurring commitments (services, servers, domains, subscriptions and debt repayments). For each one it shows what is paid, upcoming, overdue and still outstanding, next to the bank balances.

## What the balance comparison means

Ledger shows an **outlook against recorded commitments**. It compares bank balances with the commitments that are still due and that Ledger knows about.

It is **never** a guarantee of money that is safe to spend. Balances can be stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are combined only across one currency, or through an explicit conversion policy. Every figure carries its currency and the time it was last refreshed.

## Status

The repository is at the skeleton stage. It has the module, the package layout, the licence and the developer conventions. Features are being built in vertical slices; see [docs/plan.md](docs/plan.md).

## Development

```
make help     # list the targets
make check    # fmt-check, vet, lint, test (race), frontend checks, build
make build-full   # build the web UI into internal/web/dist, then bin/ledger with it embedded
make build    # build bin/ledger
```

- [CONTRIBUTING.md](CONTRIBUTING.md): workflow and Conventional Commits.
- [docs/decisions/](docs/decisions/README.md): architecture decision records.
- [docs/auth.md](docs/auth.md): sign-in, OIDC linking, break-glass recovery, API tokens, grants and root tokens.
- [docs/verification-report.md](docs/verification-report.md): the final verification report and decision log (what is implemented, what was run and with what result, what was not run, limitations, decisions).

## Configuration

[`config.example.yaml`](config.example.yaml) and [`.env.example`](.env.example) list every key with its default; [`config.schema.json`](config.schema.json) is a JSON Schema (draft 2020-12) of the YAML file for editor validation (`ledger config schema` prints it; secrets are marked and never allowed in the file, each key names its `LEDGER_` variable). All three are generated from the typed configuration by `make config-examples`, and tests fail when they drift. See [ADR-0084](docs/decisions/0084-configuration-json-schema.md).

## Metrics and health

Freshness and degraded states, readiness, the management listener, timeouts and shutdown: [docs/operations.md](docs/operations.md).

Back up, restore and upgrade recovery (`ledger backup`, `ledger restore`, one process per database): [docs/backup-restore.md](docs/backup-restore.md).

`ledger serve` exposes `/metrics` (Prometheus text), `/healthz` (process is up) and `/readyz` on a management listener, `http.management_listen`, which defaults to `127.0.0.1:9090`. **This listener is unauthenticated by design: keep it on loopback or a private network and never on a public interface.** Setting it to an empty string (in the YAML file or with `--http.management_listen=`) serves the endpoints on the main listener instead. `/readyz` gates on the database only (D17): it pings the SQLite store and names the check (`database`: `ok` or `failed`), and optional integrations never affect it. See [ADR-0009](docs/decisions/0009-metrics-and-health.md).

## Licence

Apache License 2.0. See [LICENSE](LICENSE).
