# S0 design foundation: captures

The `/design` gallery after the design foundation slice, next to the spec v2 Home render (direction B, Bento) from the
visual-directions draft. Demo data only. Captured with Playwright from the real binary (signed in to a throwaway
instance with invented data): 1440x900 at 1x and 390x844 at 2x, light and dark, the top of the page.

| Width | Light | Dark |
| --- | --- | --- |
| 1440, side by side | ![](side-by-side-1440-light.png) | ![](side-by-side-1440-dark.png) |
| 390, side by side | ![](side-by-side-390-light.png) | ![](side-by-side-390-dark.png) |
| 1440, gallery | ![](design-1440-light.png) | ![](design-1440-dark.png) |
| 390, gallery | ![](design-390-light.png) | ![](design-390-dark.png) |
| 1440, an existing screen (Monthly view, empty month) with the new tokens | ![](existing-month-1440-light.png) | ![](existing-month-1440-dark.png) |
| 390, the same | ![](existing-month-390-light.png) | ![](existing-month-390-dark.png) |

What matches the render: the palette in both themes, card radius and shadow, Inter with tabular figures, the money sizes
(number and smaller muted code), icon boxes, the Balance tile with its caveat and two-clock line, the stale pill, the
dashed converted well, money in and out with the previous-period figure and bars, the month split and the list tiles.

Not part of this slice: the app shell (icon rail, search, freshness pill, bottom tab bar) is still the old header (S2b);
the attention strip (S1a), the Savings card and the Outlook card are Home widgets (S1a, S1b). The stale pill uses the
existing History icon for "Stale" where the render uses a triangle (the triangle stays Overdue's shape). The colour values
that differ from the mock are listed in docs/design-system.md.
