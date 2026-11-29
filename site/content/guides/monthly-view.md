# The monthly view

The monthly view is the main screen: a month of your commitments, each occurrence as **paid**, **upcoming**, **due today**, **partly paid**, **overdue** or **deferred**.

<Screenshot name="month" alt="The monthly view for the previous month: a confirmed rent payment and two hosting payments awaiting review" caption="The previous month with synthetic data. The rent was paid exactly and confirmed automatically; the hosting payment is ambiguous and waits for review." />

- **Every status has an icon and a text label**, never colour alone.
- **Totals stay in one currency.** Where a total spans currencies, Ledger converts only with an explicit policy and shows the rate, its date and its age on the converted figure. A currency without an acceptable rate is excluded and listed, never silently mixed in.
- **Freshness is visible.** If the bank data behind a month is stale, failed or disconnected, the view says so with the time of the last success.
- **Overdue means overdue among recorded commitments.** An occurrence is overdue when its due date has passed and nothing confirmed pays it. A payment Ledger has not seen yet (a stale import, a pending transaction) is still shown overdue, with the freshness notice beside it.

Use the month controls to move between months. The same view fits a phone:

<Screenshot name="month-mobile" alt="The monthly view on a 390 pixel wide phone" :width="390" :height="844" />
