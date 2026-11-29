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
| `GET /api/v1/settings` | `settings:read` or `integrations:read` | Lists the groups the caller can read with version, last write, whether anything is pinned and the apply state. |
| `GET /api/v1/settings/{group}` | the group's grant, read | The effective values with `sources`, `pinned`, `version` (also the ETag) and `apply_state`. |
| `PATCH /api/v1/settings/{group}` | the group's grant, write | A JSON Merge Patch (`application/merge-patch+json`) with `If-Match`. `null` removes a stored value. |
| `DELETE /api/v1/settings/{group}` | the group's grant, write | Resets every unpinned member (and stored secret) to its default, with `If-Match`. |
| `GET /api/v1/settings/deployment` | `settings:read` | The read-only deployment settings. |

- Members are named as in the group's schema; dotted names such as `refresh.interval` are flat members.
- A group always exists. Until it is first written it is synthesised with version 1; the first write names version 1.
- The whole would-be configuration is validated with the rules startup uses before anything is stored; a problem is 400
  `validation_failed` with one error per configuration key.
- Each group needs its own grant: `integrations` for `merchant_enrichment` and `pulse`, `settings` for every other group.
  The other grant does not stand in for it, and the list shows each caller only the groups it can read.
- `PATCH` and `DELETE` on `/settings/deployment` answer 405 with `Allow: GET`: the deployment view is read-only.
- Every write is audited in the same transaction as `settings.updated` or `settings.reset` with the group and the names of the
  changed members, never a value.
- `apply_state` is `applied`, `failed` (a component could not rebuild after the write; the setting stays stored) or
  `restart_required` (stored and valid, but the group has no live consumer yet, so it takes effect at the next start). Today
  `logging`, `mcp`, `reporting`, `rates`, `merchant_enrichment` and `banking` are applied live.

## The banking group

Everything in `banking` applies without a restart; work in flight finishes with the values it started with.

- `refresh.interval`, `refresh.max_backoff` and `stale_after` reach the background scheduler's next pass. `refresh.enabled`
  starts or stops the passes at the next poll (within a minute); while it is off, connections show no schedule (a pass that was running when it was switched off does not store one). The
  freshness gauges are only written by a pass, so while it is off they keep the values of the last pass; read the connection
  list for current freshness.
- `consent_ttl`, `refresh.request_cooldown`, `stale_after` and `redirect_url` apply to the next consent, refresh request or
  view (the connection list, the month summary and the outlook all read the current staleness threshold).
- `enable_banking.base_url` must be https (http only on loopback) without credentials, query or fragment; it is checked on every
  write and at load, whether or not an application is enabled. It rebuilds the Enable Banking adapters for the configured applications. If that fails the previous
  adapters are not kept: `apply_state` is `failed` with code `adapter_rebuild_failed`, and connections show no provider. The failure is sticky: any
  later write to the banking group retries the rebuild, and the next one that succeeds reports `applied` (ADR-0066 point 17). Nothing logs or audits the address: both audit and log name the field only.
- `redirect_url` and `enable_banking.base_url` are sensitive writes (root token, or a recent sign-in from a session); the other
  members need only `settings:write`. The Enable Banking applications themselves are in the next section.

## Bank applications

The Enable Banking applications can be managed through the API (ADR-0066 point 8), beside the two the configuration can still
define (`banking.enable_banking.app` and `.developer`). Routes: `GET` and `POST /api/v1/bank-applications`, and `GET`, `PATCH`
and `DELETE /api/v1/bank-applications/{application}`, where `{application}` is the application's **name**, the one every connection
records. The ULID `id` is a read-only member. CLI: `ledger bank applications`, `application`, `application-add`, `application-set`,
`application-delete`.

- **Members.** `name` (1 to 64 of `a-z0-9_-`), `mode` (`app` or `developer`), `environment` (`production` default, or `sandbox`),
  `app_id` (the Control Panel's UUID), `base_url` (optional; without it the application uses the shared
  `banking.enable_banking.base_url`, and it follows the same rule: https, no credentials, query or fragment, http only on
  loopback), `enabled` (true by default), and the write-only `private_key`. Mode and environment are Ledger's terms, as in
  [Enable Banking setup](enable-banking.md): `app` is an unrestricted production application, `developer` a restricted one, and neither
  is the sandbox.
- **The key.** `private_key` is a PEM-encoded RSA key of at least 2048 bits. It is sealed with the key-encryption key
  (owner type `bank_application`, bound to the application's ULID, so a sealed value copied to another application does not open and
  a rename cannot detach it) and never returned, logged or audited. The answer carries `private_key_set`, `private_key_set_at`,
  `private_key_state` (`unreadable` when the stored key does not open, for example after a key-encryption key change; run
  `ledger settings reseal` or write the key again) and `public_key_sha256`: the SHA-256, as lower-case hex, of the DER-encoded
  public key (`openssl pkey -in key.pem -pubout -outform DER | sha256sum` gives the same value). It lets you tell which key an application
  holds. It is not known what, if anything, the Enable Banking Control Panel displays to compare it with.
