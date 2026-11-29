# Configuration

Ledger reads its configuration from flags, environment variables, a `.env` file and a YAML file. Every key has all of these forms except secrets, which never go in the YAML file or a flag.

## Precedence

Highest first: a command-line flag, an environment variable (the real environment, then the `.env` file), the YAML file, the value stored through the API (runtime settings only), the built-in default.

A key that any of the first three sets is **pinned**: the API and the Settings screen show it with its source and refuse to change it. The environment is always a way back that needs no working sign-in: set the variable and restart.

## The reference files

These are generated from the typed configuration definition, and tests fail when they drift:

- [`config.example.yaml`](https://github.com/aurimasniekis/go-ledger/blob/main/config.example.yaml): every key with its default, description, environment variable and flag.
- [`.env.example`](https://github.com/aurimasniekis/go-ledger/blob/main/.env.example): the same as environment variables.
- [`config.schema.json`](https://github.com/aurimasniekis/go-ledger/blob/main/config.schema.json): a JSON Schema (draft 2020-12) of the YAML file, for editor validation. Secrets are marked and never allowed in the file. `ledger config schema` prints it.

## Commands

```sh
ledger config check --config /etc/ledger/config.yaml   # validate without starting; makes no network call
ledger config env                                      # every key with its variable, default and secrecy
ledger config schema                                   # the JSON Schema of the YAML file
```

## The settings you need first

| Setting | Variable | Notes |
| --- | --- | --- |
| Listen address | `LEDGER_HTTP_LISTEN` | Default `127.0.0.1:8080`. Use `:8080` to listen on every interface, for example in a container. |
| Database | `LEDGER_DATABASE_PATH` | SQLite file. Default `data/ledger.db`. One Ledger process per database. |
| Key-encryption key | `LEDGER_KEK_FILE` or `LEDGER_KEK_VALUE` | Seals stored secrets. Prefer the file. Back it up apart from the database. |
| Reporting timezone | `LEDGER_REPORTING_TIMEZONE` | An IANA name. Required on first start; it decides which month a date belongs to. |
| Management listener | `LEDGER_HTTP_MANAGEMENT_LISTEN` | `/metrics`, `/healthz`, `/readyz`. Default `127.0.0.1:9090`, unauthenticated by design. |

Bank, rates, authentication, decision and event settings are described in [Enable Banking](/guide/enable-banking), [operations](/operators/operations), [authentication](/security/auth) and the [settings reference](https://github.com/aurimasniekis/go-ledger/blob/main/docs/settings.md). Several can also be changed at runtime from the Settings screen ([settings and rules](/guide/settings)).
