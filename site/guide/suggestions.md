# Suggestions and alerts

**Suggestions and alerts** collects what Ledger proposes and what it wants you to look at.

<Shot name="suggestions" alt="The Suggestions and alerts screen with its explanation and the empty list" caption="Empty in the offline demonstration" />

The demonstration has no decision provider configured, so there is nothing to review.

## When Ledger asks

While the [assistant](/guide/assistant) is on, it sorts the transactions instead: the category and label tasks pause and ask nothing.

Each task that is on and has a consent asks by itself about the transactions a **bank refresh has just added**. It does not ask about transactions that were already there, for example ones imported before you turned the task on or recorded the consent. For those, use **Ask for suggestions** on the Suggestions tab (it needs the `decisions:write` permission).

The dialog lets you choose:

- **How far back:** the last 30 days, 3 months (the default) or 12 months, everything, or from a date.
- **What to ask for:** categories, labels or both. A task that cannot run says why, with a link to where you fix it.

Before anything is sent it shows how many transactions and requests that is, how many requests are left this month, what is left out and why, which fields go to which provider and whether confident categories are applied without review. The provider may charge for each request. When there are more transactions than requests left, the newest are asked and the rest are not. The number on the button is the most that is asked: raising the limit or a new month does not add to it.

A transaction is left out when you or a rule already categorised it, when a suggestion waits or was turned down, when the model already answered (until you create a new category or label), and when a booked entry replaced it.

While it runs the page shows the progress and **Stop**, then the result. One run goes at a time. If Ledger restarts, the run does not continue; start it again. Answers that were stored are not asked for again, but the question that was in hand is: that request was already sent and counted, and may be charged. A question that failed is also asked again by a later run. The same is available on the command line as `ledger suggestions preview`, `run`, `run-status` and `run-stop`.

When the tab is empty it says what Ledger knows: a task is off, has no consent or has no categories or labels to choose from; or nothing waits for review, and how many stored transactions can still be asked about.

Each suggestion about a transaction shows its payee or description, date, amount and account, with a link to the transaction (this needs the `connections:read` permission, and `banking:read` for the bank's text).

## When a provider refuses

A refused question makes no suggestion. The run's result, `ledger suggestions run-status`, the API and the server log say why, as far as the provider's documented status and error codes tell:

| Reason | What to do |
| --- | --- |
| Model not found (`model_not_found`) | Check the model name, shown in the message, in the task's settings. Write it in full, as the provider does (for example `claude-haiku-5-5`, not `haiku-5-5`). |
| Key refused (`key_refused`) | Check the API key in the provider's settings and what it permits. |
| Spend or quota limit (`spend_limit`) | Check billing and limits in your account with the provider. |
| Request refused (`request_refused`) | Check the model name and your limits with the provider: some providers answer this way for both. |
| Refused (`refused`) | Nothing documented says why. The HTTP status is shown; check the model, the key and your account. |

Not every provider documents a code for every case. TypeSafe, for one, documents none for an unknown model, so it shows as one of the last two. OpenRouter answers the same way for an unknown model and for one that none of the allowed upstream providers serves, so it shows as "refused", and the message names both. Ledger never shows or logs what the provider's answer said. Saving a model name does not check it.

## Suggestions

A suggestion is a model's proposal for a category or labels. It is **never an assignment**: nothing changes until you **Accept** it or **Give my own** answer, and the provider and model behind it stay recorded. Suggestions are not bank facts, payments or matches. They exist only when you have turned on an optional decision task, chosen a provider and recorded consent to send the listed fields; with none configured the list is empty and everything else works as before ([settings and rules](/guide/settings)).

If you switch on automatic application for categorisation, a suggestion is applied by itself only when it has a choice and the model's confidence reaches the floor you set (0.90 by default); otherwise it waits here like any other. A person's own choice always outranks a model's.

A model may also propose which of several commitments a payment belongs to. That is a match suggestion, reviewed with the others in [payment matches](/guide/payment-matches); it is never confirmed automatically.

## Alerts

Alerts have their own page under **Review** (**Payment matches · Suggestions · Alerts**). They are Ledger's own notices, worded from the facts. Each names what it is about (the commitment, shop, budget, bank or job), links to it and offers the next step, such as **Record a payment** or **Make a commitment**; several kinds are grouped by kind. A model may add wording, which is labelled as such. You can dismiss an alert (a dismissal cannot be undone from the screen, and the same situation is not raised again) or fix its cause, which closes it at the next check. While it is open, each check brings its figures up to date. Checks run after each bank refresh that stored something and every `alerts.interval` (one hour).

**Settings › Alerts** shows each kind as one sentence with its limit in it, a switch, whether it is also sent to Pulse, when it was checked and how many are open. **The assistant stopped** is raised when the provider refuses the key, the token or the billing, or a limit is reached. It says which, and goes away when a later run finishes or the assistant is switched off. Switching a kind off resolves its open alerts at the next check.

| Kind | Raised when | Default |
| --- | --- | --- |
| Bank consent ends | a bank's consent ends within 14 days or has ended | on |
| Price changed | a payment differs from what the commitment expects | on |
| Overdue, no payment found | a commitment is 3 days overdue | on |
| Due soon | a commitment is due within 3 days and not paid | off |
| Bank refresh fails | a bank has given no new data for 48 hours | on |
| Budget nearly used | 80 % of a budget is used | on |
| Budget over | more than a budget is used | on |
| Unusually large payment | a payment is more than 3 times what is usual at that shop, after 5 earlier ones | off |
| New recurring cost found | a series of payments looks like a commitment | on |
| Contract ends soon | a contract ends within 60 days | on |
| The assistant stopped | its credential or billing is refused, or a limit is reached | on |
| Low balance | an everyday account falls below 200 EUR; accounts in another currency are not checked | off |
| Charged twice | the same shop takes the same amount twice within 2 days | off |
| A job keeps failing | a job fails 3 times in a row, for one bank or as a whole | on |

A budget whose own **Tell me** switch is off raises neither budget alert.
