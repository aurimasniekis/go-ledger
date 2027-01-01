# Operating Ledger

How Ledger behaves when its data is old, when something it depends on is down, and what to watch. It is for the person running `ledger serve`. Every key, endpoint and metric below is taken from the code; where something could not be confirmed from the code it is marked **unverified**. Defaults are the ones in [`config.example.yaml`](../config.example.yaml), which is generated from the configuration definition; a test compares the defaults in the page's `| key | default |` tables with that definition.

**Ledger never tells you money is safe to spend.** The month view shows what is paid, upcoming and overdue among the commitments you recorded. The outlook compares recorded commitments still due with the bank balances Ledger last fetched. The estimate adds the income you expect and follows both day by day; everyday spending is not in it, and it is not a forecast of spending. All are only as good as their freshness, which is why every figure carries it. Neither is advice or a guarantee.

Related pages: [configuration and runtime settings](settings.md), [backup and restore](backup-restore.md), [demo data](demo-data.md), [Enable Banking setup](enable-banking.md), [Pulse events](events.md), [authentication](auth.md), [release](release.md), [MCP](mcp.md), [TypeSafe](typesafe.md). Background: ADR [0009](decisions/0009-metrics-and-health.md) (metrics and health), [0028](decisions/0028-background-refresh-scheduler.md) (scheduler), [0048](decisions/0048-rates-api-ui-metrics-readiness.md) (rates), [0055](decisions/0055-bank-refresh-request-cooldown.md) (refresh cooldown), [0060](decisions/0060-decision-provider-layer.md) (decision providers), [0078](decisions/0078-typesafe-matcher-assist.md) (matching assist).

## The principle: local data stays, external trouble is shown

Everything Ledger shows comes from its own SQLite database. Bank data, exchange rates, decision-provider suggestions and Pulse events are all fetched or sent in the background or on request, and a failure of any of them never deletes or hides what is already stored. What changes is the label: the data is marked stale, failed or disconnected, with its last success time. Commitments, manual payments, corrections and matches are yours and live only in the database, so they stay readable and editable through any outage of the outside world. Only the database itself going away stops Ledger (see readiness below).

## Freshness and degraded states, per source

