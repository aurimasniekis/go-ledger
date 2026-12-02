# Ledger design system

Semantic tokens and shared primitives for the web UI ([ADR-0014](decisions/0014-design-tokens-and-theme-system.md), [ADR-0090](decisions/0090-bento-design-foundation.md)). The source of truth is `web/src/index.css`; the `/design` route renders every token and primitive in the active theme, with demo data only.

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
| Radius | `rounded-md` 6px small badges, `rounded-xl` 12px wells, list rows, icon boxes and controls (buttons, inputs), `rounded-card` (= `rounded-2xl`) 16px cards; `rounded-sm` 4px and `rounded-lg` 8px remain for older markup | `rounded-full` for dots, chips, pills and avatars |
| Elevation | `shadow-card` (cards), `shadow-sm`, `shadow-md` | the card shadow is soft; nothing else floats |
| Type | `font-sans` (Inter Variable), `font-mono` | `<Mono>` for IDs, codes, references |

## Type

Inter Variable is self-hosted from `@fontsource-variable/inter` (SIL OFL 1.1, listed in the licences): only the latin and latin-ext subsets, so Lithuanian letters render in Inter, and a subset downloads only when a page uses it. `body` sets `font-feature-settings: 'cv11', 'ss01'`. Amounts use `tabular-nums` (`Money` does it).

| Role | Utility | Size / line |
| --- | --- | --- |
| Hero money (Balance) | `text-hero-sm lg:text-hero` | 40/48 on phones, 44/48 from lg, 600 |
| Tile money | `text-tile-sm lg:text-tile` | 22/28 on phones, 30/36 from lg, 600 |
| Inline stat money | `text-stat` | 20 / 28, 600 |
| Page title | `text-page-sm lg:text-page` | 22/28 on phones, 26/32 from lg, 600 |
| Card title | `text-heading` | 15 / 20, 600 |
| Body, table cells | `text-sm` | 14 / 20 |
| Secondary text | `text-small` | 13 / 18 |
| Sub-line, meta, timestamps | `text-xs` | 12 / 16 |
| Group label, table header, pill | `text-label` | 11 / 16 |

`cn()` (`lib/utils.ts`) knows these names; without that, tailwind-merge reads `text-small` as a colour and drops it next to `text-muted-foreground`.

## Primitives (S0, spec v2 2.4)

Each has an entry on `/design`. Screens adopt them in later slices.

