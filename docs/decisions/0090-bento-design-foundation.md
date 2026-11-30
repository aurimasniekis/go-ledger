# ADR-0090: Bento design foundation

Status: Accepted (2026-11-30). Supersedes the direction, radius and type parts of [ADR-0014](0014-design-tokens-and-theme-system.md); its enforcement, contrast and status rules stay.

## Context

The UI redesign picked visual direction B, "Bento": cards with large numerals, soft surfaces, an icon rail and a bottom tab bar on phones. The redesign spec accepted Inter Variable with tabular figures for amounts and hand-drawn SVG charts with text equivalents. ADR-0014 fixed a Night Owl-inspired palette and 4-8 px radii, which B does not fit. The first slice (S0) builds B's tokens, type and shared primitives before any screen is redesigned.

## Decision

1. **Palette**: B's light and dark values replace the Night Owl ones in `web/src/index.css`. New tokens: `link`, `sidebar`, `sidebar-active`, `sidebar-active-foreground`, `chart-1`, `chart-2`, `chart-track`, `manual` and `manual-bg`. Accent tokens are kept.
2. **Where B (and spec v2 2.1) conflicts with the contrast rules, the rules win** (control decision C-UI-S0), with the smallest change; the product-designer's visual check picked the values (spec v2 2.1 now carries them): in dark, B's upcoming status equalled its primary, so dark `status-upcoming` is `#6894ff` (plainly blue, apart from the manual violet); dark `status-deferred` is `#a49ab8` (distinct from the focus ring and from `muted-foreground`); light `chart-2` is `#278a7d` (3:1 on every surface). A status also stays at least 7.5 delta-E from `muted-foreground`.
3. **Radii** (spec v2 2.3): 6 for small badges, 12 for wells, list rows, icon boxes and controls (`rounded-xl`), 16 for cards (`rounded-card`/`rounded-2xl`), full for chips and pills; 4 and 8 remain for older markup. A card shadow token (`shadow-card`). A test fixes the scale.
4. **Type**: Inter Variable, self-hosted from `@fontsource-variable/inter` (SIL OFL 1.1), latin and latin-ext subsets only (latin-ext for Lithuanian), with `cv11` and `ss01`. Named sizes `hero`, `hero-sm`, `tile`, `tile-sm`, `stat`, `page`, `page-sm`, `heading`, `small` and `label` (spec v2 2.2); amounts use tabular figures. `cn` is taught these names so class merging does not drop them.
5. **Primitives** in `web/src/components/` (spec v2 2.4): `PageHeader`, `Card`/`Section`/`IconBox`, `StatTile` (hero and small), `Money`, `Chip`, `StatusPill`, `CorrectionChip`, `SuggestionChip`, `FreshnessChip`/`FreshnessLine`, `RelativeTime`, `ProgressSplit`, `Spark`/`Bars`, `Caveat`, `Kbd`, `EmptyState` (restyled), `Skeleton` and `Toast` with Undo and Retry (Radix Toast, mounted in the shell). Each has a `/design` entry. No client-computed change chips: a comparison is the server's previous-period figure.
6. **Freshness has two clocks**: our fetch and the bank's date are worded apart, and "Fresh" appears only when the fetch is fresh and the bank date is at most three days behind it (UTC calendar days until the reporting zone is decided).
8. **`/design`** stays in the production build for signed-in users only, with no navigation link; it shows demo components and no user data (C-UI-S0).
9. The shell and screen components of spec v2 2.4 (rail, tab bar, More sheet, top bar, FreshnessPill, attention strip, purpose control, data table, detail panel, sheet, segmented control, filter pills) are built in the first slice that uses them, which adds them to `/design`.
10. The minus sign stays as the server sends it; switching to U+2212 is a separate change.

## Consequences

Existing screens pick up the new colours, font and empty states without being redesigned; the shell and screens follow in later slices. The palette is still replaceable in one file with the tests as the safety net.
