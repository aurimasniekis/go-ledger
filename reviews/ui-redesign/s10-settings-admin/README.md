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
- One column below `lg`, two from `lg`, three from `xl`.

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

## S10b

### Build order

| # | Change | Where |
|---|---|---|
| 1 | `Records` (a table from `lg`, blocks below it) and `Pairs` | shared component (mock: `src/ui.tsx`) |
| 2 | Decision settings on one card with three segments | `features/decision-settings/` |
| 3 | Bank applications table, detail Sheet, add and change Sheet | `features/bank-applications/` |
| 4 | Exchange rates tiles and table | `features/rates/rates-page.tsx` |

No table scrolls sideways. Row actions are at most one button plus a `⋯` menu. Every form opens in the Sheet with the sticky footer.

### Decision settings

Captures: `decisions-*`, `sheet-provider-*`, `sheet-task-*`, `sheet-consent-*`.

- One card with a SegmentedControl: Providers, Tasks, Consents. No counts on the segments. Keep the choice in the address (`?tab=tasks`), so Back works and a link can open a tab.
- "Optional model suggestions never change a bank fact, a match or a payment." is the page description and always visible.
- Height at 1440: every tab fits in one 900 px screen (the limit was 1500 px).

| Tab | Columns | Row actions |
|---|---|---|
| Providers | Provider (OpenRouter also shows its allowed upstreams), API key, Where it comes from, Chosen by | Edit, or Add key; ⋯ Clear stored key, Reset to defaults |
| Tasks | Task, State, Asks (route, then fallback), Sends (fields and consent), Limits | Edit; ⋯ Reset to defaults |
| Consents | Consent, May send, Granted, State | Revoke, on active ones |

- **API key** says "Key set" and when it was written, "Set outside Ledger", "No key", or "Key unreadable". Clear is left out of the menu when the key is not stored here.
- **Chosen by** counts a task's main route and its fallbacks.
- **Sends** comes from `effective_fields_by_route`. If the server doesn't report it, say "Fields sent: unknown", as today; never guess.
- **Consent that doesn't cover a field** is an amber flag that names the field, because the run is refused.
- Field and task names are shown in words. The consent statement keeps its exact pinned text, identifiers included, so its version stays 1.
- Task Sheet groups: Where it asks, What it sends, Limits, Without review (categorisation only). A pinned member is a text well with its source chip.
- A failed apply shows one band above the card. It says that no decision task runs.
- Read-only: the band names `integrations:write`; the action column goes away.

### Bank applications

Captures: `bank-applications-*`, `sheet-application-*`.

- Columns: Name (opens the detail Sheet), Kind (mode, with the environment under it), State, Private key, Used by, Comes from, ⋯.
- ⋯ holds Change, Replace key, Disable or Enable, Delete. Replace key opens the change Sheet at the key field. Delete is off while connections use the application, and says why in the menu. An application from the configuration has no menu.
- "Used by" is shown only when the connection list is complete, as today; until then "Counting…".
- The detail Sheet has what the table leaves out: application id, API address, public key fingerprint, what the mode reaches.
- Mode and environment are always two separate facts. "Neither means sandbox" stays in the form, the detail Sheet and the disclosure under the table.
- Problems get a band above the table and a flag in the row:

| Problem | Flag in the row |
|---|---|
| `name_conflict` | Not in use |
| `adoption_refused` | Not in use (same look; its band keeps today's text) |
| unreadable key | Cannot be used, and Unreadable at the key |

### Exchange rates

Captures: `rates-*`.

- Four tiles from `GET /rates/status`: Provider, Last refresh, Reporting currency, Stale after. The last one always says "A stale rate is never used in a converted total".
- Table: Pair, Rate (with "was" for a revised one), Rate date, Retrieved, Source, Freshness. Rates are the server's text, never turned into a number.
- A current rate says Current with a neutral tick. A stale one has an amber flag and the reason.
- No count of stale rates: the list is paged, so a count would be partial.
- **Failed refresh** (`rates-stale-*`): an amber band with the reason. The Last refresh tile shows the last one that worked.
- **Provider off** (`rates-off-*`): a neutral band that links to Exchange-rate provider. Refresh now is off but stays focusable.
- Without `rates:write` there is no Refresh button. There is no read-only band, since nothing else here can be changed.
- The results of Refresh now (done, partial, asked too soon, already running) keep today's wording, in a band in the same place.
