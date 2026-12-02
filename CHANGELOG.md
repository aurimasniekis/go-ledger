# Changelog

All notable changes to Ledger are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Ledger records commitments and balances. Its outlook is never a statement of money that is safe to spend.

## [Unreleased]

### Added

- **Account purpose date:** bank accounts carry `purpose_set_at` and `GET /bank-accounts/{id}/purpose` carries `set_at`, when the person made the current purpose choice (UTC; null without one). The Go client has both fields. The account page's "You set … on <date>" reads it, so the date shows without `audit:read`, and the purpose history is loaded from the audit log only when History is opened ([ADR-0097](docs/decisions/0097-accounts-and-purpose-control.md) amendment).
- **Next due on the commitments list** ([ADR-0103](docs/decisions/0103-commitment-next-due.md)): each item of `GET /commitments` carries `next_due`, the earliest occurrence due today or later that is still owed (date, amount with currency, status, and the occurrence ID once it is stored), computed by the server from the stored occurrences and the schedule without storing anything. The Commitments screen shows it, so a yearly or every-few-months commitment shows its real next date instead of "Not before". The Go client's `ListCommitments` returns it; the MCP `list_commitments` tool describes it.
- **Un-reject a payment match** (operator decision D-REJECT-UNDO, [ADR-0045](docs/decisions/0045-unconfirm-and-match-provenance.md) and [ADR-0035](docs/decisions/0035-payment-matches-and-corrections.md) amendments): `POST /api/v1/payment-matches/{id}/unreject` takes back a rejected suggestion, which becomes a suggestion again (To review) and the pair's live suggestion for the matching engine. Only the person who rejected it (by session, token or MCP) and only inside the same server-side undo window as unconfirm (403 `match_undo_not_decider`, 409 `match_undo_window_closed`); an unmatched confirmation stays final (409 `invalid_match_state`). History action `unrejected`, audit `payment_match.unrejected` with `via`. Go client `UnrejectPaymentMatch` and MCP tool `unreject_payment_match`. Migration 0043 runs on the first start. The web UI's Undo follows.
- **Each matching rule's last run** ([ADR-0106](docs/decisions/0106-matching-rule-last-run.md)): every rule from `GET /api/v1/rules` and `GET /api/v1/rules/{id}` gains `last_run`, its outcome in the latest matching run that evaluated it. That is `complete`, `incomplete` or `failed`, with when it ran, the rule version it evaluated, the candidate pairs it was evaluated on, matched and failed on (null when failed), and reason codes. It is `null` before any run. It is kept in the database (migration 0044), so it survives a restart. The Go client, `ledger rules list` and `get`, and the MCP rule tools follow. The web UI does not show it yet.

### Changed

- The Go client's `ListCommitments` and `AllCommitments` now return `ListedCommitment` (the commitment with its `next_due`) instead of `Commitment` (as in 0.1.2). The commitment fields are promoted from the embedded `Commitment`, so reads such as `item.Name` still compile; code that assigns a whole result to a `Commitment` must use `item.Commitment`.

### Fixed

- **Cancelled requests:** a request whose client went away while its database transaction was open was logged and counted as `internal_error` ("store: commit: sql: transaction has already been committed or rolled back"). The transaction was already rolled back in full; the store now says it was cancelled, and the server records such a request as 499 at info level instead of a 500 (ADR-0006 amendment).

## [0.1.2] - 2026-12-01

The web UI's second redesign release: the Monthly view, the Accounts screens (accounts by purpose, the Banks card, account detail and Settings › Purposes) and Transactions move to the new design, after Home in 0.1.1. The API gains what the Transactions list and the Monthly view need; nothing existing is removed. The other screens, the Connections page included, keep their earlier layout until their redesign. Details and what is not redesigned yet are in [the release notes](docs/release-notes/v0.1.2.md).

### Security

- **Web toolchain:** `cross-spawn` is updated to 7.1.2 in the web lockfile, which fixes GHSA-ghv9-86vm-4v8m (command injection when spawning batch files on Windows; first patched in 7.1.0). It is a development dependency of the web tooling, not part of the server binary.

### Changed