| Source | States | Where you see it | What you can do |
| --- | --- | --- | --- |
| Bank connection (per connection, and per account) | Connection `status`: `pending`, `active`, `reconnect_required`, `failed`, `disconnected`. Connection `freshness` (a string) and account `freshness.state`: `fresh`, `stale`, `failed`, `reconnect_required`, `disconnected`, `never_refreshed` | `GET /api/v1/bank-connections` and `/{id}`: the connection's `freshness` string; per account, `accounts[].freshness` (an object: `state`, `stale`, `last_success_at`, `last_attempt_at`, `last_error` with `kind` and `code`, `notice_code`); also `needs_reconnect`, `consent_valid_until`, `consent_expires_soon`, `last_refresh_run`, `last_success_at` (the connection's last successful fetch), `refresh_running`, `refresh_available_at`, `schedule`, `as_of`. The connections page, month view and outlook show the same state, and the outlook says when balances are not fresh. | Refresh now (`POST /api/v1/bank-connections/{id}/refresh`, subject to the cooldown below); reconnect when consent has expired or was withdrawn; fix the Enable Banking application settings when a connection shows no provider |
| Background refresh scheduler | Per connection `schedule.state`: `waiting`, `due`, `running`, `backoff`, `rate_limited`, `budget_exhausted`, `not_active`, `no_provider`; also `next_attempt_at` and `consecutive_failures` | The same connection resource; log lines with `job=bank_refresh_scheduler`; `ledger_job_runs_total{job="bank_refresh_scheduler"}`, `ledger_job_last_run_timestamp_seconds`, `ledger_job_duration_seconds` (idle passes are not counted); gauge `ledger_bank_accounts{freshness}` | Switch with `banking.refresh.enabled`; tune `interval`, `max_backoff`. While it is off the `ledger_bank_accounts` gauge keeps the value of the last pass, so read the connection list for current freshness (settings.md) |
| Exchange rates (optional, Frankfurter) | A cached rate is `stale` after `rates.stale_after` (default `120h`, 5 days), measured from retrieval and from its rate date. Converted totals leave a currency out when no acceptable rate exists and list it as excluded (for example `no_provider`, `conversion_timed_out`) | `GET /api/v1/rates` (each item has `stale`, `stale_reason`, `retrieved_at`), `GET /api/v1/rates/status` (provider, source, last run since start, last full success), the `/rates` page, and the rate, date and age on every converted figure in the month view and outlook. Metrics: `ledger_rates_refresh_runs_total{trigger,outcome}`, `ledger_rates_last_success_timestamp_seconds`, `ledger_rates_last_run_timestamp_seconds`, `ledger_rates_provider_enabled` | Administrators can refresh (`POST /api/v1/rates/refreshes`, `rates:write`, once a minute); otherwise wait. Rates cached while the provider was on stay in use until stale. The last-run status is in memory and empty after a restart |
| Decision providers and decision tasks (optional; OpenRouter, OpenAI, Anthropic, TypeSafe) | A task that is off, has no recorded consent, has reached its monthly cap, timed out or hit a provider outage makes no suggestion and changes nothing. A settings write that could not rebuild a component reports `apply_state: failed` with a code; a stored key that does not open under the current key-encryption key is `unreadable` | `GET /api/v1/decision-providers`, `/decision-tasks`, `/decision-consents`, and the settings groups (`apply_state`); `ledger_decision_questions_total{task,outcome}` (outcomes `asked`, `skipped`, `failed`); a startup warning when a stored key cannot be opened | Re-enter the key, reseal or reset it (see settings.md), raise or wait out `monthly_requests`, or leave the task off. Suggestions are never needed for anything else to work |
| Matching assist (optional, only with a TypeSafe `payment_matching` task) | Asked in the background after a matching run has written everything. Timeout, rate limit, unavailable, rejected key, exhausted budget, no consent, disabled or error stop that pass for the run; the groups that hit a transient outage wait in an in-memory queue (100 groups, 3 attempts each), which a restart forgets | Log line per stopped pass with a closed reason code, never content; the same `ledger_decision_questions_total` with `task="payment_matching"`. In the match review screen a model suggestion keeps the engine's reason and appends the model marker | Nothing is needed: a rule-created suggestion stays in the review queue, and a model answer is never confirmed automatically. Details in ADR-0078 |
| Pulse event outbox (optional) | Events are `pending`, `published` or `failed`. With publishing off nothing is recorded. A bad credential, unreachable server or missing grant leaves events pending and retried for up to 24 hours, then `failed` | `ledger_events_pending`, `ledger_events_published_total`, `ledger_events_failed_total`, `ledger_events_retries_total`, `ledger_events_duplicate_total`, `ledger_pulse_connected`; logs with `job=outbox-publisher` and `job=outbox-retention`; the `pulse` settings group reports why publishing did not start | Fix the URL or credentials (applied live through the `pulse` settings group), or leave publishing off. Details in events.md |
| Alerts | Detectors run on `alerts.interval` (default `1h`) and after a bank refresh that stored something | `GET /api/v1/alerts`; in-app only unless `alerts.channels` lists `pulse` | Dismiss, or fix the cause (reconnect, a missing payment or income) |

### The bank data as a whole

The month view, its bank line and `freshness.bank` of `GET /api/v1/occurrences/summary` (also the MCP tool `get_month_summary`) read the banks by one rule ([ADR-0119](decisions/0119-one-reading-of-the-bank-data.md)). `reading` is the first of these that applies: `reconnect_required`, `failed`, `application_off`, `stale`, `old_bank_date`, `bank_date_unknown`, `never_refreshed`, `fresh`; with no bank counted it is `none`, `disconnected` or `no_accounts` (a bank was fetched and reports no account), and `unknown` when the connections cannot be read. A bank you disconnected and a connection that never completed are not counted.

