# Runtime settings

Ledger's settings come in two kinds (ADR-0066).

- **Runtime settings** are stored in the database, managed through the Management API and applied without a restart. Every
  user-configurable product setting is one. They are grouped by the component that uses them: `reporting`, `banking`,
  `rates`, `merchant_enrichment`, `auth`, `oidc`, `pulse`, `mcp`, `logging` and `alerts`.
- **Deployment settings** stay in the configuration files and the environment: the database path, the listeners and their
  timeouts, the trusted proxies, the log format, the key-encryption key and every key that names a secret file. The API shows
  them read-only (`GET /api/v1/settings/deployment`); secrets, file paths and application identifiers appear as set or unset
  only. The matching windows, outbox limits and refresh budget are fixed policy in code, not settings.

Each key's description in `config.example.yaml` and `.env.example` says which kind it is.

## Precedence

The effective value of a runtime setting is, highest first:

1. a command-line flag
2. an environment variable (the real environment, then the `.env` file)
3. the YAML file
4. the value stored through the API
5. the built-in default

A key that any of the first three sets is **pinned**. The API shows it with its source (`flag`, `environment`, `dotenv`,
`yaml` or `file`) and `pinned`, and refuses a write that names it with 409 `setting_pinned`, naming the key and the layer,
never the value. The stored value of a pinned key is kept and applies again when the pin goes away. The environment is always
a way back that needs no working sign-in: set the variable and restart.

## The API

| Request | Needs | Does |
| --- | --- | --- |
| `GET /api/v1/settings` | `settings:read` | Lists the groups with version, last write, whether anything is pinned and the apply state. |
| `GET /api/v1/settings/{group}` | `settings:read` | The effective values with `sources`, `pinned`, `version` (also the ETag) and `apply_state`. |
| `PATCH /api/v1/settings/{group}` | `settings:write` | A JSON Merge Patch (`application/merge-patch+json`) with `If-Match`. `null` removes a stored value. |
| `DELETE /api/v1/settings/{group}` | `settings:write` | Resets every unpinned member to its default, with `If-Match`. |
| `GET /api/v1/settings/deployment` | `settings:read` | The read-only deployment settings. |

- Members are named as in the group's schema; dotted names such as `refresh.interval` are flat members.
- A group always exists. Until it is first written it is synthesised with version 1; the first write names version 1.
- The whole would-be configuration is validated with the rules startup uses before anything is stored; a problem is 400
  `validation_failed` with one error per configuration key.
- Groups of the `integrations` grant (`merchant_enrichment`, `pulse`) also need `integrations:read` or `integrations:write`.
- `PATCH` and `DELETE` on `/settings/deployment` answer 405 with `Allow: GET`: the deployment view is read-only.
- Every write is audited in the same transaction as `settings.updated` or `settings.reset` with the group and the names of the
  changed members, never a value.
- `apply_state` is `applied`, `failed` (a component could not rebuild after the write; the setting stays stored) or
  `restart_required` (stored and valid, but the group has no live consumer yet, so it takes effect at the next start). Today
  `logging`, `mcp` and `reporting` are applied live.
- Secrets are never returned. A secret member has read-only companions (`client_secret_set`, `client_secret_set_at`,
  `client_secret_source`).

Until the sign-in gate and sealed secrets (task S2) land, every sensitive member and every secret are refused as "not writable
through the API yet" (400). The error code `secret_unreadable` is reserved for that task.

## The reporting zone and currency

The reporting time zone decides which date an instant belongs to, so changing it **reclassifies** due dates and monthly
views. Its effective value is, highest first: a configuration layer (pinned), the value set through the API (source `api`),
the zone **captured** at the first start (source `captured`; kept in the database, never an API value).

- A write that changes the effective zone (`timezone` set, `timezone` set to `null`, or `DELETE /settings/reporting` while
  an API zone differs from the captured one) is refused with 409 `reclassification_required` unless it carries
  `"reclassify": true`. The answer names the current and the resulting zone (`reclassification`). For `DELETE` the member
  goes in an optional JSON body: `{"reclassify": true}`. It is never stored or returned.
- An accepted change is audited `settings.reporting_timezone_changed` (from, to) with the person's or token's identity, in
  the same transaction, and applies from the next request without a restart. Work already running finishes in the zone it
  started with.
- A zone set in the configuration is pinned. At startup, a configured zone that differs from the zone in force is applied with
  a warning and audited (actor `system`), as before; it also replaces the captured zone and removes a zone set through the API
  (audited `settings.reset`), so removing the configuration later keeps the configured zone and an old API zone never comes
  back unseen.
- `reporting.currency` follows the general rules (no `reclassify`). It applies from the next request (the outlook's default
  converted currency, `GET /rates/status`) and the next background rate refresh cycle; while it is empty the refresh is idle.

## The command line

Through a running server's API, with a token (the common flags of the other management commands apply):

```
ledger settings list
ledger settings get <group>                       # values, source of each, pins, apply state
ledger settings set <group> member=value ...      # [--unset member]... [--version N] [--reclassify]
ledger settings reset <group>                     # [--version N] [--reclassify]; remove the stored values no configuration layer pins
ledger settings deployment                        # the read-only deployment settings
```

`set` reads the group first and sends each value as the type the member has (`true`/`false`, a whole number, text such as
`30s`, or a comma-separated list); the version is the one just read unless `--version` is given, so a concurrent change is a
409. The server's validation is the only one: a refusal names the configuration key. Secrets never go through a flag; no
secret member is writable yet (task S2).

## Host commands and recovery

These open the database directly, with the same configuration as `ledger serve`, and take the instance lock, so **stop the
server first**. They work on the stored layer even when it is invalid.

```
ledger settings show [group]                      # the stored layer, pins and invalid values marked; exit 1 if invalid
ledger settings reset --host [--key member]... [--reclassify] <group>
```

`reset --host` removes the stored values of a group (or of the `--key` members, named as in `show` or by configuration key),
pinned members included, and says whether the stored layer is valid afterwards. Removing a reporting zone set through the API
that differs from the captured zone needs `--reclassify` (and is then audited), unless the configuration sets the zone. `show` and `reset --host` are audited with
actor `system` (`settings.shown`, `settings.reset`: group and member names, never a value).
Without `--host`, `ledger settings reset <group>` is the API command above.

If an upgrade tightens a rule and a stored value becomes invalid, `ledger serve` refuses to start and its log names the group and
the command, for example `ledger settings reset mcp --host`. `ledger config check` reads the stored layer through a read-only
connection (also while the server runs), shows it under the effective values with the source of every key, and fails the same way.
The environment is still the break-glass path for any single setting: a key set there is pinned and wins over the stored value.
