# The monthly view

The monthly view is the main screen: a month of your commitments, each occurrence as **paid**, **upcoming**, **due today**, **partly paid**, **overdue** or **deferred**.

## The month at a glance

The top of the page gives the month's figures as the server worked them out, in the reporting currency: **Scheduled this month**, **Paid** ("2 of 6"), **Still due** (which says how much of it is overdue, "includes 20.00 overdue") and **Carried in** (amounts still owed from earlier months and planned in this one). Under them each currency has one line: a bar of paid and still due, and what is **planned this month**, with an ⓘ that explains the formula. Currencies are never added together. The line under the month name says what the statuses are based on: their date, how old the bank data is, and how many commitments a bank match paid.

The filter pills (All, Overdue, Upcoming, Paid, Not recorded) narrow the list, and each count is the number of rows it shows. The list is grouped by status, or [by salary](#expected-income) when you have recorded expected income. An occurrence carried in from an earlier month sits in its group with its own date and "Carried in from …".

The first frame starts at the filter pills, so the rows are in view; the figures sit above it. The previous month's page is too short to scroll that far, so its frame shows the end of the page. Select an image to open the whole page.

<Shot name="month-hero" full="month" alt="The monthly view for next month, from the filter pills down, grouped by salary: under each expected salary the payments that fall after it, among them a hosting payment carried in from an earlier month with a planned date and a domain renewal recorded by hand" caption="Next month, with invented data (select for the full page)" />

The picture has expected income recorded, so the payments are grouped by salary. Each group says what would stand after its payments, marked as an estimate. In the first one are a hosting payment that is still overdue, carried in because its plan falls in this month (its own due date and the plan are both shown), an upcoming payment with **Record**, and a domain renewal recorded as paid by hand, marked "Recorded by you" with a dashed edge so it never looks like a bank fact.

## A past month

<Shot name="month-past-hero" full="month-past" alt="The previous month: an overdue hosting payment with a planned later date and a pointer to a waiting bank suggestion, an overdue insurance premium, and the rent marked Paid with a bank match" caption="The previous month: paid, overdue, deferred (select for the full page)" />

The rent was matched to an imported bank payment and confirmed automatically (marked Paid, with a Bank match). The hosting is overdue with a plan for a later date, and is still owed from its original due date. The insurance premium is plainly overdue. The dashed line under the hosting row says a bank transaction may pay it and leads to its review on Payment matches; nothing is confirmed until you confirm it there. An occurrence that fell due before its commitment was recorded shows as Not recorded instead.

## Reading the view

- **Every status has an icon and a text label**, never colour alone.
- **Totals stay in one currency.** Where a total spans currencies, Ledger converts only with an explicit policy and shows the rate, its date and its age on the converted figure. A currency without an acceptable rate is excluded and listed, never silently mixed in.
- **Freshness is visible.** If the bank data behind a month is stale, failed or disconnected, the view says so with the time of the last success.
- **Overdue means past the original due date, among recorded commitments.** Only a confirmed match or a recorded manual payment counts as paid. A payment Ledger has not seen yet, such as after a stale import, is not counted as paid, and neither is a pending transaction nobody confirmed; the freshness notice says how old the bank data is.
- **Not recorded.** An occurrence that fell due before its commitment was created is shown as "not recorded" and is left out of the totals and the outlook.

## Expected income

When you have recorded [expected income](/guide/commitments#expected-income), the month has a part of its own for it: what arrived, what is still expected and what is late. It is never added to the figures of your commitments. **By salary** groups the payments by the income that comes before them, or the one you chose with **Paid from…**; **By status** is the grouping described above.

## On a phone

Use the month controls to move between months (Today goes back to the current one). On a phone the figures take two rows of two, each row keeps its date, the status sits under the amount, and the actions are in ⋯:

<Shot name="month-mobile" alt="The rows of the monthly view on a 390 pixel wide phone: grouped by salary, the overdue hosting payment carried in, with its pointer to a bank suggestion, a paid domain renewal and upcoming payments" :width="390" />

## Correcting an occurrence

These actions are yours, never bank facts. They are in each row's ⋯ menu (Record payment is also a button on the row from a laptop width up) and open in a panel at the side. Each can be undone from the notification that confirms it, with one exception noted below. **Details** in the same menu shows everything about the occurrence: grace, the plan, replaced manual records.

- **Defer.** An unpaid occurrence (upcoming or overdue) can be planned for a later date with **Plan a later date**, up to the materialisation horizon (60 months); the planned date must be after the due date. The plan is stored separately from what the bank shows, the original due date is kept, and a planned date is also used when matching. **Undo plan** is refused while a recorded fee is still planned.
- **Record a payment.** For a payment Ledger cannot see (cash, a card that is not connected), record a manual payment on the occurrence or with **Record a payment**. It is marked as manual, and can be deleted.
- **Mark paid.** When an occurrence has a payment that does not cover it (a payment in another currency, say), **Mark paid…** settles it with a reason you give. It is shown as "Set by you", the payments stay as they are, and **Undo override** brings back the status they show. The API (`PUT` and `DELETE /api/v1/occurrences/{id}/status-override`) and the MCP tools can also set "unpaid".

Payments that match imported bank transactions are handled in [payment matches and corrections](/guide/payment-matches).