A refresh stored as running for 30 minutes or more counts as not running, so it can hide no warning about old data. After you renew access, a failure from before the renewal reads as not fetched since renewal while a refresh runs, and this also lasts after an interrupted run until another run finishes.

### Pending-save, failed-save and "Not confirmed yet"

When the UI saves a change to a payment match, a manual payment, a deferral plan or a decision suggestion, the card shows a **"Not confirmed yet"** badge while the request is out. The screen does not pretend the change happened: a refusal says nothing was saved and keeps what you typed. After a lost answer or a server error (5xx) the screen says **"Not confirmed"**: the change was sent, so it may be saved (code: `web/src/components/status-badge.tsx` and the match, deferral and suggestion cards). A concurrent edit of the same object is refused with `version_conflict` naming the current version rather than overwritten. **Unverified:** whether every form in the UI uses this badge; only the screens named above were checked.

The shared UI states (loading, empty, failed, disconnected, stale) are listed in [design-system.md](design-system.md) and are shown with a text label and icon, never colour alone.

### What each bank state means

- **fresh**: the last refresh succeeded within `banking.stale_after` (default `24h`).
- **stale**: the last success is older than that. The stored balances and transactions are still shown, labelled with their age.
- **failed**: the latest attempt failed; the data shown is from the last success.
- **reconnect_required**: the bank consent ended or was withdrawn. Only you can fix this, by reconnecting. The scheduler never refreshes it.
- **disconnected**: the connection is not active (disconnected, consent failed or never completed). No refresh will happen. A connection whose Enable Banking application is not enabled any more also shows as disconnected, and keeps its data.
- **never_refreshed**: no refresh of the account has succeeded yet.

A stale or failed bank never fails `/readyz`.

## Expected income and the estimate

An **expected income** is what you say will come in: a name, an amount (`exact` or `about`), a currency, the account and a schedule ([ADR-0126](decisions/0126-expected-income.md)). It is never a commitment, and it never changes a bank fact. A booked incoming payment that certainly is it (same account and currency, at most 3 days away, the amount, and the payer where that is known) is linked by the same job that matches payments; anything less certain is asked. You can always link, refuse, take back, close a day ("that is all of it") or skip it.

The **estimate** ([ADR-0127](decisions/0127-estimate-and-outlook-from-salary-to-salary.md)) starts from the balances the outlook counts, adds what the bank booked after each balance, takes off the payments a person confirmed while they were pending at the bank until the balance has them (`pending_payments`, [ADR-0128](decisions/0128-confirm-a-pending-payment.md)), and moves day by day by expected income and unpaid commitments, per currency, never adding currencies together. It always carries its sentence: "An estimate from recorded income and commitments. Everyday spending is not in it, and it is not money that is safe to spend." In each currency the end is the start plus income, less payments, plus `booked_ahead_in`, less `booked_ahead_out` (what the bank booked with a date still to come). The lowest point is the first day with the lowest end, or today with the start when no day ends below it, so it is never above what is there now. The currency's lowest point counts today's start this way; the lowest of the first stretch does not.

| State of an expected day | Meaning | In the estimate |
| --- | --- | --- |
| `expected` | to come, or at most 3 days past | counted (a late one on the last of the 3 days) |
| `late` | more than 3 days past and the account was read after that | not counted |
| `not_checked` | more than 3 days past, but the account was not read since | not counted, and never called late: refresh the bank |
| `arrived`, `skipped` | done | nothing more is added |

Where to use it: `ledger incomes` (`list`, `get`, `create`, `set`, `delete`, `days`, `decide`, `link`, `unlink`, `offers`), `ledger income-splits` (`list`, `get`, `create`, `set`, `delete`, `amounts`), `ledger estimate`, `ledger outlook items`, and `ledger commitments paid-from` and `ledger occurrences paid-from` (which salary pays what: a grouping that moves no date). The same operations are [MCP tools](mcp.md) and routes of the Management API. Income needs the `income:read` and `income:write` grants, which only administrators have; the estimate also needs `commitments:read`, its balances `connections:read`, and the offers `banking:read`.

