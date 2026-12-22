# ADR-0109: Decision settings, Bank applications and Exchange rates on the Bento shell

Status: accepted. Slice S10b of the UI redesign, after [ADR-0108](0108-settings-screens-bento.md). It changes the layout of `/settings/decisions`, `/admin/bank-applications` and `/rates`. No API, grant, write, re-authentication or consent statement changes: they stay as [ADR-0060](0060-decision-provider-layer.md), [ADR-0066](0066-runtime-settings-api.md) and [ADR-0048](0048-rates-api-ui-metrics-readiness.md) decided them. Users, Roles and API tokens follow in S10c.

## Context

Decision settings was one page with every provider, task and consent open as a form, about seven screens tall. Bank applications was a list of cards that repeated the same explanations. Exchange rates was three grey panels above a table that scrolled sideways on a phone.

## Decision

1. **Records.** `components/records.tsx` shows a list as a table from lg and as blocks below it. Only one of the two is in the document, so nothing is read twice and no table scrolls sideways. A row has at most one button and a ⋯ menu. A healthy state is a neutral tick with words; colour is for exceptions.
2. **Every form is in the Sheet** with the footer of ADR-0108. `lib/sheet-form.ts` holds what the forms of a versioned object share: the form is about the object it was opened with, so a save over someone else's change is refused instead of quietly winning; after a refusal the latest values are taken over and only what the person changed stays; a refusal that names fields focuses the first of them. A closed sheet drops its edits, as before.
3. **Decision settings** is one card with three segments (Providers, Tasks, Consents). The segment is in the address (`?tab=tasks`), so Back and a link work. A task row says what it sends, only from the server's `effective_fields_by_route`, and whether the active consent covers it. A fallback route that sends other fields, or whose provider has no consent, has its own line. Without the server's list the row says "Fields sent: unknown". A task that is off sends nothing and is not flagged. The source of every member stays available in the sheet ("Where each value comes from").
4. **Bank applications** is a table whose name opens a sheet with everything about one application. An application that cannot be used never reads as enabled: it says "Not in use" or "Cannot be used", and a band above the table says why. "Used by" is a number only once every page of the connection list has been read; until then Delete stays off. App mode and developer mode are explained in the form, the details and a disclosure, each with "neither means sandbox".
5. **Exchange rates** has four tiles from `GET /rates/status` and the cached rates. "Last refresh" is the last one that fully worked since Ledger started; a failed one is a band with the server's reason. A stale rate gives the server's reason ("Not retrieved recently", "Rate date too old"), not an age worked out here. There is no count of stale rates, since the list is paged. Rates stay the server's text.
6. **Reading without the write grant.** Decision settings and Bank applications say so in a band and offer no control that writes; the same sheets open as text. Exchange rates has only the Refresh now button to lose, so it has no band.

## Consequences

- New: `components/records.tsx`, `components/form-parts.tsx`, `lib/sheet-form.ts`. A ⋯ menu taller than the screen now scrolls (200 % text on a phone).
- `e2e/settings-screens.ts` checks every state of a screen in one call: axe and no sideways scrolling at 1440x900 and 390x844 in both themes, and reflow at 320 px with 200 % text.
- Tests: `records.test.tsx`, `decision-settings.test.tsx`, `bank-applications.test.tsx`, `rates-page.test.tsx`; `e2e/decision-settings.spec.ts`, `e2e/bank-applications.spec.ts`, `e2e/signin-integrations.spec.ts` and `e2e/rates.spec.ts`. `DECISION_SHOTS_DIR`, `APPLICATION_SHOTS_DIR` and `RATES_SHOTS_DIR` receive captures.

## Limits

- Closing a sheet with edits drops them without asking; the leave guard covers the settings group pages only.
- The time of the last refresh is lost when Ledger restarts, because the server keeps it in memory. The tile says "None yet" and "since Ledger started".
- What the Enable Banking Control Panel shows to compare the key's fingerprint with is not known, so the screen does not claim that it can be compared.
