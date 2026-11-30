# ADR-0092: Home at "/"

Status: Accepted (2026-11-30). Supersedes the landing-page parts of [ADR-0034](0034-monthly-view.md) and [ADR-0037](0037-app-shell-and-state-primitives.md): "/" no longer redirects to the monthly view.
## Context

Operator feedback on v0.1.0 (C-UI-HOME): the landing page should show balances, upcoming and overdue payments, this month, an outlook summary and what needs attention, not only the commitments of one month. The redesign spec (v2, section 5) defines that Home and slices it: S1a builds the attention strip, the Balance with today's outlook figure, this month's commitments, the outlook summary and the latest bank transactions; S1b adds Savings, Money in and Money out once the server counts by account purpose (B8b) and reports cash flow (B6a).

## Decision

1. **"/" is Home** (`web/src/features/home`). The monthly view stays at `/month` with its search parameters; every other route is unchanged. Signing in without a `redirect` lands on Home.
2. **Figures come from server fields, never client sums.** Balance is `GET /outlook` `currencies[].balance` per currency (the reporting currency first). The month card's Paid, Upcoming and Overdue are the month summary's `totals.paid` and the outlook's `upcoming` and `overdue`: three fields that do not overlap (the summary's `outstanding` and the outlook's `still_due` would). The overdue chip of the attention strip is `GET /attention` `overdue`, which equals the outlook line.
3. **The current month is the reporting day of `GET /me`** (`reporting.today`, B3), so Home and the server agree near a month boundary.
4. **Each part loads, fails and is gated on its own.** The attention strip needs any of commitments, decisions or connections read; the Balance and the latest transactions need `connections:read`; the month card and the outlook summary need `commitments:read`. A part the session may not read is not rendered and its request is not made, so a read-only session gets no 403 and no error panel. A failed request shows `FailedState` with Try again in that part only. The waiting-suggestion lookup (`GET /payment-matches`) is gated on `commitments:read` too. While the outlook is pending or retrying, Upcoming and Overdue show a skeleton and "Checking…" and the empty Overdue list "Checking earlier months…": "Nothing overdue" appears only once the outlook has loaded.
5. **Home reuses the feature query keys** (`outlook`, `occurrences` with the month summary and the due range, `attention`, `bank-data` transactions). Recording a payment from Home uses the Monthly view's payment form in a `Sheet` and refetches the month, the due range, the outlook and the attention counts before the save counts; Undo is in the toast and deletes the payment through the same audited path. `useOptimisticSave` gained `alsoInvalidate` for this; the Monthly view's form passes nothing and behaves as before.
6. **Next due uses `GET /occurrences` with a `due_date` range** (today to the end of next month, B2a), so it crosses the month boundary. Overdue occurrences without a row on Home get one solid overdue row per month (spec F1) until an open-overdue list exists (B2b): the count is the outlook's `overdue_months` count minus the overdue rows shown for that month and currency, so no overdue occurrence vanishes when one row of its month is shown ("2 more overdue from October 2026"). The row shows the server's amount per currency only when it covers exactly those occurrences (no row of that month shown); otherwise the count and the link alone, since money is never subtracted on the client.
7. **Wording.** The Balance foot names the counted purposes from `balances.counted_purposes` (superseded wording: it once said "Counts every account the bank reports", before ADR-0093); the short caveat sits directly under the figure. A copy-lint unit test fails on "safe to spend"-style wording outside the exact caveat sentences on Home, Outlook and Accounts.
8. **Layout until S1b and S2b.** Home is built inside the current shell. On desktop the latest transactions hold the slot of the S1b tiles beside the Balance; on phones the order is Balance, Needs attention, commitments, outlook, transactions (spec 5.2 without the S1b parts).

## S1b: Savings, Money in and Money out, accounts by purpose (amendment)

S1b (spec v2 5.3 W1 final wording, W2, W3/W4, W7) adds to the decisions above:

9. **Savings and purposes read the outlook's `by_purpose` groups** (ADR-0093), per currency and never summed in the client: Savings and Emergency fund are separate rows; cards and loans appear only as "Owed on cards"/"Owed on loans", with the bank's sign (spec 10.3: the sign is unverified, so nothing is flipped) and "As your bank reports it", never inside Balance. Accounts by purpose lists every purpose with balances, so no uncounted money is hidden (C-UI-B8B), and says "bank gave no type" or "type not read yet" where the purpose is a default the bank did not state (C-UI-B8B-2, C-UI-PURPOSE-REVIEW).
10. **Money in and Money out read `GET /cash-flow`** (ADR-0088) under the `cash-flow` query prefix, which Refresh invalidates. The tiles show only server fields: the period figure, the `previous_*` figure labelled with the `compare_to` span, one line per further currency. Pending transactions are named as not counted; marked own transfers are named as left out; possible pairs are named as still counted, each linked to its outgoing transaction.
11. **Balance wording (final).** The caption names the counted purposes, the foot names the uncounted ones ("Savings, emergency fund and cards are not counted.") with "See what counts".

Deviations from the spec, recorded rather than invented:

- **No weekly bars.** The spec draws 8 weekly bars under each cash-flow figure, but `GET /cash-flow` returns no weekly series, and summing transactions per week in the browser would be a client money sum. The tiles draw two thin bars instead: the period's figure and the comparison figure, geometry only. Weekly bars need a server series (a backend gap).
- **Possible-transfer links go to each transaction.** The spec links "/transactions?transfer=possible", but the transaction list has no transfer filter yet (S5). Each pair links to its outgoing transaction's detail (at most three).
- **"See what counts" links to the Outlook**, which lists the accounts it counts, until Settings › Purposes exists (S4); the spec's "Change what counts" names an action Home cannot offer yet. The Savings empty state likewise links to Accounts without "Mark an account as Savings", since the purpose control comes in S4.
- **History coverage is a count.** `coverage.history_starts_after_month_start` counts accounts and gives no date, so the note reads "1 account has no transactions before 1 Nov, so its part may be missing" rather than "History starts 2026-11-09".

## Limitations (left for S5/S6)

From the S1a code review, recorded rather than fixed in S1a:

- The "outgoing payments not matched" chip counts outgoing transactions but links to `/transactions?match=unmatched&from=…` without `direction=out` (the transactions route has no direction filter yet), so the list it opens also holds incoming ones and its length differs from the chip's count. The spec link `?direction=out&match=unmatched&from=…` lands with the direction filter in S5.
- The "confirmed match lost its bank transaction" (needs_review) chip links to plain `/matches`, not the spec's `/matches?needs_review=true`: the matches route takes no search parameters yet. Lands in S6.
- The consent chip says "N bank consents end soon", not the spec's "<bank> consent ends in 14 days": `GET /attention` returns only a count, so the detail needs a server change (or the connections data). Lands in S6.

## Consequences

The e2e specs that signed in at "/" and expected the monthly view now start at `/month`; `home.spec.ts` covers Home against the demo seed (a server instance of its own on port 18105). The rail and tab bar (S2b) add the Home navigation item; S1b replaced the Balance wording and added its tiles (points 9 to 11); `home.spec.ts` runs the simulated bank's "home" scenario (six invented accounts in two currencies, transfers and a pending payment) and moves an account into Savings and back. Plan a later date from a Home row opens the Monthly view, where the plan form lives, rather than a form on Home.
