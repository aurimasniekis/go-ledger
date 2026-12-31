# Plan: expected income and the estimate

Decisions: [ADR-0126](../../decisions/0126-expected-income.md) (the income) and
[ADR-0127](../../decisions/0127-estimate-and-outlook-from-salary-to-salary.md) (the estimate and the outlook). All
examples are invented. The mocks rule on the look; this plan rules on the numbers and the words with a meaning.

## Two tasks, in this order

| | Task 1: server | Task 2: screens |
| - | - | - |
| Delivers | Everything below except screens, usable from API, CLI and MCP | Outlook, monthly view, Home, income pages, contract button |
| Owns | `internal/domain/income`, `internal/domain/estimate`, `internal/store/income`, migration 0053, `internal/httpapi/{income,estimate}.go`, `cmd/ledger/{wire_income,mgmt_income,alert_income}.go`, `internal/mcpserver/income_tools.go`, `pkg/ledgerclient` additions, `docs/mcp.md`, `docs/operations.md` | `web/src/features/{income,estimate}`, `web/src/features/outlook`, the home card, the month page, `contract-page.tsx`, `commitment-pages.tsx`, `web/e2e/income*.spec.ts`, `site/`, `README.md` |
| Changes with care | `outlook`, `monthview`, `authz`, `alerts`, `bankfacts/purge.go`, `openapi.yaml`, `serve.go` (one call) | `caveat.tsx`, navigation, `routes-design.tsx` |
| Merges | First | Second |

Task 1's first commit is the migration, `openapi.yaml` and example answers. Task 2 can start from it. Generated files are
regenerated, never merged by hand. The Terraform provider follows in its own repository after the release (below).

## What exists and what happens to it

| Today | Then |
| - | - |
| `outlook.Service.Build`: totals per currency | Same figures. It also keeps the rows behind them, for the items |
| `GET /occurrences` and `/occurrences/summary` | Return name, date, amount, paid, outstanding, state, deferral; the summary also linked payments |
| `GET /payment-matches?occurrence_id=` | Returns suggested payments, one call per occurrence |
| **Missing for "open the total"** | One list for the outlook's whole window (a range is at most 366 days, overdue can be older), the suggested payment, the account, the last payments. That is `GET /outlook/items` |
| `monthview` | Unchanged totals; an `income` member beside them |
| `deferrals` | Unchanged; the only thing that moves a payment's day |
| `proposals` (ADR-0124) | Unchanged: outgoing only. Its payer key and series search are shared with income |
| `automatch`, `matches` | Unchanged; income arrivals run in the same job after them |
| `cashflow` | Its rows, counting rule and own-transfer rule are used as they are |
| `alerts` (ADR-0125) | Two new kinds |
| Schedules of commitments | Unchanged; income has its own, on `calendar.Date` |

## The calculation

Pure functions in `internal/domain/estimate`; exact decimals; one line per currency, never added across currencies.
"Today" is the date in the reporting time zone. The last day is `until`, at most 12 months after this month.

