# The monthly view

The monthly view is the main screen: a month of your commitments, each occurrence as **paid**, **upcoming**, **due today**, **partly paid**, **overdue** or **deferred**.

## The month at a glance

The first frame starts at the Occurrences heading, so the rows are in view; the totals sit above it and are not in the frame. The previous month's page is too short to scroll that far, so its frame also shows the bottom of the totals card. Select an image to open the whole page, including the freshness notice and the totals per currency, which say they are not a forecast.

<Shot name="month-hero" full="month" alt="The monthly view for next month, from the occurrences down: a domain renewal marked Paid (a manual payment), two payments marked Upcoming, and under Carried in from earlier months an overdue hosting payment with a planned date" caption="Next month, with invented data (select for the full page)" />

From the top: a domain renewal recorded as paid by hand, two upcoming payments with **Plan a later date** and **Record payment**, and below them, under "Carried in from earlier months", a hosting payment that is still overdue. It is carried in because its plan falls in this month, and its original due date and the plan are both shown.

## A past month

<Shot name="month-past-hero" full="month-past" alt="The previous month: the rent marked Paid with a bank match, an overdue hosting payment with a planned later date, and an overdue insurance premium, below the overdue and deferred totals" caption="The previous month: paid, overdue, deferred (select for the full page)" />

The rent was matched to an imported bank payment and confirmed automatically (marked Paid, with a Bank match). The hosting is overdue with a plan for a later date, and is still owed from its original due date. The insurance premium is plainly overdue. The note under the hosting row says a bank suggestion is waiting for review before a payment is recorded by hand. An occurrence that fell due before its commitment was recorded shows as Not recorded instead.

## Reading the view

- **Every status has an icon and a text label**, never colour alone.
- **Totals stay in one currency.** Where a total spans currencies, Ledger converts only with an explicit policy and shows the rate, its date and its age on the converted figure. A currency without an acceptable rate is excluded and listed, never silently mixed in.
- **Freshness is visible.** If the bank data behind a month is stale, failed or disconnected, the view says so with the time of the last success.
- **Overdue means past the original due date, among recorded commitments.** Only a confirmed match or a recorded manual payment counts as paid. A payment Ledger has not seen yet, such as a stale import or a pending transaction, is not counted as paid; the freshness notice says how old the bank data is.
- **Not recorded.** An occurrence that fell due before its commitment was created is shown as "not recorded" and is left out of the totals and the outlook.

## On a phone

Use the month controls to move between months. The same view fits a phone:

<Shot name="month-mobile" alt="The monthly view on a 390 pixel wide phone: a paid domain renewal, two upcoming payments and the overdue hosting payment carried in" :width="390" />

## Correcting an occurrence

These actions are yours, never bank facts. Each can be undone, with one exception noted below.

- **Defer.** An unpaid occurrence (upcoming or overdue) can be planned for a later date with **Plan a later date**, up to the materialisation horizon (60 months); the planned date must be after the due date. The plan is stored separately from what the bank shows, the original due date is kept, and a planned date is also used when matching. **Undo plan** is refused while a recorded fee is still planned.
- **Record a payment.** For a payment Ledger cannot see (cash, a card that is not connected), record a manual payment on the occurrence or with **Record a payment**. It is marked as manual, and can be deleted.
- **Override a status.** A status can be set by hand and undone later, but only through the API (`PUT` and `DELETE /api/v1/occurrences/{id}/status-override`) or the MCP tools; the monthly view displays an override and has no control to set one.

Payments that match imported bank transactions are handled in [payment matches and corrections](/guide/payment-matches).
