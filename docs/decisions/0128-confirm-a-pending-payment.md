# ADR-0128: A person can confirm a payment that is still pending at the bank

Status: Accepted (operator, 2027-01-01, C-PENDING-1 to 3; control, same day, C-PENDING-4 to 6). Amends decision D8 for
people, D33 for point 5, [ADR-0035](0035-payment-matches-and-corrections.md) points 2, 3, 6 and 7,
[ADR-0020](0020-bank-import-engine.md) point 13, [ADR-0044](0044-outlook.md) and
[ADR-0127](0127-estimate-and-outlook-from-salary-to-salary.md).

## Context

A card payment or a transfer is often pending for days. Until now nobody could say that it pays a commitment, so the
commitment stayed due or overdue although the person had paid it. The operator decided:

- **C-PENDING-1**: a person can confirm a pending transaction; automation never does. The occurrence reads as paid, always
  with "pending at the bank" beside it, and is not overdue.
- **C-PENDING-2**: it becomes an ordinary paid one when the bank books it, also as a new row. When the amount changed or the
  bank dropped the transaction, Ledger asks; a dropped one is due again.
- **C-PENDING-3**: no money is counted twice or forgotten.

## Decision

1. **No new state.** A match on a pending transaction is `confirmed`. Whether it is pending is read from the transaction's
   booking status each time. A confirmed match is payment evidence while its transaction is still reported, not superseded,
   and **booked or pending**; the one exception is `already_paid` (point 4). "Countable" keeps its meaning (booked, reported, not superseded: money moved) and stays the
   rule of everything that adds up bank transactions.
2. **Who.** A user or a token (session, API, MCP). The store refuses a system or anonymous actor with `ErrNotCountable`
   as before, and so does the database: the confirm triggers accept a pending transaction only with a deciding user or
   token. Matching rules, the engine and models still only suggest. All other checks are those of a booked one: outgoing,
   same currency, allocations within the transaction's amount, no overpayment unless `allow_overpayment`.
3. **What the bank did last is recorded** in `payment_matches.bank_state` (migration 0055), because the import must know which
   confirmations still wait for it, and because a changed amount cannot be read from the transaction afterwards:
   null (ordinary), `pending`, `dropped`, `amount_changed` or `already_paid`. Only the last decides whether a match is
   evidence; for all others point 1 does.
4. **What the import does**, in the write transaction that changes the transactions, for every confirmed match that is
   `pending`, `dropped` or `already_paid`:

   | The bank | The match | The occurrence |
   | --- | --- | --- |
   | books the same row | ordinary; history `booked` | paid |
   | books a new row with the same amount (`superseded_by`) | moves to the booked row, same allocation; `booked` | paid |
   | books a new row with another amount | moves to it, `amount_changed`, needs review; `booking_changed` | paid as far as the booked amount reaches |
   | stops reporting it, or cancels it | stays, does not count, `dropped`, needs review; `dropped` | due again |
   | reports it again | counts again; `returned`, or `booked` | paid |
   | reports it again, or books it, after the occurrence was paid otherwise | does not count, `already_paid`, needs review; `returned` or `booked` with the reason | paid once, as before |

   Each is a history entry and an audit entry by the system, and raises the match's and the occurrence's version.
   - **A changed amount keeps the match counting** (C-PENDING-4). The booked money has left the account; if the occurrence were
     due again meanwhile, the same payment would be taken off twice. The allocation stays as the person set it and is
     lowered only when the booked row cannot hold it; the rest is then outstanding. Several allocations are filled in the
     order of their due dates.
   - **A payment that comes back never pays twice.** While it was dropped the occurrence was due, so the person may have
     recorded the payment by hand or confirmed another. When the returned payment would then pay more than the occurrence
     costs (the check of a confirmation), the person's own record stands and the returned payment waits for them. Both may
     be the same payment or two; the bank does not say. Once nothing else pays the occurrence, the next import lets it count.
   - **What cannot move stays** on the old row and is `dropped`: nothing of the booked amount is left for it, the booked row is
     in another currency or is not outgoing, or it already pays the same occurrence.
   - An open suggestion for the booked row and the same occurrence is closed by the system; the confirmation takes its place.
   - Without an entry reference the bank's booked row is not linked (ADR-0020 point 6: a guess). The confirmation is then
     `dropped` and the booked row is a new payment. See point 5.
5. **What the person does then.**
   - *Amount changed*: confirm again (accepts it as booked), correct the allocation, or unmatch.
   - *Already paid*: confirm it in place of the manual record (the same payment), confirm it with `allow_overpayment` (both
     were paid), or unmatch it (it is not for this). Automation can do none of these.
   - *Dropped*: unmatch, or confirm the payment that took its place. When a person confirms another payment and it would
     overpay only because of the dropped one, the dropped match is unmatched in the same write, as that person.
   - *Dropped, and the booked payment is certain* (C-PENDING-6): a dropped match does not close its occurrence to the
     matching engine. A **booked** transaction that passes every ordinary safeguard (exact amount or tolerance, date, one
     candidate on each side) is confirmed as usual, and the dropped match is unmatched by the system in the same write. This is
     the one confirmation by a person that automation may close. When it is not certain the booked one is suggested, and the
     match in needs review names it (`suggested_instead`).
   - A dropped match that replaces a manual record is left alone: the record counts again, and ADR-0049 X5e applies.
   - Undoing such a confirmation does not bring the dropped match back: the occurrence is due again, as it was.
