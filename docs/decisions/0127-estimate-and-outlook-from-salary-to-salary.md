# ADR-0127: The estimate, and the outlook from salary to salary

Status: Proposed (2026-12-31). Amends [ADR-0044](0044-outlook.md) and replaces the currency card's two bars and its
"Planned outflows" block of [ADR-0100](0100-outlook-bento.md). Amended by [ADR-0128](0128-confirm-a-pending-payment.md): the
start has the confirmed payments still pending at the bank taken off.

## Context

The outlook compares today's balances with everything still due by a month's end. It cannot say when money goes or comes,
"Upcoming" is one number nobody can open, and with two salaries a month one total against one balance hides which salary
pays what.

## Decision

1. **The comparison stays**, with its figures and its notice. The estimate is a second figure beside it, always called
   "Estimate", with its parts and its own sentence: "An estimate from recorded income and commitments. Everyday spending is not
   in it, and it is not money that is safe to spend."
2. **The estimate** starts from the balances the outlook counts, adds what the bank booked after each balance's date,
   and then moves day by day by expected income and unpaid commitments. The exact rules are in the
   [plan](../plans/expected-income/README.md#the-calculation) and become the package's documentation.
3. **In doubt, the lower figure.** Late income stops counting after 3 days, income with an open question counts only for
   the part not in question, overdue commitments count today. Income of a day comes before that day's payments; when the
   other order would go lower, that figure is given as well.
4. **Every total opens to its items**, served by the same calculation, so the items add up exactly to the total.
5. **Stretches.** Each day with a counted income starts a new stretch. Everything planned in the window is in exactly
   one stretch.
6. **"Paid from this salary"** puts a commitment, every time or once, into the stretch of a chosen income. It is a
   grouping: it changes no due date, no status, no planned date and no day of the estimate.
7. **A deferral stays the only way to plan a later payment date** (ADR-0050). It moves the day in the estimate, and the
   stretch with it. When a chosen salary comes after the due date, the screen says so and offers the deferral.

## Why

- **Not "a forecast of the balance".** Everyday spending is not recorded as a plan, so the figure is too high by it. A
  budget is a limit, not a plan, and overlaps commitments; subtracting it would count some payments twice.
- **Adding what was booked after the balance** does not break the rule that the bank's figure is never adjusted: the
  balance is shown as reported and the bookings are a line of their own. Without them a salary that arrived this morning
  would be missing from the estimate, or counted as still to come.
- **A grouping, not a date.** A direct debit does not wait for a salary. If the choice moved the day, the lowest point
  would look better than it will be.

## Consequences

- When groups and dates differ, the end of a stretch has two true figures: after its own payments, and in the bank on that
  day. Both are shown, only then.
- The notice of the comparison ("not a forecast") stays true because it speaks of the comparison only. Sentences that
  speak for a whole page change; the plan lists them.
