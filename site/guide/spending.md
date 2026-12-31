# Spending, budgets and contracts

**Spending** shows where the money went, from your imported transactions. [Money moved between your own accounts](/guide/accounts-transactions#own-transfers) is left out, and the page says how much, whether you or the assistant said so, with a link to those payments. Cash withdrawals are set apart: a line of their own and part of the total. Currencies are never added together.

## The overview

The month's money out, compared with the month before up to the same day, then the same money by category, over twelve months, by label and by merchant. A line says how it compares with **usual**: the average of up to six whole months before, once there are at least three.

- **No category** is a line of its own, so the lines and what is set apart add up to the month's money out.
- **Labels overlap.** A payment can carry several, so lines by label do not add up to a total and are never drawn as parts of a whole.
- **A line opens its payments**, the ones it counted and no others, and its twelve months. A line beside a category, label or merchant stays within it. The twelve months can be stacked by category or by merchant.
- A payment's panel shows the contract it is part of, and the page of categories and labels shows what each cost this month.
- A refund is shown separately, as "came back", and is not taken off what you spent. A budget's "used" does take it off. Only a payment whose type is **refund** counts as one: a salary or another receipt does not, and neither does a refund that nothing has typed as such.
- The page says when bank data is old or does not reach back far enough.

In **Ghost mode** no amount is shown, on chart axes and in their text either.

## Budgets

A budget is what you want to spend in a month on a category or a label. It is a limit you set, not money set aside and not money that is safe to spend. Each shows how much is used and what is left, in words as well as colour:

- **Over**: more than the amount is used.
- **Close**: at least half is used, and more of the budget than of the month has passed.

A change applies from the month you are looking at; earlier months keep their amount. **Stop** ends a budget from a month on, **Remove** deletes it with its past months. A budget counts only spending in its own currency. What is left is not carried into the next month.

Ledger can tell you about a budget: when the share set under [Settings › Alerts](/guide/suggestions#alerts) is used, and when it is over. Each budget has its own switch for that, **Tell me**, on at first. From the CLI it is `--notify=false`.

## Recurring costs

What your recorded [commitments](/guide/commitments) come to in an average month and over the next twelve months, grouped by category, label, bucket or kind. It is a forecast from their schedules, not a record of payments. It also lists the next three payments to fall due, across all of them, and what they come to.

## Seen in your transactions

At least three payments to one payee, of nearly the same amount and a month or more apart, are offered as a commitment. **Weekly series are not proposed.** Own transfers are not, and a series is no longer offered once a commitment stands for it: one of a similar amount under the payee's name, or, under any name, one that at least one of its payments is confirmed to have paid. Two costs of the same amount stay two proposals. Nothing is created until you save it:

- **Add as recurring** fills in the commitment form, which you check and save.
- **It has an end** does the same and then opens the contract.
- **No** dismisses the series and keeps it away.

## Contracts

A commitment can carry a contract: a lease, a loan, instalments or a fixed term. It can be without an end (**No end yet**), except for a fixed term; what is left and the time left are shown only when there is an end. Record what you know: the total, what was paid at the start, a closing payment, and what was paid before your transactions begin. Nothing is estimated.

The contract page shows what has been paid and what is left, the time left, every payment by year and month, and the payments recorded as made. When the total in the contract does not match what the figures come to, the page says by how much. Ledger does not keep a contract number. A reminder before a contract ends, and a warning when a budget is nearly used or over, are [alerts](/guide/suggestions#alerts): the contract and budget pages link to their settings.

## From the command line and MCP

The CLI has `spending`, `budgets`, `recurring-costs`, `contracts` and `proposals`; the MCP server has the matching tools. See [the MCP reference](/reference/mcp).
