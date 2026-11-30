# Commitments

A commitment is something you owe regularly: a service, a server, a domain, a subscription or a debt repayment. You record it once; Ledger builds its occurrences month by month.

<Shot name="commitments-hero" alt="The commitments list with name, kind, amount and schedule" />

## Create one

**Commitments → New commitment** asks for a name, a kind, an amount **with its currency**, a schedule (monthly or another interval, on a day of the month) and an optional start and end date. Amounts are exact decimals; Ledger never uses floating-point arithmetic for money.

<Shot name="commitment-new" alt="The new commitment form" />

## Change one

Editing is versioned: if the commitment changed elsewhere since you opened it, Ledger refuses to overwrite it and offers the current version, keeping what you typed. Ending a commitment can be undone; deleting is explicit.

Deferring an occurrence and recording a manual payment are done in the monthly view, and a status override through the API: see [correcting an occurrence](/guide/monthly-view#correcting-an-occurrence).
