# Accounts and transactions

After a bank connection is made and fetched, **Accounts** lists each imported account with its latest balances. **Transactions** lists the bank's transactions with filters.

<Screenshot name="accounts" alt="The accounts screen: an imported account with its balance, where it came from and when it was fetched" caption="An imported account. Each balance names its type, its date and when Ledger fetched it." />

## What you see, and why you can trust it

- **Provenance.** Each account, balance and transaction names its connection and the provider's own identifier. These are bank-sourced facts: Ledger never edits them. Your corrections live beside them.
- **Freshness.** A banner and an "as obtained" time tell you how old the data is. A stale, failed or disconnected account is named, and its data stays visible with its age.
- **Balances are as of a date.** A balance the bank does not supply is shown as unknown, never as zero. A balance dated before a payment does not include that payment.
- **Pending is not booked.** Pending transactions are labelled and never treated as settled.

<Screenshot name="transactions" alt="The transactions table with date, counterparty, description, amount with currency and match state" caption="Transactions with their amounts in the original currency and whether a commitment was matched." />

Open a transaction to see its detail, its match decision and, when set, its merchant. Importing again is idempotent: the same transaction is never stored twice.

Bank text and match decisions are hidden from people who lack the matching grants; the screen says so instead of showing nothing.
