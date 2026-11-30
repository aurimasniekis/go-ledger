# Ledger design system

Semantic tokens and shared primitives for the web UI ([ADR-0014](decisions/0014-design-tokens-and-theme-system.md), [ADR-0087](decisions/0087-bento-design-foundation.md)). The source of truth is `web/src/index.css`; the `/design` route renders every token and primitive in the active theme, with demo data only.

## Direction

Direction B, "Bento": a soft blue-grey page with white cards (16px radius, hairline border, soft shadow), big tabular numerals for money, a navy primary, and a deep-navy dark theme with a periwinkle primary. Inter Variable throughout; monospace only for identifiers, codes and bank text. Hierarchy comes from size and weight, not colour: a figure is never coloured by whether it is good or bad.

## Themes

Three choices: **System** (follows the OS), **Light**, **Dark**. The choice is client-only state in `localStorage` (`ledger.theme`) and a `data-theme` attribute on `<html>`; `public/theme-init.js` applies it before first paint. The control is a native `<select>`, so it is keyboard operable and announced by screen readers. Reduced motion is honoured globally (`prefers-reduced-motion: reduce` shortens animations and transitions to ~0).

## Tokens

| Group | Tokens | Use |
| --- | --- | --- |
| Surfaces | `background`, `surface`, `surface-raised`, `muted` | page, panels, popovers, subtle fills |
| Text | `foreground`, `muted-foreground` | body, secondary text |
| Borders | `border` (decorative), `border-control` (3:1), `ring` (3:1) | dividers; form-control boundaries; focus |
| Accents | `primary` (navy; periwinkle in dark), `link`, `secondary`, `accent-teal`, `accent-cyan`, `accent-violet`, `accent-warm`, `accent` (= violet) | actions, links and emphasis |
| Navigation | `sidebar`, `sidebar-active`, `sidebar-active-foreground` | icon rail and phone tab bar (used from the shell slice) |
| Charts | `chart-1` (main series, upcoming part of a split), `chart-2`, `chart-track` (decorative) | hand-drawn SVG/HTML charts, always with the values as text |
| Provenance | `manual`, `manual-bg` | "changed or recorded by you", always with a pen or hand icon and words |
| Status | `status-paid`, `-upcoming`, `-overdue`, `-deferred`, `-stale`, `-error`, each with a `-bg` tint | commitment and data state |
| Warning | `warning`, `warning-bg` | caution notes on security and account screens (two-factor required, root tokens, show-once secrets); not a status |
| Radius | `rounded-sm` 4px badges, `rounded-md` 6px controls, `rounded-lg` 8px icon tiles, `rounded-xl` 12px inner tiles and pills, `rounded-card` (= `rounded-2xl`) 16px cards | `rounded-full` for dots, chips and avatars |
| Elevation | `shadow-card` (cards), `shadow-sm`, `shadow-md` | the card shadow is soft; nothing else floats |
| Type | `font-sans` (Inter Variable), `font-mono` | `<Mono>` for IDs, codes, references |

## Type

Inter Variable is self-hosted from `@fontsource-variable/inter` (SIL OFL 1.1, listed in the licences): only the latin and latin-ext subsets, so Lithuanian letters render in Inter, and a subset downloads only when a page uses it. `body` sets `font-feature-settings: 'cv11', 'ss01'`. Amounts use `tabular-nums` (`Money` does it).

| Role | Utility | Size / line |
| --- | --- | --- |
| Hero money | `text-display` | 44 / 1.1, 600 |
| Tile money | `text-figure` | 30 / 1.1, 600 |
| Secondary money | `text-figure-sm` | 22 / 1.15, 600 |
| Page title | `text-page-sm lg:text-page` | 22/28 on phones, 26/32 from lg, 600 |
| Card title | `text-heading` | 15 / 20, 600 |
| Body, table cells | `text-sm` | 14 / 20 |
| Secondary text | `text-small` | 13 / 18 |
| Caption, timestamps | `text-xs` | 12 / 16 |
| Label | `text-label` | 11 / 16 |

`cn()` (`lib/utils.ts`) knows these names; without that, tailwind-merge reads `text-small` as a colour and drops it next to `text-muted-foreground`.

## Primitives (S0)

Each has an entry on `/design`. Screens adopt them in later slices.

