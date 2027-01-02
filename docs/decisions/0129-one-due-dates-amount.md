# ADR-0129: A person can change the expected amount of one due date

Status: Accepted (operator, 2027-01-02, C-PRICE-1 to 4). Amends decision D6 for people and
[ADR-0027](0027-commitment-occurrences.md) points 4 and 8.

## Context

A price changed, the payment of the month was already matched, and the due date still expected the old amount: "Partly
paid, overdue" although everything was paid. Editing the commitment could not help, because a date with payment evidence
keeps its amount, and so does an unpaid one due before the edit's effective date. Only a "paid" status override did.

## Decision

1. **A person changes the amount of a date they name, and nothing else does.** Two ways, both needing
   `commitments:write`: `PUT /occurrences/{id}/expected-amount` (that date only), and
   `apply_amount_to_occurrences` on a change of the commitment (the named dates take the commitment's amount). No
   automation, read or unnamed edit changes a paid, overridden or earlier date. Payments, matches and bank data are never
   written. The amount is positive, exact and in the date's currency; a cancelled date is refused. Asking for the amount
   the date expects already changes nothing.
2. **History and undo** (`occurrence_amount_changes`, migration 0056): new amount, the one it replaced, and whether it is
   for this date only. `DELETE /occurrences/{id}/expected-amount` restores the replaced amount. Every change increases
   the occurrence's version. A change that a later edit of the commitment writes over is ended: there is nothing stale
   to restore. Audited as `occurrence.amount_changed` (currency, scope `date` or `commitment`) and
   `occurrence.amount_change_undone`, without amounts, like the other occurrence events; the person who can read the
   commitment reads both amounts from the occurrence's `amount_change`.
3. **"This date only" holds through later edits.** An unpaid date set that way keeps its amount when an edit of the
   commitment would rewrite it; its due date still follows the schedule. Naming it in
   `apply_amount_to_occurrences` releases it. Two exceptions: a change of currency takes the new terms (an old-currency
   amount under a commitment in another one would be wrong), and an edit that no longer schedules its month removes it
   as any unpaid date (ADR-0027 point 4). A date that took the commitment's amount is not pinned.
4. **Payment state** is derived as before from the same evidence and the new amount.

   | Case | What happens |
   | --- | --- |
   | Partly paid, amount lowered to what was paid | paid |
   | Paid, amount raised | partly paid, the rest outstanding and overdue by its date. The screens say so before the save |
   | Amount lowered below what was paid | paid, with `overpaid_amount` (informational, ADR-0031) |
   | Recorded match tolerance (ADR-0042) | kept as recorded and applied to the new amount: a raise that stays within it is paid with a shortfall shown. It is not recorded anew |
   | Override "paid" | stays paid, also when the amount is raised: the person's statement, shown on the row. Undo it to have the evidence judged |
   | Override "unpaid" | outstanding is the new amount |
   | Deferral plan (ADR-0050) | unchanged, including what was owed when it was made; what it plans is the new outstanding amount; a paid date is planned nowhere, and a fee stays planned |
   | Payment pending at the bank (ADR-0128) | counts as before. A match set aside as `already_paid` stays aside until a person or the next refresh looks at it: until then a raised date is due, never less than is owed |
   | Not recorded (D38) | stays not recorded |
   | Totals, outlook, estimate | read the outstanding amount, so they follow |
   | Expected income | unchanged |
   | Automatic matching, suggestions | read the occurrence's amount, so the new one |

5. **Preview.** The commitment's preview gives, for every stored date left expecting another amount than the
   commitment's after the edit, `kept_amount`: new and paid amount, status before and after, and whether the counted
   payments come to exactly the new amount. A client may tick only those beforehand.
   `POST /occurrences/{id}/expected-amount/preview` answers one date as it would be.
6. **Saying it later.** Month and history rows carry `commitment_amount` when the date still expects another amount than
   the commitment has now: not when it is paid with exactly what it expects or marked paid, set for itself alone,
   cancelled, in another currency, or before a change that has not taken effect yet.

## Why

- A stored amount stays the one source every reader uses; a second "corrected amount" column would have to be read
  everywhere and could disagree.
- Rejected: taking the paid amount as the new price automatically. A part payment looks exactly the same.

## Consequences

- A "paid" status override is no longer needed to settle a changed price.
- "This date and the following ones" is one change of the commitment that names the date and the stored ones after it;
  months not stored yet follow the commitment.
