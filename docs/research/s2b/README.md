# S2b shell captures

The real screens with the shell of [ADR-0091](../../decisions/0091-bento-app-shell.md), captured from the built binary with the demo seed of `site/scripts/screenshots.mjs` (invented data, a simulated bank): 1440x900 (1x) and 390x844 (2x), light and dark. axe (the WCAG and best-practice tags of `web/e2e/accessibility.spec.ts`) reported no violation and no page scrolled sideways on any of them.

Recaptured after the PR review (C-UI-S2B-2, C-UI-S2B-3): the top bar sits beside the page title on every page, never in a row of its own; on a phone the h1 comes first, then the compact pill and the area's pages row.

| File | Shows |
| --- | --- |
| `month-*` | the month (still the landing page until the Home slice; its h1 is the month stepper, restyled in S3) |
| `accounts-*`, `transactions-*` | the top bar beside the h1 (desktop), the avatar beside it and the pill under the description (phone) |
| `matches-*`, `suggestions-*` | Review current, with the Review pages row under the title and its count on the Payment matches segment |
| `settings-*` | Settings at the rail's foot, with the Settings pages row (on a phone it fades at the edge and scrolls) |
| `design-*` | `/design`, whose `PageHeader` holds the title, description and actions only |
| `more-sheet-390-*` | the More sheet on a phone, Outlook current: one row style, area icons on the group headings |
| `more-focus-390-*` | focus back on More after the sheet closes: a rounded, inset ring |
| `avatar-menu-*` | the avatar menu: account pages, theme choice, sign out |
| `pill-stale-*`, `pill-oldbank-*`, `pill-unknown-*`, `pill-failed-*` | FreshnessPill states on Accounts: one bank stale, an old bank date (leads with "Bank date 2026-10-01"), a bank date that is missing ("Bank date unknown", stale tone) and a failed refresh. **Simulated**: the browser's `GET /bank-connections` response is rewritten for these captures, so the Accounts card itself still says "Up to date". |
