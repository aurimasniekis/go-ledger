# Runtime settings

Ledger's settings come in two kinds (ADR-0066).

- **Runtime settings** are stored in the database, managed through the Management API and applied without a restart. Every
  user-configurable product setting is one. They are grouped by the component that uses them: `reporting`, `banking`,
  `rates`, `merchant_enrichment`, `auth`, `oidc`, `pulse`, `mcp`, `logging`, `alerts`, `jobs`, `assistant`, `learning`,
  `appearance` and `logos`, plus the keyed objects: one per decision provider and per decision task (below) and one per
  alert kind (`alert_kinds.<kind>`, ADR-0125).
- **Deployment settings** stay in the configuration files and the environment: the database path, the listeners and their
  timeouts, the trusted proxies, the log format, the key-encryption key, the assistant's Claude account token
  and program path, and every key that names a secret file. The API shows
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
- Each group needs its own grant: `integrations` for `merchant_enrichment`, `pulse`, `assistant` and `logos`, `settings` for
  every other group.
  The other grant does not stand in for it, and the list shows each caller only the groups it can read.
- `PATCH` and `DELETE` on `/settings/deployment` answer 405 with `Allow: GET`: the deployment view is read-only.
- Every write is audited in the same transaction as `settings.updated` or `settings.reset` with the group and the names of the
  changed members, never a value.
- `apply_state` is `applied`, `failed` (a component could not rebuild after the write; the setting stays stored) or
  `restart_required` (stored and valid, but the group has no live consumer yet, so it takes effect at the next start). Today
  `logging`, `mcp`, `reporting`, `auth`, `oidc`, `rates`, `merchant_enrichment`, `banking`, `pulse`, `appearance`, `logos` and the decision providers and tasks are applied live.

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
  later write that changes a banking member retries the rebuild, and the next one that succeeds reports `applied` (ADR-0066 point 17). Nothing logs or audits the address: both audit and log name the field only.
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
  one are refused as for an unknown application. Existing connections keep their data; the API reads them as `disconnected` and the web UI as **Application off** until it is enabled again. Their last balances still count.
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
- **Shadowed applications.** A stored application whose name a configured slot holds is not built (`name_conflict`) and, by name, every
  route reaches the configured one. The stored row is reached by its **id** (shown by the list, the CLI and the UI): `PATCH {"enabled": false}`
  disables it and `DELETE` removes it, with the same sensitive-write gates and audit events as any other write; other changes stay
  `setting_pinned`. Connections that record the name belong to the slot and do not block the delete. The CLI takes the id in place of
  the name (`ledger bank application-set <id> --enabled false`, `ledger bank application-delete <id>`).
- **When the slot goes.** Every rebuild runs the adoption check for each enabled stored application, not only a create or a rename: when
  connections record its name with another mode or environment it is not built, stays `failed` with code `adoption_refused` and never
  takes the connections, so a scheduled refresh cannot use it. Disable or delete it (by name once the slot is gone), or choose another
  name. A matching application is built as before. The check is not audited as `bank_application.adopted` (nothing is written by a rebuild);
  the failure shows as its apply state and in the log.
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
**sensitive** (ADR-0066 point 19): every member of `auth`, `oidc`, `merchant_enrichment`, `logos`, `pulse` and `assistant`, `banking.redirect_url`,
`banking.enable_banking.base_url`, `rates.base_url`, `alerts.channels` and every secret. The OpenAPI document lists them per
group as `x-ledger-sensitive-members` (with `x-ledger-root-token: members`).

| Caller | A sensitive write needs |
| --- | --- |
| A signed-in session | A recent sign-in or re-authentication (`POST /api/v1/auth/reauthenticate`, within `auth.session.reauth_window`); otherwise 403 `reauthentication_required`. |
| An API token | The root token of the root account; any other token gets 403 `root_token_required`. |
| MCP | Never: refused with 403 whatever the token. |

For token callers, a write to `pulse`, `merchant_enrichment`, `logos` or `assistant` effectively needs the root token, because every member of these groups is sensitive.

A patch is sensitive when it names a sensitive member. A `DELETE` is sensitive when it would remove a stored sensitive member
or secret; a `DELETE` that resets only ordinary members is an ordinary write. Ordinary members of a mixed group (for example
`banking.stale_after`) need only the group's write grant.

## Decision consents

