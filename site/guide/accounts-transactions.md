# Accounts and transactions

After a bank connection is made and fetched, **Accounts** lists each imported account, grouped by what the account is for. **Transactions** lists the bank's transactions with filters.

<Shot name="accounts" alt="The accounts screen: the day-to-day balance per currency, then the accounts grouped by purpose with each group's total, and the banks with their freshness and consent date" caption="Accounts grouped by purpose" />

## Purposes: what each account is for

Each account has a **purpose**: Day-to-day, Savings, Emergency fund, Credit card, Loan, Investment or Other. The bank's own account type sets the default (a current account, `CACC`, is day-to-day; a savings account, `SVGS`, is savings; a card is a credit card; a loan is a loan). When the bank gives no type the account is day-to-day, so its money keeps counting.

To change it, open the account and choose a purpose in the **Purpose** card (on a phone: **Change** under the account's name). It saves at once; a notice offers **Undo**. Your choice is your correction: it is drawn with a dashed violet outline, the bank's type stays visible beside it ("bank type Savings (SVGS)", "Set by you"), and **Use bank default** removes it again. Every change is in the audit log (**History**, for administrators). If the purpose was changed somewhere else in the meantime, Ledger shows the latest one and tells you; nothing is overwritten silently.

**What counts in Balance** is a setting per purpose, under **Settings › Purposes**. By default only day-to-day accounts count toward Balance on Home and the outlook. Credit cards and loans are money owed: they are shown as **Owed**, with the sign your bank reports, and never added to Balance. Turning a purpose on or off changes Balance once the server has confirmed it.

## What you see, and why you can trust it

- **Totals come from the server.** Each group's total is the server's figure for that purpose, one per currency; currencies are never added together. Balance is a balance, not money that is safe to spend.
- **Provenance.** Each account, balance and transaction names its bank and the provider's own identifier. These are bank-sourced facts: Ledger never edits them. Your corrections live beside them.
- **Two clocks.** Every balance shows when Ledger fetched it and the bank's own date for it ("fetched 18 h ago · bank date 2026-11-17"). **Fresh** appears only when both are recent. A stale, failed or disconnected account is named, and its data stays visible with its age. The Banks card shows each bank's consent date, highlighted when it ends within 14 days.
- **Balances are as of a date.** A balance the bank does not supply is shown as missing, never as zero. A balance dated before a payment does not include that payment.
- **Pending is not booked.** Pending transactions are labelled and never treated as settled.

## One account

An account's page shows its booked and available balances with their bank dates, how fresh its data is, the booked balance over the last 90 days as a chart (or, with **Table**, every balance the bank reported), its latest transactions, its purpose and the bank's facts about it (account type, product, currency, consent date).

<Shot name="transactions-hero" alt="The transactions table with date, counterparty, description, amount with currency and match state" caption="Transactions with their match state" />

Amounts stay in the original currency, and each row says whether a commitment was matched.

Open a transaction to see its detail, its match decision and, when set, its merchant. Importing again is idempotent: the same transaction is never stored twice.

Bank text and match decisions are hidden from people who lack the matching grants; the screen says so instead of showing nothing.