**Start** (today, before today's items) = the balances the outlook counts (ADR-0093, ADR-0112)
\+ what the bank booked after them − payments recorded by hand after them.

- *Booked after*: for each counted account, all booked transactions that count, dated after that account's balance date
  and not after today, in and out, own transfers included. One rule covers a salary, a rent and groceries. What is
  dated after today counts on its own date (table below).
- *By hand*: records dated after the oldest counted balance, as in today's `payments_after_balance`.
- The balance itself is shown as the bank reported it, with its date. Each addition is a line of its own.

**Then for each day**: start of the day + income of the day − payments of the day + booked ahead in − booked ahead out.

| Case | Rule |
| - | - |
| Unpaid commitment | What is still owed, on its due date |
| Overdue | Today. Never dropped |
| Partly paid | The rest only |
| Deferred | On the planned date, with the fees still planned. A plan whose date passed: today |
| Paid, cancelled, "not recorded" | Nothing |
| A bank payment only suggested for a commitment | The commitment still counts, so the items equal "still due"; the item says a payment waits for an answer |
| Expected income | Its amount on the expected day |
| "About" amount | The written amount; every figure after it is marked "about" |
| Income late by up to 3 days | On the last of the 3 days, not today |
| Income later than that | Not counted; listed as "Late, not counted" |
| Late, but the bank was not read since | Not counted; listed as "Not checked since" with the date of the last reading, never as late |
| Arrived | Nothing: it is in the balance or in "booked after" |
| Booked by the bank with a date after today (often the next working day), linked or matched or not | On that date, in or out, own transfers included. It is a figure of its own ("booked ahead"), not part of income or payments, so those still equal what is expected and still due |
| A payment recorded by hand that the bank books too | Subtracted twice until the two are matched: it errs low, and both are shown |
| Partly arrived | The rest, by the same rules, until it is complete or the person says "that is all of it" |
| An open question about a transaction | The amount less that transaction, never below zero |
| Pending transactions | Not counted; the commitment or income still is. If the bank gives only an expected or available balance, pending money may be in it: a pending candidate then counts as an open question, and the line says so |
| Own transfers | Never an income. Money moved from an account that is not counted shows once booked |
| Credit cards and loans | Not in the balance; what is owed there is named beside the estimate. A repayment counts when it is a commitment |
| Savings and other accounts not counted | Their balance and any income into them are listed, not counted |
| Income without an account | Listed, not counted |
| Disconnected bank | Neither its balance nor its income counts; named. Stale or failed banks count and are marked, with their dates |
| Commitments in a currency without a counted balance | No standing for that currency; the payments are listed and named beside the others |
| Budgets and everyday spending | Not counted (ADR-0127); the sentence says so |
| Bucket slice | No estimate: income has no buckets |

**Lowest point**: the first day with the lowest end-of-day figure. The start counts too: when no day ends below it, the
lowest point is the start, dated today and not "about". Income of a day is counted before its payments. If taking the
payments first gives a figure below the lowest point, that figure and its day are given too.

**Converted**: only with a reporting currency. Each currency's end-of-day figure is converted at the outlook's rate and
rounding, then added; a currency without a balance starts at zero; one without a usable rate is excluded and named. There is
no converted lowest point: money in one currency does not pay for the other.

**Must hold**: with `until` at a month's end, the payments of the estimate equal the outlook's planned total
(`still_due − deferred_beyond + adjustments`). The end = start + income − payments + booked ahead in − booked ahead out.

### Stretches

A new stretch starts on every day with a counted income, unless that income has "starts a stretch" off (for a small
regular sum). Two incomes on one day start one. The first runs from today to the day before. Without income there is one
stretch, and the page reads as today.

A payment belongs to the first rule that fits:

1. overdue without a plan for a later date: the first stretch;
2. a salary chosen for this occurrence only;
3. an active deferral: its planned date;
4. a salary chosen for every time: the income's last day on or before the due date, or its first day after it,
   whichever the person picked;
5. its due date.

A chosen day already past means the first stretch; one after the window means the last, and it is named. A skipped,
deleted or differently dated income falls back to the next rule. The income must have the commitment's currency.

Each stretch gives: in, out, what is booked ahead in its dates, **after its payments** (previous + in − out + booked
ahead), the lowest end of day within its dates, and
**in the bank on its last day** when that differs. When it differs, the lowest day is not shown: a lowest figure above the
main one reads like a mistake, and "in the bank" already says it. A stretch is named by its salaries ("From Salary A");
when one payer has more than one salary in the window, the name also carries the date. All "out" together, plus what is
planned after the window, equal still due plus planned fees.

### Worked examples (these become tests)

**A. Two salaries.** Today is Monday 11 January 2027; everyday account 640.00 EUR, dated today; until 31 January.
Salary A 1,100.00 on the 15th. Salary B about 1,400.00 on the last working day (29th).

| Payment | Due | Amount |
| - | - | - |
| Phone | 8 Jan (overdue) | 30.00 |
| Electricity | 13 Jan | 90.00 |
| Rent | 18 Jan | 850.00 |
| Internet | 25 Jan | 35.00 |
| Gym | 30 Jan | 45.00 |
| Insurance | 31 Jan | 120.00 |

Still due 1,170.00 = overdue 30.00 + upcoming 1,140.00. Ends of day: 11th 610.00, 13th **520.00 (lowest)**, 15th 1,620.00,
18th 770.00, 25th 735.00, 29th 2,135.00, 30th 2,090.00, 31st 1,970.00. Check: 640 + 2,500 − 1,170 = 1,970.

| Stretch | In | Out | After its payments | Lowest |
| - | - | - | - | - |
| 11 to 14 Jan, until Salary A | 0.00 | 120.00 | 520.00 | 520.00 on the 13th |
| 15 to 28 Jan, from A to B | 1,100.00 | 885.00 | 735.00 | 735.00 on the 25th |
| 29 to 31 Jan, after B | 1,400.00 | 165.00 | 1,970.00 | 1,970.00 on the 31st |

**B. Insurance paid from Salary A.** Second stretch: out 1,005.00, after its payments 615.00, in the bank on the 28th
735.00. Third: out 45.00, after 1,970.00. The days and the lowest point do not change.

**C. Internet paid from Salary B**, which comes 4 days after its due date. Second: out 850.00, after 770.00, in the bank
735.00. Third: out 200.00, after 1,970.00. The screen says "Due 25 Jan, before this salary comes" and offers a deferral.

**D. Same day.** 500.00 today (11th); salary 2,000.00 and rent 800.00 on the 15th. Lowest 500.00 today; with payments
first, −300.00 on the 15th. End 1,700.00.

**E. Late.** 300.00 dated 14 January; salary 2,000.00 expected on the 12th, not seen; rent 800.00 on the 15th. On the
14th: the salary counts on the 15th, end 1,500.00, lowest 300.00, payments first −500.00. On the 16th, rent still unpaid: the
salary is "late, not counted", the estimate is −500.00.

**F. Arrived after the balance.** 300.00 dated 13 January, today the 14th; booked on the 14th: salary 2,050.00 (about
2,000.00), groceries 30.00. Start 2,320.00; nothing more is expected. Had the salary been booked on the 13th, the start is
270.00: it is already in the 300.00.

**G. Two parts.** 2,000.00 exact on 29 January. Balance 1,500.00 dated the 28th holds a first part of 1,200.00, linked. On
the 28th: 800.00 is still expected, the 29th ends at 2,300.00. After "that is all of it": 1,500.00. While the first part
is only asked about: also 800.00.

**H. Deferral.** 500.00 today (11th); 100.00 due 10 January, planned for 5 February with a fee of 5.00. Until 31 January:
500.00, and 100.00 plus the fee named as planned later. Until 28 February: 395.00 on 5 February.

**I. Currencies.** 1,000.00 EUR; salary 2,000.00 EUR on the 29th; hosting 45.00 USD on the 20th, no USD account. EUR: lowest
1,000.00, end 3,000.00. USD: no standing, 45.00 listed. Converted at 0.90: end 2,959.50, no lowest
point.

**J. Schedules.** Day 31: 31 Jan and 28 Feb 2027, both Sundays. Moved before: 29 Jan and 26 Feb. Moved after: 1 Feb and
1 Mar. Last working day: 29 Jan and 26 Feb. Every 2 weeks from 8 Jan: 8 and 22 Jan, 5 and 19 Feb.

## Matching an income

The rules are in ADR-0126, points 4 to 7. The cases:

| Case | What happens |
| - | - |
| Usual amount, day, account, payer | Linked alone, marked "Linked by Ledger", with undo |
| First salary of an "about" income without a known payer | Asked; the answer teaches the payer |
| One salary in two parts | Both asked ("Is this part of Salary A?"); linked, they add up |
| Two salaries, two payers | The payer tells them apart; without one known, equal amounts on near days are asked |
| Two salaries, one payer | Told apart by day; a transaction that fits both days is asked |
| Bonus inside the salary | Asked when above 10 % (exact: any difference); linked, the day has the real amount |
| Bonus as a payment of its own | Not linked once the day is complete; it is in the balance like any money in |
| Linked transaction is withdrawn by the bank | The link stops counting; the day waits again |
| A transfer between own accounts | Cannot be linked: refused, and the answer says to mark it as not an own transfer if that is wrong |
| The person linked something to the day while the job ran | The job adds nothing: a day with an arrival that counts gets no other without being asked |

**Changing the schedule** (ADR-0126, point 3). A changed schedule never expects a salary again that a day already stands for:

| On the day of the change | What happens |
| - | - |
| Expected on the 10th, not here on the 12th, moved to the 15th | The 15th replaces the 10th. Moved back, the 10th waits again |
| The same, moved to the 5th | The 10th stays for its days of waiting; the next is the 5th of next month |
| Expected on the 20th, moved to the 5th on the 12th | Late since the 5th, not counted; linked if it came near that day. The next is the 5th of next month |
| Expected on the 15th, here on the 13th, moved to the 16th | Nothing new this month; the next is the 16th of next month |
| Monthly to every 2 weeks | The open day is replaced by the new day at most a week away |
| Late already | Stays as late, not counted; the new day is expected |

A refusal goes along with a day that moves.

**Undo**: refusing a link keeps it from being made again; taking the refusal back lets Ledger decide again. Deleting an
income removes its days and links and nothing of the bank's; ending it keeps the past, so the screen offers that first.
Deleting a bank's data turns links into snapshots (amount, currency, date) and clears the income's account.

The estimate runs the same rules in memory when read, so it is right in the minute between an import and the job.

**Found for you**: at least 3 incoming payments, one payer, account and currency, that count and are no refund, transfer
or own transfer, amounts within 25 % of the middle one, on days one schedule explains within 3 days, the last one not
missed. One payer paying twice a month gives one offer: a
[salary paid in parts](#a-salary-paid-in-parts). The latest 200 payments of a payer are looked at, for at most 4 offers
before those are put together. The offer fills the form; the person can change everything. "About" is
suggested unless all amounts are equal.

## A salary paid in parts

The person enters the whole salary and 2 to 4 parts: each its day (a day of the month with the weekend rule, or the last
working day) and an amount or a percentage of the whole; the last part is the rest. Weekly pay is one income with
`every_weeks`, not a split.

- **Calculated by the server**, in exact decimals. A percentage is rounded to the currency's smallest unit, ties to even. The
  rest is the whole less the others, so the parts always add up. The whole is not stored: it is what the parts add up to.
- **Refused**: parts that leave nothing for the rest, a part that comes to nothing, a whole finer than the smallest unit, two
  parts on one day of the month (the last working day counts as the 31st).
- **A part is an expected income.** Days, matching, late, estimate, stretches and "Paid from" know nothing of the salary. All
  parts have its name, so a stretch also carries the date. A part that comes with another amount changes no other part.
- **The salary is changed and deleted as one**, with one version and one audit event. Changing or deleting a part alone is
  refused, by the API and by the database. An answer about a day (arrived, "that is all of it", skipped) belongs to the part.
- **A change** keeps every day up to today, and later days with an arrival or an answer, as they were. A part taken away
  ends and keeps its past; sending the parts of before brings it back, with its "Paid from".
- **Changed in the middle of a month**, no money is expected again that a day already stands for. Point 3 holds for each part:
  its day that came or was answered gets no second one that month. The open days with the new terms, also those the change
  placed on today or in the days of waiting, come to at most the whole less what the days that were there before stand for.
  Such a day stands for what it was **expected** with, whatever arrived; once late it stands for nothing, and the open days
  are expected with that money again. Earlier days are served first. The next month has the new parts.
- **Worked out when read**, from what each day was planned with, so the estimate is right on the day itself, without a save
  or the job. A day keeps what it was expected with from the moment it arrives or is answered.
- **Undo**: a day left with nothing is not shown, but it is kept. Sending the parts of before brings it back, until its days
  of waiting are over.

  | 2,500.00, on the 14th of the month | Still expected that month |
  | - | - |
  | 1,000.00 and 500.00 came, 1,000.00 is open; changed to 1,000.00 and the rest (1,500.00) | 1,000.00 |
  | The same, but the 500.00 did not come | 500.00 and 1,000.00; once the 500.00 is late, 1,500.00 |
  | 1,000.00 came; the whole is raised to 3,000.00 | 2,000.00 |
  | 1,000.00 came; the whole is lowered to 1,200.00, in 400.00 and 800.00 | 200.00 |
  | 1,000.00 came; the whole is lowered to 900.00 | Nothing, never less than zero |

  Limits. The first three err low, for that month only:
  - A part added on its own day, or up to 3 days after it, is not expected this month, but the rest is already lower.
  - A larger amount for a part that is waiting or came is not made up for this month, but the rest is already lower.
  - If the person puts the rest on a part that already came this month instead of removing that part, the rest is expected
    from the next month.
  - After a change of currency, the days in the old one are not subtracted, because Ledger does not convert here.
- **The payer** learned from one part is the payer of all.
- **From one income to a split one** there is no conversion: the person ends the old income and adds the split one with a start
  after that end. The old one keeps its past days and their links; a payment linked to one of them is never a payment of the
  new one, and no month is expected twice.

| Whole | Parts | Amounts |
| - | - | - |
| 2,500.00 EUR | 40 % on the 15th, the rest on the last working day | 1,000.00 and 1,500.00 |
| 1,000.01 EUR | 33.33 %, 33.33 %, the rest | 333.30, 333.30 and 333.41 |
| 100,001 JPY | 40 %, the rest | 40,000 and 60,001 |
| 2,500.00 EUR | 2,500.00, the rest | Refused: nothing is left |

**Offered as one**: 2 to 4 offers of one payer, account and currency that each come every month on different days. Every part but
the last (by day of the month) is offered with its amount. An offer the person dismissed, or an income that is already expected,
is taken out first; what is left alone is offered alone.

## Migration

[`schema/0053_expected_income.sql`](schema/0053_expected_income.sql) is complete. Expensive to undo once released: its
`CHECK` lists. Tried in a scratch copy against the store's tests; what they still ask of the builder:

- a fixture for schema version 0052, and one for 0053 with [`schema/0054_split_salary.sql`](schema/0054_split_salary.sql);
- `unversionedTables`: `expected_income_dismissals` (key only), `commitment_paid_from` and `occurrence_paid_from` (one
  choice per object, the last one wins, history in the audit log);
- `purgeReferences`: `expected_incomes` (account cleared), `expected_income_arrivals` (confirmed: snapshot, transaction
  cleared; rejected: deleted), both counted in the audit entry.

## API, CLI, MCP

One audit event per write. Versions as in ADR-0011; a day carries its own.

| Route | Grant |
| - | - |
| `GET, POST /expected-incomes`, `GET, PATCH, DELETE /expected-incomes/{id}` | income:read, income:write |
| `GET, POST /expected-income-splits`, `GET, PATCH, DELETE /expected-income-splits/{id}`: a salary paid in parts | income:read, income:write |
| `POST /expected-income-splits/amounts`: what each part comes to, for the form; stores nothing | income:write |
| `GET /expected-income-days?from=&to=&income_id=`: days with state, arrivals, questions | income:read |
| `PUT, DELETE /expected-incomes/{id}/days/{scheduled_date}/decision`: `complete` or `skipped` | income:write |
| `PUT, DELETE /expected-incomes/{id}/days/{scheduled_date}/arrivals/{transaction_id}`: `confirmed` or `rejected` | income:write |
| `GET /expected-income-offers`, `PUT, DELETE /expected-income-offers/{key}/dismissal` | income:read (the list also banking:read: it is bank text), income:write |
| `GET /estimate?until=&currency=`: per currency start and its parts, days, lowest, stretches with their items, not counted and why, balance dates; `until` defaults to the end of next month | income:read and commitments:read; without connections:read all standings are null |
| `GET /outlook/items?through=&currency=&state=overdue\|upcoming&bucket=` | commitments:read |
| `GET, PUT, DELETE /commitments/{id}/paid-from`: income and `on_or_before` or `after` | commitments:read or commitments:write, and income:read |
| `PUT, DELETE /occurrences/{id}/paid-from`: income and day, or null for "by its date" | commitments:write and income:read |

Example answers of every route: [`examples/`](examples/README.md).

An **outlook item**: occurrence, commitment, name, kind, due date, planned date, planned fees, amount, paid, outstanding, state,
its payments (linked or suggested: date, amount, account), the last 3 payments of the commitment, and the account of the
latest one. Account and bank text appear only with connections:read and banking:read. A commitment has no account of its own;
the screen says "last paid from".

`GET /occurrences/summary` gains `income` (null without income:read): the month's days and its stretches, past ones
included, with the occurrences in each. Past stretches say what came and what went, and no standing. `GET /attention` gains
`income_questions`.

**CLI**: `ledger incomes list|get|create|set|delete|days|decide|link|unlink|offers`, `ledger estimate`, `ledger outlook items`,
`ledger commitments paid-from`. **MCP**: the same operations, one tool each, with the same grants; `get_estimate` carries the
sentence of ADR-0127 in its description and its answer.

**Terraform provider**, after the release: `ledger_expected_income` (resource and data source), an optional
`paid_from` block on `ledger_commitment`, and the grants in its documentation. Days, arrivals, offers and one-time
choices are not configuration: they go in its coverage inventory as exceptions.

## Alerts

| Kind | Raised | Default | Goes away |
| - | - | - | - |
| `income_late` "Salary is late" | An expected day is more than {value} days past, not complete, not skipped, without an open question, and the account was read after that | On, 3 days (1 to 30) | It arrives, is skipped or closed, or the income ends |
| `income_different` "Income differs" | A complete day whose arrivals differ from the expected amount by more than {value} % either way | On, 10 % (1 to 100) | The amount or the link changes, or the next day is as expected |

One alert per day. Both need income:read for the name and the amounts. A partly arrived day is "late" with what is missing.

## Screens (task 2)

- **Outlook card, top to bottom**: *Now* (balance, its date, booked since), *Goes out* (Overdue, Upcoming, each opens),
  *Comes in* (opens), *Afterwards* (end and lowest point), then the stretches. "Balance minus commitments still due"
  stays as a line of its own.
- **The two bars go**; the stretches and days say more. **"Planned outflows" goes as a block**; its facts stay: deferred beyond
  the window and planned fees become rows under *Goes out*, "deferred in" and a missed plan are marked on the item.
- **An open list** is in date order: date, name, amount, account, state, its payment, the last payments. Each leads to its
  commitment or income. "Paid from…" lists the coming salary days, then asks "every time" or "only this time".
- **Monthly view**: a group "Income" with its own figures, never inside the commitment totals; "By salary" beside today's
  grouping by status.
- **Home**: the next income, the estimate at its end and the lowest point with its day.
- **Income pages** under Commitments: list, form, offers, one income with its days.
- **"Add a contract"** is always a button on a commitment. The form asks when it ends: a date, or "No end yet". With a date it
  says that no payment is expected after it, and saving writes the end date, then the contract; if the second fails, the
  form says the end date is saved and tries only the contract again. With "No end yet" what is left is not shown, and the
  page says why. A contract without an end is never called "Fixed term": that kind needs an end date, and the form does not
  offer it with "No end yet". Removing the end date of a commitment whose contract is a fixed-term one is refused, and the
  answer says to keep an end date or change the kind of the contract first. For that, task 1 drops one check in `internal/domain/contracts` (`Validate`); `figures` is already null
  without an end.
- **Ghost mode** hides every new amount, also on axes, in tooltips and in spoken text; dates stay.

### Where the first mocks differ

The mocks were drawn at the same time and mark their rules as assumed. These hold:

| Mock | Rule here |
| - | - |
| A payment given to a later salary counts on that salary's day | It counts on its due date; only its group changes. A deferral moves the day. So a stretch may show "in the bank on its last day" too |
| Late income is left out at once | It counts for 3 more days, on the last of them |
| Income with a question is left out | Only the part in question is |
| With an old balance, income since is counted, "Not confirmed" | Not counted after 3 days, "Not checked since" |
| "Different" means 5 % | 10 %, the same as "about" accepts |
| Contract: minimum term, notice, "Runs on" | Not in this plan (question 3) |
| Page sentence without "not a forecast" | The estimate's own sentence; the comparison keeps its own |

### Sentences that change

| Where | Today | Then |
| - | - | - |
| `caveat.tsx` on Outlook and Home | "Recorded commitments only. Not a forecast, and not money that is safe to spend." | Stays, but moves to the comparison. The estimate has the sentence of ADR-0127, added to the copy lint's allowed list |
| `caveat.tsx` on the monthly view | The same | Stays at the commitment totals; the estimate's sentence at the stretches |
| `outlook.Notice`, the comment "never a forecast", OpenAPI and MCP texts of `/outlook` | Speak of the outlook | Stay: they describe the comparison, which has no income. They add "For income, see the estimate." |
| `outlookPlannedNote` | Explains the block | Stays in the API; the screen no longer shows it |
| `README.md`, `docs/operations.md`, `site/index.md`, `site/guide/{outlook,concepts,what-is-ledger,monthly-view,commitments}.md`, `site/development/limitations.md` | "Compares balances with recorded commitments only", "not a spending forecast" | Add the estimate, what is not in it, and that it is not a forecast of spending |
| Proposals' "Weekly payments are not proposed." | True for costs | Stays |

No text uses the words the copy lint bans. "Left", "free" and "available" are not used for the estimate.

## Accepted when

**Task 1**: examples A to J pass as tests with these numbers; the "must hold" equations are checked on random data;
`/outlook/items` adds up to the outlook's totals for every state, currency and bucket, with overdue older than a year; every
row of the matching table is a test, with undo; no GET writes an income row (reading the outlook still stores occurrences, as today); a token without income:read gets no income amount from any
route, alert or tool; the outlook's old figures are unchanged; purge and restore tests cover the new tables;
`make check` passes.

**Task 2**: every total opens by keyboard and at 390 px, and its items add up on screen; example A reads the same on Outlook,
monthly view and Home; choosing a salary, every time and once, and taking it back; the contract button without an end
date, with "No end yet", with a failing second save; Ghost mode and copy lint tests; axe; screenshots at 1440x900 and 390x844 in both themes;
`make check` and CI's e2e pass.

**Risks**: a wrong "certain" link (kept narrow, lowers the estimate only); a bank that dates its balance wrongly shifts
"booked after" (dates are shown); task 1 is large, so its first commit fixes the contract for task 2.

## Decided without asking

Salaries are visible to administrators only. No public holidays. Income before payments on one day, with the other figure
given. Three days of waiting. At most 12 months ahead. No income is converted to pay a commitment in another currency.

## Questions for the operator

1. **Everyday spending** (groceries, fuel) is not in the estimate, so the real balance will be lower. Should Ledger also
   subtract a usual amount? *Recommended: not now; say it plainly beside the figure, and decide after using it.*
2. **An "about" salary from the known payer, within 10 % and 3 days**, is linked without asking. Until now only exact or
   tolerated amounts were. *Recommended: yes; it can be undone, and a wrong link never adds money.*
3. **Contracts**: the mock also draws a minimum term, a notice period and a reminder before it. That is new and not needed
   for the button. *Recommended: a small task of its own afterwards, if wanted.*
