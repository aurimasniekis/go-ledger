# Commitments

A commitment is something you owe regularly: a service, a server, a domain, a subscription or a debt repayment. You record it once; Ledger builds its occurrences month by month.

<Shot name="commitments-hero" alt="The commitments list with name, kind, schedule, next due date, this month's status and amount" />

The list shows, for each commitment, its schedule in words, its **next due date** (the next occurrence Ledger generated, up to the end of next month) and **this month's status** from the monthly view. **Active**, **Ended** and **All** split the list: a commitment has ended once the last day it applies is past. The ⋯ menu opens it, the monthly view, or **Organise** (category, labels and buckets).

## Create one

**Commitments → New commitment** asks for a name, a kind, an amount **with its currency**, a schedule (monthly or another interval, on a day of the month) and an optional start and end date. Amounts are exact decimals; Ledger never uses floating-point arithmetic for money.

The **Preview** beside the form says the schedule in words as you type ("Monthly on the 20th, from 2027-01-01, with no end date."). The due dates themselves are made by Ledger when you save, and appear on the monthly view.

<Shot name="commitment-new" alt="The new commitment form with its Preview" />

## Change one

Editing is versioned: if the commitment changed elsewhere since you opened it, Ledger refuses to overwrite it and offers the current version, keeping what you typed. Ending a commitment can be undone; deleting is explicit.

Deferring an occurrence and recording a manual payment are done in the monthly view, and a status override through the API: see [correcting an occurrence](/guide/monthly-view#correcting-an-occurrence).
