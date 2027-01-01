# What is Ledger?

Ledger is a self-hosted personal finance application for one technically comfortable person running it on their own machine. You record your recurring commitments once (hosting, domains, subscriptions, loan repayments). Ledger imports your bank accounts, balances and transactions, matches payments to those commitments when it can explain why, and shows each month as paid, upcoming and overdue.

## The problem

- **Bills are spread across months and banks.** Hosting renews in one month, a domain in another, a loan every month from a different account.
- **A bank app doesn't know which bill a payment settled.** It lists transactions, not what is still due.
- **A balance isn't a plan.** It says nothing about what you have already committed to pay.
- **Spreadsheets drift.** They are right on the day you update them.

## What Ledger changes

| Without Ledger | With Ledger |
|---|---|
| Commitments live in your head, a calendar or a spreadsheet | Each commitment is recorded once, with an amount, a currency and a schedule |
| Bank data is whatever the bank app shows now | Bank data is imported and labelled with its age |
| You guess which payment settled which bill | Payments are matched to bills, each with a reason |
| Corrections overwrite the record | Corrections are stored beside the bank facts, and can be undone |
| You add up the month by hand | A month view shows what is paid, upcoming and overdue |
| Balances and bills are in different places | An outlook compares what is still due with each balance, per currency |
| You work out whether the rent goes before or after the salary | Record the income you expect, and an estimate shows the days until then, and the lowest one |

<Shot name="month-hero" full="month" alt="The monthly view for next month, grouped by salary: under each expected salary the payments that fall after it, among them an overdue hosting payment carried in with a planned date and a domain renewal recorded by hand, with the estimate of what stands after each group" caption="The monthly view (invented data)" />

## What Ledger is not

- **Not a guarantee of spendable money.** Ledger shows an **outlook against recorded commitments**: it compares bank balances with the commitments that are still due and that Ledger knows about. It is **never** a guarantee of money that is safe to spend. Balances can be stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are combined only across one currency, or through an explicit conversion policy. Every figure carries its currency and the time it was last refreshed.
- **Not a forecast of your spending.** The estimate uses only recorded commitments and expected income. Food, fuel and other everyday spending are not in it, so the real balance will be lower.
- **Not multi-user SaaS.** It is built for one person on their own machine.
- **Not a bank.** Provider access is read-only, and Ledger never collects your bank credentials.
- **Not proof of payment.** Matching safeguards are safeguards: rules and models only suggest.

## Status

The current published release is **0.1.9**; 0.1.10 is being prepared. See the [known limitations](/development/limitations) and the [verification report](https://github.com/aurimasniekis/go-ledger/blob/main/docs/verification-report.md) for what was and was not verified.

Next: [Concepts](/guide/concepts).
