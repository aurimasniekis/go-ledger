# ADR-0120: A person can ask for suggestions on stored transactions

Status: Accepted (operator decision C-AI-ASK-1, 2026-12-28). Amends [ADR-0065](0065-decision-tasks.md), which named
this backfill as open.

## Context

The categorisation and label suggestion tasks were asked only about the transactions a bank refresh had just inserted. A
person could not start them, stored transactions were never asked about, and the page did not say why it was empty. The
questions send transaction texts to an outside provider and can cost money, so the mistakes that matter are a wrong
count, a question sent without consent and a question sent twice.

## Decision

1. **A preview and a run**, after `/payment-matching/runs`: `GET /api/v1/suggestion-runs/preview`,
   `POST /api/v1/suggestion-runs`, `GET /api/v1/suggestion-runs/latest` and `POST /api/v1/suggestion-runs/{id}/stop`
   (`decisions:read` to read, `decisions:write` to start and stop), with the Go client and the `ledger suggestions`
   verbs. There is no MCP tool. The input is the tasks and an optional first day, matched against the booking date (the
   value or transaction date when the bank gives none); a transaction with no date at all is in "everything" only.
2. **One selection** serves both, so the preview counts what the run asks. The preview sends nothing. Newest first.
3. **Skips** are one rule for the run and the pass after a refresh: assigned by a person or a rule, a suggestion waiting,
   turned down, and **already answered** (the model answered "none", or its answer was applied or accepted), unless a
   category (label) was created since that answer. Without this every press would pay again for the same transactions and
   never reach older ones. Superseded transactions and ones the bank no longer reports are not asked about by a run.
4. **A pending row and its booked row.** The history follows supersession: a suggestion waiting or turned down on the
   pending row keeps the booked row from being asked. An answer counts for the booked row only when its result (the
   category or a label) really is on the booked row too; otherwise the booked row is asked. A booked transaction must
   never end up with no category and never asked. **This also changes the pass that follows a bank refresh**, which
   before could ask again about the booked row.
5. **Nothing new is sent**: the same facts, field allowlist, consent check, monthly count and auto-apply setting. The
   preview lists what is really sent: neither a run nor the pass after a refresh looks up a merchant, so the merchant
   name is left out whatever the allowlist says.
6. **The run** holds the lock of the after-refresh pass for one question at a time and reads the transaction again
   before it asks. A task stops at the monthly limit, without a consent, when it is switched off, when its provider,
   fields, allowed upstream providers or auto-apply settings change, and after 3 failed questions in a row. A person can stop the run. A second start
   is refused (`suggestion_run_active`).
   **The number confirmed is a hard ceiling.** The start takes, per task, the number the person was shown
   (`confirmed`; `--confirmed TASK=N` on the command line). A run never asks about more transactions of a task than
   that, nor than the start itself counts, whatever happens to the monthly limit, the month or new transactions. When
   fewer are left, the run says so.
7. **The run lives in memory.** No migration. After a restart nothing continues and `latest` says no run; the page says
   that the run it was watching is gone and how it ended is not known. Suggestions and request counts are stored as before.
8. **Audit:** `decision_suggestion.run_started` (tasks, first day, number of transactions, via). No bank text in logs,
   errors, audit or metrics.

## A fallback without consent

A fallback provider with no covering consent is **not a route**: nothing is sent to it, and it is not the task's
missing consent. The result is what the route before it came to, so an outage counts as a failed question. Before, the
decision layer answered `no_consent` for it, which ended a run with an untrue reason (ADR-0060 review note N5). This
holds for every decision task, the pass after a refresh and payment matching included.

## A suggestion carries its transaction

`GET /api/v1/suggestions`, `GET /api/v1/suggestions/{id}` and the decision actions include `transaction`, the bank fact,
for a suggestion about a transaction, so that it can be judged. It needs `connections:read` (what reading transactions
needs); the bank's description and counterparty need `banking:read`, as on a payment match. Otherwise it is null. The
MCP suggestion tools return the same under the same grants.

## Limitations

- When Ledger restarts during a question, that transaction is asked again by the next run: the request was sent and
  counted, and may be charged, but no answer was stored.
- A failed question (a broken answer, a refusal) is not recorded as answered, so a later press asks it again.
- The monthly count counts requests, retries and fallback providers included, so a run can reach the limit with fewer
  transactions than the preview said.
- The preview reads every transaction from the first day; fine at personal scale, not measured for large histories.
- The result of a run is gone after a restart.