| Primitive | File | Use |
| --- | --- | --- |
| `PageHeader` | `components/page-header.tsx` | the page's h1, one sub-line and the actions row under them (at least 44px tall below lg); the shell's top bar sits beside it and its `AfterTitle` slot under the description |
| `Card`, `Section`, `IconBox`, `CardLink` | `components/card.tsx` | the 16px surface; a named region with heading, optional icon box (32/36px, radius 12) and count, and a "View all ›" link |
| `StatTile` | `components/stat-tile.tsx` | hero (Balance) and small tiles: label with caption, an icon box or an 8px status dot, the figure, a sub-line, a footer straight after the sub-line (16px; spare height falls below it, only the hero pins its note to the bottom). The tone colours the box or dot only; a status tone takes its icon from the status map (`STATUSES`), so tiles, pills and badges share one shape per status. **No client-computed change chips**: a comparison is the server's previous-period figure as text ("1-18 Oct: 3 342.00 EUR") |
| `Money` | `components/money.tsx` | sizes hero, tile, stat, row, inline; exact decimal text, NNBSP grouping, ISO code after at about 0.4x in muted; `signed` adds "+"; a negative shows U+2212 and is spoken "minus"; `direction` tints incoming amounts (transaction lists only); spoken with the currency name |
| `Chip`, `StatusPill` | `components/chips.tsx` | h-6 pills; StatusPill is a status on its tint with the status icon and words (cards and feeds; `StatusBadge` stays for dense tables) |
| `CorrectionChip`, `SuggestionChip` | `components/chips.tsx` | your change: dashed `manual` violet, pen or hand, sr-only "(set by you)", the bank value in the tooltip; a suggestion: dashed upcoming blue, Sparkles, "Review: …?" |
| `FreshnessChip`, `FreshnessLine` | `components/chips.tsx`, `lib/freshness.ts` | the two clocks (below) |
| `RelativeTime` | `components/relative-time.tsx`, `lib/relative-time.ts` | our fetch clock as "12 min ago", one shared 30 s timer, exact UTC instant as tooltip and in speech |
| `ProgressSplit` | `components/progress-split.tsx` | paid / overdue / upcoming for one currency; geometry only from `Number`, values in the image name and a legend; non-zero parts at least 2px |
| `Spark`, `Bars` | `components/charts.tsx` | hand-drawn SVG and bars, `aria-hidden`; numbers for geometry only, the values beside them as text |
| `SameScaleBars` | `components/charts.tsx` | amounts of one currency as horizontal bars on one scale (the outlook's bank balance beside the commitments still due, S7); an image named by the figures, geometry only from `Number`; a value at or below zero draws an empty track and says "below zero" or "zero"; never a remainder or difference bar |
| `AreaChart` | `components/charts.tsx` | a stepped area (a balance holds until the next report), `aria-hidden`, geometry only; always paired with a Chart / Table toggle whose Table lists the same points (S4) |
| `PurposeControl`, `PurposeSummary` | `features/bank-data/purpose-control.tsx` | spec v2 4.2 (S4): seven 52 px native radios in a `fieldset`; the chosen option dashed violet when it differs from the bank default; saves on choice with "Saving…", then a Toast with Undo; `If-Match`, a 409 reloads with a notice; offline disables it; read-only is text. `PurposeSummary` is the phone line that opens it in the Sheet |
| `Caveat` | `components/caveat.tsx` | the exact caveat sentence with its Info icon; `short` for next to the Balance |
| `Kbd` | `components/kbd.tsx` | 20px key caps for shortcut hints |
| `EmptyState` | `components/state-panels.tsx` | centred icon well, title, one line, one action; `bare` inside a Section |
| `Skeleton` | `components/skeleton.tsx` | decorative `bg-muted` loading shapes, paired with a status text; pulse only without reduced motion |
| `AttentionStrip` | `components/attention-strip.tsx` | Home's "Needs attention" (S1a): one link per item, most urgent first (a payment match that lost its bank transaction, overdue per currency, matches to review, reconnect, stale bank, consent ending, unmatched outgoing, suggestions, alerts), each a tone icon plus words; pills in a strip from lg, full-width 44px rows below; the count badge is the number of links (overdue hue when an error or overdue item is among them). A link shows only when its `/attention` member is non-null and above zero; with none: "Nothing needs you right now" |
| `Sheet`, `SheetContent` | `components/sheet.tsx` | a Radix dialog from the right, 440px from lg, full screen below; focus trapped, starts on the element marked `data-autofocus`, Escape and the 44px close button close it, focus returns to the opener or to `focusInstead` when the opener is gone (a menu item) |
| `Toast`, `useToast` | `components/toast.tsx` | outcome of an action, with Undo when reversible; the actions sit on their own row under the text so the description keeps the full 380 px, and a description may carry `DateText` so an ISO date never breaks at its hyphen; a failed save (`retry`) stays until dismissed and offers Retry; at most three on screen, but a failed save is never evicted to make room; an Undo or Retry that fails shows an error toast ("Could not undo", "Retry failed") and leaves the original toast in place; action and close targets 44px below lg, 32px from lg; Radix Toast (polite, assertive for failures, pauses on hover and focus, F8); mounted in `AppShell` |
| `SegmentedControl` | `components/segmented-control.tsx` | switches what one card shows (replaces tabs, S9): `aria-pressed` buttons in a named rounded-xl group, the pressed one raised; a count only when known (a placeholder while loading); scrolls sideways inside its own width on a phone, segments never shrink; 44 px below lg |
| `AboutThis` | `components/about-this.tsx` | a page's longer explanation, word for word, in a closed native `details` under the header; copy that must stay visible (a caveat, a safeguard) stays in the description |
| `ActionsMenu`, `backTo` | `components/actions-menu.tsx` | a row's or record's ⋯ menu (Radix DropdownMenu) named "Actions for <name>", 44 px below lg, destructive items in the error colour with words; `backTo(trigger)` returns focus to the ⋯ button when a dialog or sheet it opened closes |
| `Breadcrumb` | `components/breadcrumb.tsx` | "Merchants ›" above a record's title |
| `Input`, `Select`, `DateInput` | `components/ui/input.tsx`, `components/ui/date-input.tsx` | 36 px from lg, 44 px below; `Select` is native but draws the design system's chevron (Lucide chevron-down in `--muted-foreground`, the `--select-chevron` token) instead of the browser's arrow; `DateInput` shows and takes dates as YYYY-MM-DD (eight digits are accepted and written out) whatever the locale, applies only a whole, real date, and opens the browser's own picker from its calendar button |

Placement of the other spec v2 2.4 components (C-UI-S0): `Rail`, `TabBar`, `MoreSheet`, `TopBar` and `FreshnessPill` in S2b (shell); `AttentionStrip` in S1a (Home); `PurposeControl` in S4 (accounts); `DataTable`, `DetailPanel`, `SegmentedControl` and `FilterPills` in the first slice that uses them (`Sheet` came with S1a). Each slice adds its components to `/design`.

`/design` is for signed-in users only and has no navigation link; it shows demo components and no user data. It is loaded on demand (`React.lazy` in `router.tsx`), so the gallery is not in the main chunk.

Dates in list-row meta and sub-lines use `DateText`, so an ISO date never breaks at a hyphen on phones; "N days old" is kept on one line too.

**Transitional (until the later slices):** screens not yet redesigned keep their own markup and only pick up the tokens and font, so older panels (8px radius, flat) can sit next to new 16px shadowed cards. The Monthly view is redesigned (S3, below). "Own transfer" is shown as a neutral `Chip` in the gallery; that is right for a transfer Ledger detected, while a transfer mark the person set is a correction and takes the dashed-violet `CorrectionChip` when screens adopt it.

## Home (S1a, S1b, spec v2 5)

Home is the landing page at `/` ([ADR-0092](decisions/0092-home-at-root.md)). Desktop is a 12-column grid with 16px gaps: the attention strip (12); Balance (5), Savings (3), Money in (2) and Money out (2); this month's commitments (7) beside the outlook summary (5); accounts by purpose (5) beside the latest bank transactions (7). Between lg and xl the four tiles take two rows (Balance 7 · Savings 5, Money in 6 · Money out 6). Below lg the order is Balance, Savings, Needs attention, commitments, Money in, Money out, outlook, accounts by purpose, latest transactions (CSS `order`).

- **Balance** is the outlook's `currencies[].balance`, the reporting currency first, never summed in the client. The short caveat sits directly under it, then "N accounts · fetched … · bank date … · ✓ Fresh" (`FreshnessLine`; "oldest bank date" when several accounts report different dates). Each further currency has its own muted well with a `FreshnessChip`; a converted figure is a dashed "≈" well naming the oldest rate date and any stale currency it includes. The caption names the counted purposes from `balances.counted_purposes` ("day-to-day accounts"). The foot names every purpose left out, from the accounts' purposes and the uncounted `by_purpose` groups ("Savings, emergency fund and cards are not counted.") with a "See what counts" link to Settings › Purposes; with nothing left out it says "Counts Day to day accounts". Never "every account". A lead balance whose fetch is not fresh carries the `FreshnessChip` beside the figure, like the other currencies.
- **Savings**: Savings and Emergency fund as separate rows (purpose icon box, name, account count, the server's `by_purpose` total per currency), then "Owed on cards" / "Owed on loans" with the bank's own sign and "As your bank reports it · never counted in Balance" (whether a positive card balance means owed is unverified, spec 10.3: nothing is flipped), then the two clocks and "not in Balance" (or "counted in Balance" when the counting setting says so). No savings account: "No account has the Savings or Emergency fund purpose." with a link to Accounts.
- **Money in / Money out** (`GET /cash-flow`): "Nov so far" (or the month's name when complete), the figure at tile size, the server's comparison figure labelled with its `compare_to` span ("1-30 Oct: 863.17 EUR", "September: …"), weekly `CompareBars` per currency (the server's `weekly` and `previous_weekly` weeks side by side, named by month, geometry only, with an sr-only table of the same weeks), each further currency as its own row with its own comparison and compact bars. Notes: Money in "Booked only · N pending not counted" and either "N transactions you marked as own transfers left out" or "Transfers between your accounts count until you mark them"; Money out "N possible own transfers still counted" with a link per pair to its outgoing transaction, accounts without history before the month ("their part may be missing") and stale accounts. No percentage, difference, change chip or net: `flowTileProps` only picks server fields and its unit test checks the very objects the server sent.
- **Accounts by purpose**: one row per purpose that has balances, in display order (icon box, name, "Counts in Balance" chip on counting purposes, account count, the server's total per currency); cards and loans read "Owed on cards"/"Owed on loans" with "as your bank reports it"; accounts counted as day-to-day because the bank gave no type say "bank gave no type", accounts whose type was not read yet "type not read yet".
- **<Month> commitments**: Paid (`totals.paid`), Upcoming (`outlook.upcoming`) and Overdue (`outlook.overdue`), three non-overlapping server figures, then a `ProgressSplit` scaled by its own parts. Overdue rows (this month's and those carried in) and Next due rows (the next three across the month boundary, `GET /occurrences` with a `due_date` range); overdue occurrences without a row (an earlier month, or the rest of a month whose first row is shown) get one solid overdue-tinted row per month, "N overdue from October 2026" (or "N more overdue from …") with "Open in Monthly view" and the server's amount per currency when it covers exactly those occurrences; no overdue occurrence ever vanishes from Home. While the outlook is pending the Upcoming and Overdue figures show a skeleton and "Checking…", never "Nothing overdue"; when it fails they read "—" with "Outlook not loaded". Each row has a ⋯ menu: Record payment (opens the payment form in a `Sheet`), Plan a later date and Open in Monthly view (both on the Monthly view).
- **Outlook through <month>**: a table per currency (two columns, then a link), Bank balance, Commitments still due and Balance minus still due at the same weight, the caveat, and the server's notes about old balances and payments recorded after a balance's date.
- **Latest bank transactions**: the five newest, initials avatar, payee, "date · account · Pending", the match state as a chip (a suggestion is a dashed question), the signed amount.
- Every part loads and fails alone (a failed outlook shows `FailedState` with Try again in Balance and the outlook card; the rest keeps working) and is rendered and requested only with its grant (the waiting-suggestion lookup too), so a read-only, connections-only or decisions-only session asks for nothing it may not read. The latest bank transactions keep their match chip on phones, on its own line under the payee. A recorded payment or its Undo refetches the month, the due range, the outlook and the attention counts before it counts as saved; Refresh refetches everything Home reads and announces "Home refreshed".
- The copy-lint test (`features/home/copy-lint.test.tsx`) renders Home, Outlook and Accounts and fails on "safe to spend", "available to spend", "left over", "spare", "free to spend" or "net " outside the exact caveat sentences.

## Accounts (S4, spec v2 6.1, 6.2, [ADR-0097](decisions/0097-accounts-and-purpose-control.md))

- **/accounts**: tiles (Balance per currency, Savings and emergency fund, Owed) from the outlook, 200 px tall or less at 1440: label and FreshnessChip on one line, no icon box, the clocks under the figure (Balance tiles put the bank date on a line of its own); then one card per purpose that has accounts, in spec 4.1 order, each with a Counts / Not in Balance / Owed chip and the server's `by_purpose` totals per currency at row size (a stat-size figure overflows 320 px at 200 % text). Rows: initials, "Name •• 4821", "Bank · bank type Current (CACC)", "Set by you" CorrectionChip when the person chose the purpose, a 30-day spark from md up, the balance and `FreshnessLine`; owed groups' hint describes the accounts ("Cards you pay off"), the chip says never in Balance; the account name link stretches over the row. Right column (320 px from lg, after the groups below): Banks (consent in the stale tone at 14 days or fewer) and What counts in Balance. Desktop grid `minmax(0,1fr) 320px`.
- **/accounts/:id**: breadcrumb, h1 with the masked identifier, tiles per balance type plus Bank data (side by side from 380 px), the 90-day `AreaChart` with Chart / Table, the latest 10 transactions; right column (380 px) PurposeControl and Bank facts. Below lg the PurposeControl is the one-line `PurposeSummary` under the header; its Sheet closes when a choice is confirmed so the Toast's Undo is on top. "•• 0388" never wraps apart. Fewer than two snapshots: a sentence, not a chart; an `AreaChart` with a value below zero has no fill.
- **Settings › Purposes** (`/admin/settings/purposes`): one row per purpose with a `role="switch"` (44 px below lg) named by the purpose; owed purposes have no switch. The 18 px thumb sits 2 px from the track's left edge off and 2 px from its right edge on; the off thumb has a `border-control` edge.
- No Balance-tile spark: there is no server series of a purpose total (spec 10.4). Never sum account series to draw one.
## Monthly view (S3, spec v2 6.4, [ADR-0095](decisions/0095-monthly-view-bento.md))

`/month` on the Bento shell: `PageHeader` with the month as h1 and one description line ("Statuses as of 2026-11-18 · bank data current, fetched 18 h ago · 1 commitment paid by a bank match"); ‹ › (named by the month they open), Today away from the current month, Refresh (an icon button below sm) and the primary Record a payment (only with `commitments:write`; "Record" below sm when Today is shown). A freshness strip appears only for offline (one line saying what is off on this page; the shell already says offline), Refresh failed, Stale or Refreshing. Stale or failed data never turns saving off; only offline does.

- **Tiles** (`StatTile`, 2×2 on a phone, four from lg, one column when 10rem no longer fits two): Scheduled this month, Paid ("2 of 6"), Still due ("includes 20.00 overdue" whenever `overdue` > 0), Carried in ("1 from October, overdue"). Server fields only, in the reporting currency when the month has it.
- **Currency lines** in one card: the tile currency's split bar (paid, then still due with its overdue part; geometry only, named by the server's figures), every other currency as "scheduled · paid · overdue · upcoming" (or "still due" from an older server that sends no upcoming), and "Planned this month … · deferred out …" with an ⓘ popover holding the formula and the caveat. Separators sit outside the no-wrap parts so the line wraps at 320 px.
- **Filter pills** (`aria-pressed` buttons, 44 px below lg): All · Overdue · Upcoming · Paid · Not recorded, each count equal to the rows it shows; one row that scrolls sideways on a phone (no wrap, a fade at the edge).
- **Rows** in one card, grouped Overdue / Upcoming / Paid / Not recorded / Cancelled under small uppercase headings; carried-in rows sit in their status group, marked `data-carried`. A row is a date block, an icon box (from lg; one recurring icon, overdue-tinted, never a second triangle), the name (a link), a sub-line of short facts with ISO dates as `DateText`, `StatusPill`, the amount ("500.00 of 800.00 EUR" when partly paid), one button from lg (outlined "Record payment" when overdue, quiet "Record" otherwise) and ⋯. Below lg the amount sits over the pill, the button moves into ⋯, and ⋯ keeps its own column. The sub-line's money, dates, "remainder overdue" and provenance chip are never clamped; only the free text (a reason) truncates, on one line.
- **Provenance chips** (`ProvenanceChips`): a bank match is a neutral Landmark chip, "Bank match"; what you did is the dashed violet chip, "Recorded by you" (Hand) or "Set by you" (pen), and that row has the dashed manual left border (`border-manual`). Below lg the chip shows its icon and keeps the words for screen readers.
- **Suggestion pointer**: a dashed blue sub-row under an unpaid row with a waiting suggestion, naming the bank transaction, linking to `/matches?occurrence=<id>` (the server's `occurrence_id` filter, on every page; `&view=confirmed` for the confirmed matches). It is a pointer, never a confirmation.
- **⋯ menu** (Radix DropdownMenu): Record payment, Plan a later date / Manage plan, Mark paid… (only with payment evidence), Undo override (these four only with `commitments:write`), a separator, then View matches, Organise, Details. Record, Plan, Mark paid, Organise and Details open the right `Sheet`; focus returns to the row's button or ⋯. Saved payments, plans and overrides are confirmed in a `Toast` with Undo. Actions that save are disabled offline.

## Transactions (S5, spec v2 6.3, [ADR-0098](decisions/0098-transactions-list-and-detail-panel.md))

- **Desktop**: `PageHeader` ("Exactly as each bank reported them, in their own currency."), the status `FilterPills` (`aria-pressed`, each with the server's count from `GET /transactions/counts`), the filter bar of pill-shaped native selects, a Dates popover and the "Payee or bank text" search, "14 of 48 · newest first" at the right end of the pills' row (it never moves when Clear appears); the one-line freshness banner above the list ("Details" opens what it means); then the `DataTable` (52 px rows, columns by the list's own width through container queries: Matching from 40rem, Account and Category from 56rem, so the payee keeps 200 px beside the panel; Date and Amount sortable with `aria-sort`, the amount order labelled "high to low" / "low to high", never "largest"; the selected row in the secondary tint with a 3 px primary bar and `aria-selected`, one row in the tab order, ↑/↓/Home/End/Enter) beside the sticky `DetailPanel` (340 px at lg, 360 from xl). `/transactions/:id` selects the row.
- **DetailPanel**: header (initials, payee, "account · Booked", close), the amount at tile size, then "What the bank reported" (Landmark, term/value rows, never editable, "Where it came from" disclosure), "Your changes" (dashed violet box: Category, Merchant, Own transfer, one line each with its provenance and action) and "Payment match" (dashed blue box: commitment · due date · amount, then one paragraph with the state, the reason and "a hint, never proof", then Confirm/Reject, which end at least 24 px above the fold at 1440x900 with the stale banner shown). Escape closes it and returns focus to the row.
- **Own-transfer mark** (`TransferMarkControl`): one line beside its term. Unmarked: the text link Mark as own transfer, plus Not a transfer when the cash flow offers the row as a possible pair. Marked: the `CorrectionChip` ("Own transfer" or "Not a transfer") and one way back, Remove (read out as "Remove mark"); removing brings the possible-pair offer back when the server offers it again. The pressed link becomes "Saving…" and the value says "Not saved yet" until the server confirmed and the lists and cash flow were refetched; then a Toast with Undo, placed off the panel (`useToastPlacement`: left of the panel on desktop; on the phone page near the top, below the back link, so neither the back link nor the row is covered).
- **Matching cell** (`MatchingChip`): "Own transfer" (neutral chip, arrows), a dashed "Possible own transfer?", a `SuggestionChip`-style "Review: <commitment>?", a paid-tint chip with the commitment, or "— Not matched". On the phone feed only the first four show.
- **Phone**: Filters button (with the number in force) opening the `Sheet`; the feed in one card with day headings ("17 NOV 2026") and one link per row; `/transactions/:id` is the panel's content as a page with an h1 and a back link that keeps the filters.

## Outlook (S7, spec v2 6.6, [ADR-0100](decisions/0100-outlook-bento.md))

`/outlook` on the Bento shell. `PageHeader` "Outlook" with the `Caveat` sentence as its description and a second line: the window ("Everything still owed since your first commitment started (December 2025), through November 2026"), "Statuses as of 2026-11-21 (reporting time zone)" and "fetched just now". The action row: ‹ `Through` › (a rounded-xl native select of the months from the as-of month to twelve on, between icon buttons named by the month they count through), `Convert to` (only with more than one currency, or a conversion asked for in the address), `Bucket` (with `organisation:read` and buckets) and Refresh (an icon button below sm). Search params are unchanged (`through`, `currency`, `bucket`). A freshness strip appears only for offline, a failed or stale refresh, a refresh in flight or a truncated window, as on the Monthly view.

- **One card per currency** (the reporting currency first; two columns from xl when there are two or more). Three rows at equal weight, the same label style (`text-sm` semibold) and the same `stat` figure: "Bank balance, day-to-day accounts" (the caption from `balances.counted_purposes`) with "N accounts · fetched … · bank date … · ✓ Fresh" (`FreshnessLine`, "oldest bank date" when the counted accounts' dates differ); "Commitments still due through November 2026" with two quieter sub-rows, "Overdue (past original due date)" (triangle and the overdue hue when above zero, then the months it comes from as links to the Monthly view) and "Upcoming"; "Balance minus commitments still due", with the server's note about payments recorded after the balance's date inside its label. An e2e computed-style check keeps the first and last rows at the same size and weight. The not-fresh count is a stale `StatusPill` beside the currency.
- **Bars**: `SameScaleBars`, bank balance against still due on one scale, beside the rows from 44rem of card and under them below it; the "N days old" or stale-fetch note under the bars. No remainder bar, no bars without a balance.
- Rows stack (figure under its label) when the card is narrower than 16rem, so 320 px at 200 % text reflows.
- **Planned outflows** (deferral plans) under a rule in the same card, unchanged in content.
- **Converted to EUR (secondary)** only when it converts another currency or must say which it could not: a dashed card, "≈" before each figure (spoken "About"), the rates used with their dates, the link to the cached rates with `rates:read`. With one currency, or nothing converted and nothing left out, it is absent.
- **Accounts counted**: from lg a table (Account and bank, Purpose with the bank type under it and a "Set by you" `CorrectionChip` when the person chose it, Bank data as `FreshnessLine`, Balance with its type, In the balance above: "Counted" or the reason it is not); below lg one row per account with the same facts. Shown only when balances are (`connections:read`).
- **About these figures** at the foot: the server's notice, the balances note and the planned-outflows note.

## Review: matches, suggestions, alerts (S6, spec v2 6.5 and 6.8, [ADR-0101](decisions/0101-review-matches-suggestions-alerts.md))

- **Header**: the h1, then the constraint as the always-visible description ("A suggestion is a proposal: a similar description or amount is a hint, never proof.", `data-testid="hint-line"`), then one row: the shell's Review pages row (Payment matches · Suggestions · Alerts, each with its `/attention` count; Alerts is `/suggestions?tab=alerts`), the view pills (`aria-pressed`, a server count where one exists), and at the right the key hints (`Kbd`, lg and up only) and Run matching.
- **Queue** (To review, a list of `article` cards, `tabIndex=-1`): the lost-transaction card first (`needs_review` confirmed match: error left border, `Unlink` icon box, "Needs review" error pill, what the bank no longer reports and what it means by `counts_as_evidence`, Open transaction · Unmatch… (`ConfirmDialog`, final) · Keep, it was paid); then one card per occurrence: kind icon box, "commitment · due date · amount", an amber "N compete" chip, the transactions as a radio group (bordered primary when chosen) or one muted row, the one-line reason (`ListFilter` icon), the notes (already paid, cannot confirm, kept after a failed save), then Confirm / Confirm selected (primary, `Kbd` C), Reject… or Reject both… (`Kbd` X), Correct amount (ghost) and ⋯ (history, merchant, organise).
- **Keys** (`useReviewKeys`): J/K focus the previous or next card (the focused one gets a 2 px primary ring and `aria-current`), ↑/↓ on a card change its chosen transaction, C and X press that card's visible button (`data-key`). Nothing fires in a text field, a dialog, a menu or the toasts, or on a pending or disabled button. When the decided card leaves, focus moves to the card now in its place.
- **Toasts**: the title is one line ("Payment confirmed", "Payment recorded"; C-UI-S6-3) and the details go in the description ("Gym membership paid by GYM CLUB LONDON, −34.00 GBP. It now counts as payment for …"). A confirmation has Undo (the server's unconfirm); a correction has Undo (the amount back). Reject, Unmatch and Reverse say they are final and have none. An Undo the server refuses for good says why and drops its button (`UndoRefused` in `components/toast.tsx`).
- **Right column** (xl and up; below it, after the queue): "Recently decided" (the last five decisions, who and when, Undo only on the signed-in person's own confirmation made here) and "How matches become payments" (three rules and the link to record a payment by hand).
- **Confirmed and Closed**: a table (Date, Commitment, Bank transaction, Amount, Origin icon and word, Decided, actions) whose columns follow its own width; under 36rem it becomes a stacked list. Details opens the full match card in place (Correct amount, Unmatch (final), Reverse, history); Undo stays a separate button on the row.
- **Suggestions and Alerts** (`/suggestions`, two tabs): the same header with To review · Decided or Open · Closed. A suggestion card: task icon box, "Category suggestion for commitment X", the proposal as `SuggestionChip`s ("Review: Groceries?"), a "Model output" chip with the provider and model, Accept / Give my own… / Reject. An alert card: the kind's icon in its tone (consent: stale, amount changed: upcoming, unmatched overdue: overdue), Ledger's message, the exact facts, labelled model wording, "Raised" relative, Dismiss.
## Commitments (S8, spec v2 6.7, [ADR-0102](decisions/0102-commitments-list-and-form.md))

- **List**: `PageHeader` (New commitment as the primary action), the Active · Ended · All `FilterPills` (`aria-pressed`, counts that split exactly what `GET /commitments` returned by the server's reporting today, shown once every page is in, the reporting today is known and this month's statuses have an answer, a placeholder until then; an ended commitment that still owes this month is listed and counted in Active as well as Ended, with a line under the pills saying so; the choice in `?show=`), the organisation filters, then one card. Desktop: a `DataTable` with 52 px rows, ordered by next due with past-due rows first, oldest first (Name and Next due are sort buttons with `aria-sort`): kind `IconBox` and name (the link), Kind (from 60rem of card), Schedule sentence (from 56rem; both join a line under the name when narrower), Next due (a past-due occurrence's own date in the overdue colour, else the server's `next_due` from `GET /commitments` however far ahead it falls, else "Nothing more due", one line), This month (`StatusPill` from the month summary, or a neutral "Ended <date>", "Starts <date>" or "None this month" chip; an ended commitment that still owes this month shows the pill with "Ended <date>" under it), Amount (`Money`), ⋯ (Edit or View, Monthly view, Organise in the `Sheet`). Phone: the same rows as a feed; each row is a container with two wrapping lines (name and amount, ⋯ at the end; schedule and "Next <date>" on their own lines beside the pill), so at 200 % text the figures move under the text instead of squeezing the name; the icon from 20rem of row.
- **Form**: breadcrumb, `PageHeader` (the amount as `Money`), notices as B cards above the cards in the form column, two cards (What it is · When it falls due, with grace under a rule in the second), the edit-only "How this edit reaches occurrences" card, and a sticky **Preview** card on the right with the schedule sentence only (no due dates are computed in the browser; dates never break at a hyphen) and the Save and Cancel buttons. The form column stops at 45rem. "Stop this commitment" is a `Section` under the cards; the End notice with its Undo, and "End date restored." after it, appear inside it, focused and scrolled into view.

## Freshness: two clocks

Our fetch (when Ledger last asked the bank) and the bank's own date for a figure are always worded apart: "fetched 18 h ago · bank date 2026-11-17 · ✓ Fresh". **Fresh** appears only when the fetch is fresh and the bank date is at most three days behind the fetch; otherwise the age is named ("bank date 2020-07-07 · 2 325 days old") and the pill says "Old bank date". The lag compares calendar dates in the reporting time zone from `GET /me` (UTC only when it is unknown; `lib/freshness.ts`, `lib/zone.ts`; the shell provides the zone to `FreshnessChip` and `FreshnessLine`). Both values are validated and fail closed: a fetch time that does not parse, or a bank date that is not a real `YYYY-MM-DD` date, never throws and is never Fresh; the line says "fetch time unknown" or "bank date unknown" and the pill "Fetch time unknown" or "Bank date unknown" (never "Old bank date", which needs both dates). A non-fresh fetch says its state in words: Stale (with the fetch age), Refresh failed, Reconnect needed, Disconnected, Not fetched yet.

## Status is never colour alone

Each status has a distinct icon and a text label, rendered together by `StatusBadge` (`web/src/components/status-badge.tsx`). Icons are decorative (`aria-hidden`); the label is the accessible name. Do not render a status with a coloured dot or text colour only. A bare label is not enough for freshness: pair "Stale" with an "as of" age through the `label` prop (for example `label="Stale, 3 days"`).

Two separate axes, separate types (`CommitmentStatus`, `DataState`), so a data state can never replace a commitment status in a row:

| Axis | Status | Icon | Tier |
| --- | --- | --- | --- |
| Commitment | Paid | check circle | quiet |
| Commitment | Upcoming | clock | default |
| Commitment | Due today | calendar clock | default |
| Commitment | Partly paid | dashed circle | default |
| Commitment | Partly paid, overdue (the same status; its label says the remainder is overdue, see `paymentLabel`) | dashed circle | default |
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

**Provenance markers** (C4, `features/month/provenance.tsx`) are a third axis next to commitment status and data state: where a settled row came from. *Manual payment* (a payment recorded by hand), *Set by hand* (an override with a reason) and *Bank match* (a confirmed match of a bank transaction), or *Bank match and manual payment* when a row has both. The kind comes from the payload's `manual_evidence_count` and `bank_evidence_count`; evidence of no known kind shows no marker, and a bank match is never labelled manual. They are neutral chips (text plus icon, `border-control`), so a bank fact, a user correction and a manual payment never read as a status. The Monthly view (S3) uses `ProvenanceChips` instead: the bank match stays neutral, while a payment you recorded or a status you set takes the dashed violet correction style and the dashed left border, so your changes and bank facts are told apart at a glance.

**Used by the matches screen (X4, S6) with existing badges, no new hue:** a bank-pending transaction (the pending badge, "Pending at the bank") and a confirmed match whose bank transaction is gone (the error pill "Needs review" on its card, which leads the queue). **Reserved, not yet built:** a dedicated needs-review state for ambiguous matches. Disconnected and save-failed exist (U1) and the bank connection states with B4; they reuse the stale and error hues, so icon and words, not a new colour, tell them apart. **Reconnect and retry are never the same badge or the same button**: Reconnect needed is a solid strong badge with a "Reconnect bank" action and no retry; Temporary problem is a tinted default badge with "Try again" and no reconnect.

## Shell (S2b, [ADR-0091](decisions/0091-bento-app-shell.md))

`web/src/components/shell/`, shown in `/design` under "Shell".

| Piece | Where | Rules |
| --- | --- | --- |
| Areas, routes, titles | `nav-model.ts` | one place for which area is current on which route, which grants show which page, and each route's "<Page> - Ledger" title; unit-tested per role |
| `Rail` | `navigation.tsx` | from lg: a card 88 px wide, 12 px from the edges, content from 108 px; 20 px icon over an 11 px label; current area filled with `primary` and `aria-current="page"`; Settings at the foot |
| `TabBar`, `MoreSheet` | `navigation.tsx` | below lg: Home, Accounts, Transactions, Month, More; 56 px tabs; More is a bottom sheet (focus trap, Escape, closes on navigation) |
| `AreaNav` | `navigation.tsx` | the pages of Review, Organise and Settings as a segmented row of links under the page title (in the `AfterTitle` slot); Review's segments carry their counts; on a phone it scrolls, the current page is scrolled into view and a fade shows there is more |
| `FreshnessPill` | `freshness-pill.tsx` | worst state first, two clocks, never the word Fresh; compact on phones (first clause visible, the rest visually hidden but in the name) |
| `SearchPlaceholder`, `ThemeToggle`, `AccountMenu` | `top-bar.tsx` | search is visibly disabled until S12 (`aria-disabled`, dashed muted field, "Search comes later"); the toggle cycles light, dark, system and names the current state; the avatar menu has the account pages, the theme and sign out |
| Top bar, `AfterTitle` | `app-shell.tsx`, `header-slots.tsx` | the top bar (search, pill, theme, avatar; only the avatar on phones) floats at the top right of every page, beside the h1, never a row of its own; each page renders `<AfterTitle />` under its title and description, where the shell puts the compact pill (phones) and the area's pages row |

A count badge sits beside its link, never inside it: the link's name starts with its visible label ("Review, 4 waiting", WCAG 2.5.3). Buttons and inputs are 44 px tall below lg (`max-lg:min-h-11`, which a caller's `min-h-8` does not remove). After a navigation the shell moves focus to the page's h1 and sets the document title; a page opened offline with nothing cached says "Not available offline".

## Organise (S9, spec v2 6.9, [ADR-0104](decisions/0104-organise-bento.md))

- **/organisation**: `PageHeader` (Add follows the chosen kind), About this page, then one card whose header holds the segmented control Categories · Labels · Buckets with the number of active ones (`?kind=` in the address; never a second pill row under the area's pages row), then find, "Show archived" and the "Updated …" stamp on one row from md, a table from lg (Name, Level for categories, State showing only Archived, ⋯) and a feed below it. Categories in tree order, children indented with a decorative corner arrow and "Under <parent>" in words. Archive has no confirmation and leaves a notice with Undo that takes focus; Delete keeps its dialog (with the replacement choice when the definition is in use). Bucket members open in the Sheet.
- **/merchants**: one card "Merchant records" (find, "Show archived and merged merchants", a table of name with its state chip, alias count and the other alias names; a feed below lg). Names are links in the link colour, underlined. **/merchants/:id**: breadcrumb, the name and state as the h1, "updated …" at the end of the description line, Rename and Merge as buttons, Archive and Delete in the ⋯ menu (on a phone Rename and ⋯ share a row, Merge is full width under them); Aliases and Category and labels (chips, with a Change button for the panel) as two cards.
- **/admin/rules**: the safeguard sentence as the description, the run state as a toned notice with an icon (error when failed, stale when incomplete or unreadable), a card with the Active · Archived · All segmented control, "Name starts with", and a table in evaluation order (Priority, Name, State, Behaviour, Version). **Rule form**: the Rule card (name, priority, Enabled and Confirming as switches) beside the What it matches card (12-row mono editor, byte counter, Check that it compiles), Save under both, the sample pair as a collapsible card, then Archive or delete (Delete in the `destructive` button style, as every Delete confirm button is).
- Not shown because no endpoint provides them: "used by N" for a definition, merchant category / labels / transaction count columns and recent transactions, per-rule last run outcome (ADR-0104).

## Shared state components (U1, [ADR-0037](decisions/0037-app-shell-and-state-primitives.md))

Reuse these before writing screen-specific markup.

| Need | Use | Notes |
| --- | --- | --- |
| Page chrome | `AppShell` (`components/app-shell.tsx`) | skip link, rail or tab bar, top-bar tools, toasts, offline states; no navigation while signed out |
| Loading, empty, failed, disconnected, stale | `LoadingState`, `EmptyState`, `FailedState`, `DisconnectedState`, `StaleNotice` (`components/state-panels.tsx`) | `QueryState` wraps a TanStack query with all of them; `FailedState` is quiet: the human title with the error icon leads at body size, the server's message and reference are small and muted under it, and `bare` drops its box inside a card |
| Save with pending, failure and reconcile | `useOptimisticSave` (`lib/optimistic-save.ts`) | pass `apply` only for changes that are safe to show early; money changes show "Not saved yet" until the server confirms |
| Say what happened without moving focus | `useAnnounce()` (`components/announcer.tsx`) | polite for outcomes, assertive for failures; the live regions have no role |
| Give focus back | `useFocusRestore` (`lib/focus.ts`); dialogs do it themselves | falls back to the main region, never BODY |
| Amounts and dates for display | `Amount`, `DateText`, `formatAmount`, `formatDate` | the server's decimal strings are grouped as text; nothing is parsed into a number |

Layout rules the shell checks (Playwright, `e2e/shell-responsive.spec.ts`): no horizontal scrolling on any route at 1440, 1024, 1023, 768, 390 and 320 CSS px; the h1 on the top bar's row on desktop and before the pill on a phone, and the tools, tab bar, avatar menu and More sheet inside the viewport at 320 CSS px, at 200% page zoom and at 320 px with 200% text size. Fixed widths need `max-w-full` (and flex items `min-w-0`), long labels need to wrap (`whitespace-normal`), and a menu panel is anchored to its corner and capped at the viewport width.

Headings: one h1 per page, sections h2, members h3. Navigation group labels are not headings.

## Contrast (automated)

`web/src/lib/contrast.test.ts` computes WCAG 2.2 contrast from the CSS in both themes:

- text, accent, link, manual and status colours: at least 4.5:1 on `background`, `surface`, `surface-raised` and `muted`; each status colour and `manual` also on its own tint; foreground pairs for primary, secondary and the active rail item; text on `sidebar`;
- `border-control`, `ring`, `chart-1` and `chart-2`: at least 3:1 against the same surfaces (WCAG 1.4.11);
- the radius scale (4, 6, 8, 12, 16);
- the solid-badge label (`status-strong-foreground`) on `status-overdue` and `status-error`;
- status hues distinct from accents, ring, `link`, `manual` and each other (delta-E at least 20), and at least 7.5 from `muted-foreground`, so a status never reads as secondary text;
- every colour token must be covered or listed in an explicit exemption with a reason (`border` is decorative);
- both themes define the same tokens and the OS-dark media block matches the dark block.

## No one-off colours

Three layers: the cleared Tailwind palette; an ESLint `no-restricted-syntax` rule that rejects hex and functional colours and default-palette class names in `src/` (tests excepted); and `web/src/lib/tokens.test.ts`, which scans every source file. Colour literals belong only in `index.css`. To add a colour: add the token to all three blocks of `index.css`, `@theme inline`, `lib/tokens.ts` and the contrast test.

## Where B was adjusted

The accessibility and distinctness checks win over the mock values (control decision C-UI-S0); the product-designer's visual check confirms these values or picks others that still pass. Spec v2 2.1 (B's values) is used as given except where they fail the rules above: dark `status-upcoming` is `#6894ff` (B used its primary, `#8fb4ff`; a first replacement, `#8090f8`, read lavender next to the manual violet), dark `status-deferred` is `#a49ab8` (B's value was too close to the focus ring and a first replacement, `#a9b6c9`, was the grey of secondary text), and light `chart-2` is `#278a7d` (3:1). The product-designer's visual check chose these values and spec v2 2.1 now carries them. `StatusBadge` keeps its bordered tiers for dense tables, with `StatusPill` as B's tinted pill; a negative amount is shown with U+2212 MINUS SIGN (`MINUS_SIGN` in `lib/format.ts`, written by `formatAmount`), never the hyphen-minus, and `Money` and `Amount` speak it as "minus" for screen readers through the shared `spokenAmount` (`lib/format.ts`), which also words the accessible names and Saved messages built from an amount. Display only: a display string is never parsed back.

## Open

Windows forced-colors mode, print styles and a high-contrast theme are not designed yet. The shell (icon rail, bottom tabs) and the screens adopt B in later slices.