Two alerts, both on by default and one per expected day: `income_late` ("Salary is late", more than 3 days past, `alerts.kinds.income_late.days`, 1 to 30) and `income_different` ("Income differs", a complete day more than 10 % above or below, `alerts.kinds.income_different.percent`, 1 to 100). A day whose account was not read since gets no late alert, nor does one with a booked payment waiting for your answer (only a booked one holds "Salary is late" back). A last salary whose end date is its own day is never reported late. "Income differs" also goes away when the income is now expected with what arrived; the past day keeps its amount. Without `income:read` an alert shows neither the name nor the amount.

A salary paid in 2 to 4 parts a month is entered once, as the whole and its parts (`ledger income-splits`); each part is an expected income of its own, and the salary is changed and deleted as one. After a change in the middle of a month, no money is expected again that a day already stands for: an open day can be expected with less than its part, or not be there, and its amount is worked out on every read. The alerts use that amount.

Limits to know:

- Public holidays are not known. Working days are Monday to Friday; a payment a few days early or late is still recognised or asked about.
- A payment you recorded by hand that the bank also books is subtracted twice until the two are matched: the estimate errs low.
- At most 4 offers are made for one payer, from its latest 200 payments, before those of one split salary are put together.
- After a split salary changes in the middle of a month, three cases err low for that month only: a part added on its own day or up to 3 days after it is not expected while the rest is already lower; a larger amount for a part that is waiting or came is not made up; and the days in the old currency are not subtracted after a change of currency. If you put the rest on a part that already came this month instead of removing that part, the rest is expected from the next month.
- One income does not turn into a split one: end the old income and add the split salary with a start after that end.
- Changing an income between monthly and weekly can leave one expected day too many or too few near the change. Look at the next days after such a change, and mark a wrong one as not expected (`ledger incomes decide <id> <date> --decision skipped`).

## Readiness and liveness

| Endpoint | Meaning | Status |
| --- | --- | --- |
| `GET /healthz` | Liveness: the process can answer | 200 |
| `GET /readyz` | Readiness: every registered dependency answers | 200, or 503 when one fails |
| `GET /metrics` | Prometheus text format | 200 |

`/readyz` has exactly one check, `database` (`db.Ping`, registered in `cmd/ledger/serve.go`). Its body names each check as `ok` or `failed`; error text is logged, never returned. The bank provider, Enable Banking, the rate provider, OIDC, decision providers, the matching assist and Pulse are deliberately **not** checks: when one is down Ledger stays ready and reports the state through the API and metrics above, so an outage of a third party never takes Ledger out of rotation (decision D17, ADR-0009, ADR-0048). Each check is bounded at 3 s. Use `/healthz` for "restart me" probes and `/readyz` for "route to me" probes. Readiness does not flip to 503 on shutdown: the listeners close, so probes get connection refused.

**Point probes and scrapers at `http.management_listen`.** While the management listener is on, the main listener answers GET and HEAD for `/healthz`, `/readyz` and `/metrics` with 404 (ADR-0080), so a misdirected probe fails loudly rather than being served the web UI shell. If `http.management_listen` is empty the endpoints are on the main listener.

## The management listener

- **Serves:** `/metrics`, `/healthz`, `/readyz` and nothing else. The main listener answers 404 for them while the management listener is on.
- **Default bind:** `http.management_listen` = `127.0.0.1:9090` (`LEDGER_HTTP_MANAGEMENT_LISTEN`). Main listener: `http.listen` = `127.0.0.1:8080`.
- **Authentication: none, by design.** Metrics reveal route names, traffic volumes and error rates, never request content, but they are still not for strangers. Keep it on loopback or a private network and never on a public interface. A non-loopback address logs a warning at startup.
- **Empty value:** setting `http.management_listen` to an empty string (YAML, or `--http.management_listen=`; a blank environment variable counts as unset) serves the three endpoints on the main listener instead, with a startup warning. They are then as public as that listener.
- **Containers:** publish the management port only to the scraper's network.
- It is a deployment setting: configuration only, read-only in the settings API. It uses the same HTTP timeouts and base middleware (request ID, access log, metrics, panic recovery, body limit) as the main listener, but has no web UI, authenticators or audit recorder.
- Behind a reverse proxy list the proxy in `http.trusted_proxies` so the per-address sign-in limit counts real client addresses (see auth.md).

