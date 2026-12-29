# The assistant and sorting rules

New bank transactions arrive as the bank wrote them. Two things turn them into something you can read: **your rules**, which work without any outside service, and **the assistant**, which is optional and off until you switch it on. Both only name and group. The bank's own text and the amount never change, and nothing they do marks a payment as paid.

What you set yourself always comes first, then your rules, then the assistant.

## Rules

When you set the category of a transaction whose merchant is known, Ledger makes a rule for later payments there and says so: "Voltra is Fuel from now on". The notice has three answers:

- **Undo** takes back the choice and the rule.
- **Only this one** keeps the choice and removes the rule.
- **Depends on the amount…** opens the rule with a limit.

If you sort the same merchant in a second way, Ledger does not guess. It offers a rule with an amount between the two, for example snacks under 15.00 and fuel from 15.00 on. The editor shows your earlier payments there by amount. Move the limit and it counts again, and it names the payments you had sorted differently. Before you save, it shows how many earlier payments would change. You can change them too, or leave them, and undo that in one step.

All rules are under **Review › Assistant › What it learned from you**. There you can change one, switch it off, delete it or write a new one, also for words in the bank's text. Deleting a rule leaves what it sorted as it is. Two rules for exactly the same payments with different categories are refused. When several rules fit, the more exact one decides. When you delete a category or label that a rule uses, Ledger says how many rules use it and asks for a replacement. The rules move to it, and one that then says the same as another is removed. A merchant that a rule uses is merged into another one, which takes the rules over, instead of deleted.

**After you set a category**, under **Settings › Assistant**, decides whether Ledger makes a rule and tells you, only offers one, or does neither.

## The assistant

The assistant reads new transactions together after each bank refresh. The import never waits for it. It writes a title, finds the merchant (the same one for all its branches), chooses a category and labels, and may suggest which commitment a payment belongs to. That last one is only a suggestion, reviewed with your other [payment matches](/guide/payment-matches).

It runs Claude Code, a program by Anthropic, on your server. It gets only the few tools Ledger wrote for it: it can look at the transactions of its batch and answer about them. It has no access to files, the shell or the web.

### Switch it on

1. In **Settings › Assistant**, write your **Anthropic API key**. It is stored encrypted and never shown again. A long-lived token of your own Claude account works too, but only from the server's environment (`LEDGER_ASSISTANT_OAUTH_TOKEN`) or a file (`assistant.oauth_token_file`). Ledger has no field for it and only says whether one is set.
2. Read **What leaves Ledger** and agree to it. Without your agreement nothing is sent. When the list grows, nothing more is sent until you agree again.
3. Switch **Use the assistant** on. Ledger then downloads Claude Code (about 340 MB, kept beside the database) and checks it against a checksum built into Ledger before it is ever started.

It then reads transactions that come in from that moment. Older ones wait until you start a run.

### What is sent

To Anthropic, for each transaction it reads, **also when a rule of yours sorts it already**: the bank's text, amount, currency, date and how it is sorted now. With them go the names of your categories, labels and merchants, similar earlier transactions, your corrections as examples, and commitments it could belong to. Claude Code itself adds the e-mail address of your Anthropic account when it uses a token, the operating system and its version, the shell and today's date, and the full path of the folder it runs in on your server.

Account numbers and other long numbers are cut out first. Balances, your account names, passwords and other settings are never sent. The bank's text of a transfer can hold a person's name. **Leave transfers out** keeps such payments from being sent.

### Questions

When it is not sure, it asks. A question has two to four answers and one press is enough, on the Assistant page, in the list of transactions or at the transaction itself. A category or label you choose this way is your own choice. A rule may follow from a category chosen so, as above, but not from a label.

### See and undo

**Review › Assistant** shows what the rules, the assistant and you sorted this month, with the bank's text beside the result. **Undo** at a row takes one answer back, and **Undo** at a run takes back all of it, with the labels and merchants that only this run made. Values you changed since stay and are counted. What was undone is not written again by a later run.

### Older transactions

**Sort now…** goes over transactions you already have, with the assistant or with your rules only. It first shows how many there are and never handles more than that number. You can stop it, and undo it afterwards. If Ledger restarts in the middle, the run ends and what was done stays.

### Limits and cost

There are limits for a session, a day and a month. At a limit the assistant stops and the page says which one. The use counts every transaction sent, also when one is sent again. Costs are what Claude Code reports, in US dollars, and a session without a report counts as its maximum; your bill from Anthropic counts. With a token of a Claude account they are only an estimate.

### When it does not read

Without a key, without your agreement, at a limit or during an outage, everything else keeps working. Your rules still sort, other rows show a shortened bank text, and the list of transactions and the Assistant page say why they wait. A refused key stops the assistant until you change its settings.

While the assistant is on, the older [category and label suggestions](/guide/suggestions) pause, so no transaction is sent to two services.

## On the command line

- `ledger assistant show`, `sends`, `questions`, `answer` and `revoke`
- `ledger sorting-rules list`, `create`, `preview`, `enable`, `disable`, `delete` and `proposals`
- `ledger sorting-runs start`, `list`, `get`, `changes`, `stop` and `undo`

`sorting-runs start` only shows the count until you pass it back with `--confirm N`.
