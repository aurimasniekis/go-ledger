# ADR-0081: Explicit purge of a connection's bank facts

Status: Proposed (2026-11-29). Points 3 and 4 (what a purge does to data that refers to bank facts) apply the
accepted rules of [ADR-0035](0035-payment-matches-and-corrections.md), [ADR-0051](0051-merchant-model-and-corrections.md)
and [ADR-0053](0053-organisation-model.md); the open questions at the end need the operator.

## Context

Decision D8 (accepted): bank facts are kept indefinitely; a transaction the provider stops reporting is marked "no
longer reported" and never deleted; deletion happens only through an explicit purge command.
[ADR-0013](0013-banking-provider-boundary-and-bank-facts.md) point 8 built the store side,
`bankfacts.Store.PurgeConnection`, and promised the command; [ADR-0040](0040-bank-connection-api-and-ui.md)
limitation (e) records that no endpoint purges. Nothing called the store method.

What refers to bank facts today, every reference being `ON DELETE RESTRICT` (ADR-0013 point 8, enforced by a schema
test):

- payment matches (`payment_matches.transaction_id`), whose confirmed and reversed rows and their history can never be
  deleted (database triggers, ADR-0035);
- merchant decisions (`merchant_reviews`) and merchant enrichment (`merchant_enrichments`), ADR-0051;
- category and label assignments on a transaction or an account, and accounts in buckets, ADR-0053;
- refresh bookkeeping (`bank_refresh_runs`, `bank_account_sync`), ADR-0020.

Decision suggestions (`decision_suggestions`) and alerts (`alerts`) name a transaction, an account or a connection
by id, without a foreign key. The audit log names ids as plain text and is append-only (ADR-0025). The outbox event
catalog ([events.md](../events.md)) has no bank event.

## Decision

1. **A host command, not an API.** `ledger purge connection [flags] <connection-id>` runs on the host with
   `ledger serve` stopped: it takes the instance lock of [ADR-0019](0019-backup-restore-and-instance-lock.md) like
   `ledger token` and `ledger auth`, so no refresh, matching run or request can interleave. It never creates a
   database. There is no API endpoint and no MCP tool (a test checks the served OpenAPI document and the MCP tool
   list); see "Why".
2. **Dry run first, explicit confirmation.** Without `--confirm` the command is a dry run (also spelled
   `--dry-run`): it reads the plan (`FactStore.PlanPurge`, one read transaction, nothing written) and prints what
   would be deleted, what would change and what blocks the purge, with counts only. It exits 0 when the purge could
   run and 1 when it would be refused. `--confirm <connection-id>` must repeat the id. The purge then applies at the
   connection version the plan read.
3. **Refusals** (`PurgePlan.Refusal`, checked again inside the purge's write transaction, nothing written on
   refusal; the dry run lists every reason that applies):
   - the connection is not `disconnected` (`ErrPurgeConnected`): access at the bank is ended first by the
     disconnect (`ledger bank disconnect` or the UI, with the server running), which ends the provider session.
     ADR-0013 point 8 asked for the session to be ended before the purge; requiring the disconnected state keeps
     provider calls out of the purge;
   - a refresh run of the connection started less than the run lease ago is still running
     (`ErrRefreshInProgress`, the lease of ADR-0020). An older running run belongs to a stopped process and does not
     block; it is deleted with the other runs;
   - **any user data refers to the facts** (`ErrPurgeBlocked`). The plan counts it by kind:
     - payment matches that are paid evidence, confirmed or reversed. Paid history stays paid and visible, so the
       evidence behind it is never purged;
     - the other payment matches a person made, decided or acted on: a user-origin match, a rejection by a person,
       or a match with any history entry by a person or a token (an unconfirmed or unmatched match, for example);
     - merchant decisions;
     - categories and labels a person set, cleared or removed on a purged transaction or account;
     - accounts a person put in a bucket.

     Nothing of the person's is deleted, detached or rewritten to make way, and the `ON DELETE RESTRICT` foreign keys
     remain the backstop: a blocker the plan did not count still fails the purge with `ErrPurgeBlocked`.
