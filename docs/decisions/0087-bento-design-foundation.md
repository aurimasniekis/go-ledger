# ADR-0087: Bento design foundation

Status: Accepted (2026-11-30). Supersedes the direction, radius and type parts of [ADR-0014](0014-design-tokens-and-theme-system.md); its enforcement, contrast and status rules stay.

## Context

The UI redesign picked visual direction B, "Bento": cards with large numerals, soft surfaces, an icon rail and a bottom tab bar on phones. The redesign spec accepted Inter Variable with tabular figures for amounts and hand-drawn SVG charts with text equivalents. ADR-0014 fixed a Night Owl-inspired palette and 4-8 px radii, which B does not fit. The first slice (S0) builds B's tokens, type and shared primitives before any screen is redesigned.

## Decision

1. **Palette**: B's light and dark values replace the Night Owl ones in `web/src/index.css`. New tokens: `link`, `sidebar`, `sidebar-active`, `sidebar-active-foreground`, `chart-1`, `chart-2`, `chart-track`, `manual` and `manual-bg`. Accent tokens are kept.
2. **Where B conflicts with the contrast rules, the rules win**, with the smallest change: in dark, B's upcoming status equalled its primary, so dark `status-upcoming` is `#8090f8`; dark `status-deferred` is `#a9b6c9` (distinct from the focus ring); light `chart-2` is `#278a7d` (3:1 on every surface).
3. **Radii** 4 (badges), 6 (controls), 8 (icon tiles), 12 (inner tiles, `rounded-xl`) and 16 (cards, `rounded-card`/`rounded-2xl`); a card shadow token (`shadow-card`). A test fixes the scale.
4. **Type**: Inter Variable, self-hosted from `@fontsource-variable/inter` (SIL OFL 1.1), latin and latin-ext subsets only (latin-ext for Lithuanian), with `cv11` and `ss01`. Named sizes `display`, `figure`, `figure-sm`, `page`, `page-sm`, `heading`, `small` and `label`; amounts use tabular figures. `cn` is taught these names so class merging does not drop them.
5. **Primitives** in `web/src/components/`: `PageHeader`, `Card`/`Section`, `StatTile` (hero and small), `Money`, `RelativeTime`, `ProgressSplit`, `EmptyState` (restyled), `Skeleton` and `Toast` with Undo (Radix Toast, mounted in the shell). Each has a `/design` entry.
6. The minus sign stays as the server sends it; switching to U+2212 is a separate change.

## Consequences

Existing screens pick up the new colours, font and empty states without being redesigned; the shell and screens follow in later slices. The palette is still replaceable in one file with the tests as the safety net.