## Timeouts, retries, cooldowns and limits

Durations are written like `30s`. "Runtime" settings can be changed through the settings API unless a configuration layer pins them; "deployment" ones need a restart. See settings.md.

### HTTP server (deployment)

| Key | Default | Meaning |
| --- | --- | --- |
| `http.read_header_timeout` | `10s` | Reading a request's headers |
| `http.read_timeout` | `30s` | Reading a whole request, body included |
| `http.write_timeout` | `60s` | Writing a response (at least `1s`). On-request bank refreshes and rate conversion wait for this minus 5 s, but at least half of it |
| `http.idle_timeout` | `120s` | Idle keep-alive connection |
| `http.shutdown_timeout` | `15s` | Graceful shutdown waits this long for in-flight requests, then closes connections |
| `http.max_body_bytes` | `1048576` | Largest request body |
| `database.busy_timeout` | `5s` | A statement waits this long for a locked database |

### Bank refresh

| Key | Default | Meaning |
| --- | --- | --- |
| `banking.stale_after` | `24h` (1 minute to 30 days) | Age at which a bank account's data is shown stale and the scheduler refreshes it |
| `banking.refresh.enabled` | `true` | Background refresh. Off means refresh on request only |
| `banking.refresh.interval` | `6h` | Time between successful background refreshes of a connection. The scheduler also keeps to the provider's daily fetch budget whatever this is |
| `banking.refresh.max_backoff` | `6h` | Longest wait after failed refreshes: starts at 15 minutes and doubles per consecutive failure. A rate limit waits at least 6 hours, or the provider's `Retry-After` (at most 24 hours) |
| `banking.refresh.request_cooldown` | `5m` (`0s` off, at most `24h`) | After a refresh finishes, another refresh on request for that connection is refused with 429 `refresh_cooldown` and `Retry-After`. Applies to API, UI, CLI and MCP; the background refresh is not held back |
| `banking.consent_ttl` | `1h` (1 minute to 24 hours) | How long a started consent may wait for the bank's redirect; afterwards completion is refused (409 `consent_not_found`) and a never-connected connection becomes `failed` |

Not configurable (constants in the code): up to 3 retries of one idempotent provider read with exponential backoff and jitter honouring `Retry-After` (`bankimport.DefaultMaxRetries`); consent POSTs and DELETE are never retried; Enable Banking request timeout 30 s and connect timeout 10 s (`enablebanking.DefaultRequestTimeout`, `DefaultConnectTimeout`); default rate-limit backoff 6 hours (`RateLimitBackoff`); the first import reaches back 90 days. A failed refresh is not repeated within the same scheduler pass.

### Exchange rates (optional)

| Key | Default | Meaning |
| --- | --- | --- |
| `rates.enabled` | `false` | Fetch rates from Frankfurter. Sends currency codes only, never amounts or account data |
| `rates.refresh_interval` | `24h` (1h up to `stale_after`) | Background refresh, and how long a cached rate is used without asking again. Needs `reporting.currency` |
| `rates.stale_after` | `120h` (24h or more) | Age at which a rate is left out of converted totals |
| `rates.timeout` | `15s` (1s to 2m) | One request to Frankfurter. A timeout counts as an outage and cached rates stay in use |

