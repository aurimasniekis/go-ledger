# Mocks: understand your money

Static mocks for four pieces of work: transactions you can read (A), an assistant that sorts and learns (B), where the
money goes (C), and settings, jobs and alerts (D). They are a proposal, not product code. Every name, logo, amount and
bank text is invented.

## Make them

```sh
(cd web && pnpm install)                          # Tailwind, Inter, Playwright and axe come from here
node design/understand-money/src/build.mjs        # dist/<screen>.html
node design/understand-money/src/shoot.mjs        # captures/: 1440, 1920 and 390 wide, light and dark, with checks
node design/understand-money/src/pairs.mjs        # captures/pairs/: light and dark side by side
```

The colours, type and radii are the app's own, read from `web/src/index.css`. New are the twelve category colours
(`src/colours.mjs`). `shoot.mjs` runs axe (WCAG A and AA) and looks for sideways scrolling and cut text on each capture.
A page taller than the window is captured whole; a dialog or menu is captured as one screenful.

## Choices, screen by screen

- **1a Transactions.** The page uses up to 1760 px. A row says what it was (title, logo, branch), then category, then
  labels. A category is a filled chip with icon and name; a label is an outlined chip, so the two never look alike.
  There is no empty panel: until a row is chosen, the list has the whole width, and account and "sorted by" show.
  A row the assistant has not reached keeps a shortened bank text and says that it waits. A card fee names its payment.
- **1b Selected.** The row and the head of the panel share one colour and the row gets a bar. The panel says "Selected,
  3 of 52", has everything to edit at the top, who sorted it and why, and the bank's own text in a locked box below.
  At 1440 account moves under the title. On a phone the panel is a sheet.
- **1c Edit in the list.** A press on the category opens the choices there, the likely ones first, with how often each
  was used at this shop. Afterwards Ledger offers "Always do this", "Only this one" and Undo.
- **2a Spending.** The month against the month before, then categories, twelve months, budgets, labels and merchants. In the
  stacked chart only the five largest categories have a colour; the rest is a pale outlined block. Every bar row has an
  icon, a name and its amount.
- **2b One category.** The drill-down: twelve months against the budget, where, with which labels, and the payments that
  add up to the figure.
- **2c Budgets.** The thin line on each bar is today, so "too fast" shows before "over". States have an icon and words.
  A new budget starts from the average of the last six months.
- **3a Contract.** Still to pay, paid so far and time left first; then one cell for each payment on a calendar, a tick for
  paid and a number for to come. The end has its own card: what can be done then, and when the reminder comes.
- **3b Recurring costs.** Fills itself: a series found in the transactions is offered at the top. Groups have a sum per month
  and per year, yearly costs show in the month they fall due, and the switch "By label" gives the same page by label.
- **4a Assistant.** Questions first, each answered with one press. Then what it did: the bank's text on the left, the result
  on the right, why, and Undo. The right column separates your rules (nothing sent), the assistant and your corrections.
- **4b Always do this.** The past payments at the shop stand on a line by amount, and the limit can be moved. Ledger proposes
  the limit that fits them and names the payment that a rounder limit would get wrong. It says how many change.
- **5 Settings.** One list in five groups beside the page, no tabs inside tabs. All present settings pages have a place;
  Background jobs and Assistant are new. On a phone the list is a page of its own with each setting's present value.
- **6 Jobs.** What ran, what came of it in words, when it runs next, the last twelve runs, Run now. The run beside it has
  what to look at first and then the log. A failed run is taller and red, and says Failed. On a phone the run opens as a
  page of its own; the capture shows it under the list.
- **7 Alerts.** Each kind is one sentence that says when it is raised, with the limit inside the sentence. Then the last or
  next time, where it goes, and a switch.
- **8 Colour and icon.** Twelve colours, each with a tested shade for light and dark, instead of a free colour. Icons from
  Iconify by search, "Surprise me" for a random pair, and a preview as chip, row and chart bar.

## Alert kinds

- Exist today: bank consent ends, price changed, overdue with no payment found.
- New here: budget nearly used, unusually large payment, low balance, charged twice, contract ends soon, new recurring cost
  found, bank refresh fails, a job keeps failing, the assistant stopped.
- Overdue has no waiting days today; the "3 days" in the mock are new too.

## Open points

- New in the navigation: Spending in the rail and the phone's tab bar (in place of Accounts, which moves to More), and
  Assistant in Review in place of Suggestions. Information architecture is for the product designer to confirm.
- A person may give two neighbouring categories the same or a similar colour. Charts therefore always need the name or the
  icon beside the mark; the order of the bars and of the legend is the same.
- The five colours of the stacked chart were checked for colour-blind readers: neighbours stay apart for red-green
  deficiency in both themes, orange and pink come close for the rare blue-yellow one. The gap between the blocks, the
  fixed order and the named legend carry it there. Twelve freely chosen colours can't all be told apart side by side.
- Limits, numbers of runs and tokens in the pictures are examples, not measurements.
- Not drawn: loading, offline, failed-save and empty states, "By label" on Recurring costs, Merchants, Rules, and the
  settings pages other than Assistant, Background jobs and Alerts.
