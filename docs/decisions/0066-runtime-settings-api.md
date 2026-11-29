# ADR-0066: Runtime settings through the Management API (D18 blanket coverage)

Status: Proposed (2026-11-22), revised after review the same day. Design only: no product code changes with it.

Decisions recorded with this revision:

- The operator approved, through a `scope-reduction` human action on 2026-11-22, that the deployment settings of point 2 stay configuration-only with a read-only API view, and that the tuning limits of point 3 stay constants in code.
- Control accepted the recommendations of points 19 (root token for sensitive writes), 21 (no revision table) and 25 (MCP write scope), and extended point 25: a matching rule that can auto-confirm is a sensitive write and is not exposed through MCP (point 8, rules).
- The review's findings on the reporting zone (points 6 and 22), sealed secrets (point 12), the sensitive-write gate (points 9 and 19), bank applications (point 8), secret pin sources (points 2 and 13), consent attestations (point 23) and the task table are encoded below.

## Context

Decision D18 (option B) makes the Terraform provider manage **all** user-configurable settings and user-defined objects, and the requirements ask for create, read, update and delete of every configurable object through the one public Management API that the UI, the CLI, Terraform and MCP share (requirements, Management API and Terraform sections; "identical validation and grants"). The provider's coverage inventory (terraform-provider-ledger ADR-0005, item B1) found that the API serves none of these:

- matching rules (expr-lang, decision D9; task X2b, not started);
- decision provider and model settings, and consent records (ADR-0060; tasks L7 and X3 own the routes and screens);
- application and planning settings (reporting zone and currency, freshness thresholds, refresh and rate settings);
- authentication options (password and session rules, sign-in limits, required two-factor, the OIDC provider);
- bank integration settings (the Enable Banking applications of decision D10: app mode and developer mode, per connection);
- Pulse publishing and other operational settings.

Today every one of them is a key of the configuration system (ADR-0004): one typed `config.Config` struct filled from defaults, YAML, the environment (with `.env`) and flags, validated once at startup, with secrets accepted only from the environment or a referenced file. The only value already kept in the database is the captured reporting zone (`settings` table, migration `0002_settings`, written by `reporting.Resolve` in `internal/reporting/reporting.go`). On the first start it is captured from `reporting.timezone` or, when that is empty, from the host's IANA zone. Later an empty `reporting.timezone` uses the stored zone. An explicit value that differs from the stored one **overwrites** the stored row, with a warning and a `settings.reporting_timezone_changed` audit entry (actor `system`). `reporting.Service` is immutable after `Resolve`, and `cmd/ledger/serve.go` passes `zone.Zone()` by value to the matcher and the API registration: changing the zone takes a restart today.

Constraints that apply: optimistic concurrency with `version`/ETag and 409 `version_conflict` (ADR-0011, ADR-0015); JSON Merge Patch (ADR-0015, ADR-0017); declared per-route access and a grant vocabulary with derived roles (ADR-0021); the append-only audit log with a fixed detail schema per action (ADR-0025); the hand-written client tied to the OpenAPI document by tests, and CLI commands through it (ADR-0032); MCP tools that are typed calls of API operations (ADR-0038); secrets sealed with the key-encryption key, as TOTP secrets are (ADR-0030); token escalation guarded by the root token of the root account (D25, D32, D34); no secrets in YAML, flags, logs, audit details or responses; tests offline.

This ADR decides which settings move into the database and the API, how they combine with the configuration files, and the shape every implementation task follows. It does not build anything.

## Decision

### 1. Two kinds of setting

1. **Runtime settings** are stored in SQLite, managed through the Management API (and so the UI, CLI, Terraform and, where point 9 allows, MCP), versioned, audited and applied **live**, without a restart. Every user-configurable product setting is a runtime setting unless point 2 names it.
2. **Deployment settings** stay in the configuration system only. They are the settings a running Ledger cannot change about itself, or that would let an API caller reach outside the product. Each has its reason:

| Keys | Why they stay deployment settings |
| --- | --- |
| `database.path`, `database.busy_timeout` | Needed to open the database the runtime settings live in. |
| `http.listen`, `http.management_listen`, `http.read_header_timeout`, `http.read_timeout`, `http.write_timeout`, `http.idle_timeout`, `http.shutdown_timeout`, `http.max_body_bytes` | Bound when the listeners are built, before the database opens; rebinding a listener from a request that arrives on it is not safe. |
| `http.trusted_proxies` | Describes the host's network, and decides which client addresses the per-address sign-in limit sees: an API caller who could widen it could spoof addresses and escape that limit. |
| `log.format` | The log handler is built before the database opens, and log pipelines parse it. (`log.level` is a runtime setting.) |
| `kek.value`, `kek.file` | The root of secret sealing (point 12). Storing it next to what it seals defeats it. |
| Every `*_file` key (`banking.enable_banking.*.private_key_file`, `auth.oidc.client_secret_file`, `events.pulse.creds_file`, `events.pulse.ca_file`, `decisions.providers.*.api_key_file`, `merchants.enrichment.remote.api_key_file`) | A host file path. The API never accepts a path: a caller could otherwise make Ledger read, and send to a server of the caller's choosing, any file the process can read. The value behind each path can instead be written through the API as a write-only secret (point 12). |
| The secret environment variables that exist today (`LEDGER_BANKING_ENABLE_BANKING_{APP,DEVELOPER}_PRIVATE_KEY`, `LEDGER_AUTH_OIDC_CLIENT_SECRET`, `LEDGER_DECISIONS_PROVIDERS_*_API_KEY`) | Still accepted from the environment, as today. Each one pins its secret (point 13). |

   The operator approved this list on 2026-11-22 (`scope-reduction` human action): these keys stay configuration-only and are visible read-only through `GET /api/v1/settings/deployment` (point 9).

3. **Fixed policy is not turned into settings.** The matching safeguards and windows (D9, D39: ±3 days, 7-day suggestion window, 10 % band), the outbox retry and retention limits (D17), the refresh retry count and daily budget, and the rate refresh limit (D-FX-R) are operator decisions written in code, not configuration. The operator approved on 2026-11-22 that they stay constants in code. Making any of them configurable later needs its own operator decision.

### 2. Precedence: configuration pins, the database fills in

4. The effective value of a runtime setting is, highest first: **flags, environment (real, then `.env`), YAML, the stored API value, the built-in default.** The configuration layers keep their ADR-0004 rules (empty means unset). The reporting zone has one more layer under the API value, the **captured** zone (point 6a).
5. A key set by any configuration layer is **pinned**. The API shows it with its source and `pinned: true`. A write that names a pinned key is refused with 409 `setting_pinned` (new error code), naming the key and the layer (`flag`, `environment`, `dotenv`, `yaml`, `file`), never the value. Unpinned keys of the same group can still be changed.
   - Today `config.Load` records sources as `default`, `yaml`, `env LEDGER_X`, `flag --x` and `file <path>` (`internal/config/load.go`), and a variable read from `.env` is also recorded as `env LEDGER_X`. `Result.EnvLoaded` already lists the names `.env` contributed, so S1a splits the label (`dotenv` for those names) from that list.
   - `cmd/ledger/serve.go` keeps only `res.Config` and drops `Result.Sources` after loading. S1a keeps the sources in the settings service so the API can report them. The `file` layer is the source of a secret read through a `*_file` key (point 13).
6. The stored value of a key that becomes pinned is kept, not deleted, and applies again when the pin goes away. The reporting zone is the one exception (point 6a).

6a. **Reporting zone.** Changing the zone reclassifies due dates and monthly views (D5, F9), so the zone never changes without an explicit, audited choice:
   - The zone captured at first start stays where it is today: the `settings` row `reporting.timezone`, written only by `reporting.Resolve` inside its one write transaction. It is not an API value. `sources` reports it as `captured`. It is never written into `setting_groups.stored`, so it never shows as `api`, Terraform never sees it as drift, and `DELETE /settings/reporting` does not remove it. A later start with an empty `reporting.timezone` reads the captured row and does not capture the host zone again, so a host zone change does nothing on its own (as today).
   - The effective zone is the pin, else the API value (`setting_groups` `reporting`, member `timezone`), else the captured zone. On a database with none of these, the first start captures as today.
   - **Today's overwrite behaviour is kept**, not changed to "pin and restore". When a configured zone is in force at startup, `Resolve` compares it with the **previous effective zone** (the API `timezone` member if one is set, else the captured zone), not with the captured row alone. If they differ, it overwrites the captured row with the configured zone, warns and audits `settings.reporting_timezone_changed` (from the previous effective zone, to the configured one; actor `system`), as it does today when the captured zone differs. Whenever a configured zone is in force, differing or not, it also removes a `timezone` member that the API set, in the same transaction (audited `settings.reset`, group `reporting`, field `timezone`, actor `system`), so an old API zone can never become effective again unseen. Taking the pin away later leaves the last configured zone in force with source `captured`. Reason: under the general rule of point 6, removing a configuration key would silently bring back an older API zone, a reclassification nobody chose. Existing deployments with no API zone keep exactly today's startup behaviour. Example the rule closes: captured Europe/Vilnius, the API sets UTC with `reclassify`, the operator then configures Europe/Vilnius: the previous effective zone is UTC, so the change is overwritten and audited and the API member is removed; removing the configuration later leaves Vilnius, not UTC.
   - A write through the API or `ledger settings reset reporting` that would change the effective zone (setting `timezone`, setting it to `null`, or `DELETE` of the group while an API zone differs from the captured one) is a **reclassification**. It is refused with 409 `reclassification_required` (new code), naming the current and the resulting zone, unless the request carries `"reclassify": true` (a write-only request member, never stored; `--reclassify` on the host command). The accepted change is audited `settings.reporting_timezone_changed` (from, to) with the person's or token's identity, in the same transaction as the write. Changing `reporting.currency` follows the general rules.
   - Live apply (point 16) needs a redesign of `reporting.Service`, which S3 owns. The service publishes the zone through the settings snapshot. The matcher, the API handlers and every other consumer that receives `zone.Zone()` once at startup read the current zone for each operation instead. Work in flight finishes with the zone it started with.
