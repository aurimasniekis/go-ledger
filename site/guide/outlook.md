# The outlook

The outlook compares the commitments **still due** with the **bank balances Ledger last fetched**.

::: warning Never a guarantee
The outlook is an outlook against recorded commitments. It is **not** a statement of money that is safe to spend. Balances can be stale, transactions can be pending or missing, and a commitment that was never recorded is not counted.
:::

<Shot name="outlook-hero" alt="The outlook through next month: each balance with its date, the commitments still due and the planned outflows" caption="Outlook through next month (invented data)" />

The amount still due is subtracted from a balance that is as of a past date, so the last line is a comparison against recorded commitments, not money that is safe to spend. The balance is dated a few days before the capture, and the one payment noted as recorded after it is the sample domain renewal, paid by hand. Two earlier occurrences are overdue; one has a plan that moves it into next month and is shown separately as deferred in.

What it shows, and how to read it:

- **Each balance with its date.** A balance is as of a date; payments recorded since are listed so you can see what it does not yet include.
- **Overdue months** are listed, not hidden.
- **One currency at a time.** Different currencies are never added together without an explicit conversion, which names its rate and date.
- **A slice by bucket.** Choosing a bucket narrows the outlook to its commitments and labels the figure as a slice.
- **Freshness.** When balances are not fresh, the outlook says so, with the last success time.
- **Disconnected banks are not counted.** When you disconnect a bank, its accounts leave Balance, the outlook and the savings and owed totals, and the screens name them. What you owe on a card or loan there is no longer in the owed total. The last balances stay on the accounts, and reconnecting counts them again. A stale or failed bank, or one that needs reconnecting, still counts. So does a bank whose bank application is turned off: the Accounts screen and the account page then say **Application off** and which total its last balance is still in.
