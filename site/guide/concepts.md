# Concepts

The terms Ledger uses, in the order you meet them.

### Bank facts and your records

Accounts, balances and transactions imported from a provider are **bank facts**: read-only copies of what the provider said, with its identifiers, the source amounts and the time they were fetched. Matches, manual payments, deferral plans and status overrides are **your records**. They are stored beside the bank facts and never written over them, so a correction can always be undone.

### Commitment and occurrence

A **commitment** is something you owe regularly: a service, a server, a domain, a subscription or a debt repayment, with an amount, a currency and a schedule. An **occurrence** is one due date of a commitment. Ledger builds each month's occurrences from the schedules. See [commitments](/guide/commitments).

### Status

Each occurrence is **paid**, **upcoming**, **overdue** or **deferred** (planned for a later date), among others such as due today and partly paid. An occurrence that fell due before its commitment was recorded is **not recorded** and is left out of totals and the outlook. Every status has an icon and a text label. See [the monthly view](/guide/monthly-view).

### Provenance

Every status says where it came from: the **bank** (a confirmed match with an imported transaction), a **manual** payment you recorded, or an **override** you set by hand. A payment Ledger has not seen yet is not counted as paid. One that is still **pending** at the bank counts only when you confirm it yourself, and then says that it is pending until the bank books it.

### Match

A **match** links a bank transaction to an occurrence. It is **auto-confirmed** only when the amount matches exactly (or your tolerance, short only) in the same currency, the transaction is booked, the date is within three days and there is one candidate on each side. Everything else is **suggested** and waits for you, or is made by you (**user**). You can **unconfirm** a confirmed match and **unmatch** a transaction. See [payment matches and corrections](/guide/payment-matches).

### Freshness

Imported data is, for example, **fresh**, **stale**, **disconnected** or **failed** (the interface also says "Reconnect needed" and "Not fetched yet"), and Ledger says which, with the time of the last success. When a bank or rate service is unavailable, Ledger keeps working from its own stored data and changes the label, never the data. See [operations](/operators/operations).

### Money and currency

Amounts are exact decimals, each with its currency. Ledger never adds amounts in different currencies unless an explicit conversion applies, and then it shows the rate, its date and its age. A currency without an acceptable rate is excluded and listed.

### Outlook

Ledger shows an **outlook against recorded commitments**: it compares bank balances with the commitments that are still due and that Ledger knows about. It is **never** a guarantee of money that is safe to spend. Balances can be stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are combined only across one currency, or through an explicit conversion policy. Every figure carries its currency and the time it was last refreshed. See [the outlook](/guide/outlook).

### Expected income and the estimate

**Expected income** is money you say will come, such as a salary, with an amount, an account and a schedule. With it, Ledger can **estimate** how a balance goes on until a chosen day: today's balance, less the recorded commitments, plus the expected income, each on its day. Everyday spending is not in it, so it is not a forecast of what you will spend and not money that is safe to spend. See [the estimate](/guide/outlook#the-estimate).

### Nothing is hidden

What Ledger cannot do, and what is still undecided, is on the [known limitations](/development/limitations) page.

Read [the monthly view](/guide/monthly-view) for these ideas in the interface.

Next: [Install](/guide/install).
