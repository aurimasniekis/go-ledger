# Verification report and decision log

Final verification report for Ledger's initial build, with the decision log. It records what each capability is and where it lives, what was executed and with what result, what was **not** executed, the known limitations, and the product decisions taken.

- Report date: 2026-11-29.
- Code verified: `aurimasniekis/go-ledger` at `597f35e` (tip of the `work` branch; this report is documentation-only on top of it) and `aurimasniekis/terraform-provider-ledger` at `9a0c2f0` (tip of its `work` branch). The provider pins go-ledger `92a9c06`; `597f35e` adds only UI (the accounts and transactions screens) on top of that.
- This report was written for v0.1.0. There is no separate verification record for v0.1.1, v0.1.2, v0.1.3, v0.1.4, v0.1.5, v0.1.6, v0.1.7, v0.1.8 or v0.1.9, all published, or for v0.1.10, which is being prepared. The additional limitations of each are in its release notes ([v0.1.1](release-notes/v0.1.1.md), [v0.1.2](release-notes/v0.1.2.md), [v0.1.3](release-notes/v0.1.3.md), [v0.1.4](release-notes/v0.1.4.md), [v0.1.5](release-notes/v0.1.5.md), [v0.1.6](release-notes/v0.1.6.md), [v0.1.7](release-notes/v0.1.7.md), [v0.1.8](release-notes/v0.1.8.md), [v0.1.9](release-notes/v0.1.9.md), [v0.1.10](release-notes/v0.1.10.md)).
- Ledger is a record of commitments and balances. Its outlook is **never** a statement of money that is safe to spend, and nothing in this report says otherwise.

## Summary