- **Listing.** `source` is `config` or `api`. The configured applications are read-only (a write is 409 `setting_pinned`, naming the
  key and the layer; they show no id, version or application id), and an API application may not take their names (409 `conflict`).
  **Disabled applications are listed** with `enabled: false`; starting a connection, reconnecting and listing institutions with
  one are refused as for an unknown application. Existing connections keep their data and show as disconnected until it is enabled again.
- **Connections.** Renaming an application, or changing its mode, environment or application id, and deleting it, are 409 `conflict`
  while any bank connection records its name; disable it instead. Replacing the key, changing the address and enabling or
  disabling are always allowed.
- **Grants.** Reads need `connections:read`, as the connect flow does. Writes need `integrations:write` and are sensitive writes
  (a session needs a recent sign-in, a token must be the root token of the root account, and MCP cannot make them); both grants are
  administrator-only.
- **Live.** After a write commits the adapter registry is rebuilt without a restart, and the scheduler and the connection service
  use the new adapters. A failure does not roll the write back: the application's `apply_state` is `failed` with a code
  (`secret_unreadable`, `adapter_rebuild_failed`, `name_conflict`), the application is left out of the registry and the others keep
  working. If the whole rebuild fails (the configured applications cannot be built, or the stored ones cannot be read) no adapter is kept,
  as for the banking group, and the failure is sticky: the next write to an application or the banking group retries. Nothing
  logs or audits an address or a key; the log names the application and the code.
- **Names connections already record.** Creating an application, or renaming one, to a name that `bank_connections` already record
  (for example after an application left the configuration) adopts those connections only when the application's mode and
  environment equal what they recorded (connections record no application id); the commit also writes `bank_application.adopted`
  with the number of connections. Otherwise it is 409 `bank_application_name_in_use` and nothing is written.
- **Audit.** `bank_application.created`, `.updated` (the field names, and the former name on a rename), `.adopted` and `.deleted`, with
  `integration_secret.set` and `.cleared` for the key. Details carry names, never values.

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

## Sensitive writes

Some writes can weaken sign-in, send bank, identity or alert traffic to another server, or hold an integration secret. They are
**sensitive** (ADR-0066 point 19): every member of `auth`, `oidc`, `merchant_enrichment` and `pulse`, `banking.redirect_url`,
`banking.enable_banking.base_url`, `rates.base_url`, `alerts.channels` and every secret. The OpenAPI document lists them per
group as `x-ledger-sensitive-members` (with `x-ledger-root-token: members`).

| Caller | A sensitive write needs |
| --- | --- |
| A signed-in session | A recent sign-in or re-authentication (`POST /api/v1/auth/reauthenticate`, within `auth.session.reauth_window`); otherwise 403 `reauthentication_required`. |
| An API token | The root token of the root account; any other token gets 403 `root_token_required`. |
| MCP | Never: refused with 403 whatever the token. |

For token callers, a write to `pulse` or `merchant_enrichment` effectively needs the root token, because every member of both groups is sensitive.

A patch is sensitive when it names a sensitive member. A `DELETE` is sensitive when it would remove a stored sensitive member
or secret; a `DELETE` that resets only ordinary members is an ordinary write. Ordinary members of a mixed group (for example
`banking.stale_after`) need only the group's write grant.

## Secrets

