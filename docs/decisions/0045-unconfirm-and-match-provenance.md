# ADR-0045: Unconfirm a payment match, and the provenance of match events

Status: Accepted (task X4c, 2026-11-21). Decisions D33, D37, D41 3a and D42 1a/3a are the operator's; the window rules
in point 2 are this ADR's reading of them, accepted as written with no time limit by the operator's decision D44.
Amended by the operator's decision D-REJECT-UNDO (2026-12-01): the same undo applies to a rejection (first amendment at
the end), and several matches can be rejected and taken back as one decision (second amendment).
A closed pair can be matched again by hand in the web app (third amendment, C-HAND-1 and C-HAND-2, 2027-01-01).

## Context

D42 1a asks for a real undo of a confirmation: confirmed back to suggested, only by the person who confirmed it, only
while the Undo notice shows. The notice is dismiss-only (D37): it stays until the person dismisses it or their next
payment change replaces it, and the server never learns about a dismissal. D42 3a says API-token and MCP actions count as
the person (as D33 already treats them) and that every match event must record whether it came through MCP or a token.
ADR-0043 point 5 undid a confirmation by unmatching, which is final; ADR-0035 has no transition back to suggested. D41
3a snapshots the tolerance on the match at confirmation (migration 0021).

## Decision

1. **The transition.** `POST /api/v1/payment-matches/{id}/unconfirm` (grant `commitments:write`, If-Match or body
   `version`, optional `reason`) moves a confirmed match back to `suggested` and returns the match with its new version
   and `occurrence_version`. The store method `Unconfirm` runs in one write transaction and puts the match back exactly as
   the suggestion was: `decided_by`, `decided_at` and the new `decided_by_via` are cleared; the tolerance snapshot of
   the confirmation is cleared (D41 3a); `reason` is the suggestion's reason again (the reason of the history entry
   before the confirmation); the amount is unchanged (a correction closes the window, point 2). The occurrence's payment
   state is derived again without the match, so it is what it was before the confirmation; its version increases. The
   history gains an `unconfirmed` entry carrying the reason given, and the audit log a `payment_match.unconfirmed` entry.
   Migration 0023 widens the transition trigger (confirmed may become suggested; rejected and reversed stay final) and
   adds a trigger that refuses a suggested match carrying a decision or a tolerance.
2. **Who and when (the server-side undo window).** All of these are checked inside the write transaction; any failure
   leaves the match untouched:
   - The caller is the decider: the user who confirmed it, whether they came by session, API token or MCP (a token acts
     as its owner, D33 and D42 3a). Anyone else gets 403 `match_undo_not_decider`; automation is refused outright and a
     confirmation automation made has no person to undo it (D33). The `commitments:write` grant is still required.
   - The match was a suggestion: a match a person created confirmed (origin `user`) was never one, so it gets 409
     `invalid_match_state` and is undone with unmatch.
   - The confirmation is still the match's latest change (no correction since).
   - It is still the person's latest match decision: no history entry by that user on any match was written after it.
     This is the server's view of "replaced by the next payment" (D37).
   - Nothing else changed the occurrence since: the history entry of the confirmation records the occurrence's version
     right after it (new column `occurrence_version`), and the occurrence must still have that version. Another person's
     match, a manual payment or its deletion, a status override, a terms change, regeneration and cancellation all bump
     it. A confirmation recorded before migration 0023 has no recorded version, so its window is closed.
   Outside the window: 409 `match_undo_window_closed`; unmatch remains. A stale version is 409 `version_conflict` with
   the current match, as for every other action. There is no time limit (D37 has none).
