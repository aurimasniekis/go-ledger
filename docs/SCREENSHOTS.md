# Documentation screenshots

Inventory of the images on the documentation site ([ADR-0086](decisions/0086-documentation-site.md)). Every image is the real UI, captured by `site/scripts/screenshots.mjs` (`make docs-screenshots`) from the offline end-to-end harness: the real binary, a throwaway database and a simulated bank with invented data. Desktop images are 1100 CSS pixels wide and the `-mobile` ones 390, both captured at 2x and clipped to the content height. Each exists as `<name>-light.webp` and `<name>-dark.webp` in `site/public/screenshots`. `site/scripts/check-shots.mjs` runs in `pnpm build` and fails when this table and the pages disagree. After a refresh, review the changed images and restore any whose content did not change, so history records only real UI changes. Each image on the site opens the full-size image of the current theme. The seeded bank balance is dated three days before the capture (the harness's `JOURNEY_BALANCE_DATE`, set by the script). The outlook keeps the "due before the commitment was created" notice, which its caption explains (the sample commitments are recorded after their first due dates). Overdue and deferred rows: a commitment made now cannot have an overdue occurrence (an unpaid occurrence due before its commitment was created is "Not recorded", ADR-0042), so the script dates the creation of two last-month commitments (hosting and insurance) back to the start of last month directly in the throwaway database, then plans a later date for the hosting through the deferral API. The product has no way to do that and gains none (ADR-0086). The script also runs an axe audit on every screen it captures and fails on a violation.

| Name | Shows | Route | Status |
| --- | --- | --- | --- |
| `sign-in` | Sign-in screen | `/sign-in` | current |
| `sign-in-mobile` | Sign-in at 390 px | `/sign-in` | current |
| `month` | Monthly view (next month: one paid by hand, two upcoming, one overdue hosting carried in by a plan) | `/month` | current |
| `month-past` | Monthly view (previous month: bank-matched rent, an overdue and deferred hosting, an overdue insurance premium) | `/month` | current |
| `month-mobile` | Monthly view at 390 px | `/month` | current |
| `outlook` | Outlook against recorded commitments (through next month: overdue, upcoming and deferred-in amounts) | `/outlook` | current |
| `matches` | Payment matches review queue | `/matches` | current |
| `commitments` | Commitments list | `/commitments` | current |
| `commitment-new` | New commitment form | `/commitments/new` | current |
| `accounts` | Imported accounts | `/accounts` | current |
| `transactions` | Bank transactions | `/transactions` | current |
| `connections` | Bank connections | `/connections` | current |
| `merchants` | Merchants (empty state) | `/merchants` | current |
| `organisation` | Categories, labels and buckets (empty state) | `/organisation` | current |
| `rates` | Exchange rates (provider off) | `/rates` | current |
| `settings` | Settings groups | `/admin/settings` | current |
| `suggestions` | Suggestions and alerts (empty state) | `/suggestions` | current |
| `rules` | Matching rules (empty) | `/admin/rules` | current |
| `security` | Account security (two-factor) | `/account/security` | current |
