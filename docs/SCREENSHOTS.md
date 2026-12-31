# Documentation screenshots

Inventory of the images on the documentation site ([ADR-0086](decisions/0086-documentation-site.md)). Every image is the real UI, captured by `site/scripts/screenshots.mjs` (`make docs-screenshots`) from the offline end-to-end harness: the real binary, a throwaway database and a simulated bank with invented data. Desktop images are 1100 CSS pixels wide and the `-mobile` ones 390, both captured at 2x and clipped to the content height. The `-hero` images are landscape 16:10 crops: 1440x900 CSS pixels at 2x, not clipped. The outlook, matches, commitments and transactions are shown only in this form, apart from `outlook-stretches`, one section of the outlook; the monthly view and the previous month also exist as full-page captures (`month`, `month-past`, 1100 px wide, clipped to the content), which the crops link to. The monthly view's crop starts at its status filter pills (the frame scrolls there), with its overdue, upcoming and paid rows in view. The previous month's page is too short to scroll the pills to the top of the frame, so its frame scrolls to the end of the page instead and shows its last rows. The others have no frame and show the top of the page. The README, the home page and the guide galleries line up on the 16:10 form. Each exists as `<name>-light.webp` and `<name>-dark.webp` in `site/public/screenshots`. `site/scripts/check-shots.mjs` runs in `pnpm build` and fails when this table and the pages disagree. After a refresh, review the changed images and restore any whose content did not change, so history records only real UI changes. Each image on the site opens the full-size image of the current theme. The seeded bank balance is dated three days before the capture (the harness's `JOURNEY_BALANCE_DATE`, set by the script). Overdue and deferred rows: a commitment made now cannot have an overdue occurrence (an unpaid occurrence due before its commitment was created is "Not recorded", ADR-0042), so the script dates the creation of two last-month commitments (hosting and insurance) back to the start of last month directly in the throwaway database, then plans a later date for the hosting through the deferral API. The product has no way to do that and gains none (ADR-0086). Expected income: the script records an invented salary paid in two parts, whose first part is a payment of the day it runs, and a second income, so the month, the outlook and the Expected income list show them. The script also runs an axe audit on every screen it captures and fails on a violation.

| Name | Shows | Route | Status |
| --- | --- | --- | --- |
| `sign-in` | Sign-in screen | `/sign-in` | current |
| `sign-in-mobile` | Sign-in at 390 px | `/sign-in` | current |
| `month` | Monthly view, full page (the link target of the crop) | `/month` | current |
| `month-hero` | Monthly view at 1440x900 (landscape crop from the status pills: overdue, upcoming and paid rows) | `/month` | current |
| `month-past` | Previous month, full page | `/month` | current |
| `month-past-hero` | Previous month at 1440x900 (the end of the page: its last rows) | `/month` | current |
| `month-mobile` | Monthly view at 390 px (its rows, from the first occurrence row through the last) | `/month` | current |
| `outlook-hero` | Outlook at 1440x900 | `/outlook` | current |
| `outlook-stretches` | The outlook's stretches from salary to salary (that section only) | `/outlook` | current |
| `matches-hero` | Payment matches at 1440x900 | `/matches` | current |
| `commitments-hero` | Commitments list at 1440x900 | `/commitments` | current |
| `income` | Expected income: the list | `/commitments/income` | current |
| `income-new` | A salary paid in parts, filled in and not saved | `/commitments/income/new` | current |
| `commitment-new` | New commitment form | `/commitments/new` | current |
| `accounts` | Accounts grouped by purpose, with the banks and what counts in Balance | `/accounts` | current |
| `transactions-hero` | Bank transactions at 1440x900: invented payments with logos, categories and labels, one selected with its panel | `/transactions` | current |
| `connections` | Bank connections | `/connections` | current |
| `merchants` | Merchants with their logos and categories | `/merchants` | current |
| `organisation` | Categories, labels and buckets: the categories in their groups | `/organisation` | current |
| `rates` | Exchange rates (provider off) | `/settings/exchange-rates` | current |
| `settings` | Settings: the list of pages in five groups | `/settings` | current |
| `suggestions` | Suggestions and alerts (empty state) | `/suggestions` | current |
| `rules` | Matching rules (empty) | `/admin/rules` | current |
| `security` | Account security (two-factor) | `/account/security` | current |