3. **Provenance on every match event (D42 3a).** `audit.Actor` gains `Via`: `session`, `token`, `mcp` or `system`
   (`Actor.Channel` defaults it from the actor kind). The match handlers set it per request: a session principal is
   `session`; a token principal is `mcp` when the in-process MCP server made the call (a request-context marker,
   `httpapi.WithMCPCall`, that only code in the process can set) or when `ledger mcp stdio` named its tool in
   `X-Ledger-MCP-Tool`, and `token` otherwise; the system and the matching engine are `system`. Migration 0023 stores it
   on every history entry (`actor_via`) and on the match for its creation and latest decision (`created_by_via`,
   `decided_by_via`, the former immutable), with a CHECK that the provenance fits the actor kind. The API shows it as
   `via` on `created_by`, `decided_by` and each history entry's `by` (null for entries written before migration 0023),
   and the `payment_match.*` audit entries carry it as the `via` detail.
4. **Client, MCP and docs.** `ledgerclient.Client.UnconfirmPaymentMatch`, `MatchActor.Via`; the MCP tool
   `unconfirm_payment_match` maps to the route, so its grant, version handling, audit and the per-token MCP rate limit
   are those of every other tool. It is marked a write, not destructive: it is reversible (the suggestion can be confirmed
   again). An MCP tool answer for a 403 that carries its own code (such as `match_undo_not_decider`) now names that code
   instead of suggesting a missing grant.
5. **History order.** The history is read ordered by time and then by insertion (`rowid`), so entries written in the same
   instant keep the order they were written in; migration 0023 copies the old rows in their history order. The window
   check treats an entry as later when either its insertion order or its time is later, so a clock step-back cannot
   hide a later decision.

## Why

- Checking the window on the server keeps an old browser tab, a second device or a model from taking back a confirmation
  after later changes were made on top of it; the conditions are what the person can see in the notice (their latest
  change, on an occurrence nothing else touched).
- Recording the occurrence's version on the confirmation entry catches every kind of later change, including ones
  outside the matches tables, without a list of tables to watch.
- Treating a token and MCP as the person follows D33 and D42 3a; recording `via` keeps the difference visible.
- Rejected: a time limit (D37 has none); trusting a client flag that the notice is still shown (a client cannot be the
  guard); restoring by creating a new suggestion (a different match and history, not an undo); making the MCP marker a
  header for the in-process server (a direct API caller could set it).

## Consequences

- **Accepted by the operator (D44):** the window conditions of point 2 (latest match change, the person's latest match
  decision, occurrence untouched); refusing unconfirm for matches created confirmed; marking the MCP tool a write.
- **Limitations:**
  - The server cannot see a dismissal, so the window can stay open after the notice was dismissed; the UI decides whether
    to offer undo. Manual payments carry no user in their table, so the person's manual payment on another occurrence
    does not close the window (one on the same occurrence does, through its version).
  - `via = mcp` from `ledger mcp stdio` rests on a header the client asserts, like the tool name in the audit log; it is
    the same person either way. Rows written before migration 0023 have no provenance (`via` null).
  - The "person's latest decision" check treats an entry as later when its insertion order or its time is later. Entries of a
    suggested or rejected match can be deleted when its occurrence is regenerated; a later decision lost that way no
    longer closes the window (the occurrence-version check still covers the same occurrence).
  - After an unconfirm the match is a suggestion again, so the history_kept trigger no longer protects its confirmed
    and unconfirmed entries (the same open decision as for rejected matches).
  - If an occurrence with an unconfirmed suggestion is later regenerated away, the suggestion and its history go with it
    (as for every suggestion, ADR-0035); the audit log keeps the decisions.
  - The UI (task X4d) still undoes a confirmation by unmatching until it switches to this route.
- **Checks that keep this true:** `internal/store/matches/unconfirm_test.go` (restoration of match and occurrence state
  and tolerance snapshot, decider matrix, each window condition, concurrent unconfirm and correct);
  `cmd/ledger/matches_unconfirm_test.go` and `cmd/ledger/mcp_unconfirm_test.go` (403/409/428, provenance over session,
  token, in-process MCP and the stdio header, audit); the permission matrix; the MCP grant-parity test; the migration
  0023 fixture check (`internal/store/match_unconfirm_provenance_test.go`).