`/api/v1/decision-consents` records the person's consent to send listed fields to one decision provider for one purpose
(ADR-0060 point 5, ADR-0066 point 8; task S9). Reading needs `integrations:read`. **Granting and revoking are sensitive writes
as a whole** (the table above applies to every call), and neither is available through MCP. A consent is never edited or
deleted: it is revoked, once, and a new one is granted. At most one is active per provider and purpose.

- `POST` takes `provider`, `purpose`, `terms` (the consent text version, 1 to 200 characters, never audited), `fields` (distinct
  permitted fields) and optional `attestations`. The decision service refuses a run whose fields are not all in the consent.
- Attestations are the person's own statements about the provider's handling: `zdr_only` and `no_data_collection` for
  `openrouter`, none for the other providers yet. They are recorded and frozen with the consent. Ledger cannot verify them and
  does not read them when a task runs.
- The granting actor is a user, or a token acting as its owner; the system never consents (a consent granted before this
  migration shows `attestations: []`).
- Audit: `decision_consent.granted` and `.revoked` carry provider, purpose, field names and attestation names.

## Sign-in settings (auth and oidc)

Both groups apply without a restart, from the next request:

- `auth`: the sign-in limits (failures already counted are kept and judged by the new limit), the idle timeout, the
  absolute timeout (a shorter one ends sessions that are already older; a longer one never extends a session past the expiry
  it was issued with), the re-authentication window, the minimum password length, the device cookie lifetime and
  `require_2fa` (a user without TOTP is confined to enrolment at their next request).
- `oidc`: single sign-on is rebuilt from the new values. Sign-ins already in progress continue while the issuer and client ID
  stay the same; a change of either drops them (the person starts the sign-in again). The provider's discovery document is fetched once
  after the write: when it does not answer, the write stays stored and `apply_state` is `failed` with the code
  `discovery_failed` (single sign-on runs with the new values and sign-ins fail until the provider answers).

**No lock-out** (ADR-0066 point 19a). A write to `auth` or `oidc` (`PATCH` or `DELETE`) that turns password
sign-in off, or that changes `enabled`, `issuer`, the client credentials or `provisioning` while it is off, is accepted
only while single sign-on is usable by the person writing it:

1. `oidc` is enabled, valid and its client secret opens;
2. the caller's account (for a token, its owner's) has an identity linked for the effective issuer. Provisioning does not
   count: it creates a new read-only account for an unknown identity, so it would not keep your administration rights;
3. from a session, the recent authentication behind the write is a single sign-on: an OIDC sign-in, or an OIDC
   re-authentication (`POST /api/v1/auth/oidc/reauthenticate`). A password check or a recovery sign-in does not count:
   the password about to be disabled cannot authorise its own removal. Each session records how it last authenticated
   (sign-in, password re-authentication or OIDC re-authentication) for this check;
