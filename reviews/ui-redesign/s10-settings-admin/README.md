# S10 Settings and admin: mocks and build spec

Decisions behind it: C-S10-UI, C-S10-UI-3a, C-S10-SESS-1. Nothing here reopens them. All data is synthetic.

- `captures/`: every screen at 1440x900 and 390x844, light and dark. `-full` is the whole page, `-end` is scrolled to its end, `320-200` is a 320 px phone at 200% text.
- `html/`: the same screens as static HTML and Tailwind. Open one in a browser; add `?theme=dark` for dark. The font loads after `pnpm install` in `web/`.
- `src/`: what the mocks are made of: the real shell and tokens with mock pages. Class names can be copied. `metrics.json` has the measured heights and overflows.

Build in this order: **S10a**, then S10b, then S10c. S10a holds the shared pieces the others use.

## S10a

### Build order

| # | Change | Where |
|---|---|---|
| 1 | Sticky action footer in the shared Sheet | `components/sheet.tsx` |
| 2 | Decision settings joins the row; one active pill | `components/shell/nav-model.ts`, `components/shell/navigation.tsx` |
| 3 | `SourceChip`, `SettingRow`, `ValueWell`, `UnsavedBar`, read-only band | `features/settings/shared.tsx` (mock: `src/ui.tsx`) |
| 4 | Group pages, with a `section` per member in the registry | `features/settings/group-page.tsx`, `registry.ts` |
| 5 | Settings index and Deployment | `features/settings/settings-pages.tsx` |
| 6 | Purposes | `features/settings/purposes-page.tsx` |

### Shared Sheet footer

Captures: `sheet-secret-*`.

- New `footer` prop. Buttons sit in it, primary last. The form wraps body and footer, so Enter still submits.
- From `lg`: header and footer stay, the body scrolls. Below `lg`: the sheet scrolls as one, the header scrolls away (C-UI-SH-1), and only the footer sticks. Its buttons share the width equally.
- The footer is in the flow (`sticky`, not `fixed`), so the last field always scrolls clear of it.
- A sheet without `footer` looks as it does today.

### Settings pages row

Order: Runtime settings, Purposes, Bank applications, Exchange rates, Decision settings, Users, Roles, All API tokens.

- Add `{ to: '/settings/decisions', label: 'Decision settings', visible: can('integrations:read') }` after Exchange rates.
- Exactly one pill is active. Two causes to fix:
  - `pageCurrent` treats `/settings/decisions` as Runtime settings. Drop that line.
  - The router's `Link` sets its own `aria-current` on a prefix match, so on Purposes a screen reader hears two current pages. Pass `activeOptions={{ exact: true }}`.
- Group pages and Deployment keep Runtime settings active.

### Settings index

Captures: `index-*`, `index-exceptions-*`.

Three cards and a Deployment row. Every row is one link: icon, name, one line of help, chevron.

| Card | Rows, in order |
|---|---|
| Money and banks | Reporting, Purposes, Banking, Bank applications, Exchange rates, Exchange-rate provider |
| People and access | Users, Roles, Sign-in and sessions, Single sign-on, All API tokens |
| Automation and integrations | Decision settings, Merchant enrichment, Alerts, Pulse events, MCP server, Logging |

- **Meta** (right of the name; on its own line under 24rem of card): "Changed <date>" from `updated_at` in `GET /settings`; "Refreshed <when>" for Exchange rates from `GET /rates/status`. Purposes, Bank applications, Decision settings, Users, Roles and All API tokens have no meta. No counts anywhere, no count endpoints.
- **Exceptions only.** A healthy row says nothing about its state. The flags are:

| Flag | When |
|---|---|
| Some values pinned (neutral, lock) | `pinned` is not empty |
| Not applied (red) | `apply_state` failed; also a band above the cards with a link to the group |
| Restart needed (amber) | `apply_state` asks for a restart |
| Last refresh failed (red) | `GET /rates/status` reports a failure |

- The runtime group `rates` is called **Exchange-rate provider**, so it no longer shares a name with the Exchange rates page.
- Rows a person can't read are left out; a card with no rows is left out.
- One column below `lg`, three from `xl`.

### Group pages

Captures: `group-*`. Ten groups, one layout.

**Page.** Breadcrumb to Settings; the title is the group's name without the word "settings". Members sit in cards by `section` (`SECTIONS` in `src/settings-data.ts`). A side column (below the fields on a phone) holds Status, Reset stored values and "Where values come from".

**Row.** Label and hint, control, source chip. Three columns from 46rem of card, stacked below. Short values (numbers, durations, choices) get a short control; addresses and text get the full one.

**Source chip, on every value:**

| Source | Chip |
|---|---|
| `api` | Stored here (dashed violet, pen: a change someone made) |
| `flag`, `environment`, `dotenv`, `yaml`, `file` | Pinned · Environment, and so on (solid, lock) |
| `default`, `captured` | Default / Captured at first start (quiet outline) |

- A pinned value is text in a quiet well, not a greyed input, so it stays readable. Its hint names the variable or key that sets it.
- A secret shows only Set or Not set and when it was written. Replace and Add open the Sheet. Clear asks first.
- "Sensitive." in the hint means saving asks for a recent sign-in, as today.

**Unsaved changes** (`group-banking-unsaved-*`):

- A changed row gets a bar on its left edge and "Unsaved · was 1h · Undo" under the control. It isn't colour alone.
- The bar "N unsaved changes · Discard · Save changes" is `position: sticky` and the last thing in the form column, so its height is reserved. Measured: it never overlaps the last field, at any of the three sizes. On a phone it sits above the tab bar; the button there reads "Save" and keeps "Save changes" as its accessible name.
- N counts changed members. Undoing the last one removes the bar.
- Leaving with changes keeps today's guard.

**Invalid** (`group-banking-invalid-*`): the message is under the field, and the bar says "1 value needs fixing before you can save". Save stays enabled and moves focus to the first problem.

**Read-only** (`group-banking-readonly-*`): a band says "You can read these settings but not change them. Changing needs the settings:write grant." Every value is a well. No Reset, no bar.

**Failed apply** (`group-pulse-failed-*`): a red band with the reason code and the repair, plus "Not applied" in Status.

**Sign-in groups** keep every guard they have today: the last-way-in check, the four rotation steps (now a disclosure under Client credentials), recovery help and re-authentication.

### Purposes

Captures: `purposes-*`. Two cards: "Can count in Balance" with a switch per purpose, and "Money owed, never counted". Each switch says Counts or Not counted in words, saves at once and can be undone. "Set by you" marks a purpose that differs from the default. It stays under `settings:write`; without it the switches become the words alone.

### Deployment

Captures: `deployment-*`. One table in four labelled sections with a "Find a key" filter; a list on a phone. A secret or a path to one reads "Set, not shown". The chips here have no lock, since every key is configuration.

### States to test

Loading, load error with retry, 409 conflict (keep what was typed, show the newer value), refused save, and a session that ends mid-edit keep their current behaviour and components. They aren't mocked.
