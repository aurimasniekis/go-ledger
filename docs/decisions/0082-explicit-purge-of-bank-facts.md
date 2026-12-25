# ADR-0082: Explicit purge of a connection's bank facts: evidence snapshot, then purge

Status: Accepted (2026-11-29); amended (own-transfer marks are removed and counted, ADR-0088; the purge is also available through the Management API, [ADR-0111](0111-purge-through-the-management-api.md)). The data policy of points 3 to 6 is **the operator's decision** ("evidence snapshot, then
purge", option (b) of the question this ADR first asked). It amends [ADR-0035](0035-payment-matches-and-corrections.md)
(a match may lose its transaction reference, once, to a purge) and [ADR-0049](0049-confirm-match-replacing-manual-payments.md)
(a replacing match keeps replacing on its snapshot); those ADRs are not rewritten. Numbered 0082 because the bank-data
read API took 0081 while this was in flight.

## Context

Decision D8 (accepted): bank facts are kept indefinitely; a transaction the provider stops reporting is marked "no
longer reported" and never deleted; deletion happens only through an explicit purge command.
[ADR-0013](0013-banking-provider-boundary-and-bank-facts.md) point 8 built the store side and promised the command;
[ADR-0040](0040-bank-connection-api-and-ui.md) limitation (e) records that no endpoint purges.

What refers to bank facts, every reference being `ON DELETE RESTRICT` (enforced by a schema test, point 9):

- payment matches (`payment_matches.transaction_id`), whose confirmed and reversed rows and their history can never be
  deleted (database triggers, ADR-0035);
- merchant decisions (`merchant_reviews`) and merchant enrichment (`merchant_enrichments`), ADR-0051;
- category and label assignments on a transaction or an account, and accounts in buckets, ADR-0053;
- refresh bookkeeping (`bank_refresh_runs`, `bank_account_sync`), ADR-0020.

Decision suggestions and alerts name a transaction, an account or a connection by id, without a foreign key. The audit
log names ids as plain text and is append-only (ADR-0025). The outbox event catalog ([events.md](../events.md)) has no
bank event.

A first version of this ADR refused the purge while any user data referred to the facts, which made every connection
whose transactions ever paid something unpurgeable. The operator chose instead to keep a minimal evidence snapshot on
each payment match and purge.

## Decision

1. **A host command, not an API.** `ledger purge connection [flags] <connection-id>` runs on the host with `ledger
   serve` stopped: it takes the instance lock of [ADR-0019](0019-backup-restore-and-instance-lock.md) like `ledger
   token` and `ledger auth`, so no refresh, matching run or request can interleave. It never creates a database.
   There is no API endpoint and no MCP tool (a test checks the served OpenAPI routes and the MCP tool list).
2. **Dry run first, explicit confirmation.** Without `--confirm` the command is a dry run (also spelled `--dry-run`):
   it reads the plan (`FactStore.PlanPurge`, one read transaction, nothing written; a test compares a digest of every
   affected table before and after) and prints, with counts only, what would be deleted, kept with a snapshot, removed
   and changed. It exits 0 when the purge could run and 1 when it would be refused. `--confirm <connection-id>` must
   repeat the id; the purge applies at the connection version the plan read.
3. **Refusals** (`PurgePlan.Refusal`, checked again inside the write transaction, nothing written on refusal):
   - the connection is not `disconnected` (`ErrPurgeConnected`): access at the bank is ended first by the disconnect
     (`ledger bank disconnect` or the UI, with the server running), which ends the provider session while the bank
     application works ([ADR-0040](0040-bank-connection-api-and-ui.md), point 7); the purge makes no provider call;
   - a refresh run of the connection started less than the run lease ago is still running (`ErrRefreshInProgress`,
     the lease of ADR-0020). An older running run belongs to a stopped process and is deleted with the other runs.

   User data no longer refuses a purge. The `ON DELETE RESTRICT` foreign keys remain the backstop: a reference the
   purge does not handle fails it with `ErrPurgeBlocked` and nothing is written.
