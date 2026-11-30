# S0 design foundation: captures

The `/design` gallery after the design foundation slice, next to the spec v2 Home render (direction B, Bento) from the
visual-directions draft, and an existing screen with the new tokens. Demo data only. Captured with Playwright from the real
binary, signed in to a throwaway instance of the offline journey harness with invented data (no bank, credential or
personal data): 1440x900 at 1x and 390x844 at 2x, light and dark.

## Side by side with the render (first viewport)

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](side-by-side-1440-light.png) | ![](side-by-side-1440-dark.png) |
| 390 | ![](side-by-side-390-light.png) | ![](side-by-side-390-dark.png) |

## /design, full page

Every entry: the Bento sample, type, money sizes, the two freshness clocks and their chips, the status, correction and
suggestion chips, relative time, ProgressSplit, Spark and Bars, the StatTile tones, PageHeader, Card and Section, Caveat
and Kbd, EmptyState, Skeleton, the toast sample and the token swatches.

| Width | Light | Dark |
| --- | --- | --- |
| 1440, full page | [design-1440-light-full.png](design-1440-light-full.png) | [design-1440-dark-full.png](design-1440-dark-full.png) |
| 390, full page | [design-390-light-full.png](design-390-light-full.png) | [design-390-dark-full.png](design-390-dark-full.png) |
| 1440, first viewport | ![](design-1440-light.png) | ![](design-1440-dark.png) |
| 390, first viewport | ![](design-390-light.png) | ![](design-390-dark.png) |

## Toast (failed save with Retry, and Undo)

Opened from the gallery's toast sample. Retry, Undo and the close buttons are 44 px tall below lg and 32 px from lg.

| Width | Light | Dark |
| --- | --- | --- |
| 1440 | ![](toast-1440-light.png) | ![](toast-1440-dark.png) |
| 390 | ![](toast-390-light.png) | ![](toast-390-dark.png) |

## An existing screen with the new tokens: the Monthly view, populated (full page)

The month after the capture date has a paid occurrence (a manual payment), two upcoming ones and an overdue occurrence carried
in under a deferral plan. The month before has a bank-matched payment, an overdue occurrence with a deferral plan and a
bank suggestion waiting, and a plain overdue one. The Monthly view has no "Deferred" status badge: a deferral is shown as
the plan marker (hourglass, "Planned for …") next to the occurrence's own status. To get overdue rows from a fresh instance,
two commitments are backdated in the throwaway database, as the documentation screenshots do.

| Month | Width | Light | Dark |
| --- | --- | --- | --- |
| next month (paid, upcoming, carried-in overdue) | 1440 | [month-1440-light-full.png](month-1440-light-full.png) | [month-1440-dark-full.png](month-1440-dark-full.png) |
| | 390 | [month-390-light-full.png](month-390-light-full.png) | [month-390-dark-full.png](month-390-dark-full.png) |
| previous month (bank match, overdue with a plan) | 1440 | [month-past-1440-light-full.png](month-past-1440-light-full.png) | [month-past-1440-dark-full.png](month-past-1440-dark-full.png) |
| | 390 | [month-past-390-light-full.png](month-past-390-light-full.png) | [month-past-390-dark-full.png](month-past-390-dark-full.png) |

The Monthly view's own markup is unchanged in this slice: its panels (8 px radius, flat) only pick up the new colours and
font, and are redesigned in later slices.

## What matches the render

The palette in both themes, card radius and shadow, Inter with tabular figures, the money sizes (number and smaller muted
code), icon boxes, the Balance tile with its caveat and two-clock line, the stale pill, the dashed converted well, money in
and out with the previous-period figure and bars (directly under the sub-line), the month split and the list tiles.

Not part of this slice: the app shell (icon rail, search, freshness pill, bottom tab bar) is still the old header (S2b); the
attention strip (S1a), the Savings card and the Outlook card are Home widgets (S1a, S1b). The stale pill uses the History
icon for "Stale" where the render uses a triangle (the triangle stays Overdue's shape; spec v2 3.3 now says History). The
colour values that differ from B's mock are listed in docs/design-system.md.
