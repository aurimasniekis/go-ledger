# S1b Home savings, money in and out, purposes: captures

Home at `/` after slice S1b (spec v2 section 5.3: W1 final wording, W2 Savings, W3/W4 Money in and Money out, W7
Accounts by purpose). Captured with Playwright from the real binary, signed in to a throwaway instance of the offline
journey harness seeded as `site/scripts/screenshots.mjs` seeds it, with the simulated bank's `home` scenario
(`web/e2e/journey-server.mjs`). Invented data only: one simulated bank with six accounts (a day-to-day account, a bills
account whose bank gives no type, a savings account, a second savings account the person set to Emergency fund, a card
and a GBP account), this month's salary and spending, a pending card payment, a 250.00 transfer to savings marked as an
own transfer on both sides and a 100.00 transfer left as a possible pair. 1440x900 at 1x and 390x844 at 2x, light and
dark. The capture date was the last day of a month, so the comparison span reads "1-30 Oct".

| Width | Light | Dark |
| --- | --- | --- |
| 1440, first viewport | ![](home-1440-light.png) | ![](home-1440-dark.png) |
| 390, first viewport | ![](home-390-light.png) | ![](home-390-dark.png) |
| 1440, full page | [home-1440-light-full.png](home-1440-light-full.png) | [home-1440-dark-full.png](home-1440-dark-full.png) |
| 390, full page | [home-390-light-full.png](home-390-light-full.png) | [home-390-dark-full.png](home-390-dark-full.png) |

What to look for:

- Balance counts the day-to-day purpose only (the caption says so) and its foot names what is left out: savings,
  emergency fund and cards. The card's balance appears only as "Owed on cards", with the bank's sign.
- Savings and Emergency fund are separate rows, each the server's total for that purpose.
- Money in and Money out are the server's figures with the server's comparison span; the GBP account has its own line.
  The marked transfer is left out, the possible one is still counted and links to its transaction, the pending payment
  is named as not counted.
- Accounts by purpose lists every purpose with balances, "Counts in Balance" on the counting one, and "bank gave no type"
  for the bills account.
