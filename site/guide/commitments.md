# Commitments

A commitment is something you owe regularly: a service, a server, a domain, a subscription or a debt repayment. You record it once; Ledger builds its occurrences month by month.

<Shot name="commitments-hero" alt="The commitments list with name, kind, schedule, next due date, this month's status and amount" />

The list shows, for each commitment, its schedule in words, its **next due date** (the next occurrence Ledger generated, up to the end of next month) and **this month's status** from the monthly view. **Active**, **Ended** and **All** split the list: a commitment has ended once the last day it applies is past. The ⋯ menu opens it, the monthly view, or **Organise** (category, labels and buckets).

## Create one

**Commitments → New commitment** asks for a name, a kind, an amount **with its currency**, a schedule (monthly or another interval, on a day of the month) and an optional start and end date. Amounts are exact decimals; Ledger never uses floating-point arithmetic for money.

The **Preview** beside the form says the schedule in words as you type ("Monthly on the 20th, from 2027-01-01, with no end date."). The due dates themselves are made by Ledger when you save, and appear on the monthly view.

<Shot name="commitment-new" alt="The new commitment form with its Preview" />

## Change one

A commitment's page lists its **Due dates** with what paid each one: the bank payment or your own record, and the one paid last first.

When you change the amount or the schedule, the form shows **What this change does to the due dates** before you save. Ledger works it out when you pause typing, and nothing is saved by it. **Save changes** saves what the list showed: pressed before the list is ready, it waits, and when the list then differs from what you saw, or you had seen none, it shows it and asks you to press again. If the list cannot be worked out, you can still save, unless you ticked due dates to remove: then it waits until you **Try again** and the list is there. A due date that is paid stays paid, whatever the new schedule says. An unpaid one from the day the change applies on changes or goes. By default that day is today.

An older unpaid due date that the new schedule does not have is **left over**: Ledger keeps it as owed, because it cannot know whether you still owe it. For example, a monthly commitment paid for October and November and then changed to yearly keeps both payments, and December stays overdue. Tick **Remove when I save** beside it, or remove it later: the commitment's page names every left-over date with a **Remove** button, and its overdue row in the monthly view leads there. Only the dates you name go, and there is no Undo. When the change applies from a later day, a date can be removed from that day on.

### When a price changes

A due date that is paid, or that is older than the change, keeps the amount it had. So a price that changed after you paid can leave a date "partly paid" although everything is paid. You decide, date by date:

- **While you edit the amount**, the list offers **Use … here too** on each of those dates. It is ticked beforehand only where the payments come to exactly the new amount.
- **Afterwards**, the row in the monthly view and the commitment's **Due dates** say "Now …; this date still expects …". **The price changed…** (also in the row's ⋯ menu for a date paid with another amount than it expects) asks for the new amount, for **Only this date** or for **This date and the following ones**, which also changes the commitment.

The dialog says what the date becomes before you save. Your payments and the bank's records stay as they are. **Undo** is in the notification, and later the same dialog restores the earlier amount. An amount you set for one date only stays through later edits of the commitment unless you tick that date.

If a due date's payment needs review, because the bank changed or dropped it, the list and the preview say that instead of "paid".

Editing is versioned: if the commitment changed elsewhere since you opened it, Ledger refuses to overwrite it and offers the current version, keeping what you typed. Ending a commitment can be undone; deleting is explicit.

## Add a contract

**Add a contract** on a commitment's page records what a lease, a loan, instalments or a fixed term says. The end can be a date or **No end yet**. Without an end there is no "still to pay" and no end to remind you of, and the page says so; a fixed term needs an end. Ledger does not record a minimum term or a notice period. See [contracts](/guide/spending#contracts).

## Expected income

**Commitments › Expected income** is the other direction: a salary, a pension or anything else that comes regularly. It has a name, an amount (**exact**, or **about** when it varies), the account it arrives in and when it comes: once a month (on a day of the month or on the last working day), **in parts** within a month, or every few weeks. A day that is not a working day can move to the last working day before it. Working days are Monday to Friday: Ledger does not know public holidays.

For a salary paid **in parts**, enter the whole salary and its two to four parts. Each part has its own day and an amount or a percentage of the whole; the last part is always the rest. Ledger works out the amounts, links each part on its own, and lists, changes and deletes them as one salary. When you change it, the days that have arrived keep their amounts. An income that you recorded with one payment a month is not turned into parts: add the salary in parts as a new one and end the old one.

When Ledger finds a payer in your bank data that pays you regularly, it offers it, also when the payer pays in parts. Nothing is added until you say so.

Ledger links a booked bank payment to an expected day on its own only when one payment fits: the same account and currency, at most three days away and the same amount. For an "about" income the amount may be up to 10 % off, and only from the payer you linked before. Anything less certain is asked about, and never counted until you answer. A link can be undone, and one salary can arrive in several parts.

Recorded income is what the [estimate](/guide/outlook#the-estimate) uses. Ledger does not make days from before you recorded it.

<Shot name="income" alt="The Expected income list: a salary paid in two parts whose first part arrived, and a second income, with an approximate amount, once a month, each with its next day and usual amount" caption="Expected income (invented data)" />

<Shot name="income-new" alt="The form for a salary paid in parts: the whole salary, 40 percent on the 15th and the rest on the last working day, with the next days beside it" caption="Adding a salary paid in parts" />

## Correct one

Deferring an occurrence and recording a manual payment are done in the monthly view, and a status override through the API: see [correcting an occurrence](/guide/monthly-view#correcting-an-occurrence).
