# The monthly view

The monthly view is the main screen: a month of your commitments, each occurrence as **paid**, **upcoming**, **due today**, **partly paid**, **overdue** or **deferred**.

<Shot name="month" alt="The monthly view for the previous month: the rent occurrence marked Paid with a bank match, and one Server hosting occurrence marked Not recorded" caption="The previous month with synthetic data. The rent was paid exactly and confirmed automatically. Totals are per currency and state that they are not a forecast." />

- **Every status has an icon and a text label**, never colour alone.
- **Totals stay in one currency.** Where a total spans currencies, Ledger converts only with an explicit policy and shows the rate, its date and its age on the converted figure. A currency without an acceptable rate is excluded and listed, never silently mixed in.
- **Freshness is visible.** If the bank data behind a month is stale, failed or disconnected, the view says so with the time of the last success.
- **Overdue means past the original due date, among recorded commitments.** Only a confirmed match or a recorded manual payment counts as paid. A payment Ledger has not seen yet, such as a stale import or a pending transaction, is not counted as paid; the freshness notice says how old the bank data is.
- **Not recorded.** An occurrence that fell due before its commitment was created is shown as "not recorded" and is left out of the totals and the outlook.

Use the month controls to move between months. The same view fits a phone:

<Shot name="month-mobile" alt="The monthly view on a 390 pixel wide phone" :width="390" :height="844" />
