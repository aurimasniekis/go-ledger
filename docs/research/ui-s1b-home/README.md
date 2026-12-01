# S1b Home savings, money in and out, purposes: captures

Home at `/` after slice S1b (spec v2 section 5.3: W1 final wording, W2 Savings, W3/W4 Money in and Money out, W7
Accounts by purpose). Captured with Playwright from the real binary, signed in to a throwaway instance of the offline
journey harness seeded as `site/scripts/screenshots.mjs` seeds it, with the simulated bank's `home` scenario
(`web/e2e/journey-server.mjs`). Invented data only: one simulated bank with six accounts (a day-to-day account, a bills
account whose bank gives no type, a savings account, a second savings account the person set to Emergency fund, a card
and a GBP account), this month's salary and spending, a pending card payment, a 250.00 transfer to savings marked as an
own transfer on both sides and a 100.00 transfer left as a possible pair. 1440x900 at 1x and 390x844 at 2x, light and
dark. The capture date was the first day of a month (1 December), so the comparison span is one day ("Same day last month
(1 Nov)") and four EUR accounts have no history before it: the comparison carries "May be incomplete". On that day the
Money in and Money out tiles hold every caveat at once, which makes that row taller than on an ordinary day.

| Width | Light | Dark |
| --- | --- | --- |
| 1440, first viewport | ![](home-1440-light.png) | ![](home-1440-dark.png) |
| 390, first viewport | ![](home-390-light.png) | ![](home-390-dark.png) |
| 320, first viewport | ![](home-320-light.png) | ![](home-320-dark.png) |
| 1440, full page | [home-1440-light-full.png](home-1440-light-full.png) | [home-1440-dark-full.png](home-1440-dark-full.png) |
| 390, full page | [home-390-light-full.png](home-390-light-full.png) | [home-390-dark-full.png](home-390-dark-full.png) |

What to look for:

- Balance counts the day-to-day purpose only (the caption says so) and its foot names what is left out: savings,
  emergency fund and cards. The card's balance appears only as "Owed on cards", with the bank's sign.
- Savings and Emergency fund are separate rows, each the server's total for that purpose.
- Money in and Money out are the server's figures for all accounts, compared with the same days last month; the GBP
  account has its own line. Each tile notes its own direction: the 250.00 marked transfer is left out of both, the 100.00
  possible transfer is still counted in both ("May include transfers between your accounts") and each tile links to its
  own side ("Check the 100.00 EUR transfer, 1 Dec"), and the pending payment is named on both tiles with its currency and
  without a direction ("1 pending EUR transaction not counted": the server does not say which direction a pending
  transaction has). These notes cover the whole tile, so they sit behind a rule under the GBP row.
- Latest bank transactions at 320 px with 200 % text: the amount moves under the payee instead of squeezing it away.
- Accounts by purpose lists every purpose with balances, "Counts in Balance" (neutral, not the freshness green) on the
  counting one, and "bank gave no type" for the bills account.
- At 1440 the Balance, Savings and the two flow tiles take a quarter each (24-column grid, ADR-0092), so every note
  fits and the first commitment rows and the outlook caveat stay above the fold.
- The Outlook card's first row is "Balance, day-to-day", the counted figure, not the bank total. At 320 px its GBP
  column scrolls inside the card: the box fades at the edge and says "Scroll sideways for every currency".
- With an old bank date (not in these captures, whose bank data is fresh), the lead balance shows the "Old bank date"
  chip beside its figure, as the GBP well does.
