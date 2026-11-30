# ADR-0092: Home at "/"

Status: Accepted (2026-11-30). Supersedes the landing-page parts of [ADR-0034](0034-monthly-view.md) and [ADR-0037](0037-app-shell-and-state-primitives.md): "/" no longer redirects to the monthly view.
## Context

Operator feedback on v0.1.0 (C-UI-HOME): the landing page should show balances, upcoming and overdue payments, this month, an outlook summary and what needs attention, not only the commitments of one month. The redesign spec (v2, section 5) defines that Home and slices it: S1a builds the attention strip, the Balance with today's outlook figure, this month's commitments, the outlook summary and the latest bank transactions; S1b adds Savings, Money in and Money out once the server counts by account purpose (B8b) and reports cash flow (B6a).

## Decision

1. **"/" is Home** (`web/src/features/home`). The monthly view stays at `/month` with its search parameters; every other route is unchanged. Signing in without a `redirect` lands on Home.
2. **Figures come from server fields, never client sums.** Balance is `GET /outlook` `currencies[].balance` per currency (the reporting currency first). The month card's Paid, Upcoming and Overdue are the month summary's `totals.paid` and the outlook's `upcoming` and `overdue`: three fields that do not overlap (the summary's `outstanding` and the outlook's `still_due` would). The overdue chip of the attention strip is `GET /attention` `overdue`, which equals the outlook line.
3. **The current month is the reporting day of `GET /me`** (`reporting.today`, B3), so Home and the server agree near a month boundary.
4. **Each part loads, fails and is gated on its own.** The attention strip needs any of commitments, decisions or connections read; the Balance and the latest transactions need `connections:read`; the month card and the outlook summary need `commitments:read`. A part the session may not read is not rendered and its request is not made, so a read-only session gets no 403 and no error panel. A failed request shows `FailedState` with Try again in that part only.
5. **Home reuses the feature query keys** (`outlook`, `occurrences` with the month summary and the due range, `attention`, `bank-data` transactions). Recording a payment from Home uses the Monthly view's payment form in a `Sheet` and refetches the month, the due range, the outlook and the attention counts before the save counts; Undo is in the toast and deletes the payment through the same audited path. `useOptimisticSave` gained `alsoInvalidate` for this; the Monthly view's form passes nothing and behaves as before.
6. **Next due uses `GET /occurrences` with a `due_date` range** (today to the end of next month, B2a), so it crosses the month boundary. Overdue months before this one that have no row on Home get a link line to that month (spec F1) until an open-overdue list exists (B2b).
7. **Wording.** Until the outlook counts by purpose, the Balance says "all accounts" and "Counts every account the bank reports"; the short caveat sits directly under the figure. A copy-lint unit test fails on "safe to spend"-style wording outside the exact caveat sentences on Home, Outlook and Accounts.
8. **Layout until S1b and S2b.** Home is built inside the current shell. On desktop the latest transactions hold the slot of the S1b tiles beside the Balance; on phones the order is Balance, Needs attention, commitments, outlook, transactions (spec 5.2 without the S1b parts).

## Consequences

The e2e specs that signed in at "/" and expected the monthly view now start at `/month`; `home.spec.ts` covers Home against the demo seed (a server instance of its own on port 18105). The rail and tab bar (S2b) add the Home navigation item; S1b replaces the Balance wording and adds its tiles. Plan a later date from a Home row opens the Monthly view, where the plan form lives, rather than a form on Home.
