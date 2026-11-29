# The monthly view

The monthly view is the main screen: a month of your commitments, each occurrence as **paid**, **upcoming**, **due today**, **partly paid**, **overdue** or **deferred**.

<Shot name="month" alt="The monthly view for next month: one occurrence marked Paid by a manual payment, two marked Upcoming and a carried-in occurrence marked Overdue with a plan, with totals per currency" caption="Next month with synthetic data: a domain renewal recorded as paid by hand, two upcoming occurrences, and, under Carried in from earlier months, a hosting payment that is still overdue and planned for this month. Totals are per currency and state that they are not a forecast." />

A past month, where one rent payment was matched to an imported bank payment and confirmed automatically:

<Shot name="month-past" alt="The monthly view for the previous month: the rent occurrence marked Paid with a bank match, an Overdue Server hosting occurrence with a deferral plan, and an Overdue insurance premium" caption="The previous month: the rent was matched to a bank payment, the hosting is overdue with a plan for a later date (still owed from its original due date), and the insurance premium is plainly overdue. The note under the hosting row says a bank suggestion is waiting for review before a payment is recorded by hand. An occurrence that fell due before its commitment was recorded would show as Not recorded instead." />

- **Every status has an icon and a text label**, never colour alone.
- **Totals stay in one currency.** Where a total spans currencies, Ledger converts only with an explicit policy and shows the rate, its date and its age on the converted figure. A currency without an acceptable rate is excluded and listed, never silently mixed in.
- **Freshness is visible.** If the bank data behind a month is stale, failed or disconnected, the view says so with the time of the last success.
- **Overdue means past the original due date, among recorded commitments.** Only a confirmed match or a recorded manual payment counts as paid. A payment Ledger has not seen yet, such as a stale import or a pending transaction, is not counted as paid; the freshness notice says how old the bank data is.
- **Not recorded.** An occurrence that fell due before its commitment was created is shown as "not recorded" and is left out of the totals and the outlook.

Use the month controls to move between months. The same view fits a phone:

<Shot name="month-mobile" alt="The monthly view on a 390 pixel wide phone" :width="390" />

## Correcting an occurrence

These actions are yours, never bank facts. Each can be undone, with one exception noted below.

- **Defer.** An unpaid occurrence (upcoming or overdue) can be planned for a later date with **Plan a later date**, up to the materialisation horizon (60 months); the planned date must be after the due date. The plan is stored separately from what the bank shows, the original due date is kept, and a planned date is also used when matching. **Undo plan** is refused while a recorded fee is still planned.
- **Record a payment.** For a payment Ledger cannot see (cash, a card that is not connected), record a manual payment on the occurrence or with **Record a payment**. It is marked as manual, and can be deleted.
- **Override a status.** A status can be set by hand and undone later, but only through the API (`PUT` and `DELETE /api/v1/occurrences/{id}/status-override`) or the MCP tools; the monthly view displays an override and has no control to set one.

Payments that match imported bank transactions are handled in [payment matches and corrections](/guide/payment-matches).
