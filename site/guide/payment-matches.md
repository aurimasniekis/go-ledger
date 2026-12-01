# Payment matches and corrections

Ledger proposes which imported bank transaction paid which commitment occurrence. It treats a match as a claim to check, never as proof.

<Shot name="matches-hero" alt="The payment matches review queue: two identical hosting payments offered for one occurrence, with the reason shown" caption="Two identical payments, one invoice" />

Ledger cannot tell whether two identical payments are separate payments, a duplicate or a reversal, so it only suggests and asks you to choose.

## When Ledger confirms on its own

Only when **all** of these hold: the same currency, the exact amount (or your tolerance, short only), a **booked** transaction, a date within three days, exactly one candidate on each side, and nothing already assigned. Otherwise it files a suggestion with the reason it could not confirm. A description that merely looks similar never proves a payment, pending transactions only suggest, and an optional model's answer is never a confirmation.

## What you can do with a match

| Action | Effect |
| --- | --- |
| Confirm | Records that the transaction paid the occurrence, as your decision. |
| Reject | Closes the suggestion. Closed matches stay readable, with how they came about. Right after, the person who rejected it can take it back (un-reject) while nothing else has changed; after that the rejection is final. Un-reject is in the API and MCP; the web UI's Undo follows. |
| Correct | Changes a match, for example its allocated amount, as your decision. |
| Replace | Confirms one candidate in place of another already confirmed. |
| Unconfirm, unmatch, reverse | Undo a decision; the history keeps it. |
| Record a manual payment | For a payment Ledger cannot see; marked as yours, not a bank fact. |

Every action says what it changed. While a save is in flight the card shows **Not saved yet**; a failure says nothing was saved and keeps what you typed. If the match changed elsewhere, Ledger refuses to overwrite it and offers the current version. Closed matches stay readable, with how they came about.

A payment Ledger cannot see is recorded by hand instead: see [correcting an occurrence](/guide/monthly-view#correcting-an-occurrence).

## Rules

Administrators can add [matching rules](/guide/settings#matching-rules) that suggest more pairs. A rule only suggests; it never relaxes the checks above.
