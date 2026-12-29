# ADR-0087: Attention counts and review filters

Status: accepted.

## Context

The home screen, the navigation badges and the match queue need to say how many things wait for the person. Counting pages in the client caps at the page size, costs several calls and cannot respect which parts the caller may see. `needs_review` on a payment match is an integrity flag (an open match whose bank transaction can no longer back it), not "awaiting a decision", and a client cannot filter on it without paging everything.

## Decision

1. **`GET /api/v1/attention`** returns exact server-side counts. Each member is computed only when the caller holds the grant it needs and is `null` (not 0) otherwise, so a client can tell "cannot see" from "nothing":
   - `matches` (commitments:read): `suggested` (awaiting a decision) and `needs_review` (open matches, suggested or confirmed, whose transaction is no longer reported, was superseded, or is neither booked nor pending);
   - `suggestions_pending` and `alerts_open` per kind (decisions:read);
   - `assistant_questions` (sorting:read): the assistant's open questions (ADR-0122);
   - `connections` (connections:read): `needs_action` (status reconnect_required or failed) and `consent_expiring`;
   - `unmatched_outgoing` (connections:read and commitments:read): booked, still reported, not superseded outgoing transactions of the last 30 days with no open match. It is a count of bank facts to look at, never a claim that a payment is missing;
   - `overdue` (commitments:read): one line per currency that has a commitment still due, never summed, taken from the outlook builder (no balances, no conversion). Each line equals that currency's line of `/outlook`. A currency that only has a balance has no line here, because attention builds without balances; `/outlook` still lists it.
2. **Access.** The route needs at least one of the three read grants (`x-ledger-access: commitments:read|decisions:read|connections:read`) rather than "authenticated": a principal with none of them has nothing to see, and it lets the MCP tool declare the same any-of list that the grant-parity test compares. The MCP tool `get_attention` has the same any-of grants and the same per-member redaction.
3. **Filters.** `GET /payment-matches?needs_review=true|false` is a SQL predicate over the match and its transaction (`matches.NeedsReviewSQL`), so keyset pages stay full. A table test runs every branch through `Match.NeedsReview()` and through the SQL and requires the same sets. `GET /transactions?direction=in|out` filters by the sign of the source amount (zero counts as in); cursors are bound to it like any filter.
4. **Cost.** One query per member, except `overdue`: every `/attention` call runs a full outlook Build, the same work as `GET /outlook` (see the amendment below: it no longer writes). No index was added: the match counts scan `payment_matches`, which is small for one person; revisit if a profile shows otherwise.
5. No migration, no Terraform change (read-only, nothing configurable).

## Consequences

- The UI can drop its capped client-side counting.
- `needs_review` is computed in two places (Go and SQL); the parity test is what keeps them equal.
- `needs_action` counts reconnect_required and failed only; a user-disconnected connection is not an attention item.

## Amendment: GET /attention is read-only

**Cause.** The first version said "the GET writes". The write was not in the outlook builder itself but beneath it: `occurrences.Store.List` materialises, lazily and in one write transaction, every commitment not yet stored through the month being read (ADR-0027); the outlook reads each month through it. Occurrences are only stored by that lazy read (and by edits and automatching), so the first read after a new month, or after a commitment was created, wrote rows and moved `commitment_occurrence_horizons`. Nothing else in the attention build writes (no balances, no rates, no cache or snapshot).

**Decision.** `/attention` builds its overdue lines through `occurrences.ReadOnly` (`Store.ReadOnly()`), a reader whose `List` runs in a read transaction. Occurrences that are not stored yet are planned in memory with the same generator the materialiser uses (from the commitment's horizon, or its first month, through the month read) and merged with the stored ones in due-date order. Rows with the same due date are ordered by ID, and a pending ID (lower-case `pending:` prefix) sorts after every stored ULID, so on a shared due date the planned rows come last; that order is stable within one read but is not the order the same rows have once stored under their new IDs, which is why the figures (counts and sums), not the row order, are what equals `/outlook`. A `pending:` page cursor stops existing when a concurrent read stores the month; the list then fails with `ErrCursorGone` and `monthview.MonthScoped` re-reads the month from its start (at most 3 times, then it reports a clear error). A planned occurrence has the ID `pending:<commitment>:<month>`, is unpaid and has no payment facts or deferral plan, which is exactly what a freshly materialised occurrence has; its timestamps are "now". The overdue figures are therefore the same as `/outlook`'s, and the equality is tested. Nothing is stored by the GET; the first `GET /outlook`, month, or occurrence read still stores them.

**Not changed.** `GET /outlook` and the monthly view still materialise on read (they may also fetch rates); making them read-only is a follow-up that can reuse `ReadOnly`. Tests: `TestReadOnlyListWritesNothingAndEqualsList` (store: no rows written, same results as `List`), `TestReadOnlyPendingCursorIsGoneOnceStored` (store repro: a `pending:` cursor is gone once a concurrent read stores the month, `ErrCursorGone`), `TestMonthRestartsWhenTheCursorIsGone` (monthview: the month read restarts on `ErrCursorGone`, bounded), `TestAttentionEqualsOutlookAfterMaterialising` and `TestAttentionSurvivesConcurrentMaterialising` (cmd/ledger `attention_integrity_test.go`: the figures equal the outlook's after materialising; HTTP: 16 concurrent `/attention` and `/occurrences` reads of a 230-occurrence month never return anything but 200, and the overdue total stays 230), and `TestAttentionDoesNotWrite` (HTTP: no occurrence or horizon rows after `GET /attention`, same overdue as the outlook).

## Amendment: to_review and GET /payment-matches/counts (C-UI-S6-1)

**Cause.** `matches.suggested` and `matches.needs_review` overlap: a suggested match whose bank transaction is no longer reported, superseded or cancelled is in both. The web rail badge and the Payment matches segment added the two, so such a match was counted twice.

**Decision.** `matches` gains `to_review`: every suggested match plus every confirmed match that needs review, each match once (`state = 'suggested' OR NeedsReviewSQL`). `GET /payment-matches/counts` (commitments:read, like `GET /payment-matches`; no parameters) returns `to_review`, `confirmed` (every confirmed match, the set of `?state=confirmed`, so a confirmed match that needs review is also in `to_review`) and `closed` (rejected plus reversed). Both read one query, `store/matches.CountsTx`, so they cannot differ. The MCP tool `get_payment_match_counts` mirrors the route. The rail badge and the Payment matches segment now show `to_review`. `suggested` and `needs_review` stay as they were. Tests: `TestMatchCounts` (store: every state, the overlap counted once, attention equal), `TestPaymentMatchCountsAPI` (HTTP: grants, parameters, states, attention and MCP equal).