| Primitive | File | Use |
| --- | --- | --- |
| `PageHeader` | `components/page-header.tsx` | the page's h1, one sub-line, actions on the right |
| `Card`, `Section`, `IconTile`, `CardLink` | `components/card.tsx` | the 16px surface; a named region with heading, optional icon and count, and a "View all" slot |
| `StatTile`, `DeltaChip` | `components/stat-tile.tsx` | hero (balance) and small (figure) tiles; the tone colours the icon tile only; the change chip is neutral |
| `Money` | `components/money.tsx` | sizes hero, figure, figure-sm, row, inline; exact decimal text, NNBSP grouping, ISO code after; `signed` adds "+"; `direction` tints incoming amounts (transaction lists only); spoken with the currency name |
| `RelativeTime` | `components/relative-time.tsx`, `lib/relative-time.ts` | our fetch clock as "12 min ago", one shared 30 s timer, exact UTC instant as tooltip and in speech; the bank date stays a separate `DateText` |
| `ProgressSplit` | `components/progress-split.tsx` | paid / overdue / upcoming for one currency; geometry only from `Number`, values in the image name and a legend; non-zero parts at least 2px |
| `EmptyState` | `components/state-panels.tsx` | centred icon well, title, one line, one action; `bare` inside a Section |
| `Skeleton` | `components/skeleton.tsx` | decorative loading shapes, paired with a status text; pulse only without reduced motion |
| `Toast`, `useToast` | `components/toast.tsx` | outcome of an action, with Undo when reversible; Radix Toast (polite, assertive for failures, pauses on hover and focus, F8); mounted in `AppShell` |


Use them as Tailwind utilities: `bg-surface text-foreground border-border-control`. The Tailwind default palette, shadows and radii are cleared (`--color-*: initial`), so `bg-red-500` or `bg-white` generate nothing.

## Status is never colour alone

Each status has a distinct icon and a text label, rendered together by `StatusBadge` (`web/src/components/status-badge.tsx`). Icons are decorative (`aria-hidden`); the label is the accessible name. Do not render a status with a coloured dot or text colour only. A bare label is not enough for freshness: pair "Stale" with an "as of" age through the `label` prop (for example `label="Stale, 3 days"`).

Two separate axes, separate types (`CommitmentStatus`, `DataState`), so a data state can never replace a commitment status in a row:

