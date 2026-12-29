# ADR-0088: Cash flow per currency and own-transfer marks

Status: accepted; points 2, 4 and 6 amended on 2026-12-29 (see the amendment at the end)

## Context

The redesigned Home shows "Money in" and "Money out" tiles with the change from last month (decision C-UI-SPEC, B6a).
They must come from booked bank transactions, per currency, and must leave out transfers between the person's own
accounts "when both sides are known". "Change from last month" compares the month so far with the same day span of the
previous month, labelled "vs same point last month"; completed months compare whole months (decision C-UI-PL Q3).

Recognising an own transfer reliably needs the counterparty's account identifier on each transaction, so that it can
be compared with the identifiers of the imported accounts. The staff-engineer proposal for B6a assumed Enable Banking's
`creditor_account` and `debtor_account` fields for this and marked them unverified. They could not be verified:
the adapter's wire types (`internal/providers/enablebanking/wire.go`) read only the counterparty `name`, the adapter's
test fixtures contain no counterparty account, and the repository has no Enable Banking documentation describing those
fields. A matching counterparty name is not proof: it matches any account in the same name at any bank.

## Decision

1. **`GET /cash-flow?month=YYYY-MM`** (default: the current month in the reporting time zone; `connections:read`,
   like the transaction list) returns one line per currency: `money_in` (the sum of positive amounts), `money_out`
   (the sum of negative amounts, as a positive amount) and `transaction_count`, and the same three for the comparison
   span (`previous_*`). Only countable transactions count (booked, still reported, not superseded, ADR-0020). Each
   counts with its source amount and currency exactly as imported: never the instructed amount, never converted,
   never added across currencies (ADR-0005). It counts in the month of its placing date (booking date, else value date,
   else transaction date: the bank's calendar date, not shifted to a time zone, as in ADR-0081). A month after the
   current one is refused.
2. **No automatic own-transfer detection.** Because the counterparty account identifiers cannot be verified, nothing is
   left out automatically: `transfer_detection.automatic` is `false` with a note saying why, and
   `coverage.accounts_without_counterparty_ids` counts every account. No counterparty identifier is parsed, stored or
   hashed. If the provider fields are verified later, a keyed-hash identifier match can be added as its own decision
   (the proposal's tier 1); the response already has the fields to report it.
3. **Own-transfer marks are the person's correction.** `transaction_transfer_marks` (migration 0040) holds one mark per
   transaction, `own_transfer` or `not_own_transfer`, with who decided it, when and a version. It is never written
   into the bank transaction. `own_transfer` leaves the transaction out of both spans and counts it in
   `own_transfers_excluded`; `not_own_transfer` keeps it counted and stops it being offered as a possible
   transfer. Each side of a transfer is marked on its own, so a transfer between accounts in different currencies is
   left out in each currency. Only a booked transaction can be marked (409 `transaction_not_booked`). Routes:
   `GET|PUT|DELETE /transactions/{id}/transfer-mark`, reading with `connections:read` and changing with
   `connections:write`. A new mark needs no version; replacing one needs its version (428 without, 409 when stale) and
   clearing needs it in If-Match. Audited as `transaction.transfer_mark_set` (mark, previous, via) and
   `transaction.transfer_mark_cleared` (previous, via), never with an amount or bank text.
4. **Possible transfers are suggestions only.** An outgoing and an incoming countable, unmarked transaction on two
   different accounts, in the same currency and for the same amount, placed at most 3 calendar days apart, each the
   other's only candidate, form a possible transfer. Every pair with a side in the period is listed in
   `possible_own_transfers.pairs` (transaction and account ids and dates only) and its period sides are counted. They
   **still count** in money in and money out until the person marks them: a similar amount is not proof (the same rule
   as payment matching, ADR-0039). Ambiguous candidates make no pair. The window is calendar days, not bank days:
   Ledger has no bank-holiday calendar.
5. **Coverage.** Per currency: `accounts` (accounts in the currency, or with a transaction in it in either span; an
   account reporting several currencies, XXX, appears only through its transactions), `stale_accounts` (freshness
   from the connection service, as in ADR-0081), `accounts_without_counterparty_ids`,
   `history_starts_after_month_start` and `history_starts_after_compare_start` (accounts whose earliest imported
   transaction is after the span's first day, or that have none: their part of the span may be missing). Pending,
   cancelled, other, superseded and no-longer-reported transactions of the period are counted in `excluded`
   (superseded first, then no longer reported, then status).
6. **Presentation.** Every response carries `notice`: booked transactions per currency, never converted, transfers
   between own accounts count unless marked, never a statement of money that is safe to spend. Until detection exists,
   a client shows "May include transfers between your accounts" whenever `transfer_detection.automatic` is false,
   with the number of possible transfers when there are any.
7. **Purge.** A mark is the person's decision on a bank fact: an explicit purge removes it with the transaction and
   counts it (`transfer_marks_removed`), as ADR-0082 does for merchant decisions (see the amendment there).
8. **Surfaces.** OpenAPI (`getCashFlow`, `getTransactionTransferMark`, `setTransactionTransferMark`,
   `clearTransactionTransferMark`); the Go client (`GetCashFlow`, `GetTransactionTransferMark`,
   `SetTransactionTransferMark`, `ClearTransactionTransferMark`); MCP tools `get_cash_flow`,
   `get_transaction_transfer_mark`, `set_transaction_transfer_mark` and `clear_transaction_transfer_mark`
   (destructive annotation; marks only on the person's instruction). A Terraform resource for marks is not part of this
   change: it belongs to the separate provider repository.

## Consequences

- Home can show money in and money out per currency with an honest comparison and visible coverage, without
  pretending to know which transactions are transfers.
- Until counterparty identifiers are verified, a person with several accounts sees transfers counted twice (out of
  one, into the other) unless they mark them; the possible-transfer list makes that quick but not automatic.
- The cash flow reads every transaction of about two months plus six days on each request; with a personal-sized data
  set that is a small query. No figure is stored, so a correction or a refresh shows at once.
- Not modelled: reversals and split transactions (an open product decision, ADR-0081); a transaction-list filter or
  member for the mark (a client reads the mark route); a CLI command.

## Amendment (2026-12-29, decision C-MONEY-6): two proofs together leave a transfer out

Points 2, 4 and 6 said that nothing is left out without a person's mark. Now one rule, shared by the cash flow, the
spending views, budgets, the merchant figures, the recurring-cost proposals, the payment alerts and the transaction
list (web, API, CLI and MCP), leaves a payment out:

- **The person's mark always wins, both ways**: `own_transfer` leaves it out, `not_own_transfer` keeps it counted.
- Without a mark, a payment is left out only when **both** hold: the kind of the payment (ADR-0121; set by the
  assistant or a person) is `own_transfer`, and the pairing of point 4 finds its other side in another of the person's
  own accounts. Then **both sides** are left out. A side whose person-chosen kind (their own, or their rule's) says
  something else keeps the pair counted.
- **One proof alone changes nothing.** Such a payment still counts and is offered to check. Two possible other sides
  make no pair. Pending payments and different currencies never pair.

The pairing reads a few days beyond the spans, so a transfer across the edge of a month is judged the same from both
months. Nothing is stored: removing a mark or a kind brings the payments back on the next read. `transfer_detection.automatic`
is `true`, `own_transfers_excluded` says how much of it rests on the assistant (`by_assistant`), transactions carry
`own_transfer_left_out` (`mark`, `person` or `assistant`) and the list filters on `transfer=left_out`. The pages say how much
was left out, and by whom, with a link to those payments. No migration.

The pairing is still no proof on its own, and the assistant's reading is a model's: together they can be wrong, which is
why the pages always show the sum left out and **Not a transfer** brings a payment back.

