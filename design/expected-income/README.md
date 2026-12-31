# Expected income and the estimate: mocks

Static, high-fidelity mocks for salaries and other expected income, the estimate built from them, and the way to a contract.
They start from the screens of 0.1.8 and use the app's own tokens (`web/src/index.css`), font and icons. All data is invented.
Nothing here is product code.

## Make them

```sh
(cd web && pnpm install)
node design/expected-income/src/build.mjs          # dist/<screen>.html
node design/expected-income/src/shoot.mjs          # captures/, 1440 and 390, light and dark, with checks
node design/expected-income/src/pairs.mjs          # captures/pairs/, light beside dark
```

`shoot.mjs` checks every page with axe (WCAG 2 A and AA, 2.2 AA), for sideways overflow and cut text, and that no amount is left when
amounts are hidden. `dist/` and `captures/` are not committed.

The numbers and rules come from the plan in `docs/plans/expected-income/README.md` and its two decisions. Outlook, monthly view and Home use its
**example A**; "Paid from" uses **C** (1c) and **B** (1d). `src/data.mjs` works them out and stops the build when a figure is not the plan's.

## Screens

| Screen | What it shows |
|---|---|
| 1a-outlook | The estimate day by day, its parts, the comparison without income, the stretches from salary to salary |
| 1b-outlook-upcoming-open | The same with Upcoming and one stretch open: items, last payments, a possible bank payment, "Paid from..." |
| 1c-outlook-paid-from | Example C: choosing a later salary; the due date stays and a deferral is offered |
| 1d-outlook-paid-from-set | Example B: the choice made; "after its payments" and "in the bank" differ, so both are shown |
| 1e-outlook-stale-bank | A bank last read 13 days ago; income since then is "Not checked" |
| 1f-outlook-currencies | EUR and GBP each on their own, USD without a balance, one converted figure with its rates |
| 1g-outlook-amounts-hidden | Amounts hidden, lists open |
| 2a-month | January by salary, income as a group of its own |
| 2b-month-salary-late | The same on 19 January: a salary 4 days late, not counted |
| 3-home | Next income, the estimate at its end, the lowest point, the stretches |
| 4a-income-found | The offer "Found in your transactions" above the list |
| 4b-income-add | The form filled in from that offer |
| 4c-income-add-by-hand | The form by hand: a day of the month, and what happens on a weekend |
| 5a-salary-late | A salary four days late |
| 5b-salary-different | A salary that came 173.50 (12 %) lower |
| 5c-income-which-one | Two payments that fit: the person chooses |
| 6a-, 6b-commitment | "Add a contract" on a commitment without and with an end date |
| 6c-contract-no-end | The contract form with "No end yet" |
| 6d-contract-half-saved | The end date is saved, the contract is not: only the contract is tried again |

Invented beyond example A, without effect on its figures: two paid commitments and a room rental that arrived in January, bank movements before today, and the
scenes 1e, 1f, 2b, 4, 5 and 6.

## How facts, entries and estimates differ

- **Bank**: solid line, plain ground, filled "Bank" chip.
- **Entered by you**: outlined chip with a pen.
- **Estimate**: dashed line, hatched ground, dashed "Estimate" chip.
- **Your choice** ("Set by you"): dashed violet chip with a split icon.
- **Suggestion**: dashed blue with a question or a spark.

Each has a shape and a word, so colour is never alone.

## What happens to the parts of today's Outlook

- The two bars go. The day-by-day line and the stretches say more.
- "Planned outflows" goes as a block. Balance, Overdue, Upcoming, "still due" and "balance minus commitments still due" stay.
- Overdue, Upcoming and Expected income open to their items; the items add up to the total.
- Without expected income there is one stretch, and the page reads as today.

"Paid from" is only a grouping. A deferral stays the one way to plan another payment day.

## Seen while drawing

- In a stretch with a payment chosen from a later date (1d), "Lowest day: 735.00" stands under "After its payments 615.00". Both are right, but a
  lowest figure above the main one reads like a mistake. Suggestion: leave the lowest day out of a stretch when the two figures differ, because
  "in the bank" already says it.
- "Until <payer>" and "From <payer>" name the stretches by who pays. With one payer for two salaries they need the date as well.

## Not drawn

Loading, saving and other failed saves, an empty list, a page without income, "By status", more than two salaries a month, rows for deferred payments and
planned fees, money booked after the balance as a line of its own, the lower figure when payments come first on a day, a salary in two parts, the undo of a link
made by Ledger, and the alert messages. Keyboard use is only prepared (real buttons and labels); a static page can't prove it.