6. **Undo and corrections.** Unconfirm works as for a booked one while the bank has not acted; what the bank did is a later
   change, so it closes the window and unmatch remains. Correct works while it is pending. A replaced manual record counts
   again while the match is dropped (ADR-0049 point A) and stays replaced when the match moves. Two candidates behave as two
   booked ones: confirming the second would overpay and is refused.
7. **Which balance, and when to take the payment off** (C-PENDING-3). The outlook and the estimate use, per account and
   currency, the booked balance, else the expected one, else the available one (`outlook.BalancePreference`).
   - A **booked** balance never contains a pending payment: take it off.
   - An **expected** balance is the booked one plus pending items. It contains the payment only if the bank reported it by
     the time the balance was obtained and it is dated on or before the balance's date. Otherwise take it off. Since when
     the bank reports it is when the row was imported or, when it came back after a balance without it, when that refresh
     began (`bank_transactions.reported_since`).
   - An **available** balance may or may not: take it off. In doubt the lower figure (ADR-0127 point 3).

   What is taken off is the confirmed allocation, which is what left "still due". It is read from the accounts, not from
   the window's occurrences, so a payment for a later month or outside a bucket is taken off too. An account whose balance
   is not counted takes nothing off, as for a booked payment. It is a figure of its own, `pending_payments`; the bank's
   balance is shown as reported.
   - Outlook: `balance_less_still_due` = balance - still due - pending payments.
   - Estimate: start = balance + booked in - booked out - recorded by hand - pending payments.
   - **When it is booked it stays in `pending_payments` until a balance has it**, so it never disappears from the figures in
     between: one obtained since the refresh that brought the booking began (`payment_matches.booked_since`) and dated on
     or after the booking, or an expected one that had it as a pending payment. It is never also in the estimate's
     `booked_out` or under `payments_after_balance`. What the bank booked beyond the confirmed amount is an ordinary booking.
     Every other booked payment keeps its rule: the estimate goes by its date, and the outlook names it under
     `payments_after_balance`.
   - An `already_paid` payment pays nothing, but its money leaves the account. What it takes beyond what the occurrence still
     owes is taken off in `pending_payments`, and the manual record it may be is not taken off or named beside it. So the
     figures have it once until the person decides. After "both were paid" they have both.
8. **Every reader.**

   | Reader | A confirmed pending payment |
   | --- | --- |
   | Month view, occurrence, totals, next due | paid; `pending_amount` and `pending_evidence_count` say how much is pending, `paid_pending` in the totals |
   | Overdue, attention, unmatched-overdue alert | not overdue; a dropped, changed or already paid one is in "needs review" |
   | Alert "amount changed" | left out until booked: the amount may still change |
   | Contracts | in paid so far; `paid_pending` says how much |
   | Spending, budgets, cash flow, expected income, merchants, Money in and out | unchanged: they add up booked transactions only |
   | Matching engine, sorting, proposals | the occurrence and the transaction are taken, as with any confirmed match. A person's rejection or unmatch of a pending payment holds for the row it is booked as, so it is not suggested again |
   | Purge of a disconnected bank | stays paid, as other purged evidence (C-PENDING-5), marked `purged_while_pending`: the bank data was deleted while it was pending. It is no longer pending and is taken off nothing, as its account's balance is gone too |
   | CLI, MCP | the API's fields; the tools say what pending means |
   | Pulse | no event is published for payments, so none changes |

9. **API.** Additive: `pending`, `review_reason` and `suggested_instead` on a match, `pending` and `purged_while_pending` on a
   piece of evidence, the amounts above.
   `transaction_not_countable` stays for transactions that are cancelled, no longer reported or superseded.

## Why

- A state of its own would have to be handled by every reader and could disagree with the bank's status.
- Moving the match, instead of following `superseded_by` when reading, keeps every allocation check on one transaction and
  leaves the booked row visibly assigned.
- Rejected: returning a changed amount to a suggestion (automation would undo a person's decision, D33, and the payment
  would count twice meanwhile); placing pending payments on future days of the estimate (the bank gives no reliable date).

## Consequences

- Existing matches are all on booked rows, have no `bank_state` and behave as before.
- A bank that gives no entry reference makes the person confirm twice only when the booked payment is not certain. Until
  then the payment is both in the balance and still due, so the outlook is too low, never too high.
- While a bank is disconnected or an account is no longer reported, nobody books or drops its payments: they stay paid and
  pending, and visibly so.
- Where an available balance already contains the payment it is taken off twice. The figure is too low by it and is named.
- An expected balance from before the bank dropped a payment still has it. Until the next balance the occurrence is due and
  the figure is too low by it.
- The balance is fetched seconds before the transactions. A payment booked in between, on the balance's date, is taken to be
  in the balance, as for every booked payment.
- An `already_paid` payment whose other payment was removed is due until the next refresh. An occurrence overpaid on purpose
  asks again when its payment is dropped and comes back.
- Migration 0055 adds `bank_state`, `evidence_pending`, `booked_since`, `pending_since` and `pending_on` to
  `payment_matches`, and `reported_since` to `bank_transactions`. All are empty for existing data.