Constants: after a provider failure rate fetches pause for 5 minutes (`fx.DefaultFailurePause`, capped at the refresh interval, or the provider's `Retry-After` capped at `stale_after`); a manual refresh is limited to one a minute (429 `rate_limited`), never overlaps another run (409 `refresh_in_progress`) and is bounded below `http.write_timeout`.

### Decision tasks (optional, per task)

`decisions.tasks.<task>.timeout` (default `30s`, 1s to 2m, retries included), `.monthly_requests` (default `500`, every attempt counted per calendar month in UTC, a proposal awaiting the operator), `.retries` (default `2`, 0 to 2, only for requests the provider refused before generating anything, honouring `Retry-After`), `.auto_apply_min_confidence` (default `"0.90"`). The matching assist adds constants: 20 questions per pass and a 2-minute overall deadline (ADR-0078).

A run over stored transactions (**Ask for suggestions**, ADR-0120) counts against the same `monthly_requests`. It stops a task after 3 failed questions in a row (a constant, `decisiontasks.MaxConsecutiveFailures`). One run goes at a time, never beside a question of the pass that follows a refresh. A restart forgets the run: nothing continues by itself, and what it had already asked stays counted and suggested.

### Pulse outbox (constants, not configurable)

Publish attempt timeout 5 s, connect timeout 10 s, retry backoff from 5 s up to 15 min, connection retry up to 1 min, events retried for 24 hours then `failed`; published rows kept 7 days, failed rows 30 days; the retention job runs hourly (`internal/outbox`). Alerts: `alerts.interval` default `1h`, `alerts.consent_horizon_days` default `14`.

### Request limits and sign-in

| Key | Default | Meaning |
| --- | --- | --- |
| `mcp.requests_per_minute` | `120` | Per API token; more is 429 `rate_limited` with `Retry-After`. Counted in memory, reset on restart |
| `mcp.burst` | `30` | Requests one token may send back to back before the per-minute rate applies (token bucket; it refills continuously and does not limit concurrency) |
| `mcp.max_request_bytes` | `262144` | MCP request body; larger is 413 |
| `auth.sign_in.account_max_failures` | `10` | Failed sign-ins per username in the window before 429 |
| `auth.sign_in.address_max_failures` | `30` | Failed sign-ins per client address (IPv6 as /64) in the window |
| `auth.sign_in.window` | `15m` | Sliding window for failed sign-ins |
| `auth.session.idle_timeout` / `absolute_timeout` / `reauth_window` | `30m` / `12h` / `10m` | Session lifetime and how long a password check counts as recent |

### Graceful shutdown

On a signal `ledger serve` stops both listeners (`http.shutdown_timeout`, `15s`), then waits for background work before it closes the database: the outbox retention and alert loops, the refresh scheduler, bank refreshes that outlived their request (up to 30 s, `refreshShutdownWait`; past that they are cancelled and recorded as `interrupted`, with up to 5 s more, `refreshCancelWait`), merchant enrichment, decision tasks, the matching assist, the rate job and the Pulse worker. An interrupted refresh keeps the windows it already committed and the next run resumes; after an interrupted run the scheduler refreshes at once. Give your supervisor a stop timeout longer than about 15 s + 30 s + 5 s. **Unverified:** the total worst-case shutdown time was not measured.

## Where an outage leaves you

| What is down | Still works | Shown as |
| --- | --- | --- |
| The bank, Enable Banking, or your consent | Everything stored: month view, outlook (with its balance date and a not-fresh note), commitments, manual payments, corrections, match review and backup | Stale, failed, reconnect_required or disconnected on the connection and its accounts; the refresh button explains a cooldown |
| The rate provider (or it is off) | Everything in the commitment's own currency; converted totals use cached non-stale rates | Excluded currencies with the reason; the `/rates` page |
| A decision provider or the matching assist | Everything. Rule-based matching and your own confirmations never depend on a model | No suggestion; logs and `ledger_decision_questions_total` |
| Pulse | Everything. Events queue in the outbox for 24 hours | `ledger_events_pending`, `ledger_pulse_connected` 0, logs |
| An OIDC provider | Password sign-in, if `auth.password.enabled` is true (the host can issue a one-time sign-in with `ledger auth recovery-sign-in` otherwise, see oidc.md) | Sign-in errors |
| The database | Nothing: `/readyz` returns 503 | `database: failed` |

After a restore, freshness is that of the backup, and the scheduler refreshes as soon as it is due (backup-restore.md).

Bank facts are kept until you purge them: a disconnected connection stays visible with its last data and freshness. To
delete one connection's facts for good, follow "Purge a bank connection's facts" in [backup-restore.md](backup-restore.md)
(on the host with serve stopped, ADR-0082, or in the web UI or through the Management API while it runs, ADR-0111). Payment matches on the purged
transactions keep an evidence snapshot, so paid occurrences stay paid and show "bank evidence purged on `<date>`".

## Host commands and the instance lock

Ledger runs one process per database. `ledger serve` holds an exclusive lock on `<database>.lock` from start to exit (ADR-0019),
so no second process can migrate or write the same database, publish the same events or run the same retention. Host
commands that change the database take the same lock, so they **refuse while the server runs**, with
`another Ledger process is using this database ...; stop it first`. That refusal is intended.

| Needs `serve` stopped | Safe while `serve` runs |
| --- | --- |
| `auth set-password`, `auth reset-2fa`, `auth unlink-oidc`, `auth recovery-sign-in` | `backup` (read-only) |
| `token create` | Client commands that call the running server's API (`commitments`, `occurrences`, `bank`, ...) |
| `settings show`, `settings reset --host`, `settings reseal` | |
| `purge connection`, `restore` | |

The lock is released by the kernel when the process exits. Do not delete `<database>.lock` to get past the refusal: the
file holds nothing, and removing it does not make the database safe to share.

For every host command: stop the server, run the command with the same `LEDGER_*` configuration as the server, then start
the server again. Three rules apply to every recipe:

- **Stop with a long timeout.** `docker stop -t 60` (Docker's default is 10 s). On a stop the server closes its listeners
  within 15 s and then waits up to about 35 s for background work (see [graceful shutdown](#graceful-shutdown)). A shorter
  timeout kills it mid-work.
- **Use the same image version for the one-shot as for the server.** Every start opens the database and applies pending
  migrations, each after an automatic pre-migration backup. A command from another version can migrate the database to a
  schema the server does not run, or meet a schema newer than its binary and refuse it (`schema is newer than this binary`).
  Change the image tag in every command together.
- **Keep secrets out of arguments and history.** A password goes on standard input only (`auth set-password` reads the first
  line). A token goes to standard output only; the summary and the "shown once" notice go to standard error.

### Containers

The examples use the image `docker.io/aurimasniekis/ledger:0.1.10` and a named volume `ledger-data` mounted at `/data`,
with the key file from [install](https://aurimasniekis.github.io/go-ledger/guide/install). Use the names from your own `docker run`.

**Limits for the container.** With the assistant on ([ADR-0122](decisions/0122-assistant.md)), Ledger starts Claude Code as a
second program. It runs as the same user as Ledger and has no file, shell or web tool, but a flaw in it could reach what that
user can reach, the database file included. The container is the last limit, so give it only what it needs:

```sh
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --memory 2g --pids-limit 512
```

Add these to `docker run`. The program is stored in `claude/` beside the database (about 340 MB on the data volume). It reaches
`downloads.claude.ai` once for each version and `api.anthropic.com` when it runs; nothing else is needed for it.

**First administrator, before the first start.** Create the administrator with a one-shot container on the same volume, then
start the server. Nothing is running yet, so there is no downtime:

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
docker run -d --name ledger \
  -p 127.0.0.1:8080:8080 \
  -v ledger-data:/data \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  -v "$PWD/ledger.kek:/run/secrets/ledger-kek:ro" \
  docker.io/aurimasniekis/ledger:0.1.10
```

**Later host commands** (break-glass, a token, settings): stop the server, run the one-shot against its volumes, then start it.
`--volumes-from ledger` reuses the data volume and the key-file mount of the stopped server, so the key is not repeated.

```sh
docker stop -t 60 ledger
docker run --rm -i --volumes-from ledger \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  docker.io/aurimasniekis/ledger:0.1.10 \
  auth reset-2fa alice
docker start ledger
```

Add `-i` and pipe the password in only for `auth set-password`. Commands that print a token take no `-i`:

```sh
docker stop -t 60 ledger
docker run --rm --volumes-from ledger \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  docker.io/aurimasniekis/ledger:0.1.10 \
  token create --grant commitments:read --expires 2160h alice | your-secret-store put ledger-token
docker start ledger
```

The token is a secret. It goes to standard output alone, so pipe it straight into your secret store, and do not paste it into
chat, an issue, a commit, a log or your shell history. If it leaks, revoke it as described in [authentication](auth.md).

### Compose

The same recipes with Docker Compose. The service is named `ledger`; this `compose.yaml` is an example, and the key file
`ledger.kek` sits next to it:

```yaml
services:
  ledger:
    image: docker.io/aurimasniekis/ledger:0.1.10
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - ledger-data:/data
    environment:
      LEDGER_REPORTING_TIMEZONE: Europe/Vilnius
      LEDGER_KEK_FILE: /run/secrets/ledger-kek
    secrets:
      - ledger-kek

secrets:
  ledger-kek:
    file: ./ledger.kek

volumes:
  ledger-data:
```

**Key file permissions.** A Compose file secret is a bind mount of the host file, so the container sees the host file's owner and
mode. A `ledger.kek` you own at mode 0600 fails with `kek.file: cannot read the file: permission denied`. The image user (uid 65532)
must be able to read it: on rootful Docker, `chown 65532 ledger.kek && chmod 400 ledger.kek` before the first `up`. On rootless Docker,
run that `chown` and `chmod` in a helper container, as in [install](https://aurimasniekis.github.io/go-ledger/guide/install).

`docker compose run` starts a one-off container from the service definition (its volumes, secrets and environment) and runs
your arguments in place of `serve`. Use `-T` when you pipe input, because there is no terminal.

```sh
# first administrator, before the first `docker compose up`
printf 'administrator password: ' >&2; stty -echo; read -r PASSWORD; stty echo; echo >&2
printf '%s\n' "$PASSWORD" | docker compose run --rm -T ledger auth set-password --create administrator alice
unset PASSWORD
docker compose up -d

# later: break-glass, then a token
docker compose stop -t 60 ledger
docker compose run --rm -T ledger auth reset-2fa alice
docker compose run --rm -T ledger token create --grant commitments:read --expires 2160h alice | your-secret-store put ledger-token
docker compose start ledger
```

### Binary

With the binary, stop `ledger serve` (its service manager, or Ctrl+C in a terminal), run the host command with the same
configuration, and start `ledger serve` again.

## Known limitations

- The UI build uses pnpm 12.21.0 (`web/package.json`, `packageManager`).
- **Unverified in this page:** total worst-case shutdown time; whether every UI form shows "Not confirmed yet"; real Enable Banking, Frankfurter and decision-provider behaviour (all tested with fixtures and doubles only, never against live services); behaviour under a large clock jump (the scheduler's budget check still limits it, ADR-0028).
- Several defaults are proposals still awaiting the operator, among them the decision-task monthly cap (`500`), rate-manual-refresh limit (one a minute) and `rates:read` being administrator-only (ADR-0048, ADR-0060). The list of open decisions is kept in [plan.md](plan.md).
- The last-run status of the rates job, the matching-assist queue and in-memory rate limits (MCP, manual rate refresh) are lost on restart; stored data and bank refresh history are not.
- An exact `Retry-After` longer than the derived wait is held in memory only; after a restart the conservative derived time applies (ADR-0028).
- Run one Ledger process per database: two processes would both publish events and run retention (events.md).
- The bank data fetched is only what the bank reports, as of its fetch time; balances can be older than transactions, and pending transactions can change. This page and the app never present the outlook as money that is safe to spend.