4. **What a purge removes and changes.** In one write transaction, in this order, each statement touching exactly
   the rows the plan counted (otherwise nothing is written):
   - clears `superseded_by` links between the purged transactions (ADR-0013 point 8);
   - **deletes derived payment matches**: suggestions only automation ever touched, meaning origin `auto_rule` or
     `model_suggestion`, state `suggested` or rejected by the system (a suggestion the engine dropped), and no
     history entry by a person or a token. They are not evidence (ADR-0035) and the engine can make them again. Their
     history and rule link go with them (`ON DELETE CASCADE`), as when an occurrence is regenerated (ADR-0035);
   - moves **pending decision suggestions** about a purged transaction or account to `superseded`, with
     `decided_at` set, so no review queue points at a missing transaction. Suggestions already decided stay as
     they are, as decision history (they hold ids and the model's structured answer, no bank text);
   - **resolves open alerts** about the connection (a consent-expiry alert, for example). Alerts about commitments
     and occurrences are untouched;
   - deletes the account refresh state, the refresh runs, merchant enrichment, and categories and labels a rule or
     a model assigned (ADR-0051, ADR-0053, as before);
   - deletes the transactions, balance snapshots, accounts and the connection (`store.DeleteVersioned` at the
     expected version);
   - writes the audit entry `bank_connection.purged` (actor system, `by: host`, target the connection) with the
     provider and application names and the counts (accounts, balances, transactions, refresh_runs, enrichments,
     derived_assignments, derived_matches, suggestions_superseded, alerts_resolved). It names no account, description
     or amount.
5. **Kept.** The audit log is never purged; its entries about the connection, its matches and suggestions keep the ids
   they name. Manual payments, commitments, occurrences and their payment state, deferral plans and corrections do not
   refer to bank facts and are untouched; an occurrence keeps the status it had, because only evidence that blocks the
   purge counts towards it. No outbox event is written: the catalog has no bank event, and adding one is a catalog
   change of its own.
6. **Backup first.** With `--confirm` the command first writes a verified backup next to the database
   (`<database>.pre-purge-<UTC time>.db`, through `store.Backup` of ADR-0019, mode 0600) or to `--backup-output`;
   if it fails, nothing is purged. `--no-backup` skips it (documented as not recommended). A refused purge writes no
   backup.
7. **Coverage test.** `purgeReferences` in `internal/store/bankfacts` lists every table with a foreign key to a bank
   table and what the purge does with it; a schema test fails when a migration adds a reference that is not listed,
   so new user data can neither be deleted silently nor block every purge without a decision.
8. **Scope.** One connection at a time. One account cannot be purged on its own (the command says so): an account
   belongs to its connection and can move between connections of one provider (ADR-0013 point 6), and the store has no
   per-account purge.

## Why

- D8 and ADR-0013 make "a refresh cannot erase a user decision" a database property. Keeping every user-data reference
  as a refusal keeps that property for the purge too, and needs no schema change: a purge is the one operation that
  cannot be undone (short of a restore), so it does the least that is still useful.
- Paid history must stay paid and visible. The only way to purge the transaction behind a confirmed match would be to
  detach the match from it and keep a snapshot of the evidence, which changes the match model of ADR-0035 (accepted)
  and the evidence rules of ADR-0049; that is an operator decision (open question 1), not something to do silently.
- A host command with the instance lock is the convention for operations that must not race the server (ADR-0019,
  ADR-0029). An online endpoint would have to serialise against refreshes, the scheduler, the matching engine and the
  merchant enrichment job, and would put an irreversible bulk deletion behind a session or a token. Requiring the
  disconnect first keeps the provider call (ending the session) where it already lives, in the server.
- Derived rows are deleted rather than counted as blockers, as ADR-0051 and ADR-0053 already do for enrichment and
  automatic assignments, so a connection only automation ever touched can be purged.

Rejected: deleting or detaching matches, merchant decisions or assignments during the purge (silently changes paid
history or a person's decisions); an online API endpoint or an MCP tool (see above; ADR-0040 (e) stays true);
automatic disconnect from the command (needs provider credentials and network on the host command); deleting
superseded or decided suggestions (they are decision history).

## Consequences

- A connection whose transactions ever paid an occurrence through a confirmed match, or that carry any decision of the
  person, cannot be purged at all; the dry run says which kinds of data block it. Unmatching does not help, since a
  confirmed match's history is never deleted. This is the visible cost of keeping paid history (open question 1).
- After a purge the outlook no longer has the purged accounts' balances; currencies listed only because such an account
  held them disappear from it. The commitment side (still due, overdue, upcoming) is unchanged.
- Pulse consumers are not told about a purge (no event). The audit entry is the record.
- Tests (offline, fake provider, no live bank): plan without writes; refusals for an active connection, a running and
  an abandoned refresh run, a missing audit function, a version conflict, an unknown connection, paid evidence and
  person decisions (with the occurrence still paid and nothing changed); derived matches, pending suggestions and
  alerts handled; manual payment still paying; foreign-key and integrity checks clean afterwards; the CLI's usage
  errors, lock refusal, dry run, backup, audit entry, month view statuses and outlook before and after; no API route
  or MCP tool.

## Open questions for the operator

1. Should a connection with paid evidence become purgeable, and how? Options: (a) keep the refusal (this ADR);
   (b) a partial purge that deletes everything not referenced and keeps the referenced transactions, their accounts
   and the disconnected connection; (c) detach matches from purged transactions and keep an immutable evidence
   snapshot (amount, currency, booking date, provider ids) with a visible "evidence purged" mark, which needs a
   migration and an amendment of ADR-0035 and ADR-0049.
2. Is an owner-only API endpoint (recent authentication, OpenAPI, audited, never MCP) wanted as well?
3. Retention of decided decision suggestions about purged transactions (kept here).
4. Should a purge publish an outbox event?
