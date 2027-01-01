# The outlook

The outlook compares the commitments **still due** with the **bank balances Ledger last fetched**.

::: warning Never a guarantee
The outlook is an outlook against recorded commitments. It is **not** a statement of money that is safe to spend. Balances can be stale, transactions can be pending or missing, and a commitment that was never recorded is not counted.
:::

<Shot name="outlook-hero" alt="The outlook through next month: the balance now, the estimated lowest day and last day, a chart of the way there, and beside what it is made of the comparison without any income" caption="Outlook through next month, with expected income recorded (invented data)" />

The picture has [expected income](/guide/commitments#expected-income) recorded, so the top is [the estimate](#the-estimate): the balance now, the lowest day on the way and the last day. **Without any income** beside the list is the comparison: the bank balance less the commitments still due. The balance is as of a past date, so neither is money that is safe to spend. The balance is dated a few days before the capture; the salary part booked since is added to **Balance now**, and the sample domain renewal, recorded as paid by hand, is taken off. Without recorded income the page shows the comparison only.

## What the total is made of

Each currency has a card that goes from the balance down: **Now**, **Overdue**, **Upcoming** and, when you have recorded income, **Expected income** and what stands **Afterwards**. Every total opens to the list behind it, and the list ends in the same total. Payments you deferred past the last day, and fees you planned, have lines of their own. So does money your bank already booked with a date after today (**Booked ahead**): it counts on that date. **Until** sets the last day, always the end of a month.

What it shows, and how to read it:

- **Each balance with its date.** A balance is as of a date; payments recorded since are listed so you can see what it does not yet include.
- **Payments still pending at the bank.** One that you confirmed is no longer due, and the bank's balance usually does not have it yet, so the outlook and the estimate take it off on a line of its own, **Paid, taken off the balance**, until a balance arrives that has it, also after the bank booked it. The line opens to the payments. An available balance may have it already; the outlook is then too low by it, never too high.
- **Overdue months** are listed, not hidden.
- **One currency at a time.** Different currencies are never added together without an explicit conversion, which names its rate and date.
- **A slice by bucket.** Choosing a bucket narrows the outlook to its commitments and labels the figure as a slice.
- **Freshness.** When balances are not fresh, the outlook says so, with the last success time.
- **Disconnected banks are not counted.** When you disconnect a bank, its accounts leave Balance, the outlook and the savings and owed totals, and the screens name them. What you owe on a card or loan there is no longer in the owed total. The last balances stay on the accounts, and reconnecting counts them again. A stale or failed bank, or one that needs reconnecting, still counts. So does a bank whose bank application is turned off: the Accounts screen and the account page then say **Application off** and which total its last balance is still in.

## The estimate

Record the money you expect ([expected income](/guide/commitments#expected-income)) and the outlook also says how the balance goes on: day by day until the last day, with the **lowest day** on the way and what stands on the last one. It starts from the balance your bank reported, adds what was booked since, and then takes off each recorded commitment and adds each expected income on its day.

It is an estimate from what you recorded, and it is marked as one wherever it appears, on Home and in the monthly view too.

- **Everyday spending is not in it.** Food, fuel and everything that is not a recorded commitment are left out, so the real balance will be lower. Budgets are not taken off either. It is not a forecast of your spending, and it is not money that is safe to spend.
- **"About" stays "about".** When an income's amount varies, every figure that rests on it says "about".
- **Late income stops counting.** Income more than three days late is listed under **Income not counted** instead. When the bank was not read since the day, Ledger says "not checked since", not "late".
- **Arrived income is not added twice.** Once it is linked to a bank payment it is in the balance already.
- **The order of a day.** Income of a day counts before the payments of that day. When paying first would take the balance lower, that lower figure is given as well. The balance today starts with is one of the days too: when it is the lowest, Ledger says "Lowest, today".
- **Each currency has its own.** With a reporting currency there is also one converted figure for the last day, with the rates. It has no lowest day, because money in one currency does not pay for the other.
- **What else is left out** is named beside it: savings and accounts that are not counted, what is owed on cards and loans, disconnected banks, and income without an account.
- **No estimate for a bucket.** Income has no buckets, so a slice shows only the comparison.

### From salary to salary

<Shot name="outlook-stretches" alt="The outlook's stretches from one salary to the next, each with what comes in, what goes out and what stands after its payments, marked as an estimate" caption="From one salary to the next (invented data)" />

The days are split at each expected income. Each stretch shows what comes in, what goes out and what stands after its payments. The first one is named after the salary that has come ("From Salary A, 28 Dec", until the next one); before a salary has come it is called "Until Salary B". A payment belongs to the stretch its date falls in. When another salary pays it, select **Paid from…** on the payment and choose the salary, one still to come or one that has arrived, for this time or for every time: Ledger shows what changes before you save, and you can take it back. Choosing a salary only moves the payment to another group. It does not change when it is due, and it does not change the estimate for a day.
