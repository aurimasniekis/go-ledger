# Accounts and transactions

After a bank connection is made and fetched, **Accounts** lists each imported account, grouped by what the account is for. **Transactions** lists the bank's transactions with filters.

<Shot name="accounts" alt="The accounts screen: the day-to-day balance per currency, then the accounts grouped by purpose with each group's total, and the banks with their freshness and consent date" caption="Accounts grouped by purpose" />

## Purposes: what each account is for

Each account has a **purpose**: Day-to-day, Savings, Emergency fund, Credit card, Loan, Investment or Other. The bank's own account type sets the default (a current account, `CACC`, is day-to-day; a savings account, `SVGS`, is savings; a card is a credit card; a loan is a loan). When the bank gives no type the account is day-to-day, so its money keeps counting.

To change it, open the account and choose a purpose in the **Purpose** card (on a phone: **Change** under the account's name). It saves at once; a notice offers **Undo**. Your choice is your correction: it is drawn with a dashed violet outline, the bank's type stays visible beside it ("bank type Savings (SVGS)", "Set by you"), and **Use bank default** removes it again. Every change is in the audit log (**History**, for administrators). If the purpose was changed somewhere else in the meantime, Ledger shows the latest one and tells you; nothing is overwritten silently.

**What counts in Balance** is a setting per purpose, under **Settings › Account purposes**. By default only day-to-day accounts count toward Balance on Home and the outlook. Credit cards and loans are money owed: they are shown as **Owed**, with the sign your bank reports, and never added to Balance. Turning a purpose on or off changes Balance once the server has confirmed it.

## What you see, and why you can trust it

- **Totals come from the server.** Each group's total is the server's figure for that purpose, one per currency; currencies are never added together. Balance is a balance, not money that is safe to spend. The accounts of a disconnected bank are in no total; they stay listed with their last balance, marked as not counted.
- **Provenance.** Each account, balance and transaction names its bank and the provider's own identifier. These are bank-sourced facts: Ledger never edits them. Your corrections live beside them.
- **Two clocks.** Every balance shows when Ledger fetched it and the bank's own date for it ("fetched 18 h ago · bank date 2026-11-17"). **Fresh** appears only when both are recent. A stale, failed or disconnected account is named, and its data stays visible with its age. The Banks card shows each bank's consent date, highlighted when it ends within 14 days.
- **Balances are as of a date.** A balance the bank does not supply is shown as missing, never as zero. A balance dated before a payment does not include that payment.
- **Pending is not booked.** Pending transactions are labelled and never treated as settled.

## One account

An account's page shows its booked and available balances with their bank dates, how fresh its data is, the booked balance over the last 90 days as a chart (or, with **Table**, every balance the bank reported), its latest transactions, its purpose and the bank's facts about it (account type, product, currency, consent date).

## Transactions

<Shot name="transactions-hero" alt="The transactions list with date, payee and bank text, account, match state and signed amount, and beside it the selected transaction: what the bank reported, your changes and its payment match" caption="Transactions with the selected one beside the list" />

Each row shows the date, who the payment was with and the bank's own text, the account, whether it was matched to a commitment and the amount, signed and in its own currency (money in is green; money out is not coloured as a problem). Pending transactions say **Pending** under the amount and are never treated as settled.

- **Filters.** The pills at the top show All, Pending, To review (a suggested match), Not matched, Own transfers and Possible transfers, each with how many transactions it holds under the other filters. Under them: the account (grouped by purpose), the dates, the category, the direction (in, out or both), whether the bank still reports the transaction, and **Payee or bank text** to search the bank's own words. **Clear** removes them all. Every filter and the order are kept in the address, so a filtered list can be bookmarked and Back works. Click **Date** to switch between newest and oldest first, or **Amount** to sort by amount: amounts are sorted within each currency, never across currencies.
- **The panel.** Click a row (or move with ↑ and ↓ and press Enter) to see it beside the list: first **What the bank reported** (booking and value dates, the bank's text, the counterparty, the amount, its status and when it was imported; under **Where it came from**, the provider's identifiers). This part is the bank's record and is never edited. Then **Your changes**: its category and who set it, its merchant, and whether it is a transfer between your own accounts. Then **Payment match**: the commitment a suggested or confirmed match points at, with its due date, the reason in plain words and **Confirm** or **Reject**. A similar description is a hint, never proof. Escape closes the panel. The address names the selected transaction, so it can be shared or reopened.
- **Own transfers.** Choose **Mark as own transfer** for money moved between two of your accounts: it is then left out of money in and money out on Home, and counted under Own transfers. A dashed **Possible own transfer?** marks a transaction that looks like one side of such a move; it is only a suggestion until you mark it. **Not a transfer** keeps it counted and stops it being offered as a possible transfer. A mark has one way back, **Remove**, which makes the transaction unmarked again. The change shows **Saving…** until the server has confirmed it, then a notice offers **Undo**. Only a booked transaction can be marked, and marking needs a connection to the server; old bank data does not stop you.
- **On a phone** the list is a feed grouped by day; **Filters** opens the same filters in a sheet, and tapping a transaction opens it as its own page.

Importing again is idempotent: the same transaction is never stored twice. Bank text and match decisions are hidden from people who lack the matching grants; the screen says so instead of showing nothing.
