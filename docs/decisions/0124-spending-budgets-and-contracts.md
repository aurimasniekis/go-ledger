# ADR-0124: Spending, budgets, recurring costs and contracts

Status: Proposed (2026-12-28). Builds on [ADR-0088](0088-cash-flow-and-transfer-marks.md),
[ADR-0053](0053-organisation-model.md) and [ADR-0024](0024-commitment-definitions.md).

## Context

Categories and labels exist, but nothing adds up what was spent on them. A commitment has an end date but does not say
how much of it is paid or left. The commitments page starts empty although the transactions show the series.

## Decision

1. **One spending query** (`internal/domain/spending`, `GET /spending`) used by the page, budgets, alerts, Home and MCP.
   It counts what the cash flow counts: booked, still reported, not superseded, not left out as a move between own
   accounts (ADR-0088), on the same placing date. Per currency, never converted or added across currencies.
2. **Invariant, tested:** for a month and currency, the lines by category together with "No category" and the lines set
   apart equal `money_out` of `GET /cash-flow`.
3. **Set apart:** cash withdrawals are a line of their own, not spending in a shop. A move between own accounts is in
   no line: it is left out by the cash flow's rule (the person's mark, or the kind `own_transfer` and the other side
   found, both together; ADR-0088, amendment of 2026-12-29).
4. A line has money out, money back (incoming payments in that group **of the kind `refund`**: a salary or another
   receipt does not "come back", and neither does a payment whose kind is unknown; changed 2026-12-29) and the count, for the span and for each month. A
   parent category includes its children. **Labels overlap**, so their lines never add up to a total and are never drawn
   as parts of a whole.
5. Every line opens the transactions it counted, with the same number.
6. **Budgets:** a monthly amount for a category or a label in one currency, from a month on. Used is money out minus
   money back. A changed amount applies from the month chosen, so past months keep theirs. Nothing is carried over. A
   budget is a limit, never money set aside or "safe to spend", and the page says so.
7. **Recurring costs:** `GET /recurring-costs` groups active commitments by kind, category, label or bucket: the exact
   sum due in the next 12 months from the schedule, and a twelfth of it, called an average and rounded only when shown.
8. **Contract:** `commitment_contracts` adds to a commitment its type (lease, loan, instalments, fixed term), the
   signing date, and optional amounts: total, deposit, final payment, paid before Ledger. The end is the commitment's
   end date. A contract number has no field: a commitment has none, and a person can write it in the notes.
   - paid = paid before + payments of its occurrences in its currency;
   - left = what is still open of past occurrences + the planned ones to the end; the final payment is shown apart;
   - time left = from today to the end; progress = paid of paid and left. A total the person entered is shown beside the
     calculated one; a difference is shown, not corrected.
9. **Proposals:** a series is at least three payments (two when the assistant proposes it) to one merchant in one
   currency, amounts within 10 %, a whole number of months apart, 5 days either way. It appears as "Looks like a
   subscription" or "Looks like a contract" with its payments. Accepting opens the filled-in form; saving makes the
   commitment and runs the normal matching. Dismissing keeps it away. Weekly series are not found; the page says so.
10. The screens work from the transactions from the first day: no set-up is needed to see spending or proposals.

## Why

- One query with the cash flow's rules: two pages must not give two totals.
- Contract data beside the commitment, not a new kind: `commitments.kind` is a CHECK list on a table many others refer
  to, and a lease is a commitment in every other respect.
- Rejected: converted totals (there is no conversion policy for spending), carrying budgets over (not asked for, hard to
  undo), splitting one payment over categories (an open decision since the start; see the plan).

## Consequences

- Money moved between own accounts is left out by the cash flow's rule (ADR-0088, amendment of 2026-12-29: the
  person's mark, or the kind `own_transfer` and the other side found, both together). Such a payment is in no line, no
  budget and no proposal; the page says how much was left out and how much of that rests on the assistant. An own
  transfer that is not recognised counts as spending, and the page says how many possible ones there are.
- Cash withdrawals are the only lines set apart.
- A group whose payments are all receipts (neither money out nor a refund) has no line. Months before the first
  imported transaction are drawn empty, not as 0.00.
- A proposal is not shown while its payments no longer count (own transfers, or matched since) or once a recorded
  commitment stands for them: one of a similar amount under the payee's name, or, under any name, one that at least one
  payment of the series is confirmed to have paid. Amount, rhythm and day alone never hide a proposal: two costs of one
  price are ordinary. Taking the confirmation back brings the proposal back. Accepting a proposal closes that one (another goes only by these rules); its
  "new recurring cost" alert is then shown as resolved, without saying it stopped being true.
- A category or label with a budget cannot be deleted until the budget is.
- Under a year of history, "12 months" is only the schedule's forecast and says so.