7. Why this order: nothing an existing deployment sets changes meaning; the operator keeps a break-glass path for every runtime setting that does not need the API (set the variable, restart; for example `LEDGER_AUTH_PASSWORD_ENABLED=true` after an OIDC mistake, next to the existing `ledger auth recovery-sign-in`); and a Terraform plan against a pinned key fails loudly instead of drifting silently.

### 3. Groups and objects

8. Runtime settings are grouped by the component that consumes them. **Singleton groups** have one representation each, at `/api/v1/settings/{group}`:

| Group | Keys (today's configuration keys) | Grant | Sensitive (point 11) |
| --- | --- | --- | --- |
| `reporting` | `reporting.timezone`, `reporting.currency` | `settings` | no |
| `banking` | `banking.redirect_url`, `banking.consent_ttl`, `banking.stale_after`, `banking.refresh.enabled`, `.interval`, `.request_cooldown`, `.max_backoff`, `banking.enable_banking.base_url` (the shared default of point 8's bank applications) | `settings` | `redirect_url` and `base_url` |
| `rates` | `rates.enabled`, `.base_url`, `.source`, `.refresh_interval`, `.stale_after`, `.timeout` | `settings` (not the existing `rates` resource: see point 18) | `base_url` only |
| `merchant_enrichment` | `merchants.enrichment.remote.*` except `api_key_file`; `api_key` write-only (a new `config.Config` field, point 13) | `integrations` | yes |
| `auth` | `auth.password.*`, `auth.session.*`, `auth.sign_in.*`, `auth.require_2fa` | `settings` | yes |
| `oidc` | `auth.oidc.*` except `client_secret_file`; `client_secret` write-only | `settings` | yes |
| `pulse` | `events.pulse.enabled`, `.url`, `.source`, `.name`; `creds` write-only (the .creds content) and `ca_pem` (public, readable), both new `config.Config` fields (point 13) | `integrations` | yes |
| `mcp` | `mcp.enabled`, `.requests_per_minute`, `.burst`, `.max_request_bytes` | `settings` | no |
| `logging` | `log.level` | `settings` | no |
| `alerts` | `alerts.channels`, `alerts.consent_horizon_days`, `alerts.interval` | `settings` | `channels` (it names where alert data is sent) |

   **Keyed objects** (a fixed set of keys, no create or delete; `DELETE` resets to the defaults):
   - `/api/v1/decision-providers/{provider}` (`openrouter`, `openai`, `anthropic`, `typesafe`): `api_key` write-only, `allowed_upstreams` (OpenRouter). Grant `integrations`, sensitive.
   - `/api/v1/decision-tasks/{task}` (the ADR-0060 registry): `enabled`, `provider`, `model`, `capability`, `timeout`, `monthly_requests`, `retries`, `auto_apply`, `fields`, `fallback`, with the ADR-0060 validation (capability, excluded fields never allowed, auto-apply only for categorisation). Grant `integrations`, sensitive (it decides what leaves the process).

   **Collections** (create, read, update, delete, ULID identifiers per ADR-0011):
   - `/api/v1/bank-applications`, `/api/v1/bank-applications/{application}`: the Enable Banking applications of D10, **addressed by name**. The existing `GET /bank-applications/{application}/institutions` (`internal/httpapi/bankconnections.go`) is keyed by the application's name, and every connection records that name, so item routes use the same `{application}` parameter. A ULID `id` (ADR-0011) is a read-only member, the stable key of the row and of its sealed secrets (point 12), but it is not the address.
     - Members: `id`, `name` (1 to 64 of `[a-z0-9_-]`, the existing rule), `provider` (`enablebanking`), `mode` (`app` or `developer`), `environment` (`production` or `sandbox`), `app_id`, `base_url` (optional; when absent the application uses the shared `banking.enable_banking.base_url` of the `banking` group, which is one key today, `internal/config/config.go`), `enabled`, `private_key` write-only, the read-only `public_key_sha256` derived from it (so the person can compare with the Control Panel without the key leaving), `source` (`config` or `api`), `version`, plus the existing read-only members (account access, capabilities).
     - The two configured slots (`banking.enable_banking.app`/`developer`, when enabled) appear in the list with `source: config` and cannot be written (409 `setting_pinned`). An API application may not take the name of a configured one (409 `conflict`).
     - Renaming (`name` in a patch changes the address) or deleting an application that any connection records is 409 `conflict`; disabling it is the alternative.
     - **The list shows disabled applications too**, with `enabled: false`. Today `GET /bank-applications` lists only the applications that have a provider, which means only enabled ones. Starting a connection, reconnecting and listing institutions with a disabled application are refused as an unknown application is refused today. Existing connections keep their data and show as disconnected until it is enabled again.
     - **Grants:** `GET` on the collection and an item stay `connections:read`, the grant of the existing routes, because the connect flow needs them. Creating, updating and deleting need `integrations:write` and are sensitive (point 19). Both grants are administrator-only.
   - `/api/v1/decision-consents`: list, grant (`POST`), get, revoke (`POST /{id}/revoke`); a consent is never edited. Members per ADR-0060 point 5 (provider, purpose, fields, terms version) plus the attestations the research asks for (for example OpenRouter "ZDR only"). Attestations need a schema change (point 23). Grant `integrations`, sensitive. The granting actor must be a person or a token acting as one (D42 3a), never `system` (ADR-0060 N5). The schema still allows `granted_by_kind = 'system'` (migration `0031_decision_providers`), so the service enforces this rule and a test pins it.
   - `/api/v1/rules`: the expr-lang rules of D9, built by **X2b**, which owns the rule language, evaluation and the dry-run endpoint. This ADR fixes only what the API must look like so that Terraform and MCP can rely on it: a collection with ULIDs, `version`, merge-patch, `expression` compiled and refused at write time (400 naming the position, never echoing bank text), `purpose` (`matching` or `categorisation`), `confirming` (D9: only a rule the person marks confirming may auto-confirm, and it still passes every D9 safeguard), `priority`, `enabled`, archive-first like organisation definitions. Grant `rules` (administrator-only: expressions hold bank-text fragments, which D29 keeps from read-only users).
     - **A confirming rule is a sensitive write** (point 19), because it can confirm payments without a person (D9). Sensitive writes are creating a rule with `confirming: true`, changing `confirming` to `true`, and changing `expression`, `purpose` or `priority` of a rule that is confirming, or enabling or unarchiving one. Those writes are not exposed through MCP (point 25). Creating and editing non-confirming rules, and turning `confirming` off, are ordinary `rules:write` writes.

### 4. Representation and OpenAPI shape

9. Every settings resource follows ADR-0011 and ADR-0015:
   - `GET` returns the **effective** values as top-level members with the configuration types (durations as strings with a unit, enums, lists), plus read-only `version`, `updated_at`, `sources` (a map from member to `default`, `api`, `captured` (the reporting zone only, point 6a) or one of the configuration layers), `pinned` (the pinned members) and `apply_state` (point 17). `sources` reports the configuration layers by the loader's `config.Layer` names, so a variable from the real environment is `environment` and one from `.env` is `dotenv` (the loader's own labels stay `env LEDGER_X`; the layer is what the API shows).
   - `PATCH` is `application/merge-patch+json` with `If-Match` (or `version` in the body); `null` removes the stored value, so the member falls back to configuration or the default. Read-only members in a patch are 400. An empty patch changes nothing and keeps the version (ADR-0017 rule).
   - `DELETE` on a singleton or keyed object needs `If-Match` and resets every unpinned member to its default (the Terraform destroy of a settings resource).
   - A singleton or keyed object **always exists** for the API: Terraform creates it by reading it and patching (adopt), and imports it by its group name. Its `setting_groups` row is created on first write. Until then `GET` synthesises the representation with `version: 1` from the effective configuration. The first `PATCH` (or `DELETE`) must carry `If-Match: 1`, and the service inserts the row with version 2 inside the write transaction; a concurrent first write loses on the unique `name` and gets 409 `version_conflict`. `DELETE` without a row changes nothing and keeps version 1.
   - **Write-only secrets**: a member such as `client_secret` is `writeOnly: true` in OpenAPI 3.1 and is never returned. Its read-only companions are `client_secret_set` (bool), `client_secret_set_at` and `client_secret_source` (`api`, `environment`, `dotenv`, `file`, or absent). Writing `null` clears a stored secret. A secret's value is never compared, hashed into a response or echoed in an error.
   - `GET /api/v1/settings` lists the groups with version, `updated_at` and whether anything is pinned. `GET /api/v1/settings/deployment` (grant `settings:read`) returns the deployment settings of point 2 with their sources; secrets as `set`/`unset` only. It is the read-only view Terraform and the UI use for them.
   - Errors: field problems are 400 `validation_failed` with per-field errors using the configuration key names; a combination that breaks a cross-field rule (for example `password.enabled=false` without usable OIDC, point 19a) names every field involved. New codes: `setting_pinned` (409), `secret_unreadable` (409, point 12) and `reclassification_required` (409, point 6a); S5 added `passwords_required_for_credential_change` (409, point 19a).
   - Access is declared, not hidden in handlers. Today the root-token rule is a hand-written call (`refuseUnlessRootToken`, `internal/httpapi/users.go`) and the OpenAPI parity check in `internal/httpapi/openapi.go` compares only `x-ledger-access`, `x-ledger-recent-auth` and `x-ledger-during-enrollment` with the route. S2 adds the declarative mode of point 19 and its `x-ledger-root-token` extension to that check.

### 5. One validation, one effective configuration

10. The effective runtime configuration **is `config.Config`**. The loader gains the stored layer between the defaults and YAML (two phases at startup: load configuration, open the database, read the stored layer, merge, validate the whole). Every API write builds the would-be effective configuration from the stored values plus the patch, runs the **same** validation that `ledger config check` and startup run (ADR-0004 rules, including the cross-field and network checks), and only then commits. So the API, the CLI, Terraform, MCP and the configuration files accept exactly the same values, and `config.example.yaml` stays the reference for every key (each key's description says whether it is a runtime setting).
11. **Startup with invalid stored settings** (for example after an upgrade tightened a rule) is refused with a message naming the group and the host command that fixes it. New host commands, which open the database directly and so need the server stopped (instance lock, ADR-0019): `ledger settings show [group]` and `ledger settings reset <group> [--key k]`, both audited with actor `system`. `ledger config check` shows the stored layer and the source of every key when the database is readable.

### 6. Secrets in the database

12. A secret written through the API is sealed with the ADR-0030 sealer (`auth.NewKEKSealer`, `internal/domain/auth/seal.go`: AES-256-GCM, a key derived from the KEK with HKDF-SHA256, the format `v1.` + base64url(nonce || ciphertext)) and stored in `integration_secrets` (`owner_type`, `owner_key`, `secret_name`, sealed value, `set_at`, `set_by`).
    - **Key per purpose.** The HKDF info names the owner type, following `TOTPPurpose = "ledger totp secret v1"`: `ledger integration secret v1 setting_group`, `... v1 decision_provider`, `... v1 bank_application`. A key derived for one purpose never opens another purpose's values.
    - **Bound to its row.** The AAD is `owner_type|owner_key|secret_name`, for example `setting_group|oidc|client_secret` or `bank_application|<application id>|private_key`. The owner key is the stable key (the bank application's ULID, never its name, which can change). A sealed value copied to another row or another owner, or restored into the wrong row, does not open. TOTP keeps its AAD (the user id).
    - **Unreadable.** A value that does not open (`Open` returns `ErrUnsealable`: a GCM authentication failure, a wrong prefix or bad base64) is reported, never skipped: the owning resource shows `<name>_set: true` with `<name>_state: unreadable`. An operation that needs it fails with 409 `secret_unreadable`, and the component reports `apply_state: failed` (point 17). Nothing falls back to another source silently. Startup is not refused for an unreadable integration secret, so the person can still replace it through the API.
    - **KEK changes.** Ledger has no KEK rotation (ADR-0030), and the `v1.` format carries no key id. S2 adds a host command, `ledger settings reseal --old-kek-file <path>`. It runs with the server stopped (instance lock, ADR-0019), opens every integration secret with the old KEK, seals it again with the configured one in one transaction, and audits `integration_secret.resealed` (count only). It is safe to run again: a value that already opens with the configured KEK is skipped, and if any value opens with neither the old nor the new KEK, the whole run is refused with nothing changed, listing the owners and secret names (never values). A reseal does not bump the owner's `version`, because the secret's value did not change; the audit entry is the record (point 23's version bump applies to writes through the API). Without it, every integration secret must be written again after a KEK change. The command covers integration secrets only. TOTP secrets keep the ADR-0030 behaviour: recovery codes or `ledger auth reset-2fa`.
    - Loaded secrets are registered with the log redactor.
13. A secret given in the configuration pins that secret: **pinned means the secret's environment variable or its `*_file` key is set.** The API shows the source (`environment`, `dotenv` or `file`) and refuses to write it (409 `setting_pinned`).
    - Today the merchant-enrichment key and the Pulse credentials exist only as file paths (`merchants.enrichment.remote.api_key_file`, `events.pulse.creds_file`, `events.pulse.ca_file`; `.env.example` has only their `*_FILE` variables). The API needs a value to hold, so the tasks add new `config.Config` fields: `merchants.enrichment.remote.api_key` (secret, environment only, like the decision provider keys; S4), `events.pulse.creds` (secret, environment only; S6) and `events.pulse.ca_pem` (not secret; S6). Each new secret field and its `*_file` key are mutually exclusive, as for the existing pairs (`resolveSecretFiles`, `internal/config/validate.go`). The Pulse client then takes the credentials and CA from memory instead of reading the files itself.
14. Banking credentials are never collected: the only bank-related secret is the provider **application's** private key, which belongs to the operator's Enable Banking application, never a bank login.

### 7. Live apply

15. A settings service owns an immutable snapshot of the effective configuration (an atomic pointer). After a write **commits**, it builds and publishes the next snapshot and notifies the components that subscribed to the groups that changed. Requests in flight finish with the snapshot they started with.
16. Every runtime setting applies without a restart. Each component task implements its own reconfiguration: the refresh scheduler and rate service take new intervals at their next tick; sign-in limits, session timeouts and `require_2fa` apply from the next request (a shorter timeout ends sessions that are already older; a longer one never extends a session past what it was issued with); the OIDC verifier, the Enable Banking adapter registry, the Pulse publisher (reconnect), the decision providers and the remote merchant source are rebuilt from the new snapshot.
17. A rebuild that fails after the commit (for example OIDC discovery unreachable) does not roll the setting back: the group reports it in its read-only `apply_state` (`applied`, `failed` or `restart_required`, with an error code and time, never a value), where a component already has a status (rates status, bank connection state) it shows there too, the previous working instance is not kept, and the UI shows the component as failed. Readiness still gates only on the database (D17); Ledger has no general integration status endpoint today, and this ADR does not add one. `restart_required` (added in S1a) means the value is stored and valid but its group has no live consumer yet, so it takes effect at the next start. It lasts only until that start: the next `Open` reports `applied` again. S1 and each group task remove the state for a group once the group has a live consumer. Validation (point 10) refuses everything it can check offline beforehand.

### 8. Grants, recent authentication and the root token

18. Three new resources in the vocabulary (ADR-0021), all administrator-only, each with `read` and `write`: `settings` (application, planning, authentication and operational groups), `integrations` (everything that sends data out or holds an integration secret: bank applications, decision providers, tasks and consents, merchant enrichment, Pulse), and `rules`. Read-only users see none of them; the effects they need (a converted total, a freshness badge) keep coming through the feature that shows them. The existing `rates` resource (FX2c, ADR-0048) is unchanged: it reads the cached rates and asks the provider for fresh ones. Configuring the rate provider (the `rates` group) is `settings`. Existing routes keep their grants, for example `connections:read` on the bank-application reads (point 8).
19. **Sensitive writes** (the "Sensitive" column of point 8, every write-only secret, every egress URL, every consent, and the confirming-rule writes of point 8) need, from a session, a recent sign-in (the existing re-authentication window, `auth.session.reauth_window`), and from a token, **the root token of the root account** (the D25/D32 rule; others get 403 `root_token_required`). Reason: these writes can weaken sign-in, redirect bank or identity traffic to another server, or widen what leaves the process; a leaked ordinary administrator token must not be enough. Control accepted this rule.
    - **Mechanism (S2).** `Access` gains a declarative root-token mode next to `WithRecentAuth`, checked before the handler runs, with the same test as `refuseUnlessRootToken` (a token principal without `CanCreateTokens`). Routes whose every write is sensitive declare it, and their OpenAPI operation carries `x-ledger-root-token: true`. Routes where only some members are sensitive (`banking`, `rates`, rules) declare `x-ledger-root-token: members` with `x-ledger-sensitive-members` listing them, and the handler applies the same check when a patch names one. The same member rule applies to a `DELETE` of such a group: a `DELETE` that resets a stored sensitive member (for example a stored `redirect_url` or `base_url`) is a sensitive write, needs the root token or recent sign-in like any other, and is not available through MCP (point 25); a `DELETE` that resets only non-sensitive members is an ordinary write. Recent authentication follows the same member rule as the root token on these routes. Because the requirement depends on the request, `x-ledger-recent-auth` is false on mixed routes, and `x-ledger-sensitive-members` covers both checks (root token and recent authentication). The OpenAPI parity test in `internal/httpapi/openapi.go` gains both extensions and compares them with the route's declared access and the settings registry. The existing conditional call sites (`users.go`, `sessions.go`) stay as they are.
    - **Sequencing.** Until S2 lands, the generic PATCH and DELETE of S1 refuse every sensitive member as not writable (400 `validation_failed`, "not writable through the API yet"), with a test. So no sensitive group becomes writable without its gate.

19a. **No lock-out.** `internal/config/validate_oidc.go` only checks that `auth.password.enabled=false` comes with `auth.oidc.enabled=true`, and that is configuration alone: with provisioning off and nobody linked, nobody can sign in. An API write that turns password sign-in off, or that changes the effective single sign-on (enabled, issuer, client credentials, provisioning) while it is off (S5; scope amended 2026-11-28 by control decision C-S5-guard-scope), is accepted only when OIDC is **usable**:
    - the effective `oidc` group is enabled and passes validation;
    - the acting person has an OIDC identity linked for the effective issuer (a token acts as its owning user). Provisioning does **not** count (amended 2026-11-28, control decision C-S5-19a-provisioning, from review R200 F1): it gives an unknown identity a new read-only account, so an administrator who moved single sign-on to an issuer they are not linked for would keep no administration rights;
    - discovery against the effective issuer succeeds, inside the request, before the commit;
    - and from a session, the recent authentication behind the write is an OIDC sign-in, not a password check. The password that is about to be disabled cannot authorise its own removal when nothing else would be left. Today `sessions.method` records only how a session started. Two routes re-authenticate: `POST /auth/reauthenticate` (a password check) and `POST /auth/oidc/reauthenticate` (ADR-0033; `Service.ReauthenticateOIDC` calls `store.MarkAuthenticated`, which records the method only in the audit detail, not on the session). S5 stores the method in `MarkAuthenticated` for sign-in, password re-authentication and OIDC re-authentication, so the lock-out check accepts a recent `oidc` sign-in or an OIDC re-authentication, and nothing else.
    - **Proof after a credential change** (amended 2026-11-29, control decision C-S5-rotation-proof, from review R200b F-A): a write through the API that changes a credential member stamps the `oidc` group with the time and the keys (`settings` table, key `credentials_changed:oidc`, written in the write's transaction; internal, in no representation). A later write that turns password sign-in off, or changes the effective single sign-on while it is off, needs an OIDC authentication by the caller later than that stamp: a session's own authentication time (it must already be an OIDC one), or for a token the latest OIDC-authenticated session of its owner (`sessions.authenticated_method = 'oidc'`). Otherwise 400 naming `auth.password.enabled` and the changed keys. The rotation's step "sign in with the new credentials" is therefore enforced, not advice; it is checked again inside the write transaction. Credentials changed outside the API carry no stamp.
    - A write that fails any of these is 400 `validation_failed` naming the fields involved. The environment break-glass (point 7) and `ledger auth recovery-sign-in` stay the way back.
    - Writes that cannot change who can sign in (timeouts, limits, `require_2fa`, the provider's display name, the clock skew) are not checked, so an outage of the provider does not block them, and turning password sign-in back on is never checked (C-S5-guard-scope).
    - **Client credentials** (amended 2026-11-28, control decision C-S5-credentials, from review R200 F2): discovery cannot tell whether the provider accepts `client_id`, `client_secret`, `redirect_url` or `scopes`, so while password sign-in is off a write that changes any of them is refused with 409 `passwords_required_for_credential_change` (naming the keys). Only a write that leaves password sign-in on escapes it; `password.enabled` is in the `auth` group and the credentials in `oidc`, so in practice the rotation is: turn password sign-in on, change the credentials, sign in or re-authenticate with single sign-on to check them, then turn password sign-in off (which runs this check). This is the known limit of the check: it proves the provider answers, not that it accepts the client.
20. **Audit** (ADR-0025, same transaction as the change): `settings.updated` and `settings.reset` (group, field names), `integration_secret.set`, `integration_secret.cleared` (owner, secret name) and `integration_secret.resealed` (count), `bank_application.created`, `.updated`, `.deleted` (name, mode, field names), `decision_provider.updated`, `decision_task.updated` (field names), the existing `decision_consent.granted`/`revoked`, `rule.created`, `.updated`, `.archived`, `.deleted`. Details carry names, never values (a value may be a URL with a token in it, or a secret). The existing `settings.reporting_timezone_changed` keeps its from/to, is still raised with actor `system` when configuration changes the zone at startup, and is now also raised with the person's or token's identity for an API reclassification (point 6a). Token writes are also covered by `token.write_used`.
21. There is no separate revision table: the audit log keeps who changed which fields when. Control accepted this. A value history would be a later addition (it needs a rule for which values may be kept).

### 9. Storage and migrations

22. One forward-only migration in S1a adds `setting_groups` (ULID `id`, unique `name` checked by pattern (`reporting`, `decision_tasks.categorisation`, ...), `stored` JSON with `json_valid` and only the members set through the API, `version`, `created_at`, `updated_at`). There is one row per singleton group and keyed object, created by Go on its first write (point 9). Migrations are SQL only (`internal/store/migrate.go` runs `m.SQL`, with no Go step per migration), so the migration creates the table and no rows. It follows the versioned convention, so `TestMutableTablesAreVersioned` covers it. The captured reporting zone **does not move**: it stays in the `settings` row that `reporting.Resolve` writes in its own transaction (point 6a), and the `settings` entry in `unversionedTables` stays true. In S3, `Resolve` reads the API `timezone` member from `setting_groups` in the same transaction.
23. S2 adds `integration_secrets` (listed in `unversionedTables`: its owner carries the version, and every secret change bumps it). S7 adds `bank_applications` (versioned). S9 adds a migration for consent attestations: `decision_consents` (migration `0031_decision_providers`) has no attestation column, and its trigger `decision_consents_only_revoked` allows only revocation. The migration adds `attestations` (a JSON array, default `[]`, `json_valid`), and drops and recreates the trigger so attestations are frozen like the other granted members. Rules are X2b's migration.

### 10. Client, CLI, MCP and Terraform parity

24. **Client and CLI** (ADR-0032): every new operation gets a `ledgerclient` method in the task that adds the route (the client's contract test already fails otherwise), and a CLI command: `ledger settings list`, `get`, `set` and `reset <group>` (`set key=value ...`, secrets from `--<name>-file` read on the client machine or from standard input, never a flag value), `ledger bank-applications ...`, `ledger decision-providers ...`, `ledger decision-tasks ...`, `ledger decision-consents ...`, and `ledger rules ...` (X2b).
25. **MCP** (ADR-0038): read tools for every group and object (secrets appear only as set/unset); write tools for `reporting` (a reclassification still needs `reclassify: true`, point 6a), `banking` (without `redirect_url` and `base_url`), `rates` (without `base_url`), `logging`, and rules **without their sensitive writes**: MCP can create and edit non-confirming rules and turn `confirming` off, but cannot create a confirming rule, turn `confirming` on, or change a confirming rule (point 8). **No MCP write tools for the sensitive writes** of point 19 (authentication, OIDC, integrations, secrets, consents, egress URLs, confirming rules): the requirement asks for the *applicable* MCP operations, and a model-driven client is exactly where a prompt-injected change to sign-in, data egress or automatic payment confirmation must not be one call away. A destructive hint is only advice to the client, so the server refuses these writes from MCP whatever the client does. Control accepted this, with the confirming-rule extension.
26. **Terraform** (in terraform-provider-ledger, after the go-ledger pin moves; ADR-0005 B1): one resource per singleton group (`ledger_settings_reporting`, `ledger_settings_auth`, ...; destroy resets), `ledger_decision_provider`, `ledger_decision_task` (destroy resets), `ledger_decision_consent` (replace on change, destroy revokes), `ledger_bank_application`, `ledger_rule`, and a `ledger_deployment_settings` data source. Secrets use `*_wo` with `*_wo_version`; a pinned member is reported as a plan-time error, not as drift.

## Why

- **Configuration pins** rather than the database winning: existing deployments, container setups and the generated examples keep their meaning; the operator always has a path back that needs no working sign-in; and a conflict is explicit (409 with the source) instead of a value silently ignored. Rejected: the database wins (an environment variable would silently stop working); one home per key with keys removed from YAML (breaks every existing deployment and the "YAML, environment and .env configuration" requirement for those keys).
- **`config.Config` as the effective model**: one set of types, defaults, descriptions and validators, so the API cannot accept what startup would refuse and the example file remains the single reference. Rejected: a parallel settings schema (two validations drift).
- **A JSON document per group** rather than typed columns: settings are not financial facts; their rules already live in the configuration validators and are needed there anyway; a key added to `config.Config` needs no migration. The JSON holds only API-set members, so defaults can change between versions.
- **Sealed secrets in the database** next to environment and file secrets: D18 requires secrets to be write-only through the provider, which needs somewhere to write them; the TOTP sealing already exists and is tested.
- **No host paths through the API** and the network-bound keys staying in configuration: these are the exceptions where the API itself would become the attack surface.
- **Root token for sensitive writes**: consistent with D25/D32/D34; Terraform runs with the root token anyway (ADR-0005 point 4).

## Consequences

- Terraform B1 is unblocked group by group; every new route also lands in the client, the CLI and the OpenAPI document, and the coverage table in the provider's ADR-0005 must be re-derived when the pin moves.
- Startup reads the database before the configuration is final; tools that only parse configuration (`config env`, example generation) do not.
- Every component that consumes a runtime setting must handle live change. That is the main cost and the main source of review findings; each task owns its component's test of a change applied without a restart.
- A KEK change now affects integration secrets as well as TOTP. S2 updates the `kek.value` description (today it mentions only TOTP secrets) and adds **new** text to `docs/backup-restore.md`, which has no KEK text today: a backup carries sealed TOTP and integration secrets but not the KEK; restoring it on a host with a different KEK leaves them unreadable; keep the KEK stored safely and apart from the backups; after a KEK change, run `ledger settings reseal` with the old KEK or write the integration secrets again (TOTP: recovery codes or `ledger auth reset-2fa`).
- The reporting zone keeps today's startup behaviour (point 6a). The new behaviour is that an API change of the zone needs an explicit `reclassify`.
- Live apply of the reporting zone is a redesign of `reporting.Service` and its consumers, not wiring. S3 is sized for it.
- Not decided here: nothing. L7 keeps the review UI and the decision settings screens; X3 keeps the TypeSafe consent texts; X2b keeps the rule language and engine.

## Implementation notes (S1)

Choices of the S1 implementation where the text above left room:

- **Both grants.** The generic routes are declared `settings:read` and `settings:write`, because a route has one declared access. A group of the `integrations` grant (`merchant_enrichment`, `pulse`) additionally needs `integrations:read` or `integrations:write`, checked in the handler, and the list shows it only to callers that hold it. Every member of those two groups is sensitive, so until S2 only reads matter. S2 may replace this with an "either grant" access rule when it adds declarative access.
- **Flat member names.** Members keep their registry names as top-level members, dotted names flat (`refresh.interval`), so a validation error and a merge patch name the same thing as the configuration key.
- **Lists and DELETE.** `GET /settings` and `GET /settings/deployment` return one page (`items`, `next_cursor` null): the sets are fixed. `DELETE` returns 200 with the group after the reset.
- **Singleton groups only.** `/settings/{group}` serves singleton groups. Keyed objects (decision providers and tasks) are served at their own paths by S8 and are 404 here.
- **Reserved codes.** `secret_unreadable` and `reclassification_required` exist in the error enumeration, the client and the OpenAPI document; S2 and S3 raise them.
- **Deployment view.** Secrets, `*_file` paths and the Enable Banking application identifiers are shown as `set`/`unset` only.

## Implementation notes (S2)

Choices of the S2 implementation (sealed secrets and the sensitive-write gate) where the text above left room:

- **Either grant on the group routes.** S1's "both grants" is replaced: `GET /settings` and `GET /settings/{group}` declare `settings:read|integrations:read`, `PATCH` and `DELETE` declare `settings:write|integrations:write` (`httpapi.RequiresAny`, shown in `x-ledger-access` joined by `|`). The handler then requires the group's own grant only (points 8 and 18): an integrations-only token reaches `pulse` but not `auth`, a settings-only token does not see `pulse`, and the list shows each caller only the groups it can read. `GET /settings/deployment` stays `settings:read`.
- **Gate shape.** `Access.WithRootToken()` (every write; it must be declared with `WithRecentAuth()`) and `Access.WithSensitiveMembers(map)` (by member) carry the declarations; `Server.SensitiveWrite(r, what)` is the one check, reusable by X2b, S7 and S9. For `/settings/{group}`, `x-ledger-sensitive-members` is an object from group name to member names (an array serves a route without a varying parameter); the parity check compares both extensions with the route, and the route's map is built from the registry, which a test pins. MCP is recognised by the request's provenance (the in-process marker or `X-Ledger-MCP-Tool`), as for `via`; a direct call with the root token is not MCP.
- **DELETE.** The check runs inside the write transaction on the stored state the reset sees (`Service.ResetChecked`), so a reset is judged sensitive by what it actually removes. A reset also clears unpinned stored secrets (a secret's default is unset), audited `integration_secret.cleared`.
- **Secret companions.** `<name>_state` (`ok` or `unreadable`, absent when unset) joins `_set`, `_set_at` (when the stored value was written; null for a configured one) and `_source`. `sources` and `pinned` include secret members, so a secret pinned by its variable, `.env` or its `*_file` key shows as pinned and is refused with 409 `setting_pinned`.
- **Where `secret_unreadable` is raised.** A write to a group whose effective configuration needs one of its stored secrets that does not open (for example a change to `oidc` while OIDC is enabled with an unreadable client secret) is 409 `secret_unreadable`. Components read secrets through `Snapshot.Secret`, which returns the same error, so the group tasks (S4 to S8) raise it for their operations. At start the group's `apply_state` is `failed` with code `secret_unreadable`; validation problems of an unreadable secret are set aside so startup is not refused.
- **Storage.** `integration_secrets` (migration `0034`) keeps `set_by_kind`, `set_by_user` and `set_by_token` for `set_by`. The keyed `decision_providers.*` objects use the owner type `decision_provider` and the provider as the owner key; their routes are S8's.
- **Reseal.** `ledger settings reseal --old-kek-file` writes its audit entry (`integration_secret.resealed`, target `integration_secrets`) only when it resealed something; a run that finds everything current changes nothing.
- **Known limit (not changed here).** `ledger serve` validates the configuration it loads before the stored layer is read, so a configured setting that needs an API-stored value (`LEDGER_AUTH_OIDC_ENABLED=true` with the client secret stored only through the API) is refused at startup. Enabling OIDC through the API as well, or configuring the secret, works. Tracked for S5.

## Implementation notes (S7)

Choices of the S7 implementation (bank applications) where the text above left room:

- **Table and key.** Migration `0037_bank_applications` (numbered after S5's `0035` and S9's `0036`, see C-mig-0035) holds `id`, `name`
  (unique), `provider`, `mode`, `environment`, `app_id`, nullable `base_url`, `enabled`, `public_key_sha256` and the versioned-table
  columns. The private key is only in `integration_secrets` (owner type `bank_application`, owner key the ULID, name `private_key`).
  Deleting an application removes its sealed key in the same transaction.
- **Fingerprint.** `public_key_sha256` is the SHA-256 of the DER SubjectPublicKeyInfo, as lower-case hex. It is stored with the row
  so it stays visible when the key does not open. For a configured application it is computed from the loaded key.
- **Every write is sensitive.** The three write routes declare `Requires(integrations:write).WithRecentAuth().WithRootToken()`
  (`x-ledger-recent-auth: true`, `x-ledger-root-token: true`), because every member (the key, the address, the application id)
  moves bank traffic or credentials. Reads stay `connections:read`.
- **Apply state per application.** The adapter registry is rebuilt after the commit (the `bankingLive` of S3b, through
  `Reload`). A stored application that cannot be built is left out and shown `failed` (`secret_unreadable`, `adapter_rebuild_failed`,
  `name_conflict`) without failing the others; the whole set failing (the configured applications, or reading the stored rows) keeps
  S3b's rule: no previous adapter is kept and the state is sticky until a rebuild succeeds. The banking group reports `failed` only for the whole-set case.
- **Enabled defaults to true** on create (the configuration slot defaults to false): an application someone just added is meant to
  be used, and nothing contacts Enable Banking until a connection is started.
- **Identity is frozen while connections exist.** Besides the rename and delete rules of the ADR, `mode`, `environment` and `app_id`
  cannot change while a connection records the application (409 `conflict`): a connection records the mode, environment and
  account access it was made with, and a different application id would orphan its provider session. Replacing the key, changing the
  address and enabling or disabling stay allowed. **Open question for the operator:** whether a key or application-id replacement should
  also require the connections to be reconnected.
- **Configured applications show less.** They have no `id`, `version` or `app_id` (the application identifiers are config-only, as
  in the deployment view), and `base_url` is null (they use the shared one).
- **Disconnected display.** A connection whose application is not in force (disabled, or no longer configured) is shown as `disconnected` (with its accounts) in the connection routes, without changing the stored status or any stored fact; the bank-connection scheduler already reports it as `no_provider`. The month view and outlook keep reading the stored facts and show it stale by the usual `banking.stale_after` rule, not at once.
- **Names that connections already record (C-S7-name-adoption).** A connection records the application's name, so a create, or a rename
  to a new name, counts `bank_connections.application = <new name>` in the same transaction. Above zero, the write is allowed only when
  the application's mode and environment equal those the connections recorded (connections record no application id, so that is the
  whole check), and it also writes `bank_application.adopted` with the connection count; otherwise it is refused with 409
  `bank_application_name_in_use` and nothing is written. Without the rule a new application could silently take over connections made
  through another kind of application (a sandbox or restricted one standing in for a production one).
- **Audit details.** Application events carry the `name`, `previous_name` (on a rename), `mode` and `environment` (and `connections` on
  adoption): identifiers and enums only. They never carry the key, the address (`base_url`) or the `app_id`: the key and the address
  are credentials or egress values, and the application id identifies the person's account at the bank provider; the log is read by
  people and tokens with less access than the writer. The field names changed are enough to tell what was edited.
- **Scheduler wiring.** `bindBanking` attaches the scheduler to the live registry when it is bound (not at the first banking-group write),
  so an application write reaches the scheduler's provider map straight away.
- **Not exposed through MCP.** No MCP tool writes an application (sensitive); the existing read tool lists the applications with the new members.

## Implementation notes (S8)

Choices of the S8 implementation (decision providers and tasks) where the text above left room:

- **Routes.** `GET`, `PATCH` and `DELETE` on `/api/v1/decision-providers/{provider}` and `/api/v1/decision-tasks/{task}` are served by the same handlers as `/settings/{group}` (the registry groups `decision_providers.*` and `decision_tasks.*`, which `/settings/{group}` still answers 404). Two list routes (`GET /decision-providers`, `GET /decision-tasks`: name, version, last write, pinned, apply state) are added so a client does not have to guess the fixed set; point 8 names only the item routes.
- **Every write is gated up front.** All members of both objects are sensitive, so PATCH and DELETE declare the root-token mode (`x-ledger-root-token: true`, `x-ledger-recent-auth: true`) instead of the members mode, and a DELETE needs the root token even when nothing is stored: resetting a task or a provider changes what leaves the process. Reads need `integrations:read`.
- **Audit actions.** `decision_provider.updated` and `decision_task.updated` (point 20) carry the same details as `settings.updated` (`group`, `fields`). A reset keeps `settings.reset`, and a key write or clear is `integration_secret.set` or `.cleared` (owner type `decision_provider`). A patch that changes only the key records no `decision_provider.updated`: no ordinary member changed.
- **Live rebuild.** One subscriber on every provider and task group rebuilds the decision service and the decision trigger from the new snapshot (`bindDecisions`, `buildDecisionsFrom`). A failed rebuild stores no instance (point 17) and reports `provider_unavailable` (no adapter for an enabled task's provider in this build: TypeSafe only, since OpenRouter L2 is built in; L5 adds it) or `secret_unreadable`. Decision C-S8-adapter-validation (R201 F1): a task write naming such a provider is refused with 400 `validation_failed` naming `decisions.tasks.<t>.provider` (or `.fallback`), through `settings.Options.CheckWrite`, which `cmd/ledger` fills with the built-in adapter list (`checkDecisionWrite`); it runs for writes only, never at Open. As a backstop, startup treats a stored-layer `provider_unavailable` like `secret_unreadable`: it warns, starts with the decision tasks off, marks the task groups failed (`Service.MarkFailed`) and never exits; a configuration-layer provider without an adapter still refuses to start.
- **Unreadable keys.** A task write is accepted while a key it uses is unreadable (the key belongs to the provider group, so point 12's refusal of a write the group "needs" does not apply); the rebuild then fails with `secret_unreadable`. Startup logs a warning and starts with the tasks off, never refusing to start.
- **Ordering.** The provider's key must be written before a task that uses it is enabled, and a key in use cannot be cleared: the whole would-be configuration is validated as for any write.
- **Command line.** `ledger decision-providers` and `ledger decision-tasks` (`list`, `get`, `set`, `reset`). The key comes from `--api-key-file` or `--api-key-stdin`, `--clear-api-key` removes it, and a command-line value for `api_key` is refused (this is the first secret flag of point 24's `set`; the generic `ledger settings set` still has none).
- **Not done here.** MCP read tools (task S10), the Terraform resources (TS3) and the decision settings screens (L7).

## Implementation tasks

One worker each, in go-ledger unless marked. "Sensitive" means point 19 applies.

| ID | Task | Depends on |
| --- | --- | --- |
| S1a | Core model: `setting_groups` migration (table only); stored layer in the loader between defaults and YAML; `Result.Sources` kept, with `dotenv` split from `EnvLoaded`; settings registry (groups, members, sensitive members); settings service with the snapshot, subscriptions and `apply_state`; write path that validates the whole would-be `config.Config`; synthesised v1 and insert-on-first-write. | none |
| S1 | Core API: `GET /settings`, `/settings/deployment`, generic group GET/PATCH/DELETE that **refuses sensitive members until S2**; grants `settings`, `integrations`, `rules`; codes `setting_pinned`, `secret_unreadable`, `reclassification_required`; audit actions `settings.updated`/`.reset`; client methods; precedence documented in the configuration docs and key descriptions; the `logging` group live end to end as the first consumer. | S1a |
| S1b | `mcp` group live (rate limiter and endpoint switch); `ledger settings` CLI (list, get, set, reset); host `ledger settings show`/`reset` with the instance lock; startup refusal for invalid stored settings; `config check` showing the stored layer. | S1 |
| S2 | Sealed secrets and the gate: `integration_secrets`; per-purpose HKDF labels and AAD `owner_type\|owner_key\|secret_name`; unreadable state and 409; write-only OpenAPI pattern and companions; redactor registration; pinning by environment, `.env` or `*_file`; host `ledger settings reseal --old-kek-file`; `kek.value` description and new KEK text in `docs/backup-restore.md`; declarative root-token access with `x-ledger-root-token` (and `x-ledger-sensitive-members`) and its parity test; recent-auth and root-token gate on sensitive members, lifting S1's refusal; sentinel-secret tests over responses, logs, audit and errors. | S1 |
| S3 | `reporting` group and the **reporting-service redesign** for live apply: `captured` source, `Resolve` reading the API value and keeping today's overwrite (point 6a), `reclassify` and `reclassification_required`, audit with the actor's identity, `ledger settings reset reporting --reclassify`; the matcher, API handlers and every other consumer of the zone read it per operation; tests of a live zone change, including the two startup scenarios of point 6a (configured zone equal to the captured zone while an API zone differs: overwrite, audit and API member removed; configured zone removed afterwards: no API zone resurfaces). Larger than the other group tasks. | S1, S1b |
| S3b | `banking` group: scheduler intervals, cooldown, backoff, consent TTL and staleness applied live; `redirect_url` and the shared `banking.enable_banking.base_url` behind the gate. | S1, S2 |
| S4 | `rates` and `merchant_enrichment` groups: rate service and remote merchant source rebuilt live; new `merchants.enrichment.remote.api_key` field, write-only through the API. | S1, S2 |
| S5 | `auth` and `oidc` groups: live sign-in limits, sessions and `require_2fa`; OIDC verifier rebuild; `client_secret` write-only; the usable-OIDC check of point 19a, including recording the method of the most recent authentication in `MarkAuthenticated` (sign-in, password and OIDC re-authentication) and discovery before commit; tests that the environment break-glass still works. | S1, S2 |
| S6 | `pulse` group: new `events.pulse.creds` and `ca_pem` fields, client fed from memory; live reconnect; `creds` write-only; nothing recorded while off (existing rule). | S1, S2 |
| S7 | Bank applications: `bank_applications` table, name-addressed CRUD with ULID member, configured slots read-only, per-application `base_url` defaulting to the shared key, disabled applications listed and refused for new connections, `connections:read` on reads and `integrations:write` on writes, `private_key` write-only with `public_key_sha256`, rename/delete rules against connections, adapter registry rebuilt live, both modes tested offline with test doubles. | S1, S2, S3b |
| S8 | Decision providers and tasks (the settings half of L7): keyed objects, ADR-0060 validation, `api_key` write-only, decision service rebuilt live. | S1, S2 |
| S9 | Decision consents API (shared with L7/X3): migration adding `attestations` and recreating the revoke-only trigger; grant, list, revoke; fields and attestations; person-only actor enforced in the service. | S1, S2 |
| S10 | MCP tools for settings per point 25 (including the `alerts` group), with the parity test; rules tools without the confirming-rule writes. | S3, S3b, S4, X2b (and S8, S9 for their read tools) |
| S11 | Settings UI, general: admin Settings area for reporting, banking, rates, merchant enrichment, Pulse, MCP, logging and alerts (S11 owns the alerts screen; the alerts group is live when the alerts feature that consumes it lands, and reports `restart_required` until then): sources (including `captured`), pinned badges, secret set/replace/clear and unreadable state, pending-save and failed states, the reclassification confirmation. | S1b, S3, S3b, S4, S6 |
| S12 | Settings UI, sign-in and integrations: auth and OIDC (with the lock-out guard), bank applications. Decision settings screens stay in L7. | S5, S7 |
| X2b | Existing task, acceptance extended: the rules API of point 8 (collection, client, CLI, MCP without the confirming-rule writes, audit, grant `rules`, confirming writes sensitive). | S1 (for the grant), S2 (for the gate), X2 |
| L7 | Existing task, narrowed: review UI and decision settings screens on S8 and S9. | S8, S9, L6 |
| TS1 | terraform-provider-ledger: settings group resources (`reclassify` exposed on the reporting resource) and `ledger_deployment_settings` data source. | S1b, S3, S3b, S4, S5, S6 |
| TS2 | terraform-provider-ledger: `ledger_bank_application` (imported by name). | S7 |
| TS3 | terraform-provider-ledger: `ledger_decision_provider`, `ledger_decision_task`, `ledger_decision_consent`. | S8, S9 |
| TS4 | terraform-provider-ledger: `ledger_rule`. | X2b |

## Implementation notes (S1b)

- **Two `reset` commands, one name.** Points 11 and 24 both name `ledger settings reset <group>`: the host command (database, server stopped) and the API command (token). They are told apart by `--host`: `ledger settings reset <group> --host [--key k]` is the host command (the startup message prints exactly this), and without `--host` the command goes through the API. `show` is host-only; the other API commands are `list`, `get`, `set`, `deployment`. S3's `--reclassify` goes on both forms of `reset` (corrected in S3; see below).
- **Host `show` is audited too** (point 11 says both commands are): new action `settings.shown`, actor `system`, target the group or `*`, detail `group`. Both host commands exit 1 when the stored layer is (still) invalid.
- **Host reset is not validated first.** It removes stored members directly, pinned or not, so it works on an invalid layer; an empty row of a group this build no longer has is accepted at startup (it stores nothing).
- **`mcp` group.** The endpoint is always built; `mcpserver.Endpoint` switches it (404 while off, after token authentication, as before) and rebuilds its handler for a new request size, while the per-token buckets are kept across a change of rate and burst.
- **`config check`** reads the stored layer through `store.OpenReadOnly` (no lock, no migration, no file created), validates it with the same code as startup and prints it under the effective values.
- **Not done here:** secret flags for `set` (`--<name>-file`, standard input): no member is a writable secret until S2.

## Implementation notes (S3b)

- **Always-present scheduler.** The refresh scheduler is built whether or not `banking.refresh.enabled` is set, and its loop runs
  from start; `SetEnabled` makes it skip passes (and clears its status) while off, so a switch through the API takes effect at
  the next poll (`PollEvery`, one minute) with no goroutine started or stopped at runtime.
- **Live values by seam, not by restart.** `bankconnect.Service.Live` and `LiveProviders`, `outlook.Service.BankStaleAfterFunc`,
  `httpapi.Deps.BankStaleAfterFunc` and `bankimport.Scheduler.Configure/SetProviders/SetEnabled` read the snapshot's values
  per operation. The applier (`cmd/ledger/bankinglive.go`) is the only subscriber of the `banking` group.
- **Adapter rebuild.** Only a change of `banking.enable_banking.base_url` rebuilds the adapters (the configured applications
  and keys are deployment settings until S7). A failed rebuild empties the adapter set (point 17: the previous instance is not
  kept) and reports `apply_state: failed` with code `adapter_rebuild_failed`; the log names the key, never the address. The
  failure is sticky: any later write that changes a banking member retries the rebuild (even one that does not touch
  `base_url`), and the next that succeeds reports `applied` with the providers restored.
- **Decision C-S3b-baseurl.** `banking.enable_banking.base_url` is validated on every write and at load, whether or not an
  application is enabled: https (http only on loopback), no credentials, query or fragment, as for rates (S3 notes below).

## Implementation notes (S3)

Choices of the S3 implementation where the text above left room:

- **`--reclassify` on every write form.** `ledger settings reset reporting --host --reclassify` (host), `ledger settings reset reporting --reclassify` (API; it sends `{"reclassify": true}` as the `DELETE` body) and `ledger settings set reporting timezone=... --reclassify` (API; it adds `"reclassify": true` to the merge patch). This corrects the S1b note that put it on the host form only.
- **`DELETE` body.** The `DELETE` of a settings group takes an optional JSON body `{"reclassify": true}`, the reporting group only (400 elsewhere). It is the only way a `DELETE` carries the write-only member.
- **Refusal shape.** 409 `reclassification_required` has `field: reporting.timezone` and a `reclassification` object (`key`, `current`, `resulting`; IANA names) beside the message, so a client can show the confirmation without parsing text.
- **What counts as a change.** The service compares the effective zone before and after the would-be write: the configured or API value, else the captured zone. Setting the zone already in force, or removing an API zone equal to the captured one, needs no `reclassify` and records no zone change. A reclassified write records `settings.updated` (or `settings.reset`) and `settings.reporting_timezone_changed` (target `setting` / `reporting.timezone`, as for the startup change) in the write's transaction. The store now takes a list of events per write (`Change.Events`); an event that names its own target keeps it.
- **Host reset.** It needs `--reclassify` when it removes a stored API zone that differs from the captured row and no configuration layer sets the zone (with a pin the configuration decides the zone at the next start, so nothing is reclassified). The accepted reset is audited with actor `system`.
- **Startup order.** `reporting.Resolve` now runs before the settings service opens, because a configured zone removes the API member from `setting_groups`; the service then reads the stored layer as it is. The service gets the captured zone as its `captured` layer, under the built-in default.
- **Configured zone equal to the API zone.** The zone in force does not change, so there is no `reporting_timezone_changed` entry, but the captured row still takes the configured zone and the API member is still removed (`settings.reset`, actor `system`). Otherwise removing the configuration later would bring back an older captured zone, a reclassification nobody chose.
- **An API zone with nothing captured** (a database edited by hand) is captured at startup, so removing it later has a zone to fall back to instead of the host's.
- **Per-operation zone.** `calendar.ZoneFunc` is the seam: the payment, match and deferral stores take one (`WithZoneFunc`), `httpapi.Deps.Zone` is one, and each API request pins the zone in force when it starts into its context (`calendar.WithZone`), which the stores prefer. The outlook takes its zone and "today" from that pin; an automatic matching run after a bank refresh and an alert-detection pass each pin the zone they start with. "Today" of the other API routes and of the matching engine is read from the zone in force when it is asked, at the start of the operation.
- **Currency live too** (control decision C-S3-currency). `reporting.currency` is read per request by the outlook (default converted currency) and `GET /rates/status`. The rate refresh job is built whenever `rates.enabled`, asks `fx.RefreshJob.TargetFunc` for its target at the start of every cycle, stays idle (fetching nothing, refusing a manual refresh) while no currency is set, and is woken by `Retarget` when the currency changes. `refresh_available` in the rates status is true only while a currency is set. `TargetFunc` is the seam S4 reuses.

## Implementation notes (S9)

Choices of the decision-consents implementation where the text above left room:

- **Routes.** `GET` and `POST /api/v1/decision-consents`, `GET /decision-consents/{id}`, `POST /decision-consents/{id}/revoke`. Reads need `integrations:read`, grant and revoke `integrations:write` with the whole-route sensitive-write gate (`x-ledger-recent-auth: true`, `x-ledger-root-token: true`): recent sign-in from a session, the root token of the root account from a token, never MCP. **Revoking is gated like granting**, because point 19 says "every consent" and the gate is declared per route; ending a consent is the safe direction, so this is a candidate for relaxing (ask the operator). The list is oldest first by `granted_at` then `rowid` (a random ULID does not sort by creation within one millisecond), pages with a keyset cursor on that order, and filters on `provider`, `purpose` and `state` (`active` or `revoked`).
- **Migration `0036_decision_consent_attestations`.** Adds `attestations` (`TEXT NOT NULL DEFAULT '[]'`, `json_valid` and an array) and drops and creates `decision_consents_only_revoked` again with `NEW.attestations IS NOT OLD.attestations`, so attestations are frozen with the other granted members. Existing consents attested nothing, which is exactly `[]`. The fixture of version 35 holds consents of every shape (active, revoked, two at one instant written against their identifier order); the upgrade test checks the order, the empty attestations and the recreated trigger.
- **Attestation vocabulary.** Per provider, in `internal/domain/decisions/attestation.go`: `openrouter` defines `zdr_only` and `no_data_collection` (the two request settings of docs/research/openrouter-api.md and ADR-0071); no other provider defines any, so naming one is 400 `validation_failed`. They are the person's own statements: Ledger records and freezes them, cannot verify them, and does not treat them as proof. **Open question (operator):** a consent is not refused for lacking an attestation, and the decision service does not read them at run time. Requiring `zdr_only` for an OpenRouter consent, or other providers' attestations, needs its own decision.
- **Person-only grant.** `decisions.ConsentService.Grant` refuses any actor that is not a user, or a token acting as its owner, with `ErrConsentActor` (403): `system`, `anonymous`, a user or token actor without a user identifier. The schema still allows `granted_by_kind = 'system'`; tests pin the service against a fake and the real store (nothing is written, nothing audited). Revoking is not restricted by actor kind in the service.
- **Audit.** `decision_consent.granted` and `.revoked` gain the `attestations` detail (names, comma-separated); `fields` stays names. The `terms` text is never audited (a sentinel test checks the log and the audit table). New 409 codes `consent_exists` and `consent_revoked`.
- **Not in S9:** the MCP read tool (S10), a `ledger` CLI command, the Terraform resource (TS3) and the review UI (L7). The client has the four methods.

## Implementation notes (S4)

- **`rates` is rebuilt whole.** `ratesLive` (cmd/ledger/rates.go) holds the current `fx.Service` and `fx.RefreshJob`; a write builds
  new ones, stops and waits for the old job, then starts the new one. It implements the conversion and policy interfaces by
  forwarding, so the outlook, the rates routes and the provider gauge follow without being rebuilt. `httpapi.RatesDeps` and
  `httpapi.Deps` gained optional per-request functions (`RefresherFunc`, `IntervalFunc`, `MerchantSourcesFunc`) next to the
  static fields. The reporting-currency seam of S3 (`TargetFunc`, `Retarget`) is reused unchanged. A rebuilt service starts
  with an empty failure pause (an outage seen by the old service is forgotten).
- **The refresh job's run history survives a rebuild** (follow-up S4f). `fx.RefreshJob.Inherit` copies the last finished run, the last success and the last manual request to the new job while provider, source and base URL are unchanged, so `GET /rates/status` keeps `last_run` and `last_success_at`, the manual gap (`DefaultManualGap`) cannot be bypassed by writing a setting, and, when the last run succeeded, the new job's first scheduled cycle waits out what is left of the (new) interval instead of fetching at once (a write that only tunes the timeout fetches nothing). A changed source, base URL, or turning the provider off and on starts a new history. After a failed last run nothing is deferred. A manual refresh in flight on the old job when the write lands finishes with the old job and its result is not carried over.
- **Stall bound.** The apply runs under the settings write lock and waits for the old job goroutine, but only after cancelling its context; the provider client honours it, so the wait is bounded by that call's cancellation, not by a refresh or the provider timeout. A manual refresh runs on its request's goroutine, not the job's, but it shares the run semaphore with the job: a scheduled or retargeted cycle that comes due during a manual refresh waits for the semaphore only while its context lives (S4g), so cancelling the job releases it at once and a rebuild never waits for a manual refresh. The manual run itself finishes with the old job.
- **`merchant_enrichment` is rebuilt whole too** (`enrichLive`): the new service takes the old one's curated and learned
  sources, so only the remote source and its description change.
- **`merchants.enrichment.remote.api_key`** is a new secret field. The key file is now resolved by the configuration loader
  (as the OIDC client secret file is), so it pins the secret with source `file` and an unreadable or empty file is a
  configuration problem at load (before, only when the source was enabled; now whenever `api_key_file` is set). Setting both
  the variable and the file is refused.
- **Unreadable stored key.** Startup does not stop: the remote source stays off and the log names the key and the recovery.
  A write is applied only when the key opens (`failed`, `secret_unreadable`); nothing falls back to another source.
- **Open question (not decided here):** whether a failed apply of the `rates` group should keep the previous service (as now)
  or fall back to cache-only. Kept: previous service, group shown as `failed`.

## Implementation notes (S5)

Choices of the S5 implementation (the `auth` and `oidc` groups live, point 19a) where the text above left room:

- **Live policy.** `auth.Service` keeps its policy behind an atomic pointer and gains `Apply`; every operation reads the
  policy in force when it needs it. The sign-in limiters take a new limit in place (`Limiter.SetLimit`) and keep the
  failures already counted. A session's expiry is the earlier of its issued expiry and its creation plus the absolute
  timeout in force, so a shorter timeout ends older sessions and a longer one extends none (point 16); the session list and
  `GET /auth/session` show that effective expiry.
- **Single sign-on rebuilt.** The HTTP layer reads single sign-on per request from a live source (`httpapi.LiveOIDC`). The
  `oidc` applier rebuilds it from the snapshot, reading the client secret through `Snapshot.Secret`, and hands over the
  pending sign-in transactions and the start limit, so a change that keeps the provider does not break a sign-in in
  progress. It then fetches the discovery document once (at most 10 s): a failure leaves the write stored, single sign-on
  running with the new values (the previous instance is not kept, point 17) and `apply_state` `failed` with
  `discovery_failed`. Other codes: `secret_unreadable` (single sign-on off), `oidc_invalid`, `auth_invalid`.
- **Unreadable secret (C-S2-unreadable).** Serve still starts with single sign-on off; writing the secret again through the
  API runs the applier, which turns single sign-on back on without a restart (tested).
- **The S2 known limit is resolved.** `config.Options.Defer` lets `ledger serve`, the host commands and `ledger config
  check` keep the validation problems of runtime keys (registry members) until the stored layer is read; the whole
  configuration is then validated with it, as before. So OIDC enabled by the environment with the client secret stored
  only through the API starts. A runtime key that neither the configuration nor the stored layer completes is reported
  after the database opens ("invalid configuration"), not before. Values that do not parse, and deployment keys, still
  fail at load.
- **Host commands read the stored layer.** `ledger auth set-password`, `reset-2fa`, `recovery-sign-in` and
  `unlink-oidc` build the sign-in policy from the effective configuration (stored layer included; the configuration
  alone when the stored layer is invalid), so the recovery link uses the effective redirect URL and the way back works when
  single sign-on is configured only through the API.
- **Latest authentication method (19a).** Migration `0035_session_auth_method` adds `sessions.authenticated_method`
  (existing rows copy `method`). Sign-in writes it with the session; `MarkAuthenticated` takes the method and writes it
  next to `authenticated_at` for password and OIDC re-authentication. The principal carries it (`AuthMethod`).
- **The check (19a) is a write guard.** `settings.Service.Guard` registers a check per group that runs for a write that
  changes something, on a dry run from the snapshot, **before** the write transaction opens (discovery is a network round
  trip, and SQLite's single writer must not wait on it), with the service's writes held. The transaction decides the write
  again and refuses it as a version conflict if the configuration differs from what the guard approved. The API passes the
  request's principal (`WriteOptions.Principal`). The `auth`/`oidc` guard applies to a write that turns password
  sign-in off, or that changes `enabled`, `issuer`, the client credentials or `provisioning` while it is off: first a
  change of `client_id`, `client_secret` (`WriteContext.Changed`: a secret is never compared), `redirect_url` or
  `scopes` is 409 `passwords_required_for_credential_change` (`settings.RefusalError`); then oidc enabled with a
  readable client secret; the caller's user (a token's owner) linked for the effective issuer (provisioning does not
  count); from a session, `AuthMethod` `oidc` and recent (a recovery sign-in does not count); then discovery
  (`oidc.Client.Discover`, at most 10 s, not cached). Failures are 400 `validation_failed` naming
  `auth.password.enabled` plus `auth.oidc.issuer`, `auth.oidc.enabled` or `auth.oidc.client_secret` as involved;
  discovery is tried only when every other condition holds. Host commands are not guarded (the host is the way back).
- **Re-checked at the commit (review R200 F4).** The service runs every guard a second time inside the write transaction
  (`WriteContext.InTx`), after deciding the write again; the `auth`/`oidc` guard then reads the caller's link again
  (no discovery). SQLite's single writer is held, so nothing can remove the link between that read and the commit. The
  other order is closed by a lock: `auth.Service.SetPolicyLock` makes a user's own unlink (`DELETE
  /auth/oidc/link`) run under `settings.Service.Exclusive` (the settings writes held) and read whether password
  sign-in is enabled from the snapshot in force there, which is the stored policy, instead of the policy in memory. The
  host unlink is not locked (the host is the way back).
- **Pending sign-ins** survive a rebuild of single sign-on that keeps the issuer and client ID, and are dropped when
  either changes (C-S5-guard-scope); the sign-in start limit is always kept.
- **Host commands warn** (review R200 F5): `backup`, `restore`, `auth set-password`, `reset-2fa`,
  `recovery-sign-in` and `unlink-oidc` print the runtime settings the configuration alone leaves invalid (key and
  the loader's message, never a value) as a warning on stderr, only when the effective configuration, the stored layer
  included, still fails (R200b F-C): a stored layer that completes them silences it.
- **Proof after a credential change (R200b F-A).** A write that changes a credential member (`Member.Credential`:
  `client_id`, `client_secret`, `redirect_url`, `scopes`) sets `Change.CredentialKeys`; the store writes
  `credentials_changed:oidc` (changed keys, time) into the `settings` table in the write's transaction
  (`settings.StampStore`, `Service.CredentialStamp`). The guard compares it with the session's `AuthTime` (already an
  `oidc` authentication) or, for a token, `auth.Service.LatestOIDCAuthentication` of its owner
  (`Store.LatestAuthentication`, over `sessions.authenticated_method`), strictly later; the read is repeated in the
  commit-time re-check. Limit 1 of the check (a sign-in made with the old credentials still counted) is thereby
  enforced, not advice. Remaining limit: credentials set through the environment or file carry no stamp, and a token's
  owner who authenticated after the change on any session counts, not necessarily this very request's operator.
- **Re-authentication at the rotation boundary (R200c, S5g).** `ReauthenticateOIDC` records the authentication at the
  OIDC transaction's `CreatedAt` (the start of the flow), not at its completion, so a re-authentication that began on
  the old client before a credential write and finished after it is earlier than the stamp and is no proof. Equal
  timestamps are not "later" (tested for a session and a token), and `DELETE /settings/oidc` moves the stamp (tested).
  The guard's refusal names `auth.password.enabled` once; further problems with the same field extend its message.
  Audit events (`auth.reauthenticated`, `auth.reauthentication_failed`) keep the completion time so the log stays in
  order; only the session's `authenticated_at` takes the flow's start. A `reauth_window` shorter than a flow therefore
  means the next sensitive write asks again.
- **Open question (for the operator).** None remains for tokens: they are judged by the owner's link and latest OIDC
  authentication.

## Implementation notes (S6)

Choices of the S6 implementation (the `pulse` group live, with its credentials and CA) where the text above left room:

- **New fields.** `events.pulse.creds` is a secret (environment only, never YAML or a flag, sealed write-only through the API; companions `creds_set`, `creds_set_at`, `creds_source`, `creds_state`). `events.pulse.ca_pem` is public and readable. The group stays all-sensitive (C-S2-redact): token writes need the root token, never MCP.
- **Files pin, and are read at dial time.** `creds_file` pins `creds` and `ca_file` pins `ca_pem` (source `file`, 409 `setting_pinned`), and each is mutually exclusive with its value. The files are **not** read at load, unlike the other `*_file` secrets: ADR-0016 requires that a missing creds file never stops startup and that a replaced file is picked up without a restart, so the Pulse client reads the file each time it connects. Content from the API or the environment reaches the client from memory (`pulse.WithCreds`, `pulse.WithCA`).
- **Validation.** `ca_pem` must hold at least one PEM certificate and is checked whether or not publishing is on. With publishing on, `creds` or `creds_file` is required (the problem names `events.pulse.creds`). The creds content is **not** parsed at write time (that would need the Pulse SDK in the configuration package, ADR-0066 point 10): bad content is a connect failure, retried with backoff and visible in the publisher's log and metrics, never echoed.
- **Live reconnect.** `cmd/ledger/pulse.go` subscribes to the group. The outbox switch and source apply to the next enqueue (`Outbox.Configure`), and nothing is recorded while off (no replay on enabling later). The publisher is stopped (closing its connection) and started again whenever a setting its connection depends on changes (URL, credentials, CA, name, source, switch); a write that changes nothing of those keeps the connection. The retention job asks the live switch at each pass. An unreadable stored credential pauses publishing and the group reports `failed` with code `secret_unreadable`; recording follows the switch, so events wait for a repair within the retry window.
- **Not covered.** `alerts.channels` (which decides whether alert events are enqueued at all) is the alerts group's own live apply, not this task's.

## Implementation notes (S10)

Choices of the S10 implementation (the MCP tools of point 25) where the text above left room:

- **Reads.** `list_settings_groups`, `get_settings_group` (group enum of the ten singleton groups), `get_deployment_settings`, `list_decision_providers`, `get_decision_provider`, `list_decision_tasks`, `get_decision_task`, `list_decision_consents`, `get_decision_consent`, `get_bank_application` and, for rules, `list_rules` and `get_rule`. The existing `list_bank_applications` shows the applications with the S7 members. Secrets are shown only as set or unset because the routes never return them; a sentinel test writes a provider key and checks every read answer, the database and the audit log.
- **Grant of a read tool.** A tool declares one grant (`settings:read`), although the group route accepts `settings:read` or `integrations:read`. `get_settings_group` names the group in `Tool.ObjectGrantArg` and needs `integrations:read` too for `merchant_enrichment` and `pulse` (the route's own check). A token with `integrations:read` only uses the decision, consent and rule tools, not the settings tools; the grant parity test compares a tool's grant with one of the route's grants and the HTTP and MCP outcome for each kind of token.
- **Writes.** `update_reporting_settings` (with write-only `reclassify`), `update_banking_settings`, `update_rates_settings` and `update_logging_settings`, each a `PATCH /settings/{group}` with the group's `version`. A schema without the sensitive members (`banking.redirect_url`, `banking.enable_banking.base_url`, `rates.base_url`) refuses them first, and the route's sensitive-write gate refuses them again from MCP. A test pins that no write tool takes a sensitive member or targets another group. The `mcp` and `alerts` groups have no write tool (point 25 lists neither), and there is no reset tool (a `DELETE` of `reporting` is a reclassification and a reset is destructive); both can be added by their own decision.
- **Rules.** `create_rule`, `update_rule`, `archive_rule`, `unarchive_rule`, `delete_rule`. `confirming` is limited to `false` in the schema, and the route refuses the remaining sensitive writes from MCP (403 `forbidden`): changing the expression, purpose or priority of a confirming rule, enabling one and unarchiving one. Disabling, archiving, deleting and turning `confirming` off are the safe direction. `POST /rules/evaluate` has no tool.
- **Not exposed.** No tool for authentication, OIDC, merchant enrichment, Pulse, alerts, the MCP group, decision provider or task writes, consents, or bank applications writes, and none that accepts a secret.
- **Parity test.** `TestMCPHTTPGrantParity` finds the route of a fixed-segment tool (`PATCH /settings/reporting` is `PATCH /settings/{group}`) and, for the new tools, compares MCP and HTTP outcomes for settings, integrations and rules tokens. The MCP test fixture now runs the real settings service and bank applications service.
