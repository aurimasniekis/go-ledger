# ADR-0109: Decision settings, Bank applications and Exchange rates on the Bento shell

Status: accepted. Slice S10b of the UI redesign, after [ADR-0108](0108-settings-screens-bento.md). It changes the layout of `/settings/decisions`, `/admin/bank-applications` and `/rates`. No API, grant, write, re-authentication or consent statement changes: they stay as [ADR-0060](0060-decision-provider-layer.md), [ADR-0066](0066-runtime-settings-api.md) and [ADR-0048](0048-rates-api-ui-metrics-readiness.md) decided them. Users, Roles and API tokens follow in S10c.

## Context

Decision settings was one page with every provider, task and consent open as a form, about seven screens tall. Bank applications was a list of cards that repeated the same explanations. Exchange rates was three grey panels above a table that scrolled sideways on a phone.

## Decision

1. **Records.** `components/records.tsx` shows a list as a table from lg and as blocks below it. Only one of the two is in the document, so nothing is read twice and no table scrolls sideways. A row has at most one button and a ⋯ menu. A healthy state is a neutral tick with words; colour is for exceptions.
2. **Every form is in the Sheet** with the footer of ADR-0108. `lib/sheet-form.tsx` (`useSheetForm`) holds what these forms share:
   - **The version.** The form is about the object it was opened with, so a save over someone else's change is refused instead of quietly winning. After a refusal the latest object is taken over once; a later reload waits for the next refusal.
   - **What both sides changed.** A member the person did not touch takes the server's value. One that only they changed keeps their value. Where both changed one, the form takes the server's value and keeps theirs beside it, with "Use mine". A set of names (the fields a task sends) is merged name by name, so a name either side removed does not come back; when one of the sets is empty, which means the provider's default, it is treated as a value both changed. The form lists every member that changed elsewhere, with its old and new value. A typed key stays, and the list says when the key was written elsewhere meanwhile. So a second save never undoes a change the person has not seen.
   - **Closing.** A Sheet with unsaved changes asks "Close without saving?" on its close button, Escape, a click outside and in-app navigation, Back and another segment included; reload and closing the tab use the browser's prompt. Keep editing has the focus, is what Escape means, and returns to the field. Without changes, after a save and on Cancel it closes at once. The save itself is let through to the identity provider, as on the group pages (ADR-0108).
   - A refusal that names fields focuses the first of them.
3. **Decision settings** is one card with three segments (Providers, Tasks, Consents). The segment is in the address (`?tab=tasks`), so Back and a link work. A task row says what it sends, only from the server's `effective_fields_by_route`, and whether the active consent covers it. A fallback route that sends other fields, or whose provider has no consent, has its own line. Without the server's list the row says "Fields sent: unknown". A task that is off sends nothing and is not flagged. When the consents could not be read again, no row says that a consent covers it or is missing. Every segment says which of the data it is built from could not be refreshed, also when that data belongs to another segment or to the band above the card. The source of every member stays available in the sheet ("Where each value comes from").
4. **Bank applications** is a table whose name opens a sheet with everything about one application. An application that cannot be used never reads as enabled: it says "Not in use" or "Cannot be used", and a band above the table says why. "Used by" is a number only once every page of the connection list has been read; until then Delete stays off. The menu says why under it, and the item still takes focus so that the reason can be reached by keyboard. App mode and developer mode are explained in the form, the details and a disclosure, each with "neither means sandbox".
5. **Exchange rates** has four tiles from `GET /rates/status` and the cached rates. "Last refresh" is the last one that fully worked since Ledger started; a failed one is a band with the server's reason. A stale rate gives the server's reason ("Not retrieved recently", "Rate date too old"), not an age worked out here. There is no count of stale rates, since the list is paged. Rates stay the server's text.
6. **Reading without the write grant.** Decision settings and Bank applications say so in a band and offer no control that writes; the same sheets open as text. Exchange rates has only the Refresh now button to lose, so it has no band.

## Consequences

- New: `components/records.tsx`, `components/form-parts.tsx`, `lib/sheet-form.tsx`; the leave guard moved to `components/leave-guard.tsx` with the question of the Sheets beside it. A ⋯ menu taller than the screen now scrolls (200 % text on a phone).
- `e2e/settings-screens.ts` checks every state of a screen in one call: axe and no sideways scrolling at 1440x900 and 390x844 in both themes, and reflow at 320 px with 200 % text. It also checks an open menu or question: the box and every word in it are on the screen.
- Tests: `sheet-form.test.tsx`, `records.test.tsx`, `decision-settings.test.tsx`, `bank-applications.test.tsx`, `rates-page.test.tsx`; `e2e/decision-settings.spec.ts`, `e2e/bank-applications.spec.ts`, `e2e/signin-integrations.spec.ts` and `e2e/rates.spec.ts`. `DECISION_SHOTS_DIR`, `APPLICATION_SHOTS_DIR` and `RATES_SHOTS_DIR` receive captures.

## Limits

- The commitment page uses the same rule outside a Sheet (`features/commitments/conflict.ts`): its edit form, and the End, Undo and Delete actions, name the version the person was looking at. The edit form follows the server while nothing is typed; the dialogs keep the version they were opened on until a refusal.
- Only the four forms of these screens ask before closing. The other forms in Sheets still drop their edits, and follow in a task of their own.
- The time of the last refresh is lost when Ledger restarts, because the server keeps it in memory. The tile says "None yet" and "since Ledger started".
- What the Enable Banking Control Panel shows to compare the key's fingerprint with is not known, so the screen does not claim that it can be compared.