- The specified capabilities are implemented in the two repositories. The one gap in the specification's wording that is not closed by code is the **presets**, and the one unconfirmed legal item is Enable Banking's Terms of Service (see [Limitations](#4-limitations-and-unresolved-items)).
- Everything below was verified **offline**: unit and integration tests with fixtures and test doubles, a Playwright end-to-end suite against the real binary and a simulated bank, and the Terraform provider's acceptance tests against a locally built Ledger. No live bank, exchange-rate service, decision provider, identity provider, container registry or production deployment was contacted.
- The following were **not** run: live Enable Banking, live decision providers, a manual keyboard and screen-reader pass (needs a person), real Terraform Registry publishing (the v0.1.0 to v0.1.9 GitHub releases and Docker Hub images are published; see section 3), a deployment behind real proxies. See [section 3](#3-checks-not-executed).
- Results of the executed commands are in [section 2](#2-commands-executed-for-this-report). On the executed commands: every one exited 0. Nothing failed and nothing was skipped within the commands listed.

## 1. Scope coverage

"Verified by" names test suites and specs that exist in the repository at the commits above. Offline means: no network service other than loopback servers started by the test itself.

### 1.1 Product capabilities

| Capability | Implemented in | Verified by |
| --- | --- | --- |
| Single binary: Go HTTP server, API and embedded UI | [ADR-0001](decisions/0001-repository-layout.md), [0006](decisions/0006-http-server-logging-and-errors.md), [0008](decisions/0008-frontend-skeleton-and-embedding.md), [0010](decisions/0010-serve-wiring-and-reporting-zone.md); `cmd/ledger`, `internal/httpapi`, `internal/web` | `cmd/ledger` serve tests (`serve_test.go`, `ops_test.go`), `internal/web` tests, e2e suite (builds and runs the binary) |
| SQLite storage, forward-only migrations, WAL, foreign keys, pure-Go driver | [ADR-0003](decisions/0003-sqlite-driver-and-migrations.md); `internal/store` (39 migrations) | `internal/store` suites; `make test-nocgo` (store tests with `CGO_ENABLED=0`) |
| Exact money and time (decimal with currency, no floats, UTC, reporting zone) | [ADR-0005](decisions/0005-money-and-time-primitives.md), [0010](decisions/0010-serve-wiring-and-reporting-zone.md); `internal/domain/money` | `internal/domain` tests including the float ban (`nofloat_test.go`); `internal/reporting` tests |
| Imported bank data is visible: accounts with freshness and balance history, and a filterable transaction list with matched state | [ADR-0081](decisions/0081-bank-data-read-api.md) (read API: `/bank-accounts`, balances, `/transactions`, with client, CLI and MCP read tools), [ADR-0083](decisions/0083-accounts-and-transactions-screens.md) (screens `/accounts`, `/accounts/{id}`, `/transactions`, `/transactions/{id}`); also on the connection cards, the payment-matches screen and the merchant screen | read-API tests in `cmd/ledger`, `web/src/features/bank-data` tests; e2e `transactions.spec.ts` and the two screens in `accessibility.spec.ts`. Bank text can be hidden, and the screens show it as hidden rather than guessing |
| Explicit purge of a connection's bank facts (`ledger purge connection`, and `/bank-connections/{id}/purge-preview` and `/purge`): dry run or preview, verified pre-purge backup, evidence snapshots | [ADR-0082](decisions/0082-explicit-purge-of-bank-facts.md), [0111](decisions/0111-purge-through-the-management-api.md), [docs/backup-restore.md](backup-restore.md); migration 0039 | purge tests under `cmd/ledger` and `internal/store/bankfacts`, including the schema test that every reference to bank facts is `ON DELETE RESTRICT`; the web UI: `delete-sheet.test.tsx`, e2e `delete-bank.spec.ts` (every state) and `delete-bank-journey.spec.ts` (the real server and a simulated bank) |
| Pluggable banking provider boundary and bank-fact separation | [ADR-0013](decisions/0013-banking-provider-boundary-and-bank-facts.md), [0020](decisions/0020-bank-import-engine.md); `internal/domain/banking`, `internal/domain/bankimport`, `internal/store/bankfacts` | boundary test (domain and store packages do not import the adapter), `internal/store/bankfacts`, import-engine tests (idempotent import, whole-window keying, no-longer-reported marking) |
| Enable Banking adapter, **app mode and developer mode** (Ledger's names, defined in the setup guide; per connection) | [ADR-0023](decisions/0023-enable-banking-adapter.md), [0040](decisions/0040-bank-connection-api-and-ui.md), [0041](decisions/0041-enable-banking-setup-docs.md), [docs/enable-banking.md](enable-banking.md); `internal/providers/enablebanking`, `internal/bankapps` | `internal/providers/enablebanking` tests with fixtures written from the public OpenAPI schemas (`testdata/`: consent, sessions, balances, errors, rate limit, revoked and expired sessions); `cmd/ledger` `bank_connections_api_test.go`, `bank_applications_*_test.go`; e2e `bank-connections.spec.ts` and `journey.spec.ts` (a simulated Enable Banking API on loopback) |
| Background refresh, cooldown, freshness and degraded states | [ADR-0028](decisions/0028-background-refresh-scheduler.md), [0055](decisions/0055-bank-refresh-request-cooldown.md), [docs/operations.md](operations.md) | `cmd/ledger` `refresh_budget_test.go`, `refresh_cooldown_test.go`; scheduler tests |
| Recurring commitments (service, server, domain, subscription, debt repayment), recurrence, occurrences | [ADR-0024](decisions/0024-commitment-definitions.md), [0027](decisions/0027-commitment-occurrences.md), [0063](decisions/0063-commitment-forms-ui.md); `internal/domain/commitments`, `internal/domain/occurrences` | `internal/store/commitments`, `occurrences_api_test.go`, `commitments_api_test.go`; e2e `commitments.spec.ts` |
| Payment state (derived, never stored), manual payments, status overrides, "not recorded" and tolerance-paid | [ADR-0031](decisions/0031-payment-state-and-manual-payments.md), [0042](decisions/0042-not-recorded-and-tolerance-paid.md); `internal/domain/payments` | `payments_api_test.go`, `mgmt_payments_test.go`; domain tests |
| Payment matching: safeguarded automatic confirmation, suggestions, manual matches, corrections, reversal, unconfirm, replace-manual | [ADR-0035](decisions/0035-payment-matches-and-corrections.md), [0039](decisions/0039-automatic-payment-matching.md), [0043](decisions/0043-matching-ui-and-mcp-match-tools.md), [0045](decisions/0045-unconfirm-and-match-provenance.md), [0049](decisions/0049-confirm-match-replacing-manual-payment.md); `internal/domain/automatch`, `internal/store/matches` | `matches_api_test.go`, `matching_api_test.go`, `matches_unconfirm_test.go`, `matches_replace_test.go`, `matching_zone_test.go`; e2e `matches.spec.ts`, `replace-manual.spec.ts`. No test uses a bank or model API |
| Optional expr-lang matching rules (suggest only; confirming only through the same checks) | [ADR-0072](decisions/0072-matching-rules.md), [docs/rules.md](rules.md); `internal/domain/rules` | `rules_api_test.go`, `mgmt_rules_test.go`; e2e `rules.spec.ts` |
| Monthly view (paid, upcoming, overdue, per-currency totals) | [ADR-0034](decisions/0034-monthly-view.md); `internal/domain/monthview`, `internal/reporting` | `reporting_api_test.go`, `internal/reporting` tests; e2e `journey.spec.ts` (import, match, correction, statuses and totals after reload; repeated-import idempotency is covered by the import-engine tests) |
| Outlook against recorded commitments, bucket slice, planned outflows | [ADR-0044](decisions/0044-outlook.md), [0056](decisions/0056-deferral-planning-ui.md), [0059](decisions/0059-outlook-bucket-slice-and-organisation-filters.md), [0100](decisions/0100-outlook-bento.md) (layout); `internal/domain/outlook` | `outlook_api_test.go`, `outlook_planned_api_test.go`; e2e `outlook.spec.ts`, `outlook-slice.spec.ts` |
| Delayed-payment planning (deferral plans keep the original obligation and overdue history), leeway and priority | [ADR-0050](decisions/0050-deferral-plans.md), [0052](decisions/0052-commitment-leeway.md), [0056](decisions/0056-deferral-planning-ui.md) | `deferrals_api_test.go`, `leeway_api_test.go`, `internal/store/deferrals`; e2e `deferral.spec.ts` |
| Currency conversion and SQLite rate cache (provenance, freshness, exclusion of items without an acceptable rate) | [ADR-0022](decisions/0022-rate-cache-and-conversion.md), [0046](decisions/0046-frankfurter-rate-adapter.md), [0048](decisions/0048-rates-api-ui-metrics-readiness.md); `internal/domain/fx`, `internal/providers/frankfurter`, `internal/store/fxrates` | `internal/providers/frankfurter` tests (recorded fixtures, local test server), `rates_test.go`, `rates_api_test.go`, `internal/store/fxrates`; e2e `rates.spec.ts` |
| Categories, labels, buckets and their assignments | [ADR-0053](decisions/0053-organisation-model.md), [0057](decisions/0057-organisation-ui-and-mcp.md); `internal/store/organisation` | `organisation_api_test.go`, `organisation_filters_test.go`, `organisation_gates_test.go`; e2e `organisation.spec.ts` |
| Merchant identification and enrichment (local baseline, remote source off by default), aliases, merging | [ADR-0051](decisions/0051-merchant-model-and-corrections.md), [0054](decisions/0054-merchant-enrichment-sources.md), [0058](decisions/0058-merchant-records-aliases-and-merging.md), [0061](decisions/0061-merchant-ui.md), [0062](decisions/0062-merchant-organisation-ui-and-mcp.md); `internal/enrichment`, `internal/store/merchants` | `internal/enrichment` tests, `merchants_api_test.go`, `merchant_records_api_test.go`, `enrichment_test.go`; e2e `merchants.spec.ts` |
| Decision-provider layer: consent, field allow-lists, budgets, review by default, reversible auto-apply with a confidence floor | [ADR-0060](decisions/0060-decision-provider-layer.md), [0065](decisions/0065-decision-tasks.md), [0067](decisions/0067-decision-tasks-api.md), [0068](decisions/0068-suggestions-review-ui.md), [0079](decisions/0079-auto-apply-confidence-floor.md); `internal/domain/decisions` | `decisions_test.go`, `decisions_api_test.go`, `decision_consents_api_test.go`, `internal/store/decisions`; e2e `decision-settings.spec.ts`, `suggestions.spec.ts` |
| OpenAI, OpenRouter, Anthropic adapters | [ADR-0069](decisions/0069-openai-decision-adapter.md), [0071](decisions/0071-openrouter-adapter.md), [0070](decisions/0070-anthropic-decision-adapter.md); `internal/providers/openai`, `openrouter`, `anthropic` | each package's tests, using recorded or hand-written response fixtures against a local test server (`testdata/`) |
| TypeSafe System One adapter (decide tasks only, off by default) and optional matcher assist | [ADR-0074](decisions/0074-typesafe-adapter.md), [0077](decisions/0077-typesafe-adapter-amendments.md), [0078](decisions/0078-typesafe-matcher-assist.md), [docs/typesafe.md](typesafe.md); `internal/providers/typesafe` | `internal/providers/typesafe` tests, `matching_typesafe_test.go`. The API shape comes from the public page and a local fixture; no live call was made |
| Alerts (in-app) | [ADR-0065](decisions/0065-decision-tasks.md); `cmd/ledger/alerts.go` | `alerts_test.go` |
| Backup, restore, migration recovery, instance lock | [ADR-0019](decisions/0019-backup-restore-and-instance-lock.md), [docs/backup-restore.md](backup-restore.md); `ledger backup`, `ledger restore` | `backup_test.go`; `internal/store` tests |

### 1.2 Access, security and interfaces

| Capability | Implemented in | Verified by |
| --- | --- | --- |
| Users, roles (administrator, read-only) and grants | [ADR-0021](decisions/0021-users-roles-and-grants.md), [docs/auth.md](auth.md) | `permissions_test.go`, `internal/store/auth` tests |
| Password sign-in, sessions, CSRF, recent authentication, lockout | [ADR-0026](decisions/0026-passwords-sign-in-and-sessions.md), [0036](decisions/0036-auth-and-account-ui.md) | `signin_test.go`, `devicecookie_test.go`; e2e `signin-integrations.spec.ts`, `callback-signed-out.spec.ts` |
| TOTP, recovery codes, required two-factor | [ADR-0030](decisions/0030-totp-recovery-codes-and-required-2fa.md) | `twofactor_test.go`, `twofactor_change_test.go` |
| Optional OIDC, password disablement, break-glass | [ADR-0033](decisions/0033-oidc-single-sign-on.md), [docs/oidc.md](oidc.md); `internal/oidc` | `internal/oidc` tests and `oidc_test.go` against a local fake provider (`oidctest`); not a real identity provider |
| API tokens (shown once, hashed, grant-limited, revocable, bootstrap without the UI) | [ADR-0029](decisions/0029-api-tokens-and-bootstrap.md), [docs/auth.md](auth.md) | `tokens_test.go`, `roottoken_test.go`, `roottoken_protect_test.go`, `roottoken_users_test.go` |
| Audit log (no secret values) | [ADR-0025](decisions/0025-audit-log.md) | `audit_test.go`; store audit tests |
| Management API with versioned, served OpenAPI (175 operations on 127 paths), structured errors, pagination, filtering, merge patch, optimistic concurrency | [ADR-0011](decisions/0011-api-conventions-and-openapi.md), [0015](decisions/0015-api-conventions-amendments.md), [0017](decisions/0017-merge-patch-recursion.md); `internal/httpapi/openapi.yaml` | `internal/httpapi` tests (including OpenAPI consistency), the `*_api_test.go` files in `cmd/ledger`, `pkg/ledgerclient` tests, the Terraform provider's acceptance tests |
| Go client and CLI management commands | [ADR-0032](decisions/0032-go-client-and-cli-management-commands.md); `pkg/ledgerclient` | `pkg/ledgerclient` tests, `mgmt_test.go`, `settings_cli_test.go`, `reporting_cli_test.go` |
| Runtime settings through the API (deployment settings stay configuration-only) | [ADR-0066](decisions/0066-runtime-settings-api.md), [docs/settings.md](settings.md); `internal/settings` | `settings_api_test.go`, `settings_host_test.go`, `settings_secrets_test.go`, `internal/settings` tests; e2e `settings.spec.ts` |
| MCP server (read and write tools, grants, audited writes) | [ADR-0038](decisions/0038-mcp-server-core.md), [0043](decisions/0043-matching-ui-and-mcp-match-tools.md), [0057](decisions/0057-organisation-ui-and-mcp.md), [0062](decisions/0062-merchant-organisation-ui-and-mcp.md), [0075](decisions/0075-mcp-coverage-audit.md), [0076](decisions/0076-mcp-merchant-writes.md), [docs/mcp.md](mcp.md); `internal/mcpserver` | `internal/mcpserver` tests, `mcp_test.go` and the other `mcp_*_test.go` files (authenticate, list tools, call a read tool, missing-grant error, audited write) |
| Optional Pulse event publishing from a transactional outbox, stable retry IDs, event catalog | [ADR-0012](decisions/0012-transactional-outbox.md), [0016](decisions/0016-pulse-publisher.md), [docs/events.md](events.md); `internal/outbox`, `internal/pulsebus` | `internal/outbox`, `internal/pulsebus` tests, `settings_pulse_test.go`. A disabled Pulse does not block startup |
| Configuration: YAML, environment and `.env`; `config check`; `config env`; `config schema`; synchronised `config.example.yaml`, `.env.example` and `config.schema.json` | [ADR-0004](decisions/0004-configuration.md), [0084](decisions/0084-configuration-json-schema.md); `internal/config` | `internal/config` tests, `config_test.go`; `make config-examples` regenerates the examples and `config.schema.json` |
| Observability: structured logs, Prometheus metrics, health and readiness on a separate management listener | [ADR-0009](decisions/0009-metrics-and-health.md), [0080](decisions/0080-ops-paths-404-on-main-listener.md), [docs/operations.md](operations.md) | `internal/metrics`, `internal/health` tests, `ops_test.go` |
| Responsive UI, design system (Night Owl-inspired tokens, light and dark), navigation, shared loading, empty, failed, stale and disconnected states | [ADR-0014](decisions/0014-design-tokens-and-theme-system.md), [0037](decisions/0037-app-shell-and-state-primitives.md), [0064](decisions/0064-primary-navigation.md), [docs/design-system.md](design-system.md); `web/src` | Vitest and Testing Library tests under `web/src` (see section 2 for the count); e2e `shell.spec.ts`, `shell-responsive.spec.ts` |
| Accessibility (WCAG 2.2 AA target) | [docs/accessibility.md](accessibility.md), [docs/accessibility-verification.md](accessibility-verification.md) | e2e `accessibility.spec.ts` (axe-core, 13 signed-in screens in its screens list, the rules page and the deferred and carried-in monthly views included, plus sign-in; light, dark, reduced motion, 320 px, 640 px). **The manual keyboard and screen-reader pass is not done** |
| Offline main journey (import, commitment, match, correct, monthly view, outlook, reload) | [ADR-0047](decisions/0047-offline-main-journey.md) | e2e `journey.spec.ts` against the real binary and a simulated bank |

### 1.3 Delivery

| Capability | Implemented in | Verified by |
| --- | --- | --- |
| Terraform provider in its own repository (31 resources, 46 data sources, import, write-only secrets, API compatibility check) | `terraform-provider-ledger` ADRs 0001 to 0019, in particular 0005 (coverage inventory, with the exceptions and their reasons), 0008 (API version check), 0015 (API tokens); generated docs in that repository's `docs/` | provider unit tests (`make test`), acceptance tests against a Ledger built from go-ledger at the commit pinned in `internal/ledgertest/ledger.pin` (`make acceptance`), `make inventory-check`, `make docs-check` |
| CI | [ADR-0007](decisions/0007-ci-validation-workflow.md); `.github/workflows/ci.yml`: workflow-lint, go-format-lint, go-test, go-build, e2e, govulncheck, frontend, dependency-review. The provider repository's CI adds docs, acceptance and release-config jobs | **Not run in this report**: no CI result is recorded here; check the jobs on the pull request. The same checks are what `make check` and `make e2e` run locally |
| Release binaries, SBOMs, container image | [ADR-0018](decisions/0018-release-workflow.md), [docs/release.md](release.md); `.goreleaser.yaml`, `.github/workflows/release.yml` | `make release-check`, `make release-dry-run` (see section 2). The v0.1.0 and v0.1.1 releases were published by the release workflow, not as part of this report |
| Licences: Apache-2.0, NOTICE, third-party licence report | [ADR-0073](decisions/0073-licence-report-and-notices.md), [docs/licences.md](licences.md), `LICENSE`, `NOTICE`, `THIRD_PARTY_LICENSES.md` | `make licences-test` (generator tests and drift of `THIRD_PARTY_LICENSES.md` from the compiled Go set and production web set; part of `make check`) |
| Workflow permission policy | [ADR-0007](decisions/0007-ci-validation-workflow.md); `scripts/check-workflow-permissions.sh` | `make workflow-policy` (part of `make check`) |

**Not implemented, stated plainly:**

- The **presets** named in the brief (Apache-2.0, Night Owl-inspired professional UI, GitHub Actions validation and release, engineering quality, stack, role and capability presets) are titles only; their underlying text was never available. The behaviour follows the brief's explicit statements and the snapshots recorded by the operator, which are current requirement-block texts and not certified exports of the original templates. Whether the build satisfies the original preset texts is **unknown**.
- Items the specification names as non-goals are not built: team collaboration, comprehensive budgeting as the primary product, a guarantee of money safe to spend, executing or cancelling bank payments, additional named banking providers, unselected notification channels and unapproved paid services.

Everything else specified has an implementation at the commits above. "Implemented" means the code and its offline tests exist and pass, not that it has been proven against a live service.

## 2. Commands executed for this report

All commands were run by the report's author on the build machine, one at a time, with the output kept in a file and the exit code read from the command itself (not from a pipe). The Go and Node toolchains are the ones the repositories pin (`go.mod`, `web/package.json`).

| Repository | Commit | Command | Exit code | What it covers |
| --- | --- | --- | --- | --- |
| go-ledger | `597f35e` | `make check` | 0 | gofmt check, `go vet`, golangci-lint (0 issues), `go test -race ./...` (87 packages ok, 11 without test files, none failed), the store tests with `CGO_ENABLED=0`, licence-generator tests and drift check, the frontend lint, typecheck and Vitest (52 files, 1056 tests passed) and production build, the Go build, the workflow permission policy and its negative fixtures |
| go-ledger | `597f35e` | `make e2e` | 0 | Builds the binary with the embedded UI, then Playwright (Chromium): 105 tests passed, including the offline main journey, the accounts and transactions screens and the axe accessibility checks in eight modes |
| terraform-provider-ledger | `9a0c2f0` | `make check` | 0 | gofmt check, vet, lint, `go test -race` (no acceptance tests), build, generated-docs check, workflow policy, third-party notices check |
| terraform-provider-ledger | `9a0c2f0` | `make acceptance` (against go-ledger `92a9c06`, the pinned commit) | 0 | Acceptance tests (`TF_ACC=1`; the acceptance package took 103 s) plus the port-collision recovery test. Loopback only, a synthetic key, a temporary database |
| terraform-provider-ledger | `9a0c2f0` | `make inventory-check` (against go-ledger `92a9c06`) | 0 | The coverage inventory against that checkout's OpenAPI document, including the bank read endpoints and the purge evidence fields |

Run one at a time on the build machine, output kept in a file, the exit code printed by the shell itself, never through a pipe. The provider commands ran in a detached worktree of its `work` branch, removed afterwards.

An earlier run on go-ledger `2140423` and provider `b408329` also exited 0 and additionally covered `make release-check` (both repositories), `make release-snapshot` and `make release-targets-check` (provider). Those were **not repeated** on the later commits. `make licences-test` is part of `make check`, which was run on the later commit.

Notes on the table:

- The go-ledger commands ran on a checkout of `597f35e`, before this report's own edits (documentation only); the pull request's CI runs on the final head.
- The provider's acceptance tests ran against go-ledger `92a9c06`, the commit the provider pins, not at `597f35e`. The OpenAPI document (`internal/httpapi/openapi.yaml`) is byte-identical between the two (checked with `git diff`; `597f35e` adds only UI), so the API the provider was tested against is the API at the tip.
- The provider's `make check` regenerates the docs with a pinned Terraform CLI; it passed on this machine without a change to the committed docs.
- After the configuration-schema change and these report edits were merged in, `make check` was run again on go-ledger (exit code 0; 52 Vitest files, 1056 tests).
- Real exit codes only: each command ran alone, with output written to a file, not piped.
- GitHub CI's end-to-end job failed on `work` from 2026-11-28 until the fix in ADR-0085 and PR #240 (responsive layout under the runner's wider fallback font: three header rows at 1024 px, sideways scroll at 320 px); the local runs above had passed because the build machine resolves the system font to a narrower face.

### Repository-defined targets not run

go-ledger: `make fmt`, `make config-examples`, `make licences` (regenerates the reports; needs `web/node_modules`), `make release-dry-run` (needs `syft` on PATH and a Docker daemon for images); `make release-dry-run` would build the snapshot of Ledger itself and was **not run**, so Ledger's own archives, SBOMs and images were not produced here (the provider's snapshot was). `make release-check` validated the configuration only.
Terraform provider: `make fmt`, `make docs`, `make notices` (`make fmt` and `make notices` rewrite files; the check variants were run instead).

## 3. Checks not executed

| Check | Why not | What stands in for it |
| --- | --- | --- |
| Live Enable Banking in either mode | Banking credentials are never collected, by design. No application, key or bank session exists for this build | Adapter tests with fixtures written from the public OpenAPI schemas; a simulated Enable Banking API in the end-to-end journey. Real bank behaviour, quotas and the consent flow at a bank's own pages are unverified |
| Live decision providers (OpenAI, OpenRouter, Anthropic, TypeSafe) | No keys, and sending transaction details to a provider needs the operator's recorded consent | Adapter tests with response fixtures and a local test server. Answer quality on real bank descriptions, rate limits and retention at the providers are unmeasured |
| Enable Banking's own Terms of Service "Restriction of Use" section | Not read, so the limits on developer-mode use are unconfirmed ([docs/enable-banking.md](enable-banking.md)) | The public API documentation only |
| Live exchange-rate service | The suite must not need the network | Frankfurter fixtures recorded by hand from one observed response |
| Real OIDC identity provider | None available | A local fake provider (`internal/oidc/oidctest`) |
| Manual keyboard and screen-reader accessibility pass | Needs a person and assistive technology | Automated axe run only; every manual row in [docs/accessibility.md](accessibility.md) reads "not run". Nothing is inferred from the automated result |
| Real browsers other than Chromium; real device testing | Not available | Playwright with Chromium, 320 px and 640 px viewports |
| Real zoom (200% text-only resize, 400%), OS reduced-motion setting | Playwright emulates them | Emulated viewports and media queries, as stated in [docs/accessibility-verification.md](accessibility-verification.md) |
| Release signing and attestation; Terraform Registry publishing | Needs a signing key and an operator step. Not done for v0.1.0 to v0.1.9: the GitHub releases (archives, checksums, SBOMs) and the Docker Hub container images are published, but the images are not signed or attested | Local configuration checks and snapshot builds (section 2). The provider has a GitHub release; its Registry listing is a manual operator step (`RELEASING.md` in the provider repository) |
| CI runs of the workflows | Workflows run on GitHub, not on the build machine | The same make targets, locally. The workflow files themselves are checked by `make workflow-policy` |
| A live deployment behind a real reverse proxy or TLS terminator | None available | Operations guide only ([docs/operations.md](operations.md)); the management listener is unauthenticated by design and must stay on loopback or a private network |
| Load, soak and large-database behaviour; behaviour under large clock jumps | Not measured | None |
| Backup and restore on network file systems | Documented as untested ([docs/backup-restore.md](backup-restore.md)) | Local-disk tests only |
| Total worst-case shutdown time; whether every UI form shows "Not confirmed yet" | Listed as unverified in [docs/operations.md](operations.md) | None |

## 4. Limitations and unresolved items

From the ADRs and documentation; nothing here is hidden behind a claim of completion.

**Matching and money**

- **Matching safeguards are safeguards, not proof.** Automatic confirmation requires the same currency, an exact amount (or the person's tolerance, short only), a booked transaction, a date within three days, exactly one candidate on each side and nothing already assigned ([ADR-0039](decisions/0039-automatic-payment-matching.md)). A description similarity never proves a payment. Pending transactions only suggest.
- **Rules and model output only suggest.** A matching rule marked confirming can only let Ledger confirm the matches that rule made, through the same checks ([ADR-0072](decisions/0072-matching-rules.md)). A model's answer is never a confirmation. Ambiguous matches stay in the review queue ([ADR-0078](decisions/0078-typesafe-matcher-assist.md)).
- A dedicated "needs review" visual state for ambiguous matches is reserved but not built; existing badges are used ([docs/design-system.md](design-system.md)).
- **Duplicate payments** (one bill paid twice) are not detected beyond the ambiguity and overpayment checks ([ADR-0039](decisions/0039-automatic-payment-matching.md)).
- Reversal and split transactions have no model beyond the one-to-one rules above; they remain an open product decision ([ADR-0081](decisions/0081-bank-data-read-api.md)).
- Quality of model suggestions on real bank descriptions is **unmeasured**.
- Amounts are combined only within one currency or through an explicit conversion with provenance; items without an acceptable rate are excluded and listed, never silently mixed.
- The outlook compares balances with commitments Ledger knows about. Balances can be stale, transactions can be pending or missing, an unrecorded commitment is not counted.
- From v0.1.9 the estimate adds expected income to this. It leaves out everyday spending, and it was checked with the automated suites only, on invented data. Its limits are in the [release notes](release-notes/v0.1.9.md) and [operations](operations.md).

**Banks and external services**

- Enable Banking: behaviour is as documented publicly and never checked against a live account. Pricing and quotas are not documented in the pages read, and Ledger assumes no limit beyond the bank's. Bank sessions need re-authorisation at the bank's maximum consent validity. A bank that requires PSU headers on user-triggered refreshes needs them to be supplied ([docs/enable-banking.md](enable-banking.md)).
- Rate limits of the decision providers, Frankfurter and Enable Banking are unknown; Ledger applies its own caps (a per-task monthly request cap, a refresh cooldown, a manual rate-refresh limit), which are proposals, not measured numbers.
- TypeSafe System One: the endpoint is used for decide tasks only; quality, rate limits and retention are not verified ([docs/typesafe.md](typesafe.md)).
- Several defaults are proposals that the operator accepted as a group rather than tuned: the decision-task monthly cap (500), the manual rate-refresh limit (one a minute), `rates:read` being administrator-only, the bank refresh cooldown (5 minutes), the rate staleness (5 days) and bank staleness (24 hours).

**Security and operations**

- Failed sign-ins lock a username for everyone not known by a device cookie, so a person who knows a username can keep it locked; restarting the server clears the counts ([ADR-0026](decisions/0026-passwords-sign-in-and-sessions.md)).
- OIDC: one provider, no provider logout, no claim-to-role mapping, tested only against a fake provider ([ADR-0033](decisions/0033-oidc-single-sign-on.md)).
- Token rotation is manual; the host command cannot list or revoke tokens yet; there is no administrator route to reset another user's two-factor set-up (use `ledger auth reset-2fa`) ([docs/auth.md](auth.md)).
- The management listener (`/metrics`, `/healthz`, `/readyz`) is unauthenticated by design. Readiness gates on the database only.
- One Ledger process per database (an advisory lock on Unix). In-memory state (last rate-run status, matching-assist queue, in-memory rate limits) is lost on restart; stored data and bank refresh history are not.
- Anyone who can push a `v*` tag starts the release workflow; there is no approval gate ([docs/release.md](release.md)).
- The Terraform provider stores a generated API token in state (the one exception to write-only secrets); protect and encrypt state. The provider cannot manage bank connections, matches, merchant merges, sessions or two-factor set-up, each with its reason in the coverage inventory. The provider is tested against the pinned go-ledger commit, and the pin moves only by a reviewed change.

**Delivery**

- Releases 0.1.0 to 0.1.9 are published on GitHub (archives, checksums and SBOMs) and as container images on Docker Hub; 0.1.9 is the current published release; 0.1.10 is being prepared and is not published yet. Releases 0.1.0 to 0.1.9 are not signed or attested. The Terraform provider has a signed v0.1.4 GitHub release; its Terraform Registry listing is not done yet, so `terraform init` cannot fetch it from the Registry.
- Accessibility: automated results only; the manual results are pending a person.
- The ADR index in [decisions/README.md](decisions/README.md) previously missed ADR-0068 and ADR-0070; both lines were added with this report.
- [docs/plan.md](plan.md) is the early delivery plan and is **badly out of date**: it was last updated on 2026-11-20 and lists only the repository skeleton as done. It now carries a banner pointing here. This report, the decision log below and the ADRs are the current record.
- Merging the `work` branch to `main` is a decision for the operator and has not been done by this report.

**Unresolved policy** (named in the specification as open at the start; where a decision was later taken it is in the log below):

- Whether Ledger should stay single-person in practice (it has multiple users and roles, with the interface built for one owner).
- Retention beyond "keep indefinitely, explicit purge" (a purge is per connection and only for a disconnected one) and the treatment of split transactions beyond one-to-one automatic matching.
- The detailed requirements behind the named presets (see section 1).
- Three open operator questions inside [ADR-0066](decisions/0066-runtime-settings-api.md), so far unanswered: whether replacing the provider application's key or application id should also require the connections to be reconnected; whether revoking a decision consent, which is gated like granting, should have that gate relaxed (ending a consent is the safe direction); and whether a consent should be required to carry attestations (today none is required and the decision service does not read them at run time). A further question there, whether a failed apply of the rates group should fall back to cache-only instead of keeping the previous service, is also not decided.
- Draft-derived Terraform coverage: the broader coverage taken from the early draft was confirmed by decision D18 (option B, [ADR-0066](decisions/0066-runtime-settings-api.md)); nothing tentative remains.

## 5. Decision log

Decisions were taken by the operator, in most cases by accepting a written recommendation, and are recorded in the ADRs named below. Ledger never presents the outlook as money safe to spend.

| Topic | Decision | Recorded in |
| --- | --- | --- |
| Audience and users | Full multi-user with administrator and read-only roles; the interface is optimised for one owner | [ADR-0021](decisions/0021-users-roles-and-grants.md) |
| Naming | `LEDGER_` environment prefix; API tokens start with `ldgr_` | [ADR-0004](decisions/0004-configuration.md), [0029](decisions/0029-api-tokens-and-bootstrap.md) |
| Currencies and precision | Any ISO 4217 code that appears in data; decimal storage that keeps the entered scale; half-even rounding only at presentation and conversion; one configured reporting time zone; per-currency totals first, a converted total only as a secondary figure with rate provenance, items without an acceptable rate excluded and flagged | [ADR-0005](decisions/0005-money-and-time-primitives.md), [0022](decisions/0022-rate-cache-and-conversion.md), [0010](decisions/0010-serve-wiring-and-reporting-zone.md) |
| Recurrence | Monthly on day N, every N months, annual; month-end days clamp to the last day; 29 February becomes 28 February in non-leap years; edits apply from an effective date forward and paid history is immutable | [ADR-0024](decisions/0024-commitment-definitions.md), [0027](decisions/0027-commitment-occurrences.md) |
| Payment state | Status is derived on every read from payments, overrides and dates, never stored; a manual override carries a reason; an overdue commitment counts from its original due date with any grace shown as an annotation | [ADR-0031](decisions/0031-payment-state-and-manual-payments.md), [0052](decisions/0052-commitment-leeway.md) |
| Occurrences before a commitment existed | Unpaid occurrences due before the commitment was created are shown as "not recorded" and not counted as outstanding; a payment within the person's tolerance counts as paid | [ADR-0042](decisions/0042-not-recorded-and-tolerance-paid.md) |
| Pending, reversed and split transactions; retention | Pending transactions only suggest; a reversal reopens the occurrence with an audit entry; one transaction can be allocated across several occurrences and part payments are supported, automatic matching is one-to-one; provider-deleted transactions are marked "no longer reported", never hard-deleted; data is kept until an explicit purge of a disconnected connection, which first takes evidence snapshots so paid occurrences stay paid ("bank evidence purged on <date>"), keeping merchants, aliases and the person's own typed reasons (operator decision) | [ADR-0020](decisions/0020-bank-import-engine.md), [0031](decisions/0031-payment-state-and-manual-payments.md), [0035](decisions/0035-payment-matches-and-corrections.md), [0082](decisions/0082-explicit-purge-of-bank-facts.md) |
| Matching safeguards | Automatic confirmation only under the listed checks; a person's confirmation is never undone by automatic matching; rules suggest, and confirm only if marked so and only through the same checks; model output only suggests | [ADR-0035](decisions/0035-payment-matches-and-corrections.md), [0039](decisions/0039-automatic-payment-matching.md), [0072](decisions/0072-matching-rules.md) |
| Unconfirm and provenance | A confirmation can be undone, and match events record who or what acted | [ADR-0045](decisions/0045-unconfirm-and-match-provenance.md) |
| Manual payment replaced by a bank match | A bank match can replace a manual record; the record is restored if the match is undone or unmatched, and stays replaced if the payment was reversed | [ADR-0049](decisions/0049-confirm-match-replacing-manual-payment.md) |
| Enable Banking modes | The public documentation does not use "app mode" or "developer mode". In Ledger, app mode is an unrestricted production application and developer mode is a restricted production application with the person's own accounts. Both can be used at the same time, chosen per connection | [ADR-0023](decisions/0023-enable-banking-adapter.md), [0041](decisions/0041-enable-banking-setup-docs.md), [docs/enable-banking.md](enable-banking.md) |
| Bank refresh | Background refresh with a per-connection cooldown on requested refreshes (default 5 minutes); bank data is stale after 24 hours | [ADR-0028](decisions/0028-background-refresh-scheduler.md), [0055](decisions/0055-bank-refresh-request-cooldown.md) |
| Exchange rates | Frankfurter with historical access; refreshed daily; a rate is stale after 5 days; each rate records its provider and retrieval time | [ADR-0022](decisions/0022-rate-cache-and-conversion.md), [0046](decisions/0046-frankfurter-rate-adapter.md), [0048](decisions/0048-rates-api-ui-metrics-readiness.md) |
| Categories, labels, buckets | Assignments are user data kept apart from bank facts; buckets and categories are usable as filters and as an outlook slice | [ADR-0053](decisions/0053-organisation-model.md), [0059](decisions/0059-outlook-bucket-slice-and-organisation-filters.md) |
| Delayed-payment planning | A plan is never a payment: the original obligation, due date and overdue history stay; plans carry a type (personal, creditor agreed, documented grace) and explicit fees; leeway is only what the person states, never guessed | [ADR-0050](decisions/0050-deferral-plans.md), [0052](decisions/0052-commitment-leeway.md), [0056](decisions/0056-deferral-planning-ui.md) |
| Merchants | A local curated baseline plus the person's confirmations works fully offline; any remote enrichment source is off by default and nothing is paid for without approval; merchants have a stable identity with aliases | [ADR-0051](decisions/0051-merchant-model-and-corrections.md), [0054](decisions/0054-merchant-enrichment-sources.md), [0058](decisions/0058-merchant-records-aliases-and-merging.md) |
| Decision-provider policy | Review by default; automatic application only for categorisation, reversible, with a confidence floor (default 0.90); only permitted fields are sent (description, merchant name and candidate names by default, never account numbers, counterparty names or balances); per-task consent, monthly request cap, no automatic fallback; alerts are in-app | [ADR-0060](decisions/0060-decision-provider-layer.md), [0065](decisions/0065-decision-tasks.md), [0079](decisions/0079-auto-apply-confidence-floor.md) |
| TypeSafe | Optional, off by default, decide tasks only; consent recorded per purpose before use; what is sent is documented; the matcher assist asks only in the background and only suggests | [ADR-0074](decisions/0074-typesafe-adapter.md), [0077](decisions/0077-typesafe-adapter-amendments.md), [0078](decisions/0078-typesafe-matcher-assist.md) |
| Sessions, lockout, tokens | Defaults accepted for sessions and lockout; a device cookie does not keep a person signed in; a password change keeps tokens; only the root token can create tokens; the root account and root token are protected from other tokens | [ADR-0026](decisions/0026-passwords-sign-in-and-sessions.md), [0029](decisions/0029-api-tokens-and-bootstrap.md) |
| OIDC | Optional, one provider, links by the person, no provisioning unless enabled, break-glass on the host | [ADR-0033](decisions/0033-oidc-single-sign-on.md) |
| Operations parameters | Outbound timeouts and bounded retries for idempotent reads; optimistic concurrency with conflict responses; outbox retry with retention; readiness gates on the database only; backup with `ledger backup` and an automatic pre-migration backup | [ADR-0011](decisions/0011-api-conventions-and-openapi.md), [0012](decisions/0012-transactional-outbox.md), [0009](decisions/0009-metrics-and-health.md), [0019](decisions/0019-backup-restore-and-instance-lock.md) |
| Operational paths | With a management listener configured, the main listener answers 404 for `/healthz`, `/readyz` and `/metrics`, so a misdirected probe fails loudly | [ADR-0080](decisions/0080-ops-paths-404-on-main-listener.md) |
| Runtime settings (two scope reductions approved by the operator) | Every user-configurable product setting is a runtime setting managed through the API. Reduction 1: deployment settings (listeners, database, timeouts, key material) stay file and environment only, with a read-only `GET /settings/deployment`. Reduction 2: matching windows, outbox limits and the refresh budget stay constants in code | [ADR-0066](decisions/0066-runtime-settings-api.md) |
| Auto-apply confidence | Operator decision: a per-task minimum confidence for automatic application, default 0.90 | [ADR-0079](decisions/0079-auto-apply-confidence-floor.md), provider `auto_apply_min_confidence` |
| Own model suggestions | Maintainers' decision: the engine drops its own untouched model suggestions | [ADR-0078](decisions/0078-typesafe-matcher-assist.md) |
| Match data in the transaction API | Maintainers' decision: match data in the transaction API needs `commitments:read` | [ADR-0081](decisions/0081-bank-data-read-api.md) |
| Terraform review actions | Maintainers' decision: the provider keeps review actions (confirming matches, merchant merges) as documented exceptions | provider repository ADR-0005 |
| Terraform coverage | Blanket coverage of settings and objects, with explicit exceptions for bank facts, consent, sessions, credentials, two-factor and interactive flows; API token values are write-once; the provider checks the supported API major version | provider repository ADR-0005, 0008, 0015, 0016 |
| Configuration schema | A JSON Schema (draft 2020-12) generated from the typed configuration beside the examples; secrets marked write-only and invalid in the file; limits stated | [ADR-0084](decisions/0084-configuration-json-schema.md) |
| Releases | Registry for container images is Docker Hub (the v0.1.0 to v0.1.9 images are published there); the Terraform provider is signed by a GPG key, and its Terraform Registry listing is not done yet. Binaries for linux amd64 and arm64 and darwin arm64, checksums and SBOMs | [ADR-0018](decisions/0018-release-workflow.md), [docs/release.md](release.md) |
| Secrets | Never in files, commits, prompts, logs or reports; live integration checks need an operator-approved secret source | [docs/settings.md](settings.md), [ADR-0004](decisions/0004-configuration.md) |
| Presets | Titles only; the build follows the brief's explicit statements | section 1 |

## 6. Checklist against the acceptance criteria and expected deliverables

Status words: **verified offline** (an automated check ran, section 2), **documented** (a document exists; no automated check beyond link and drift checks), **unverified** (cannot be checked here, section 3), **open** (an unresolved policy, section 4).

### 6.1 Acceptance criteria

| Criterion | Status | Evidence |
| --- | --- | --- |
| A local Ledger serves the API and the embedded UI and supports the offline finance journey | Verified offline | e2e `journey.spec.ts` against the real binary and a simulated bank |
| Enable Banking: implemented and documented app and developer modes, tested provider boundary | Verified offline (fixtures and a simulated API); live behaviour unverified | Section 1.1; [docs/enable-banking.md](enable-banking.md); the Terms of Service section is unread |
| Monthly totals and payment states stay correct after reload, repeated imports, match correction and delayed-payment planning | Verified offline | `journey.spec.ts`, import-engine idempotency tests, `deferral.spec.ts` |
| Cross-currency totals never silently mix amounts; rates show provenance and freshness | Verified offline | `internal/domain/fx` and reporting tests, `rates.spec.ts` |
| Deferrals keep original obligations and overdue history; catch-up totals do not double count | Verified offline | `deferrals_api_test.go`, `outlook_planned_api_test.go`, `deferral.spec.ts` |
| Required two-factor blocks access until satisfied | Verified offline | `twofactor_test.go` |
| Disabled password sign-in redirects to OIDC; unlinked identities get no access unless provisioning is enabled | Verified offline against a fake provider only | `internal/oidc` tests, `oidc_test.go` |
| Ending another session takes effect on its next request | Verified offline | session tests in `signin_test.go` and `internal/store/auth` |
| Tokens shown once, hashed, grant-limited, revocable, bootstrappable without the UI, audited without secrets | Verified offline | `tokens_test.go`, `roottoken_test.go`, `audit_test.go` |
| An MCP client can authenticate, list tools and call a read tool; a missing grant gives a clear error; every write is audited | Verified offline | `mcp_test.go` and the other `mcp_*_test.go` files |
| Terraform provider in its own repository: import, clean reapply, drift, offline real-instance acceptance tests | Verified offline | Provider `make acceptance` (section 2). Registry publication not done |
| Disabled optional integrations do not block startup; failures keep local functionality safe | Verified offline | `serve_test.go`, `settings_pulse_test.go`, enrichment and decision-provider tests |
| Events published from a transactional outbox with stable retry IDs | Verified offline | `internal/outbox` and `internal/pulsebus` tests; no live Pulse |
| Categories, labels, buckets, model decisions and merchant enrichment meet their semantics and safeguards | Verified offline | Section 1.1 organisation, merchant and decision rows |
| Responsive and accessibility checks on the core journey, with manual results recorded | **Partly**: automated axe and responsive runs pass; the manual keyboard and screen-reader results are **not recorded** (pending a person) | [docs/accessibility-verification.md](accessibility-verification.md), [docs/accessibility.md](accessibility.md) |
| Configuration, observability, security, CI/CD, documentation and licensing implemented | Verified offline for the local targets; CI results are on the pull request, not recorded here | Sections 1.2 and 1.3 |
| Unresolved policy is explicit | Done | Section 4 |

### 6.2 Expected deliverables

| Deliverable | Status | Where |
| --- | --- | --- |
| Application source and embedded frontend | Delivered | go-ledger |
| Terraform provider source | Delivered | terraform-provider-ledger |
| Forward-only SQLite migrations | Delivered, 39 | `internal/store`, [ADR-0003](decisions/0003-sqlite-driver-and-migrations.md) |
| Versioned, served OpenAPI | Delivered | `internal/httpapi/openapi.yaml` |
| Configuration schema, `config check`, `config env`, synchronised examples | Delivered | [ADR-0004](decisions/0004-configuration.md), [ADR-0084](decisions/0084-configuration-json-schema.md): `ledger config schema` and the committed `config.schema.json` (regenerated by `make config-examples`); `internal/config/schema_test.go` (`TestSchemaInSync` drift, `TestSchemaAcceptsWhatTheLoaderAccepts`, `TestSchemaRejectsWhatTheLoaderRejects`). Stated limits: no numeric or duration ranges, no cross-key rules, a few cases the schema accepts and the loader rejects. Drift is part of `make check` |
| Enable Banking setup for both modes | Documented | [docs/enable-banking.md](enable-banking.md) |
| Authentication, OIDC, break-glass, token bootstrap, rotation, least privilege | Documented | [docs/auth.md](auth.md), [docs/oidc.md](oidc.md) |
| Terraform inventory, exceptions, import, examples, compatibility, prerequisites, state-secret guidance | Delivered in the provider repository | Its ADR-0005 and generated docs |
| MCP client configuration and tool documentation | Documented | [docs/mcp.md](mcp.md) |
| Event catalogue and Pulse configuration | Documented | [docs/events.md](events.md) |
| Documented precision, rounding, provenance, matching safeguards, recurrence, data sharing | Documented | Decision log; ADRs; [docs/rules.md](rules.md), [docs/typesafe.md](typesafe.md) |
| Operations documentation (freshness, listener exposure, migration recovery, backup and restore) | Documented | [docs/operations.md](operations.md), [docs/backup-restore.md](backup-restore.md); network file systems untested |
| Offline suites, accessibility record, executed-check report | Delivered | Sections 1 to 3; this report |
| GitHub Actions validation and release | Delivered, not run on GitHub by this report | [ADR-0007](decisions/0007-ci-validation-workflow.md), [ADR-0018](decisions/0018-release-workflow.md) |
| Apache-2.0 licence, NOTICE | Delivered | `LICENSE`, `NOTICE` |
| Record of decisions, tradeoffs, limitations, unresolved issues | Delivered | Sections 4 and 5 |
