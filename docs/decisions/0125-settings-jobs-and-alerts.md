# ADR-0125: Settings in one list, jobs with a history, alerts that explain themselves

Status: Proposed (2026-12-28). Amends [ADR-0065](0065-decision-tasks.md) (alert kinds) and replaces the navigation of
[ADR-0109](0109-settings-integrations-bento.md).

## Context

Settings are spread over cards, a row of pages and segments inside pages. Background work leaves only log lines and
metrics, so nobody can see whether it ran. Nothing says when an alert is raised, and only three kinds exist.

## Decision

### Settings

1. One list, in groups, always visible beside the page on a wide screen and a page of its own on a phone. No tabs or
   segments inside a settings page. Old addresses lead to the new ones.

   | Group | Pages |
   | - | - |
   | Money and banks | Currency and time zone, Account purposes, Bank refresh, Bank applications, Exchange rates |
   | Sorting | Assistant (with learning), Merchants and logos (with the switch for icons), Other model providers |
   | What Ledger does | Background jobs, Alerts, Event publishing |
   | People and access | Users, Roles, Sign-in, Single sign-on, API tokens, MCP access |
   | This installation | Logging, Deployment |

   The rules themselves are not a setting: they open from "What it learned from you" on the Assistant page under Review.

2. The settings registry, its layers and its API stay as they are. This is navigation and pages only.

### Jobs

3. Each background job is in one registry in code: name, title, what it does in one sentence, when it runs, when it runs
   next, and whether a person may start it.
4. Work goes through `jobs.Runner`. A job that runs per object names it in `subject`: a bank refresh has the connection.
   Two banks can then refresh at once, as today, and "already running", "the last 20" and "several times in a row" count
   per job and subject. The runner stores a run (`job_runs`) with trigger, times, result, counts and an error code, and
   up to 500 of its log lines (`job_run_lines`). The lines are those the log gets, after the same redactor: no bank
   text, shop names, secrets or amounts, only counts, codes and Ledger ids. The mock of a run shows names; the product
   does not. A check that finds nothing to do is not stored; the job shows when it last looked.
5. Runs are kept 30 days (`jobs.retention`), and always the last 20 of a job and subject. A run found open at start is
   `interrupted`.
6. "Run now" starts the same code as the schedule, under the same locks and limits: a bank's cool-down, the assistant's
   consent. A second start is refused (409 `job_running`). Every start is audited. It needs `jobs:write` and the grants of
   the route that does the same work, so that a token gets no further this way than on that route: `connections:write` for
   bank refresh, `sorting:write` for the sorting rules, with `integrations:write` for the assistant,
   `commitments:write` for payment matching, `merchants:write` for merchant lookup and logos, `rates:write` for
   exchange rates. The alert check has no other route.
   A bank that was not asked, because an earlier refresh still counts as running or it is not connected, is a failed
   run with that reason when a person asked, and no run on the schedule.
   A job that can be switched off (bank refresh, exchange rates, logos, event publishing) says so.
7. A failure to store a run never stops the work.

   | Job | Runs | Run now |
   | - | - | - |
   | Bank refresh | by the refresh interval, per connection | yes, within the cool-down |
   | Assistant | after a refresh with new transactions | yes, with a count first |
   | Sorting rules | after a refresh | yes, with a count first |
   | Payment matching | after a refresh | yes |
   | Merchant lookup, logos | after a refresh and at start | yes |
   | Exchange rates | by the rates interval | yes |
   | Alerts | after a refresh and by the alerts interval | yes |
   | Assistant program download | when needed | no, it follows the assistant |
   | Event publishing | always on while Pulse is on: shown as a state | no |
   | Clean-up (events, job history) | daily | no |

### Alerts

8. The kind list lives in code, not in a database CHECK. Each kind has a title, a sentence that says when it is raised
   and when it goes away, its own settings and its last check.

   | Kind | Raised when | Setting (default) |
   | - | - | - |
   | consent_expiring | a bank's consent ends soon or has ended | days (14), on |
   | commitment_amount_changed | a payment differs from the commitment | on |
   | unmatched_overdue | a commitment is overdue with no payment found | on |
   | commitment_due_soon | a commitment is due and not paid | days (3), off |
   | bank_refresh_failing | a bank has given no new data for some time | hours (48), on |
   | budget_near | a share of a budget is used | percent (80), on |
   | budget_over | more than the budget is used | on |
   | unusual_payment | a payment is far above what is usual at that shop (5 earlier ones at least) | times (3), off |
   | recurring_found | a series looks like a commitment | on |
   | contract_ending | a contract ends soon | days (60), on |
   | assistant_stopped | the assistant's credential or billing is refused, or a limit is reached | on |
   | low_balance | an everyday account (purpose `day_to_day`) falls below an amount | amount (200 EUR), off |
   | charged_twice | the same shop took the same amount twice within some days | days (2), off |
   | job_failing | a job failed several times in a row, for one bank or as a whole | times (3), on |

9. All are checked after each refresh that stored something and every `alerts.interval` (default 1 hour). Settings per
   kind are the keyed groups `alert_kinds.<kind>`: `enabled`, `pulse` and the one value. For low_balance that is an
   amount with its currency; an account in another currency is not checked, and the page says so. The old keys
   `alerts.channels` and `alerts.consent_horizon_days` still work as the default of the new ones.
10. Switching a kind off resolves its open alerts at the next check. Dismissing works as before. Each check brings the
    facts and the message of an open alert up to date; that is not a new alert and nothing is sent again.
11. Alerts get their own page and address, `/alerts`, under Review. `/suggestions?tab=alerts` leads there.
12. The alert routes need `decisions:read`. A token sees amounts, balances and names in an alert only with the grant that
    shows them elsewhere (decided by control, 2026-12-29): `organisation:read` for a budget, `connections:read` for an
    account or a transaction, `commitments:read` for a commitment or an occurrence, `banking:read` for a proposal or its
    merchant. Without it the alert is listed with its kind, its state and neutral words that name the grant, without
    facts and without a model's wording, on every route and so in the command line and MCP. An event never has them.
    Alerts about a bank connection or a job hold only dates, counts and codes.
13. Each alert is served with a `subject`: what it is about, by name (the commitment, shop, budget, bank, account or
    job), with its logo or icon, under the same grants as above (a bank's or an account's name needs
    `connections:read`). It is read when the alert is, never stored with it, and is in no event. The page shows these
    names and links, one row per alert, grouped by kind, and never an identifier or a field name (2026-12-29).

### Navigation

13. Main navigation: Home, Month, Outlook, Spending, Accounts, Transactions, Commitments, Review, Organise, and
    Settings. On a phone the bar has Home, Spending, Transactions, Month and More. Review has Assistant, Payment matches
    and Alerts. Assistant takes the place of Suggestions: with the assistant off it shows the waiting suggestions of the
    decision tasks.

## Why

- Stored lines, not a log viewer: the log belongs to the host, and a person wants to know what one run did.
- Kinds checked in code: the CHECK list would mean rebuilding the table for each new kind.
- Rejected: e-mail or push. No channel exists besides Pulse, and none was asked for.

## Consequences

- A refresh now writes a few more rows. Job history is not part of the audit log and may be deleted.
- A new kind needs a detector, its sentence, a settings group and a test that the page lists it.
- Four kinds are off by default, because they could be noisy. The page lists them so that they can be found.