4. **Payment matches: evidence snapshot, then purge** (the operator's decision). For the matches on the purged
   transactions, in this order:
   - **Derived suggestions are deleted** (as built before): origin `auto_rule` or `model_suggestion`, state
     `suggested` or rejected by the system, and no history entry by a person or a token. They are not evidence
     (ADR-0035), carry no decision of the person, and the engine can make them again; keeping them as snapshots would
     only fill the history with machine guesses about data that no longer exists. Their history and rule link go with
     them (`ON DELETE CASCADE`).
   - **Suggestions a person made or acted on are closed**: a user's suggestion, an unconfirmed or corrected one. The
     purge rejects each as the system (`decided_by` system, via system) with the reason `bank evidence purged on
     <UTC date>` and appends a `rejected` history entry. A suggestion whose transaction is gone could never be
     confirmed or dismissed (point 5 freezes it), so leaving it in the review queue would be a dead entry.
   - **Every other match is kept with an evidence snapshot**: confirmed (paid evidence, including confirmations
     within a tolerance and those replacing a manual payment), reversed, rejected by a person, and the suggestions just
     closed. In the same update the match's `transaction_id` becomes NULL and the match records:
     - `evidence_amount`, `evidence_currency`: the transaction's signed source amount and currency, exact text
       (ADR-0005; the match's own allocated `amount` is unchanged);
     - `evidence_booking_date`: booking date, else value date, else transaction date (the evidence date the payment
       state already used);
     - `evidence_provider`: the provider that reported it;
     - `evidence_counted`: whether the transaction counted as money moved (booked, still reported, not superseded)
       at the purge. A confirmed match keeps counting, or not counting, exactly as before: nothing flips to paid or
       unpaid. The snapshot is taken before superseded links are cleared;
     - `evidence_purged_at`: the purge time; shown as "bank evidence purged on <UTC date>".

     Descriptions, counterparties, provider identifiers and any other bank text are **not** kept. Match history entries
     stay as they were. What the person typed stays too, as the person's own data: free-text reasons on kept matches and their history (up to 500 characters), and the merchant entities and aliases that a merchant decision on a purged transaction created (named from an enrichment or typed by the person, so possibly copied from bank text). A purge does not delete them; a person can delete or rename a merchant themselves before or after purging. The match's version increases, and so does the version of each of its occurrences (their
     representation changes, their payment state does not).
5. **A detached match is final.** Migration 0039 rebuilds `payment_matches` (SQLite cannot make a column nullable in
   place; ADR-0003 rules: forward-only, foreign keys off for the rebuild, `foreign_key_check` clean, fixture 0038 and a
   harness check on a populated database). `transaction_id` is nullable; the snapshot columns are set together, only
   when `transaction_id` is NULL, in the match's currency. Triggers: every trigger of the table is recreated, plus
   - the identity trigger no longer lists `transaction_id`; a new trigger allows exactly one change of it, to NULL in
     the same update that records the snapshot;
   - the purge's update may change nothing else (state, amount, decision, reason, tolerance);
   - `transitions` lets that update through on a rejected or reversed match, whose state is otherwise final;
   - only a match that is not a suggestion can be detached (the purge closes suggestions first; raw SQL cannot freeze one);
   - any later update of a detached match is refused, and a new match always has a transaction and no snapshot.

   "Final" means its state, amount, decision and snapshot never change. It does not make the match undeletable: a detached rejected match is still removed with its history when its occurrence is regenerated, as every rejected match is (migration 0039 keeps that trigger as it was); confirmed and reversed matches are never removed.

   The store refuses every action on a detached match with `matches.ErrEvidencePurged` (API: 409 `match_state`).
6. **The person's other decisions on purged facts are removed and counted**: merchant decisions (`merchant_reviews`),
   categories and labels a person set, cleared or removed on a purged transaction or account, and the purged accounts'
   bucket memberships. Derived rows (merchant enrichment, automatic categories and labels) are deleted as before.
   Pending decision suggestions about purged rows become `superseded`; open alerts about the connection are resolved;
   decided suggestions stay as decision history (ids only, no bank text).
7. **Audit, no event.** One audit entry `bank_connection.purged` (actor system, `by: host`, target the connection)
   with the provider and application names and counts only: accounts, balances, transactions, refresh_runs,
   enrichments, derived_assignments, derived_matches, suggestions_superseded, alerts_resolved, snapshots_paid,
   snapshots_tolerance, snapshots_replacing, snapshots_history, suggestions_closed, occurrences,
   merchant_decisions_removed, assignments_removed, bucket_members_removed. It names no account, description or amount.
   No outbox event is written (operator's decision; the catalog has no bank event).
8. **Backup first, one transaction.** With `--confirm` the command first writes a verified backup next to the database
   (`<database>.pre-purge-<UTC time>.db`, through `store.Backup`, mode 0600) or to `--backup-output`; if it fails,
   nothing is purged. `--no-backup` skips it (documented as not recommended). Everything above then happens in one
   write transaction; each counted statement must touch exactly the rows the plan counted, or nothing is written.
9. **Coverage test.** `purgeReferences` in `internal/store/bankfacts` lists every table with a foreign key to a bank
   table and what the purge does with it; a schema test fails when a migration adds one that is not listed.
10. **Scope.** One connection at a time. One account cannot be purged on its own (the command says so): an account
    belongs to its connection and can move between connections of one provider (ADR-0013 point 6).

## Reading payment state without the transaction

Every query that joined matches to bank transactions was checked:

- **Evidence** (`payments.EvidenceSources`, used by the month view, the outlook, occurrence reads and the CLI): a
  confirmed match counts when its transaction is countable or, when purged, when `evidence_counted` is 1; its date is
  the snapshot's booking date; each evidence row carries `evidence_purged_at`. The manual-payment source's
  "replacement on hold" rule (ADR-0049 amendment) uses the same condition, so a replaced record never starts counting
  twice because the transaction row is gone. The payment state reports `purged_evidence_count` and
  `evidence_purged_at`; the month board shows "Bank evidence purged on <date>" next to the provenance marker.
- **Occurrence immutability** (`occurrences.DefaultEvidence`) reads match states only: unchanged, a purged confirmed
  match keeps its occurrence paid for regeneration.
- **Match reads** (`GET /payment-matches`, MCP `list_payment_matches`/`get_payment_match`, the CLI): a LEFT JOIN;
  `transaction_id` and `transaction` are null and `purged_evidence` holds the snapshot. A filter by transaction id
  does not list detached matches. The web match card shows the snapshot, the note and no action.
- **Tolerance, overpayment and allocation checks** read the match rows themselves: unchanged.
- **The matching engine** leaves detached matches out of its snapshot; occurrences with a confirmed match (detached or
  not) are already not candidates.
- **The bank-data read API** of ADR-0081 lists matches of stored transactions only: a purged transaction is not listed,
  so nothing there joins to a detached match. There are no CSV exports.

## Why

- Paid history must stay paid and visible. The snapshot keeps exactly what the payment state needs (amount, currency,
  date, whether it counted) and what a person needs to recognise the payment (provider, date, amount), and nothing a
  purge is meant to remove (bank text, provider identifiers).
- Recording `evidence_counted` instead of assuming "confirmed means counted" keeps the purge from changing any
  occurrence's status, in either direction.
- Freezing detached matches keeps the evidence immutable: there is no transaction left to re-check an unmatch, a
  correction or a reversal against.
- A host command with the instance lock is the convention for operations that must not race the server (ADR-0019,
  ADR-0029); an online endpoint would put an irreversible bulk deletion behind a session or a token.

Rejected: refusing while user data refers to the facts (the first version: made most connections unpurgeable);
detaching without a snapshot (paid history would lose its evidence); keeping bank text in the snapshot (defeats the
purge); keeping derived suggestions as snapshots (machine guesses, not history); an API endpoint or MCP tool; an outbox
event.

## Consequences

- Any disconnected connection can be purged. After a purge the outlook no longer has the purged accounts' balances
  (currencies listed only because such an account held them disappear); the commitment side, the month view's figures
  and every occurrence's payment status are unchanged.
- A detached match can never be unmatched, corrected or reversed. A confirmed match on a transaction that was no longer
  reported at the purge stays confirmed and not counting for good, and its replaced manual payment keeps counting.
- The person's merchant decisions, categories, labels and bucket memberships on the purged facts are gone; the audit
  entry keeps their counts.
- Pulse consumers are not told about a purge. The audit entry is the record.
- Tests (offline, fake provider, no live bank): plan and dry run write nothing; refusals for an active connection, a
  running and an abandoned refresh run, a missing audit function, a version conflict and an unknown connection; a purge
  with confirmed, tolerance-confirmed and replacing matches, a reversed and a rejected match, a suggestion a person
  acted on, a derived suggestion and merchant and organisation decisions keeps every occurrence's state, snapshots the
  matches, keeps their history, closes the suggestion, refuses later changes (store and triggers), removes and counts
  the decisions, and leaves `foreign_key_check` and `integrity_check` clean; a not-counting confirmation stays not
  counting; the CLI journey compares the month view's figures and the outlook before and after; migration 0039 on a
  populated fixture; no API route or MCP tool.

## Amendment: own-transfer marks (task B6a, ADR-0088)

Own-transfer marks (`transaction_transfer_marks`) are the person's decisions on bank transactions, like merchant
decisions: a purge removes the marks of the purged transactions and counts them. The plan, the dry run ("transfer
marks" under the removed decisions) and the audit entry (`transfer_marks_removed`) carry the count; point 6 and point 7
apply to them unchanged.
