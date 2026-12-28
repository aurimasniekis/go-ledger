# Ledger UI visual directions (draft, not for merge)

Three high-fidelity visual directions for the redesigned Home, Accounts and Transactions screens, so one can be picked
before any implementation starts. This is a static prototype: plain HTML strings rendered by a small script, Tailwind CSS
v4, lucide icons and Inter. It is not part of the app build and ships nothing.

**Demo data only.** Every bank, account, payee and amount is invented (`src/data.js`): "Example Bank" and "North Bank",
an "Everyday account", EUR plus one GBP account to show multi-currency handling. "Today" is fixed at 2026-11-18 so the
month has paid, due and overdue items. Money in/out and account kinds (current, savings, credit) are mocked: the API does
not return them yet.

## Contact sheets

Each sheet shows Home, Accounts and Transactions at 1440x900 and 390x844, light and dark.

| Direction | Sheet |
| --- | --- |
| A · Ledger Desk | ![A](shots/sheet-a.webp) |
| B · Bento | ![B](shots/sheet-b.webp) |
| C · Structured hybrid (recommended) | ![C](shots/sheet-c.webp) |

The 36 single images are in `shots/<direction>-<screen>-<width>-<theme>.png`.

## What every direction keeps

- **Per-currency totals first.** EUR and GBP are never added. The one converted figure is labelled "converted, for
  reference", shows the rate and its date, and is smaller than the per-currency figures.
- **Freshness and the bank's date side by side.** Every balance shows our fetch state (Fresh, Stale) and age, and,
  separately, the bank's own date. A stale bank is flagged in the shell, on the balance and in Needs attention.
- **Never "safe to spend".** The only comparison is "Balance minus still due", the same weight as its neighbours, always
  next to "Recorded commitments only. Not a forecast, and not money that is safe to spend."
- **Bank facts apart from your changes.** Bank text is shown verbatim (monospace). A category you changed is violet,
  dashed and has a pen icon; a manually recorded payment says "Recorded by you" with a hand icon; a suggested match is a
  dashed outline that asks a question ("Review: Server hosting?"). Money direction is not colour-coded as good or bad:
  outgoing amounts carry a minus sign, only incoming ones are tinted.
- **Savings as its own group** (current, savings, credit) on Home and Accounts, and **money in / money out this month**
  per currency with the change from last month (own-account transfers excluded).
- **Contrast.** Every render passes axe-core's colour-contrast rule in both themes (0 violations reported; elements axe
  could not decide were not reviewed by hand).

## A · Ledger Desk

**Idea.** The closest relative of the sibling apps (same Night Owl tokens and shell): a 224 px sidebar, a 48 px top bar, Night Owl dark first,
dense tables. Home opens with one KPI strip (EUR balance, GBP balance, money in, money out, still due, overdue), then
tables for accounts, the month and the latest transactions.

**Strengths.** Most information per screen; looks and behaves like the sibling apps, so the shell and table components
can be shared; cheapest to build from today's tokens. Very good for scanning and keyboard use.

**Risks.** Closest to the current UI, which reads like an admin tool: the balance is one cell among six, not the hero. Little
visual hierarchy between "what is my balance" and everything else. On phones the strip becomes six small tiles.

## B · Bento

**Idea.** Cards with big numerals and soft surfaces, as in the bento dashboard references: an icon rail, a hero balance
card with a 30-day chart, money in/out cards with weekly bars, a month progress card, then cards for upcoming payments,
accounts by kind and latest transactions. Phones get a bottom tab bar.

**Strengths.** Answers "what is my balance?" instantly and looks the most consumer-polished. Strong first impression;
the big numbers read well on phones.

**Risks.** Lowest density: Home needs scrolling for attention items and the outlook. Departs from the design system
(16 px radii, shadows, a separate blue palette, an icon rail with short labels), so the shared shell and tokens with the
other apps are lost and the change costs more. Big hero numbers invite reading the balance as "what I have to spend",
which needs the caveat to work harder. Transactions as a feed are slower to filter and compare than a table.

## C · Structured hybrid (recommended)

**Idea.** Keeps A's structure and Night Owl tokens, but gives the money the hierarchy B has. Home opens with a balance
tile (EUR and GBP side by side, each with a sparkline, freshness and bank date) and money in/out tiles; then accounts
grouped by kind (current, savings, credit) with group totals, monthly change, sparklines and per-account freshness, next
to Needs attention, the month progress and the outlook. Transactions is a table with count tabs ("Needs review 1") and a
detail panel that puts "What the bank reported" above "Your changes", with Undo.

**Strengths.** "What is my balance?" is answered in the first tile, and the second row answers "where is it and how fresh
is it?" without leaving Home. Grouped accounts with sparklines give the comfort of the grouped-accounts references while
staying a dense, scannable list. Same sidebar, tokens and table patterns as the sibling apps, so most components carry
over. The transaction detail panel makes the bank-versus-correction rule visible instead of explained.

**Risks.** Busier than B: Home has seven sections and needs care with spacing as real data grows (many accounts, three
or more currencies: the spec's "Balances" list tile applies). The detail panel needs xl widths; below that it becomes a
sheet. Like B it depends on new API fields (account kind, money in/out, attention counts).

**Recommendation: C.** It is the only direction that delivers both what the redesign asks for (a home with balances,
savings, transactions and upcoming payments; less like an admin tool) and what the product must keep (dense, honest, provenance
visible), while staying in the same family as the other apps. B's big-number hero and weekly bars are worth borrowing
for the phone Home if C feels too dense there.

## Run it

```sh
cd design/directions
pnpm install
pnpm dev                       # open the printed URL; ?d=a|b|c&s=home|accounts|transactions&theme=light|dark
node scripts/shoot.mjs <url>   # renders shots/*.png and checks colour contrast with axe-core
node scripts/contact-sheets.mjs
```

Playwright's Chromium must be installed (`pnpm exec playwright install chromium`).

## Not done here

- No interaction, focus states or keyboard behaviour is prototyped: these are static renders.
- Monthly view, Outlook, Payment matches and the other screens are not drawn; they would follow the chosen direction.
- Three or more currencies, many accounts, empty states and error states are not drawn.
- Forced-colours mode and 200 % text were not checked.

## Spec v2 (direction B)

The picked direction B, extended to the screens of the redesign spec v2: Home, Accounts, Account detail with the purpose control, Transactions, Monthly view and Matches. Open `?v=2&s=<screen>&theme=light|dark` with `s` one of home, accounts, account, transactions, month, matches. `node scripts/shoot-v2.mjs <outDir> [baseURL] [filter]` renders each screen at 1440x900 and 390x844 in both themes and runs the axe colour-contrast rule. Demo data only, in `src/v2/data.js`.