## Amendment: un-reject (operator decision D-REJECT-UNDO, 2026-12-01)

The operator decided that a rejected payment match is undoable ("Add un-reject with a time window and Undo",
D-REJECT-UNDO, recorded in work/decisions.md; it supersedes C-UI-S6-1 item 1). Un-reject mirrors unconfirm:

1. **The transition.** `POST /api/v1/payment-matches/{id}/unreject` (grant `commitments:write`, If-Match or body
   `version`, optional `reason`) moves a rejected suggestion back to `suggested` and returns the match with its
   new version and `occurrence_version`. The store method `Unreject` runs in one write transaction and puts the
   match back as the suggestion was: `decided_by`, `decided_at` and `decided_by_via` are cleared and `reason` is
   the suggestion's again (the newest history reason not written by a confirmation, a rejection or the undo of
   either; unconfirm now skips rejections and un-rejects the same way). The amount is unchanged. A suggestion is never
   evidence, so the occurrence's payment state does not change, but its version increases as for every match change.
   The history gains an `unrejected` entry carrying the reason given, and the audit log a
   `payment_match.unrejected` entry (same details as the other `payment_match.*` actions, `from: rejected`).
2. **Who and when.** The same rules as point 2, read for a rejection, all checked inside the write transaction:
   - The caller is the person who rejected it, by session, API token or MCP; anyone else gets 403
     `match_undo_not_decider`. Automation is refused outright (`ErrActorUndo`), and a rejection automation made (the
     engine dropping its own stale suggestion) has no person to undo it.
   - The rejection is the match's latest change and was a rejection of a suggestion: an unmatched confirmation, a
     match in any other state, gets 409 `invalid_match_state`.
   - It is still the person's latest match decision (no later history entry by that user on any match, later by
     insertion order or by time).
   - Nothing else changed the occurrence since: its version is the one the rejection recorded. A new match of the same
     pair bumps it too; the store also checks that the pair has no other open match. A rejection recorded before
     migration 0023 has no recorded version, so its window is closed.
   Outside the window: 409 `match_undo_window_closed`, and the rejection is final. A stale version is 409
   `version_conflict` with the current match. **There is no clock limit**, as for unconfirm (D37, D44): the
   operator's "time window" is read as this same server-side undo window. A wall-clock limit would be a new
   decision.
3. **Provenance** is recorded exactly as in point 3: `via` on the history entry and the audit entry.
4. **Client, MCP and docs.** `ledgerclient.Client.UnrejectPaymentMatch`; the MCP tool `unreject_payment_match` maps
   to the route (marked a write, not destructive: the suggestion can be rejected again). The `reject_payment_match`
   description now says the rejection is final once the window has passed. The Terraform provider does not model
   payment matches or their decisions (they are user decisions on bank facts, not configuration), so it does not change.
5. **What it means for "never suggested again"** (ADR-0035 points 5 and 11): a standing rejection still closes the
   pair for the matching engine. An un-rejected match is the pair's live suggestion: the engine does not create a
   second suggestion (one open match per pair) and does not drop it (a person is in its history, D33). See the
   ADR-0035 amendment.
6. **Migration 0043** recreates `payment_matches_transitions` to allow `rejected -> suggested` for a match whose
   bank evidence was not purged and whose newest history entry (rowid order) is `rejected`, so an unmatched
   confirmation (newest entry `unmatched`) stays final in the database too; the store updates the row before it
   writes the `unrejected` entry, so the trigger still sees the rejection. Reversed stays final and the purge's
   detach still works. It also rebuilds
   `payment_match_events` to accept the action `unrejected`, copying every row with its rowid so the history order
   is unchanged. `payment_matches_suggested_undecided` already refuses a suggestion that keeps a decision.

**Limitations** (in addition to those above): the database guard trusts the history order; the decider and window
checks are the store's alone. As for unconfirm, the server cannot see that the
Undo notice was dismissed, so the window can outlast it; the UI (task S6) decides when to offer Undo. The history of an
un-rejected match is not protected by `history_kept` (it is a suggestion again), as for unconfirmed matches.

