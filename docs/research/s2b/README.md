# S2b shell captures

The real screens with the shell of [ADR-0091](../../decisions/0091-bento-app-shell.md), captured from the built binary with the demo seed of `site/scripts/screenshots.mjs` (invented data, a simulated bank): 1440x900 and 390x844, light and dark. axe (the WCAG and best-practice tags of `web/e2e/accessibility.spec.ts`) reported no violation and no page scrolled sideways on any of them.

| File | Shows |
| --- | --- |
| `month-*` | the month (still the landing page until the Home slice): rail or tab bar, the tools row above a page without a `PageHeader` |
| `accounts-*`, `transactions-*` | Accounts and Transactions current in the rail and the tab bar |
| `matches-*` | Review current, with its count and the Review pages row |
| `settings-*` | Settings at the rail's foot, with the Settings pages row |
| `design-*` | `/design`, whose `PageHeader` hosts the tools on the title row (desktop) and the compact pill (phones), as spec v2 3.1 and 3.2 draw them |
| `more-sheet-390-*` | the More sheet on a phone, Outlook current |
| `avatar-menu-*` | the avatar menu: account pages, theme choice, sign out |