4. if the client credentials (`client_id`, `client_secret`, `redirect_url`, `scopes`) were ever changed through the API,
   the caller (for a token, its owner) has authenticated with single sign-on **after the last such change**: a session's
   own latest authentication must be an OIDC one later than the change, a token's owner needs an OIDC-authenticated
   session later than it. This is the proof step of the rotation below: a wrong secret cannot be followed by turning
   passwords off, from any token or session, until a sign-in with the stored credentials worked. The change time is
   kept internally (the `settings` table) and no representation shows it. Credentials set only by the environment or
   the configuration file have no such time (they need a restart, which is the operator's act);
5. the provider's discovery succeeds, inside the request, before anything is stored (checked last).

Otherwise the write is 400 `validation_failed`, naming `auth.password.enabled` and the other fields involved, and
nothing is stored. The check is made again just before the write is stored, so a link removed meanwhile still refuses it,
and a user's own unlink waits for a settings write in progress. Other writes (session timeouts, sign-in limits,
`require_2fa`, the provider's name, the clock skew) are not checked, so they work while the provider is down. Turning
password sign-in back on needs none of this.

**Client credentials while password sign-in is off.** Discovery shows that the provider answers, not that it accepts
Ledger's client, so while password sign-in is off a change of `client_id`, `client_secret`, `redirect_url` or `scopes`
is refused with 409 `passwords_required_for_credential_change` (naming the keys; a refused secret is never stored,
logged or echoed). To rotate the client secret or change the client:

1. turn password sign-in on: `PATCH /api/v1/settings/auth` with `{"password.enabled": true}`;
2. change the credentials: `PATCH /api/v1/settings/oidc`;
3. sign in, or re-authenticate (`POST /api/v1/auth/oidc/reauthenticate`), with single sign-on: this is what proves the
   new credentials work;
4. turn password sign-in off again, from that session (or a token whose owner signed in): the check above runs, and
   refuses with 400 until step 3 happened after step 2. The way back without the API stays: set
`LEDGER_AUTH_PASSWORD_ENABLED=true` and restart (the key is then pinned, and the API cannot turn it off while the variable
is set), or issue a one-time sign-in with `ledger auth recovery-sign-in` (host commands read the stored layer, so it works
when single sign-on is configured only through the API).

## Secrets

A secret member (today `oidc.client_secret`, `merchant_enrichment.api_key`, `logos.api_key`, `pulse.creds` and `assistant.api_key`; later the decision-provider
keys and the bank applications' private keys) is **write-only**. `pulse.ca_pem` is public, not a secret:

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
  another source. Startup is not refused: `ledger serve` logs a warning naming the key and starts with single sign-on off when the OIDC secret is the unreadable one. Write the secret again (single sign-on comes back at once, without a restart), run `ledger settings reseal` (below), pin it through the environment, or clear it with `ledger settings reset oidc --host`.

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

## Decision providers and tasks

The decision layer (ADR-0060, ADR-0065) has two keyed objects, a fixed set of keys with no create or delete. Each always
exists for the API (version 1 until first written), follows the rules above (merge patch with `If-Match`, pinning, sources,
`apply_state`) and is reset by `DELETE`.

| Request | Does |
| --- | --- |
| `GET /api/v1/decision-providers`, `GET /api/v1/decision-tasks` | The four providers (`openrouter`, `openai`, `anthropic`, `typesafe`) or four tasks (`categorisation`, `label_suggestion`, `alerts`, `payment_matching`) with version, last write, pinned and apply state. |
| `GET`, `PATCH`, `DELETE /api/v1/decision-providers/{provider}` | `api_key` (write-only secret) and, for `openrouter`, `allowed_upstreams`. |
| `GET`, `PATCH`, `DELETE /api/v1/decision-tasks/{task}` | `enabled`, `provider`, `model`, `capability`, `timeout`, `monthly_requests`, `retries`, `auto_apply`, `auto_apply_min_confidence`, `fields`, `fallback`. |

- **Grants.** `integrations:read` reads, `integrations:write` writes; both are administrator-only. Every member is sensitive
  (a provider's key and upstreams and a task's switch, provider, model and fields decide what leaves the process), so **every
  write, a `DELETE` included, is a sensitive write**: a session needs recent authentication, an API token must be the root
  token of the root account (403 `root_token_required`), and MCP is refused.
- **Validation** is the ADR-0060 validation of `ledger config check` and startup, so the API accepts exactly what the
  configuration accepts: an enabled task needs a provider, a model and the provider's key; `timeout` is 1s to 2m, `retries`
  0 to 2, `monthly_requests` 1 to 1000000, `auto_apply_min_confidence` an exact decimal above 0 and at most 1 with up to 6 decimals (default `0.90`); a capability other than the task's, `auto_apply` outside categorisation, a field
  that is never sent (`iban`, `account_number`, `counterparty_name`, `balance`) and an OpenRouter route without
  `allowed_upstreams` are 400 `validation_failed` naming the configuration key. Write the provider's key before enabling a
  task that uses it, and disable the task before clearing the key.
- **Auto-apply floor** ([ADR-0079](decisions/0079-auto-apply-confidence-floor.md)). With `auto_apply` on (categorisation), a suggestion is applied automatically only when it has a choice and the model's confidence is at least `auto_apply_min_confidence`, compared exactly and the same for every route; otherwise it waits for review as an ordinary suggestion. Each suggestion records the floor used and whether it was blocked (`auto_apply_floor`, `auto_apply_blocked`). The confidence is the model's own estimate, not proof.
- **The API key** is never returned. `api_key_set`, `api_key_set_at`, `api_key_source` and `api_key_state` describe it as
  for any secret; it is sealed with the key-encryption key, audited as `integration_secret.set` or
  `integration_secret.cleared` (owner type `decision_provider`, the provider, the secret name), and pinned by
  `LEDGER_DECISIONS_PROVIDERS_<NAME>_API_KEY` or its `*_FILE` key. The `*_file` keys stay deployment settings.
- **`effective_fields`** and **`effective_fields_by_route`** (tasks only) are read-only and report exactly what the runner
  would send, computed by the same function (`decisions.SentFields`): the configured `fields` or the provider's defaults
  for the task (TypeSafe sends only `description`, `merchant_name` and `candidate_names`), without duplicates, in the order
  description, amount, currency, booking_date, merchant_name, candidate_names, and without `candidate_names` for a generate
  task such as `alerts` even when listed. `effective_fields` is the **main route's** list. `effective_fields_by_route` is
  a list of `{route: "<provider>:<model>", fields: [...]}`, the main route first and then each fallback in order (a fallback
  sends its provider's defaults). With no provider chosen both are empty (explicit `fields` still show in
  `effective_fields`). The server computes them on every read and never stores them; a patch naming either is 400
  `validation_failed` (read-only). `ledger decision-tasks get` shows `(computed)` as their source. A write whose
  `provider` or a `fields` entry has leading or trailing whitespace is 400 `validation_failed` for that member. The configuration file and
  environment refuse the same values at startup. `model`, `fallback` and `capability` are trimmed instead, never refused: the route that runs
  and is reported is the trimmed one.
- **Audit.** A patch is audited as `decision_provider.updated` or `decision_task.updated` (`group`, `fields`: member names,
  never values); a reset is `settings.reset`.
- **Live.** After a write commits the decision service is rebuilt from the new settings: the next question uses the new route,
  limits and key, and work in flight finishes with the instance it started with. A task that names a provider with no
  adapter in this build (all four known providers are built in; an adapter is used only when its key is set) is refused at write time: 400
  `validation_failed` naming `decisions.tasks.<task>.provider` (or `.fallback`). If the rebuild still fails (a stored key
  that does not open: `secret_unreadable`, or `provider_unavailable` for a stored row written around the API) the write
  stays and the object reports `apply_state: failed` with the code; no previous instance is kept, so no task runs until it
  is fixed. Startup is never refused for either: `ledger serve` logs a warning, starts with the decision tasks off and shows
  the objects as failed. A task provider that a configuration layer (not the API) names without an adapter still stops startup.
- **Command line.** `ledger decision-providers list|get|set|reset` and `ledger decision-tasks list|get|set|reset`. The key
  is read from a file or standard input and never shown: `ledger decision-providers set openai --api-key-file PATH` (or
  `--api-key-stdin`; `--clear-api-key` removes it). A command-line value for `api_key` is refused.
- **MCP.** The routes refuse every write that arrives through MCP. The read tools (`list_decision_providers`, `get_decision_provider`, `list_decision_tasks`, `get_decision_task`; `integrations:read`) are task S10's (ADR-0066 point 25); there are no write tools for these objects.

### The decision settings screens (L7b)

`/settings/decisions` (Settings in the navigation, then "Decision settings" on the Settings screen; `integrations:read`, writes need `integrations:write`) is the web
front end of the objects above and of `/api/v1/decision-consents`; it adds no API of its own. It is one card with three segments
(Providers, Tasks, Consents; the address keeps the open one as `?tab=`), and every change is made in a sheet ([ADR-0109](decisions/0109-settings-integrations-bento.md)).
When someone else changed the same object meanwhile, the save is refused and the sheet lists what changed there; where both changed one value, theirs is in the form and yours is offered beside it. A sheet with unsaved changes asks before it closes.

- **Providers.** Per provider: whether a key exists, where it comes from and when it was written (never the key; the field is
  write-only and gone after a save), which tasks choose it, `allowed_upstreams` for OpenRouter, and the apply state. A failed apply (for example
  `secret_unreadable`, `provider_unavailable`) is shown in a band above the card with the code and a plain note that no task runs until it is fixed.
- **Tasks.** The sheet of a task shows every member with its source (default, stored here, file, environment, flag); a pinned member is text and says
  so. Each task that is on states exactly what would be sent (fields, provider, model, fallback routes) against the active consent for that provider and
  purpose, and says when no consent exists or the consent does not cover a field. The fields shown come only from the server's read-only `effective_fields_by_route` (the main route first, then each fallback, each with the fields it sends), never from a list in the client; the screen does not guess provider defaults. When the server does not report them (an older server) the summary says "Fields sent: unknown" and that coverage was not checked. Each route is checked against the active consent for its own provider and the task (their keys are not checked). A stored provider outside the four is shown as "unavailable: <value>". `capability` is shown but not editable here (the task's own
  capability is the only valid value).
- **Consent.** Active and revoked consents with exact fields, the person's recorded attestations (labelled as unverified statements),
  who granted or revoked and when. Granting shows the exact statement built from the chosen provider, purpose, fields and attestations
  and needs an explicit acceptance; it records the fixed `terms` name `ledger-ui-consent-statement-1`, shown as "Consent statement version 1".
  Revoking is a confirmed action that says it cannot be reinstated and that it stops future sends only. Focus returns to the "Record a consent"
  button after a grant and moves to the message that says it was revoked after a revoke.
- **Consent statement template (version 1, pinned).** The wording is built from the choice and pinned verbatim by a unit test in
  `web/src/features/decision-settings/decision-settings.test.tsx`. **Any wording change bumps the version suffix of `terms`
  (`CONSENT_STATEMENT_VERSION` in `consents.tsx`), the test and this text together.** Template, with `{…}` filled in:

  > I allow Ledger to send these fields from each {purpose} request to {provider}, a third party outside this machine: {fields}. Nothing else is covered: account numbers (IBAN), counterparty names and balances are never sent, and sending anything more needs a new consent. Revoking this consent stops future sends only; it cannot recall data already sent.

  For OpenRouter with statements ticked it continues: `I state that: {each statement}. Ledger cannot verify this.`
- **Reversibility and re-authentication.** Resetting a provider or task and clearing a key are confirmed actions. All writes are sensitive: the
  API client's re-authentication prompt appears when the API asks for it, and the change is made only after it. Nothing is shown as saved before the
  server confirmed it; a version conflict reloads the latest values and says so.

Open product questions: whether the screen should list a provider's default fields
(the API reports an empty `fields` as "the provider's default" without naming them).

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

- A configured runtime setting may depend on a value stored through the API (for example `LEDGER_AUTH_OIDC_ENABLED=true`
  with the client secret stored only through the API): `ledger serve`, the host commands and `ledger config check`
  validate runtime settings only once the stored layer is read. A runtime setting that neither completes is therefore
  reported after the database is opened (logged as "invalid configuration"), not before.
- The usable single sign-on check and the discovery check after an `oidc` write each fetch the provider's discovery
  document inside the request, for at most 10 seconds each: a slow provider slows those writes down, and other settings
  writes and a user's own single-sign-on unlink wait for them.
- The usable single sign-on check cannot verify client credentials: discovery does not use them. That is why they cannot
  change while password sign-in is off (see the rotation procedure above). A sign-in made before the last credential
  change does not count (point 4 of the check): sign in or re-authenticate after the change. Credentials changed outside
  the API (environment, file) carry no such proof.
- Host commands print the runtime settings the configuration alone leaves invalid as a warning (key names and messages,
  never values) only when the stored settings do not complete them (the effective configuration still fails).
- Host commands use the configuration alone when the stored layer is invalid (they are the way back and do not depend on
  it); `ledger settings show` and `reset --host` say why it is invalid.

## Rates and merchant enrichment

- **`rates`** (grant `settings`; `base_url` is sensitive) rebuilds the rate service and the refresh job when it changes: turning
  the provider on or off, the Frankfurter source, the base URL, the refresh interval, the staleness limit and the timeout all
  apply from the next request or refresh cycle. The old job is stopped and the new one starts at once, keeping the old job's run history while the provider, source and base URL are unchanged (`last_run` and `last_success_at` stay, the one-minute manual-refresh gap still holds, and after a successful run the first cycle waits out the rest of the refresh interval; so a write that only tunes the timeout does not fetch from the provider); a conversion already in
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

## The assistant and learning

- **`assistant`** (grant `integrations`; every member is sensitive, so a token needs the root token) holds the switch, the
  credential to use, the model, when it runs, what it may do and the limits ([ADR-0122](decisions/0122-assistant.md)).
- **`assistant.api_key`** is a write-only secret (see Secrets), passed only to the assistant's program.
  `LEDGER_ASSISTANT_API_KEY` or the file named by `assistant.api_key_file` pins it.
- **The token of a Claude account** (`assistant.oauth_token` or `assistant.oauth_token_file`) and `assistant.program_path` are
  deployment settings: the API never takes them and shows only whether they are set.
- **`learning.mode`** (grant `settings`) says whether a corrected category makes a rule by itself, is only offered, or
  neither ([ADR-0123](decisions/0123-learning-from-corrections.md)).

## Icons and company logos

Both make the transactions easier to read ([ADR-0121](decisions/0121-readable-transactions.md)), and both work without: a tile then
shows a letter.

- **`appearance.icons`** (grant `settings`, on by default) lets the browser fetch the drawings of category and label icons from
  Iconify's public service. Only icon names are sent. The page's Content-Security-Policy names that host only while the setting
  is on, from the next page load.
- **`logos`** (grant `integrations`; every member is sensitive) looks up company logos at logo.dev, off by default. It needs the
  **secret** key of a logo.dev account (`logos.api_key`, the one that starts with `sk_`). Ledger's server asks, never the browser, and
  sends the website set on the merchant and the key, nothing else. A logo is kept in the database and looked at again after 90 days;
  a website without one is asked again after 90 days, one that failed after a day.
- When the account is out of credits, look-ups pause until the next month; when the key is refused, until a new one is saved. The
  merchant sources (on the Merchants page) say so.
- logo.dev asks commercial users of its free plan for a link, and Ledger shows it with the merchant sources while logos are on.

## The settings screens (web UI)

**Settings**, at the foot of the navigation rail (on phones: More, Settings), is one list beside the page in five groups
(ADR-0125, which replaces the cards of [ADR-0108](decisions/0108-settings-screens-bento.md)). Each page is at `/settings/<page>`;
`web/src/features/settings/nav.ts` is the list of pages, their grants and the older addresses that lead to them.
`/settings/assistant` holds the `assistant` and `learning` groups under the assistant's state and consent, and
`/settings/merchants` the `merchant_enrichment`, `logos` and `appearance` groups. `/settings/alerts` sets each alert kind (`/settings/{alert_kinds.<kind>}` in the API, listed by `GET /api/v1/alert-kinds`) and
the `alerts` group; `/settings/jobs` shows the background jobs and `jobs.retention`; `/settings/deployment` is the read-only
view of the configuration-only keys.

The older keys `alerts.channels` and `alerts.consent_horizon_days` are still the defaults of each kind's `pulse` and of
`alerts.kinds.consent_expiring.days`. A kind's `pulse` is sensitive, as `alerts.channels` is.

- Every value has a **source chip**: Stored here, Pinned with its layer (flag, environment, `.env` file, YAML file or secret file), Default or
  Captured at first start. A pinned value is text and names the variable, flag or key that sets it; the person changes it there and restarts.
  Without the write grant every value is text and the page says which grant is missing.
- A changed value is marked "Unsaved · was … · Undo", and a bar counts the unsaved changes with **Discard** and **Save changes**. A save
  sends only the changed members as a merge patch with the version it read. While it is sent the bar says **Not confirmed yet**. A refusal says **Not saved**, keeps the edit, shows the server's field errors and moves
  focus to the first of them; after a lost answer or a server error the bar says **Not confirmed**, since the change may be stored; Undo, Discard and Reset
  wait until a running save has been answered; a version conflict loads the latest values, keeps the edit
  and asks for a new save.
- Leaving a group page with unsaved changes asks "Leave without saving?"; reloading or closing the tab uses the browser's own prompt.
  Going to the identity provider from a text that has just said so does not ask again.
- The group's **apply state** is always visible under Status: in force, **Not applied** (with the stable error code in a band above: the value is
  stored but the component could not use it) or restart needed.
- **Secrets** are write-only: the screen shows set or not set, the source, when it was written and an **Unreadable** state with the way
  to repair it; add and replace open a sheet, clear asks first, and the value is never shown, cached or announced.
- A change of the **reporting zone** always asks for an explicit reclassification confirmation first (and again if the server asks).
- Sensitive writes ask for a password again through the usual re-authentication prompt.
- Clearing a text field removes the value stored here, and the confirmation says which source it now comes from. Clearing a value that is not
  stored here is refused on the screen, naming its source. A **boolean** stored through the API has no cleared state (a switch is only on or
  off): it is un-stored only by a **group reset**, which also removes the other stored values and secrets of the group. A reset keeps what
  was typed and not saved, and its question says so.
- Clear secret and reset, like any save, send the version the screen read. On a version conflict the latest values are loaded, the dialog
  stays open saying so, and the retry sends the current version. When a dialog closes, focus moves to the secret's Add button, the page heading
  or the first saved value, never to the page body.
