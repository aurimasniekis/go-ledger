# Commitments

A commitment is something you owe regularly: a service, a server, a domain, a subscription or a debt repayment. You record it once; Ledger builds its occurrences month by month.

<Screenshot name="commitments" alt="The commitments list with name, kind, amount and schedule" />

## Create one

**Commitments → New commitment** asks for a name, a kind, an amount **with its currency**, a schedule (monthly or another interval, on a day of the month) and an optional start and end date. Amounts are exact decimals; Ledger never uses floating-point arithmetic for money.

<Screenshot name="commitment-new" alt="The new commitment form" />

## Change one

Editing is versioned: if the commitment changed elsewhere since you opened it, Ledger refuses to overwrite it and offers the current version, keeping what you typed. Ending a commitment can be undone; deleting is explicit.

## Deferring a payment

An upcoming occurrence can be **deferred**: planned for a later date, within the month or carried to the next. A deferral is your plan, stored separately from what the bank shows, and the original due date is kept. A planned date is also used when matching.

Occurrences also carry a manual status when you need one: you can record a payment made outside the imported accounts, or override a status, and later undo it. These are marked as yours, never as bank facts.
