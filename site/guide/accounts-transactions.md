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

<Shot name="transactions-hero" alt="The transactions list under a heading for each day, with title, category, labels and signed amount, and beside it the selected transaction: its category, labels and merchant, then what the bank reported" caption="Transactions with the selected one beside the list" />

Each payment is shown by **what it was**, under a heading for its day: the shop's logo or the category's icon, a title, where it was, its category and labels in their colours, and the amount, signed and in its own currency (money in is green; money out is not coloured as a problem). The second line says when a transaction is **Pending** at the bank, waits for your **Review** as a payment, or is an **Own transfer**. A pending transaction is never treated as settled.

The list loads more as you scroll; the line under it says how many are loaded and whether there are more. If loading fails, what is shown stays and **Try again** asks once more. The other long lists work the same way.

What the bank wrote is kept as it came and never changed. The title is a layer above it. Until a person or a rule has given a payment a title, Ledger shows the name the bank gave, or the bank's text without its card reference and amount.

### Change a payment where it stands

- **In the list:** press the category or the labels of a row to choose others, or the pencil to change the title and the merchant. In the category and labels lists you can type a new name to create it on the spot. The change shows at once, and a notice offers **Undo**.
- **With the keyboard:** ↑ and ↓ choose a row, Tab goes to its title, category and labels, Enter opens a list, the arrows and Enter choose in it, and Escape leaves it.
- **On a phone** press the category in the list, or tap the payment and change the rest on its page.

What you set yourself stays. No rule or assistant replaces it, and neither does a later bank refresh or the booked entry that takes the place of a pending one. Changing needs a connection to the server; old bank data does not stop you.

### One payment

Click a row to see it beside the list. On a phone it opens as a page. From the top:

- **Its values:** title, category, labels, merchant and, where there is one, the payment it is a fee of or its own fees.
- **How it was sorted** says which values you, a rule or the assistant set. **Undo** beside an automatic value takes it off.
- **Commitment:** the commitment a suggested or confirmed match points at, with its due date, the reason in plain words and **Confirm** or **Reject**. A similar description is a hint, never proof.
- **What the bank reported:** the bank's own text, when it was booked and fetched, and under **Every detail** each field with the provider's identifiers. This is the bank's record.
- **Lately** at the same shop, as far as Ledger knows the shop.
- **More about it:** the type of payment, whether it is a transfer between your own accounts, and how the merchant was found.

Escape closes the panel. The address names the payment, so it can be bookmarked or reopened.

### Fees

A bank often books a card or transfer fee as a payment of its own. Open the fee, set its **Type** to a fee (under **More about it**) if it is not one yet, press **Choose the payment** beside **Fee of** and pick it. The fee then names its payment, and the payment lists its fee. Both stay in the list with their own amounts. A fee may belong to a payment at another bank; deleting one of the two banks removes only the link.

### Find payments

The bar above the list filters by dates (this month and the two before it are one press away), category, label, merchant, account and direction, and searches titles, shops and the bank's text. **More** holds the rest: pending, to review, not matched, own and possible transfers, each with its count, then the type of payment, who sorted it, whether the bank still reports it, and the order. **Clear** removes them all. The filters are kept in the address, so a filtered list can be bookmarked and Back works. Press **Amount** to sort by amount: amounts are sorted within each currency, never across currencies.

### Own transfers

Money moved between two of your accounts is left out of money in, money out, spending, budgets, the merchant figures and proposed commitments. That happens in two ways:

- **You mark it:** choose **Mark as own transfer**. Your mark is enough by itself, for that one payment.
- **Ledger recognises it**, only when both hold: the payment's type is own transfer (set by the [assistant](/guide/assistant) or by you), **and** its other side is found in another of your accounts (same amount and currency, at most three days apart, and no other candidate). Then both sides are left out.

One of the two alone changes nothing: the payment still counts, and **Possible own transfer?** offers it to you to check. Pending payments, different currencies and two possible other sides are never recognised. **Not a transfer** always wins: the payment counts again and is not offered. **Remove** takes your mark off. Home and Spending say how much was left out and by whom, with a link; **More › Own transfers** in the list shows them. A recognition can be wrong, so look at that list when a figure surprises you. The change shows **Saving…** until the server has confirmed it, then a notice offers **Undo**. Only a booked transaction can be marked.

Importing again is idempotent: the same transaction is never stored twice. Titles, merchants, bank text and match decisions are hidden from people who lack the matching grants; the screen says so instead of showing nothing.