- **Accounts by purpose** ([ADR-0097](docs/decisions/0097-accounts-and-purpose-control.md)): the Accounts screen groups the accounts by purpose with each group's server total per currency, shows the day-to-day Balance, savings and what is owed as tiles, and lists the banks with their freshness and consent date. An account's page shows its balances with bank dates, a 90-day balance chart with a table view, its latest transactions and the bank's facts. **Settings › Purposes** switches which purposes count toward Balance and the outlook.
- **Monthly view redesigned** ([ADR-0095](docs/decisions/0095-monthly-view-bento.md)): the header states the server's facts (statuses as of the reporting day, bank freshness, and how many commitments a bank match paid). Four tiles show the month's figures from the server (scheduled, paid, still due, carried in), each currency has one line with a split bar, and one list groups the rows as Overdue, Upcoming, Paid, Not recorded and Cancelled. Actions sit in a ⋯ menu, saves open a Sheet and confirm with a Toast that offers Undo, and a row with a waiting bank suggestion links to Matches. Phones get a compact row layout. The browser adds no figure of its own.
- **Transactions redesigned** ([ADR-0098](docs/decisions/0098-transactions-list-and-detail-panel.md)): the list sits beside a detail panel for the selected transaction, with a phone feed. Filters for direction, booking state, own transfers, category, search and amount order are on the list, with counts from the server. An own-transfer mark can be set and undone from the panel; a pairing the server suggests is only a suggestion until a person marks it.
- **Money amounts:** the group separators of large figures are spaced apart, and the currency code keeps its own space. Display only; the stored and API amounts are unchanged.
- **Home's weekly bars:** the money-in and money-out weeks are drawn in equal slots, a week cut at the end of a span is drawn narrower, and an outlier week is shortened with a visible break and a read-out that says so. Every other bar stays proportional.
- **Development:** the end-to-end suite passes `SM_CHROMIUM_ARGS` to Chromium, for hosts whose Chromium sandbox is unavailable. Unset, nothing changes.
- **Test stability:** web unit and end-to-end tests wait for the Toast, and for Undo to be clickable, before they click; the Money and Toast component tests read the spoken and sighted text separately (#306, #307). Not user-visible.

### Added

- **Monthly view: kind, paid date, upcoming** ([ADR-0096](docs/decisions/0096-month-summary-kind-paid-date-upcoming.md)): each item of `GET /api/v1/occurrences/summary` gains `commitment_kind`, its payment `evidence` (manual payments, and bank matches with the bank's transaction, booking date and description kept apart; the description needs `banking:read`) and, when paid, `paid` (the date and the evidence it comes from, and whether a status override made it paid). Each currency's totals gain `upcoming` and `upcoming_count`: still due and not overdue, so upcoming + overdue = outstanding. `bank_text_redacted` on the evidence is true exactly when no bank description is shown there (a purged transaction, or a bank member without bank facts, reports true as well). The Go client gains `GetMonthSummary`; the MCP tool description follows.
- **Transactions list: transfers, category, search, counts, amount order** ([ADR-0099](docs/decisions/0099-transactions-list-transfers-search-counts.md)): each transaction of `GET /api/v1/transactions` gains `transfer_mark` (the person's own-transfer mark), `possible_own_transfer` (the cash flow's pairing suggestion), `category` (with `category_redacted` without `organisation:read`) and, on each match, the commitment's ID and name and the due date. New filters `transfer`, `category_id` (needs `organisation:read`) and `q` (description or counterparty text; needs `banking:read`; never logged), and `order=amount_asc|amount_desc`, which sorts by currency, then amount within it, never comparing currencies. `GET /api/v1/transactions/counts` counts what the same filters select. Go client (`CountBankTransactions`) and MCP (`count_bank_transactions`) follow, and the MCP description of `list_bank_transactions` names the amount order.
- **Set an account's purpose in the web UI:** the Purpose card on an account's page saves at once, offers Undo, keeps the bank's type visible beside your choice and returns to the bank's default on request; a change made elsewhere is reloaded, not overwritten.

## [0.1.1] - 2026-12-01

A redesigned web UI (direction B, Bento) with Home as the landing page, account purposes that decide what counts in the balance, cash flow, and container set-up documentation. Migrations 0040 to 0042 run on the first start; back up with `ledger backup` before upgrading.

### Changed

- **App shell** ([ADR-0091](docs/decisions/0091-bento-app-shell.md)): an icon rail on desktop, a tab bar with a More sheet on phones, a top bar beside the page title, and a bank-data freshness pill on every page that fails closed (it never claims fresh data it could not read).
- Times read as relative instants ("under 1 minute ago"), and passed deadlines read in the past tense.
- **Negative amounts use the real minus sign:** the web UI's money formatter writes U+2212 instead of the hyphen-minus, and screen readers still hear "minus". Display only; the API and stored amounts are unchanged.
- **The outlook's balance counts by account purpose** ([ADR-0093](docs/decisions/0093-outlook-balance-by-purpose.md)): `currencies[].balance` and "balance minus still due" now count only accounts whose purpose counts toward the balance (by default `day_to_day` only; an account whose bank type is not read yet counts as day-to-day). Credit cards and loans are never counted, and turning their counting on is refused. An account whose bank reports no type, or a code that cannot be parsed, defaults to `day_to_day` and keeps counting (only a present code that is not mapped, such as `TRAN`, gives `other`, which is not counted); accounts stored before this fix as `other` with no type are repaired by migration 0042. Each account gains `provider_account_type` (null when the bank gave none). Each currency gains `by_purpose` totals (savings, emergency fund, owed and the rest, each with its account count, oldest bank date and stale count; owed keeps the bank's sign), each account its `purpose_source` and the reasons `purpose_not_counted` and `owed`, and `balances.counted_purposes` lists what is counted. Go client, MCP descriptions and the web outlook's wording follow.
- Account purpose writes: a counting `PUT` of the default value without a version stores nothing, and a `DELETE` without `If-Match` of a purpose choice or counting setting that does not exist answers 404 instead of 428.

### Added

- **Account purpose** ([ADR-0089](docs/decisions/0089-account-purpose.md)): each bank account has a purpose (day-to-day, savings, emergency fund, credit card, loan, investment, other), defaulted from the bank's account type and changeable through `PUT /bank-accounts/{id}/purpose` (the web screen for changing it comes later); Home lists the accounts by purpose. The choice and the per-purpose counting setting are versioned (`If-Match`, 409 on conflict), and the counting setting needs `settings:write`. An unreadable bank type code is dropped and never fails an import.
- **Home: Savings, Money in and Money out:** Home shows Balance (counted purposes only), Savings and Emergency fund, Owed on cards, and Money in and Money out against the same days of the previous month, with weekly bars per currency (and a screen-reader table of the same weeks). Each tile names what it leaves out: transfers between your own accounts, pending transactions, and comparison days before the bank history starts. All figures come from the server; the client adds nothing up.
- **Containers:** the install guide, README and `docs/operations.md` show how to create the first user in a container before the first start, and the stop, one-shot, start recipe for later host commands (including Compose). The host commands' "another Ledger process is using this database" refusal now points to that recipe.
- **Weekly cash-flow series:** each currency of `GET /api/v1/cash-flow` gains `weekly` and `previous_weekly`, the period and compare_to split into Monday-start weeks (cut at the span's ends) with exact money in, money out and count, counted by the same rules as the totals so per currency the weeks add up to them ([ADR-0094](docs/decisions/0094-weekly-cash-flow-series.md)). Go client types follow.
- `GET /api/v1/attention` (and the MCP tool `get_attention`): exact counts of matches awaiting a decision, matches resting on a changed bank transaction, pending suggestions, open alerts, connections needing action, unmatched outgoing transactions and overdue per currency, each only for the grants the caller holds ([ADR-0087](docs/decisions/0087-attention-counts.md)).
- **Web UI design foundation (direction B, Bento):** new light and dark tokens, Inter Variable (self-hosted, latin and latin-ext) with tabular figures, larger radii and a card shadow, and shared primitives (page header, cards, stat tiles, money, chips for status, corrections, suggestions and the two freshness clocks, relative time, progress split, sparkline and bars, caveat, key caps, skeleton, toast with Undo and Retry) shown on `/design`, now for signed-in users only ([ADR-0090](docs/decisions/0090-bento-design-foundation.md)). Screens pick up the colours and font; their redesign follows.
- **Home at `/`:** the landing page is now Home instead of a redirect to the monthly view: what needs attention (from `GET /attention`), the bank balance per currency as each bank reported it with its caveat and both freshness clocks, this month's paid, upcoming and overdue commitments with the overdue and next-due rows, an outlook summary and the latest bank transactions. Each part loads, fails and is shown by grant on its own; a payment can be recorded from a row in a side sheet, with Undo ([ADR-0092](docs/decisions/0092-home-at-root.md)). The monthly view stays at `/month`.
- `needs_review` filter on `GET /payment-matches` and `direction` filter on `GET /transactions`; the Go client has `GetAttention` and the matching filter fields.
- `GET /me` also returns the owner's `username` and `display_name` (null when none is set; for an API token, its owner's) and a `reporting` object with the effective reporting `timezone`, the reporting `currency` (null when none is set) and `today` in that zone. Every authenticated principal can read them.
- **Cash flow:** `GET /cash-flow` gives money in and money out of a month per currency from booked transactions, compared with the same days of the previous month, with coverage (stale accounts, history that starts late) and the transactions it leaves out. Transfers between your own accounts are not recognised automatically, because the banks' counterparty account numbers are not imported: mark them with `PUT /transactions/{id}/transfer-mark` and possible transfers are listed for you to check. Go client methods and MCP tools for both ([ADR-0088](docs/decisions/0088-cash-flow-and-transfer-marks.md)).

### Fixed

- Merchant, rule, decision-settings, monthly and commitments screens no longer scroll sideways at 320 px with 200% text, including with wider system fonts; form hints break long tokens ([ADR-0085](docs/decisions/0085-layout-under-wider-fonts.md)).

## [0.1.0] - 2026-11-29

First release: the initial build. Design decisions are in [docs/decisions](docs/decisions/README.md); what was and was not verified is in [docs/verification-report.md](docs/verification-report.md). The Terraform provider is released from its own repository.

### Added

- **Application:** one Go binary serving the HTTP API and the embedded web UI; SQLite storage (pure-Go driver, forward-only migrations, WAL, foreign keys); exact decimal money with currency and UTC time, with a configured reporting timezone; graceful shutdown, request limits and timeouts.
- **Bank data:** a pluggable banking-provider boundary with Enable Banking implemented first (app mode and developer mode per connection, as defined in [docs/enable-banking.md](docs/enable-banking.md)); idempotent import that keeps bank facts separate from user corrections; accounts, balance history, freshness and a filterable transaction list; background refresh with a cooldown and visible stale, disconnected and failed states; explicit purge of a connection's bank facts (`ledger purge connection`).
- **Commitments and payments:** recurring commitments (service, server, domain, subscription, debt repayment) with occurrences; payment state derived and never stored; manual payments, status overrides, "not recorded" and tolerance-paid; delayed-payment plans that keep the original obligation and overdue history; leeway and priority.
- **Matching:** safeguarded automatic confirmation, suggestions, manual matches, corrections, reversal, unconfirm with provenance, replacing a manual payment; optional expr-lang matching rules that only suggest; an optional decision-provider layer (OpenAI, OpenRouter, Anthropic, TypeSafe System One), off by default, with consent, field allow-lists, budgets and review by default.
- **Views:** monthly view of paid, upcoming and overdue commitments with per-currency totals; outlook of recorded commitments still due against bank balances; currency conversion through a local SQLite rate cache (Frankfurter) with provenance and freshness, excluding items without an acceptable rate.
- **Organisation:** categories, labels, buckets, merchants with aliases, merging and optional enrichment.
- **Access and security:** users with administrator and read-only roles; password sign-in with sessions, CSRF protection and lockout; TOTP and recovery codes; optional OIDC; API tokens (shown once, hashed, grant-limited); audit log without secret values.
- **Interfaces:** Management API with a versioned, served OpenAPI document, structured errors, pagination, filtering and optimistic concurrency; Go client and CLI management commands; MCP server; runtime settings API; optional Pulse event publishing from a transactional outbox.
- **Operations:** YAML, environment and `.env` configuration with `config check`, `config env` and a JSON Schema; structured logs, Prometheus metrics, health and readiness on a separate management listener; `ledger backup` and `ledger restore`; instance lock.
- **UI:** responsive React interface with a Night Owl-inspired light and dark design system, and shared loading, empty, failed, stale and disconnected states; automated accessibility checks (WCAG 2.2 AA target).
- **Delivery:** GitHub Actions validation and release workflows; release binaries (linux amd64 and arm64, darwin arm64), checksums, SBOMs and a multi-arch container image; a documentation site with screenshots on GitHub Pages; Apache-2.0 licence with NOTICE and a third-party licence report.

### Known limitations

- **Matching safeguards are safeguards, not proof.** Automatic confirmation requires the same currency, an exact amount (or the person's tolerance, short only), a booked transaction, a date within three days, exactly one candidate on each side and nothing already assigned; with an active deferral plan, a date within three days of the planned date also passes ([ADR-0039](docs/decisions/0039-automatic-payment-matching.md)). A description similarity never proves a payment; pending transactions only suggest. Ambiguous matches stay in the review queue.
- Rules and model output only suggest; a model's answer is never a confirmation. Quality of model suggestions on real bank descriptions is unmeasured.
- Duplicate payments (one bill paid twice) are not detected beyond the ambiguity and overpayment checks. Reversal and split transactions have no model beyond the one-to-one rules; they remain an open product decision.
- The outlook compares balances with the commitments Ledger knows about. It is **not** a statement of money that is safe to spend: balances can be stale, transactions can be pending or missing, and an unrecorded commitment is not counted.
- Enable Banking's terms of use (the "Restriction of Use" section) have not been read, so the limits on developer-mode use are unconfirmed.
- The design presets named in the brief (such as the Night Owl-inspired look) were titles only; their texts were never available, so conformance to them is unknown ([verification report](docs/verification-report.md) §1).
- Enable Banking behaviour follows its public documentation and was never checked against a live account. Rate limits of Enable Banking, the decision providers and Frankfurter are unknown; Ledger's own caps (decision-task monthly cap, refresh cooldown, manual rate-refresh limit) and the freshness thresholds are proposals, not measured numbers.
- TypeSafe System One (off by default): used for decide tasks only; quality, rate limits and retention are not verified.
- Failed sign-ins lock a username for everyone not known by a device cookie; restarting the server clears the counts.
- OIDC: one provider, no provider logout, no claim-to-role mapping, tested only against a fake provider.
- Token rotation is manual; the host command cannot list or revoke tokens yet; there is no administrator route to reset another user's two-factor set-up (use `ledger auth reset-2fa`).
- The management listener (`/metrics`, `/healthz`, `/readyz`) is unauthenticated by design; readiness gates on the database only.
- One Ledger process per database. In-memory state (last rate-run status, matching-assist queue, in-memory rate limits) is lost on restart; stored data and bank refresh history are not.
- Accessibility: automated results only; the manual keyboard and screen-reader pass is pending a person.
- A dedicated "needs review" visual state for ambiguous matches is reserved but not built.
- Anyone who can push a `v*` tag starts the release workflow; there is no approval gate ([ADR-0018](docs/decisions/0018-release-workflow.md)).
- The Terraform provider stores a generated API token in state (protect and encrypt state) and cannot manage bank connections, matches, merchant merges, sessions or two-factor set-up.

Not verified for this release: live Enable Banking, live decision providers, a real identity provider, a manual accessibility pass, real container-registry publication, and a deployment behind real proxies. Verification was offline, with fixtures, test doubles and an end-to-end suite against the real binary and a simulated bank. See [docs/verification-report.md](docs/verification-report.md) §3–4 for the full list of what was not verified (including load, soak and large-database behaviour, real devices beyond Chromium, backup and restore on network file systems, and release signing).

[Unreleased]: https://github.com/aurimasniekis/go-ledger/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/aurimasniekis/go-ledger/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/aurimasniekis/go-ledger/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/aurimasniekis/go-ledger/releases/tag/v0.1.0