| Axis | Status | Icon | Tier |
| --- | --- | --- | --- |
| Commitment | Paid | check circle | quiet |
| Commitment | Upcoming | clock | default |
| Commitment | Due today | calendar clock | default |
| Commitment | Partly paid | dashed circle | default |
| Commitment | Overdue | triangle alert | strong |
| Commitment | Deferred | hourglass | quiet |
| Data state | Stale | history | default |
| Data state | Error | octagon X | strong |
| Data state | Not saved yet (pending save) | spinner | default |
| Data state | Disconnected | unplug | default |
| Data state | Not saved (save failed) | save off | strong |
| Data state | Reconnect needed (bank consent ended; retrying cannot help) | link off | strong |
| Data state | Temporary problem (bank unreachable; retry can help) | cloud off | default |
| Data state | Waiting for the bank (consent started, not completed) | key | default |
| Data state | Plan date passed (a deferral plan's date has passed and something planned is still unpaid; DF3) | calendar X | default |
| Data state | Not fetched yet (connected, never refreshed) | question circle | quiet |
| Data state | Up to date (refreshed within 24 h) | badge check | quiet, no hue |

**Emphasis tiers** order badges by visual mass so the order survives greyscale: *strong* is a solid fill with `status-strong-foreground` text (things the user must act on or a failure), *default* is a tint with a coloured border, *quiet* is coloured text and icon on a neutral border with no tint (settled or parked). Overdue (amber/orange, triangle) and Error (red/magenta, octagon) differ in hue and shape.

**Hue rules**: status tokens are never equal to, and stay at least 20 CIE76 delta-E from, any accent or the focus ring, and from each other; overdue and error at least 35 apart. The dark focus ring is near-white for that reason. `contrast.test.ts` enforces it in both themes. Violet and warm accents therefore never read as a commitment or freshness state.

**Warning is not a status.** The status hues mean one thing each (a commitment or data state), so a caution on a security screen must not reuse them. `warning` is a neutral warm ink (dark brown in light, sand in dark) with a 2px border and a tint, always shown with a triangle icon and words through `Notice` (`web/src/components/notice.tsx`). Being near-neutral is deliberate: every saturated hue is already taken by an accent or a status, and the contrast test keeps `warning` at least 20 delta-E from all of them.

**Provenance markers** (C4, `features/month/provenance.tsx`) are a third axis next to commitment status and data state: where a settled row came from. *Manual payment* (a payment recorded by hand), *Set by hand* (an override with a reason) and *Bank match* (a confirmed match of a bank transaction), or *Bank match and manual payment* when a row has both. The kind comes from the payload's `manual_evidence_count` and `bank_evidence_count`; evidence of no known kind shows no marker, and a bank match is never labelled manual. They are neutral chips (text plus icon, `border-control`), so a bank fact, a user correction and a manual payment never read as a status.

**Used by the matches screen (X4) with existing badges, no new hue:** a bank-pending transaction (the pending badge, "Pending at the bank") and a confirmed match that needs review (the stale badge, "Needs review"). **Reserved, not yet built:** a dedicated needs-review state for ambiguous matches. Disconnected and save-failed exist (U1) and the bank connection states with B4; they reuse the stale and error hues, so icon and words, not a new colour, tell them apart. **Reconnect and retry are never the same badge or the same button**: Reconnect needed is a solid strong badge with a "Reconnect bank" action and no retry; Temporary problem is a tinted default badge with "Try again" and no reconnect.

## Shell and shared state components (U1, [ADR-0037](decisions/0037-app-shell-and-state-primitives.md))

Reuse these before writing screen-specific markup.

| Need | Use | Notes |
| --- | --- | --- |
| Page chrome | `AppShell` (`components/app-shell.tsx`) | skip link, brand, primary nav, Account menu, theme, offline banner; no navigation while signed out |
| Loading, empty, failed, disconnected, stale | `LoadingState`, `EmptyState`, `FailedState`, `DisconnectedState`, `StaleNotice` (`components/state-panels.tsx`) | `QueryState` wraps a TanStack query with all of them |
| Save with pending, failure and reconcile | `useOptimisticSave` (`lib/optimistic-save.ts`) | pass `apply` only for changes that are safe to show early; money changes show "Not saved yet" until the server confirms |
| Say what happened without moving focus | `useAnnounce()` (`components/announcer.tsx`) | polite for outcomes, assertive for failures; the live regions have no role |
| Give focus back | `useFocusRestore` (`lib/focus.ts`); dialogs do it themselves | falls back to the main region, never BODY |
| Amounts and dates for display | `Amount`, `DateText`, `formatAmount`, `formatDate` | the server's decimal strings are grouped as text; nothing is parsed into a number |

Layout rules the shell checks (Playwright, `e2e/shell-responsive.spec.ts`): no horizontal scrolling and every header control inside the viewport at 320 CSS px, at 200% page zoom and at 320 px with 200% text size. Fixed widths need `max-w-full`, long labels need to wrap (`whitespace-normal`), and a menu panel is anchored to the header, not to the control that opens it.

Headings: one h1 per page, sections h2, members h3. Navigation group labels are not headings.

## Contrast (automated)

`web/src/lib/contrast.test.ts` computes WCAG 2.2 contrast from the CSS in both themes:

- text, accent, link, manual and status colours: at least 4.5:1 on `background`, `surface`, `surface-raised` and `muted`; each status colour and `manual` also on its own tint; foreground pairs for primary, secondary and the active rail item; text on `sidebar`;
- `border-control`, `ring`, `chart-1` and `chart-2`: at least 3:1 against the same surfaces (WCAG 1.4.11);
- the radius scale (4, 6, 8, 12, 16);
- the solid-badge label (`status-strong-foreground`) on `status-overdue` and `status-error`;
- status hues distinct from accents, ring, `link`, `manual` and each other (delta-E);
- every colour token must be covered or listed in an explicit exemption with a reason (`border` is decorative);
- both themes define the same tokens and the OS-dark media block matches the dark block.

## No one-off colours

Three layers: the cleared Tailwind palette; an ESLint `no-restricted-syntax` rule that rejects hex and functional colours and default-palette class names in `src/` (tests excepted); and `web/src/lib/tokens.test.ts`, which scans every source file. Colour literals belong only in `index.css`. To add a colour: add the token to all three blocks of `index.css`, `@theme inline`, `lib/tokens.ts` and the contrast test.

## Where B was adjusted

The B prototype's values are used as given except where they fail the rules above: dark `status-upcoming` is `#8090f8` (B used its primary, `#8fb4ff`), dark `status-deferred` is `#a9b6c9` (too close to the focus ring), and light `chart-2` is `#278a7d` (3:1). `StatusBadge` keeps its bordered tiers rather than B's borderless pills; the minus sign stays as the server sends it (U+2212 is a separate change).

## Open

Windows forced-colors mode, print styles and a high-contrast theme are not designed yet. The shell (icon rail, bottom tabs) and the screens adopt B in later slices.