**Checks:** `internal/store/matches/unreject_test.go` (restoration, the engine leaving an un-rejected pair alone,
decider matrix, each window condition, concurrent un-rejects, the database refusing to revive an unmatched
confirmation, a match whose evidence was purged); `cmd/ledger/matches_unreject_test.go` (403, 409,
428, If-Match, audit, `invalid_match_state` for an unmatched confirmation); `cmd/ledger/mcp_unreject_test.go`
(MCP and token provenance, the stdio header, another person's token); the permission matrix; the MCP grant-parity
test; the migration 0043 fixture check (`internal/store/match_unreject_schema_test.go`).

## Second amendment: rejecting and un-rejecting several matches together, and the undo a read reports (D-REJECT-UNDO)

"Reject both" in the web UI rejected two matches of one occurrence one after the other. The second rejection is a later
decision on the same occurrence, so it closed the window of the first (point 2 above, as intended), and the pair could
never be taken back whole. A client also had to guess whether an undo was still open. This is the ADR's own reading of
the operator's decision, not a further operator decision.

1. **One decision.** `POST /api/v1/payment-matches/reject-group` (grant `commitments:write`) rejects 2 to 20 suggested
   matches of one occurrence in one write transaction: all or none. The body is `matches`, each an `id` and the
   `version` it is based on, and an optional `reason`. The occurrence's version increases **once**. Each match keeps
   its own history entry and its own `payment_match.rejected` audit entry, written at the same instant.
2. **What makes a group.** The stored history, never the client: rejections by one person of matches of one occurrence
   that recorded the same occurrence version are one decision. Every change of a match by a person increases that
   version, so two separate decisions cannot share one. The purge (ADR-0082) closes suggestions as the system without
   increasing it; its entries carry no person and are never part of a group. **No migration is needed**, and rejections
   recorded before this amendment stay single decisions.
3. **One undo.** `POST /api/v1/payment-matches/unreject-group` takes the group back in one write transaction, all or none.
   The request must name exactly the matches rejected together (otherwise 409 `match_group_mismatch`), each with its
   version. The rules of un-reject hold once, for the group: the same person, their latest match decision (the group's
   own entries are not later than each other), the occurrence unchanged. The window also closes for the whole group when
   one of its matches can no longer come back: its bank evidence was purged, or its pair has another open match.
   The time-window rule itself is not changed.
4. **One member alone.** Un-rejecting one match of a group is refused with 409 `match_group_mismatch` while the window
   is open (`match_undo_window_closed` after it). Taking one back would be a new decision that makes the rejection of
   the others final without saying so, which is the fault this amendment removes. To keep one of them rejected, take the
   group back and reject that one again.
5. **The undo a read reports.** A payment match has the read-only fields `undo` (`none`, `unconfirm`, `unreject`,
   `unreject_group`) and `undo_matches` (for `unreject_group`, the `matches` of the unreject-group request; null
   otherwise). It is what the server would accept from this caller now: the store computes it with the function the
   three undo actions call (`undoChecksTx`), and the API adds who asks and whether they hold `commitments:write`. It
   depends on later decisions and on the occurrence, so **it can change while the match's version does not**; the action
   checks again. For that reason the match reads (the list, the counts and one match) answer
   `Cache-Control: no-store`.
6. **Refusals.** An error about one match of a group names it in `field` (`matches[1]`): 409 `version_conflict` with
   that match's current representation, 409 `invalid_match_state`, 409 `match_group_mismatch` for another occurrence, 403
   `match_undo_not_decider`, 409 `match_undo_window_closed`, 400 for an unknown match, 428 for a missing version. The
   versions make a repeated request harmless: it is a `version_conflict` and changes nothing.
7. **Client and MCP.** `ledgerclient` gains `RejectPaymentMatchGroup`, `UnrejectPaymentMatchGroup`, `PaymentMatch.Undo`
   and `PaymentMatch.UndoMatches`; MCP gains `reject_payment_match_group` (destructive) and
   `unreject_payment_match_group` (write). The Terraform provider does not model match decisions.

**Rejected:** widening the window so that a person's own rejection of a sibling does not close it (it weakens the rule for
every client); a client-made group identifier (the client's claim would decide what is undone); a group column in the
history (the occurrence's version already says it, and a column needs a migration); letting the single un-reject take
back the whole group (its answer and its version check cover one match only).

**Limitations:** a group is of one occurrence, at most 20 matches. The audit log has no group field: the
`payment_match.rejected` and `payment_match.unrejected` entries of a group share their time, `occurrence_id` and
`occurrence_version` (a detail that single decisions do not carry), and the match history has the rest. A list adds at
most three queries per 500 decided matches, whatever their number; one of them reads the whole match history once, only
when an undo may be open. A group write reads that history once per match, while it holds the write transaction: the
review measured, for a group of 20 on a shared machine with one person's entries, 27 ms to reject and to undo at about
5,000 history entries, and about 0.5 s (506 ms and 499 ms) at about 100,000.

**Checks:** `internal/store/matches/group_test.go` (both back, single rejections as before, each window condition for the
whole group, refusals that change nothing, concurrent undos, and random histories in which the reported undo and the
actions must agree for every match and person after every step); `cmd/ledger/matches_group_test.go` (the API's refusals,
the undo told per person and per token grant, the MCP tools).

## Third amendment: matching a closed pair again by hand (C-HAND-1, C-HAND-2, 2027-01-01)

A person rejected a suggestion by mistake. Once the undo window had closed, the web app had no way to match that pair
again, although `POST /api/v1/payment-matches` (origin `user`, confirmed at once) always allowed it. Where this ADR and
the texts of the app called a rejection or an unmatch final, that is true of **that match**, not of the pair:

1. **The closed match stays closed.** Its state, its history and the undo window are unchanged. Automatic matching
   still never suggests the pair again (ADR-0035 points 5 and 11).
2. **A new match by hand** is the way back: from the occurrence, from the closed match, or from the transaction. It is
   confirmed at once, by the person, beside the closed one, so the history shows both decisions. It was never a
   suggestion, so it has no undo (point 2 of the decision); unmatch takes it back.
3. **The server is unchanged** and decides every refusal. The web app says beforehand what would be refused (assigned,
   pending, no longer reported, cancelled, another currency), and computes the difference between the two amounts
   exactly, as decimals, only to tell it. The whole amount of the transaction is sent. A payment larger than what is
   still due is sent with `allow_overpayment` only after the person's own yes to those two amounts. Right before
   sending, the app reads the occurrence again; when what it showed has changed, nothing is sent and it asks again.
4. **A lost answer** never leads to a second match: the app reads the matches of the pair before it sends anything again,
   and the database allows one open match per pair in any case.

5. **A payment already recorded by hand** may be the same one. The app names each record that counts, never shows the
   match as simply equal, and sends only after a separate yes to counting both. It offers to take a record back (the
   existing delete, with its own question); the match is still a separate press.

**Limitations:** the occurrence is read again just before the save, not in the same write: a change in between is
accepted as the server sees fit (with `allow_overpayment` it is accepted whatever the excess). Replacing a record,
as "This is the payment I recorded" does for a suggestion, is not possible for a match made by hand: that needs
`manual_payment_ids` on the create route. So a record taken back does not return on unmatch. A transaction that already has a confirmed match counts as assigned in the web app, also when only a part of
it was allocated; splitting one payment over several occurrences stays with the Management API and MCP. Due dates are
offered within 180 days of the payment.

**Checks:** `web/src/features/matches/choose.test.ts`, `choose-sheet.test.tsx` (each refusal, offline, lost answers) and
`web/e2e/choose-payment.spec.ts` (the whole path against the real server).
