# S1a Home core: captures

Home at `/` after slice S1a (spec v2 section 5): the attention strip, the Balance with today's outlook figure, this
month's commitments, the outlook summary and the latest bank transactions. Captured with Playwright from the real binary,
signed in to a throwaway instance of the offline journey harness seeded as `site/scripts/screenshots.mjs` seeds it
(invented data only: one simulated bank, commitments overdue from last month, upcoming ones next month, a deferral plan,
a recorded payment and a matching run). 1440x900 at 1x and 390x844 at 2x, light and dark. The capture date was the last
day of a month, so this month has no occurrence of its own: Paid reads "None", last month's overdue occurrences show as
the "overdue from <month>" line and Next due lists next month's.

Built inside the current shell (top bar, 1024 px content column); the rail, tab bar and the 1320 px content width come
with S2b. Savings, Money in and Money out come with S1b; until then the latest transactions hold their slot beside the
Balance.

## Side by side with the spec v2 render (first viewport)

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](side-by-side-1440-light.png) | ![](side-by-side-1440-dark.png) |
| 390 | ![](side-by-side-390-light.png) | ![](side-by-side-390-dark.png) |

## Home

| Width | Light | Dark |
| --- | --- | --- |
| 1440, first viewport | ![](home-1440-light.png) | ![](home-1440-dark.png) |
| 390, first viewport | ![](home-390-light.png) | ![](home-390-dark.png) |
| 1440, full page | [home-1440-light-full.png](home-1440-light-full.png) | [home-1440-dark-full.png](home-1440-dark-full.png) |
| 390, full page | [home-390-light-full.png](home-390-light-full.png) | [home-390-dark-full.png](home-390-dark-full.png) |

## Record a payment from a Next due row (the Sheet)

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](sheet-1440-light.png) | ![](sheet-1440-dark.png) |
| 390 | ![](sheet-390-light.png) | ![](sheet-390-dark.png) |

## What differs from the render, and why

- Shell: the render has the S2b rail, top bar with search, FreshnessPill and avatar, and the phone tab bar; this is the current shell.
- Savings, Money in, Money out (S1b) are not built; the latest transactions sit in their slot. Accounts by purpose (S1b) is absent.
- The Balance says "all accounts" and "Counts every account the bank reports" (the outlook does not count by purpose yet, B8b).
- The demo seed has one bank and one currency, so there is no second-currency well, no converted line and no stale chip in these captures; the unit tests cover them with fixtures.
- Commitment rows show their kind icon only when the list is at least 22rem wide; in the current 1024 px column it is narrower.
