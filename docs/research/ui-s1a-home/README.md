# S1a Home core: captures

Home at `/` after slice S1a (spec v2 section 5): the attention strip, the Balance with today's outlook figure, this
month's commitments, the outlook summary and the latest bank transactions. Captured with Playwright from the real binary,
signed in to a throwaway instance of the offline journey harness seeded as `site/scripts/screenshots.mjs` seeds it
(invented data only: one simulated bank, commitments overdue from last month, upcoming ones next month, a deferral plan,
a recorded payment and a matching run). 1440x900 at 1x and 390x844 at 2x, light and dark. The capture date was the last
day of a month; the seed also adds three of this month's own commitments (one paid, one overdue, one due on the last
day) so the Paid figure, the progress bar and a tinted overdue row of this month appear. Last month's two overdue
occurrences have no row on Home, so they show as one solid overdue row "2 overdue from <month>" with the server's
amount, and Next due lists what falls due today and next month.

Recaptured inside the S2b app shell (rail, top bar with search, FreshnessPill, theme and avatar; the phone tab bar,
and on phones the compact pill under the h1 through the shell's AfterTitle slot). Savings, Money in and Money out come with S1b; until then the latest transactions hold their slot beside the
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

## Record a payment: the toast after the server confirms

The Undo action sits on its own row under the text, so the description keeps the toast's width and the ISO date stays whole.

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](toast-1440-light.png) | ![](toast-1440-dark.png) |
| 390 | ![](toast-390-light.png) | ![](toast-390-dark.png) |

## The outlook still loading or retrying

`GET /outlook` held back for 30 s: Upcoming and Overdue show a skeleton and "Checking…" (never "Nothing overdue"), and the
Overdue list says it is still checking earlier months.

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](outlook-pending-1440-light.png) | ![](outlook-pending-1440-dark.png) |
| 390 | ![](outlook-pending-390-light.png) | ![](outlook-pending-390-dark.png) |

## The outlook failing

`GET /outlook` answered 500 on every try, captured after the retries gave up. Balance and Outlook show the quiet
FailedState (the human title first, the server's message small and muted, Try again); the month figures read "—" with
"Outlook not loaded", and the Overdue list says earlier months were not checked. The attention strip, the month's rows
and the latest transactions keep working.

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](outlook-failed-1440-light.png) | ![](outlook-failed-1440-dark.png) |
| 390 | ![](outlook-failed-390-light.png) | ![](outlook-failed-390-dark.png) |
| 1440, full page | [outlook-failed-1440-light-full.png](outlook-failed-1440-light-full.png) | [outlook-failed-1440-dark-full.png](outlook-failed-1440-dark-full.png) |
| 390, full page | [outlook-failed-390-light-full.png](outlook-failed-390-light-full.png) | [outlook-failed-390-dark-full.png](outlook-failed-390-dark-full.png) |

The loading and failing states are the real binary with that one response held back or replaced in the browser; the
rest of the data is the seed's.

## What differs from the render, and why

- Shell: Home sits in the S2b shell like the render. Search is visibly disabled until it is built (C-UI-S2B-2), so it has no shortcut hint.
- Savings, Money in, Money out (S1b) are not built; the latest transactions sit in their slot. Accounts by purpose (S1b) is absent.
- The Balance foot names the counted purposes from the server ("Counts Day to day accounts") and links any uncounted ones to /outlook (C-UI-S1A-BAL, after B8b). The demo seed has only a day-to-day account, so the captures show no "not counted" line; the unit tests cover it.
- The demo seed has one bank and one currency, so there is no second-currency well, no converted line and no stale chip in these captures; the unit tests cover them with fixtures.
- The latest transactions keep their match chip on phones, on its own line under the payee and the date.
- Commitment rows show their kind icon only when the list is at least 22rem wide; check the captures for where they show.