A secret member (today `oidc.client_secret` and `merchant_enrichment.api_key`; later the decision-provider keys, the Pulse
credentials and the bank applications' private keys) is **write-only**:

- A non-empty string (at most 64 KiB) sets it; `null` clears it. It is never returned, compared or echoed in an error.
- It is sealed with the key-encryption key before it is stored (AES-256-GCM under a key derived with HKDF-SHA256 for its kind
  of owner, bound to its owner and name) in the `integration_secrets` table. The plain value is never written to the database,
  a log line or the audit log, and it is registered with the log redactor.
- Each change bumps the group's version and is audited as `integration_secret.set` or `integration_secret.cleared` with
  the owner and the secret's name only.
- Read-only companions describe it: `<name>_set`, `<name>_set_at` (when the stored value was written), `<name>_source`
  (`api`, `environment`, `dotenv` or `file`) and `<name>_state` (`ok`, or `unreadable`).
- A secret set by its environment variable (for example `LEDGER_AUTH_OIDC_CLIENT_SECRET`) or its `*_file` key is
  **pinned**: it shows in `pinned` and a write to it is 409 `setting_pinned`. A stored value stays and applies again once
  the pin is removed.
- A stored secret that does not open with the configured key-encryption key (the key changed, or the database was restored on
  a host with another key) is **unreadable**: the group shows `<name>_state: unreadable` and `apply_state` `failed` with the
  code `secret_unreadable`, and a write the group cannot apply without it is 409 `secret_unreadable`. Nothing falls back to
  another source. Startup is not refused: `ledger serve` logs a warning naming the key and starts with single sign-on off when the OIDC secret is the unreadable one. Write the secret again, run `ledger settings reseal` (below), pin it through the environment, or clear it with `ledger settings reset oidc --host`.

### After a key-encryption key change

Stop `ledger serve`, configure the new key, then seal the stored integration secrets again with the old one:

```sh
ledger settings reseal --old-kek-file /path/to/old-kek
```

It runs in one transaction. Values that already open with the configured key are left alone, so it is safe to run again. If any
value opens with neither key, nothing changes and the owners and secret names (never values) are listed. It does not change
the groups' versions and is audited as `integration_secret.resealed` with the count. TOTP secrets are not covered: users sign
in with a recovery code, or the host runs `ledger auth reset-2fa` (see [auth.md](auth.md)). Without a reseal, write every
integration secret again through the API.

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
409. The server's validation is the only one: a refusal names the configuration key. Secrets never go through a flag, so no
secret member is settable here: write one through the API, with the web UI or a Terraform resource.

## Host commands and recovery

These open the database directly, with the same configuration as `ledger serve`, and take the instance lock, so **stop the
server first**. They work on the stored layer even when it is invalid.

```
ledger settings show [group]                      # the stored layer, pins and invalid values marked; exit 1 if invalid
ledger settings reset --host [--key member]... [--reclassify] <group>
```

`reset --host` removes the stored values of a group (or of the `--key` members, named as in `show` or by configuration key),
pinned members included, and says whether the stored layer is valid afterwards. Removing a reporting zone set through the API
that differs from the captured zone needs `--reclassify` (and is then audited), unless the configuration sets the zone.
`reset --host` also clears the stored secrets of the group that no configuration layer pins (like the API's `DELETE`), audited as
`integration_secret.cleared` by the system: this is the offline way out of an unreadable secret. `show` prints only a secret's
companions (set, source, unreadable), never a value. `show` and `reset --host` are audited with
actor `system` (`settings.shown`, `settings.reset`: group and member names, never a value).
Without `--host`, `ledger settings reset <group>` is the API command above.

If an upgrade tightens a rule and a stored value becomes invalid, `ledger serve` refuses to start and its log names the group and
the command, for example `ledger settings reset mcp --host`. `ledger config check` reads the stored layer through a read-only
connection (also while the server runs), shows it under the effective values with the source of every key, and fails the same way.
The environment is still the break-glass path for any single setting: a key set there is pinned and wins over the stored value.

## Known limits

- The configuration loaded before the stored layer is validated on its own. A configured setting that depends on a value
  stored through the API (for example `LEDGER_AUTH_OIDC_ENABLED=true` with the client secret stored only through the API)
  is refused at startup; enable OIDC through the API too, or configure the secret as well. Tracked for task S5.

## Rates and merchant enrichment

- **`rates`** (grant `settings`; `base_url` is sensitive) rebuilds the rate service and the refresh job when it changes: turning
  the provider on or off, the Frankfurter source, the base URL, the refresh interval, the staleness limit and the timeout all
  apply from the next request or refresh cycle. The old job is stopped and the new one starts at once; a conversion already in
  flight finishes with the service it started with. Cached rates stay readable, with their age, while the provider is off. A
  rebuild that fails leaves the service in force running and shows the group as `failed`. The refresh limits of ADR-0066 point
  3 stay constants in code.
- **`merchant_enrichment`** (grant `integrations`; every member is sensitive, so a token needs the root token) rebuilds the
  remote merchant source when it changes. A pass already running keeps the source it started with; the next pass and
  `GET /api/v1/merchants/sources` use the new one. The curated list and the person's confirmations are carried over.
- **`merchant_enrichment.api_key`** is a write-only secret (see Secrets) sent as a bearer key to the configured URL only.
  `LEDGER_MERCHANTS_ENRICHMENT_REMOTE_API_KEY` (or the file named by `merchants.enrichment.remote.api_key_file`, read at startup)
  pins it. A stored key that does not open with the configured key-encryption key leaves the remote source off at startup
  (with a warning naming the key and the recovery) and fails the apply of a write that would need it; the source is never
  started without the key the person set.
