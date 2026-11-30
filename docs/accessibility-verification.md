# Accessibility verification

Exact results of the automated accessibility run (U2). The method, the fixes, the limits and the manual checklist are in [accessibility.md](accessibility.md).

## Automated run

| Item | Value |
| --- | --- |
| Code tested | commit `6223d02` (this docs file was added after it) |
| axe-core | 4.14.1 (via `@axe-core/playwright`) |
| Playwright | 1.65.1 |
| Browser | Chromium, the build Playwright installs; Chromium only |
| axe tags | wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, best-practice; no allow-list |
| Command | `make e2e` (builds the binary, then `pnpm test:e2e` in `web/`) |
| Exit code | 0 (95 passed in the whole e2e suite when this run was made; later runs have more tests, see the final verification report; 17 are `web/e2e/accessibility.spec.ts`) |
| Where it ran | **locally** on 2026-11-29. CI runs the same command in the `e2e` job of `.github/workflows/ci.yml`; no CI run result is recorded here, check that job on the pull request |

## Result per screen and mode

Each cell: zero axe violations, the screen showed its loaded data, and (320 and 640 px) no horizontal page scroll. All cells passed.

| Screen | light | dark | reduced motion (light, dark) | 320 px (light, dark) | "200% zoom", 640 px (light, dark) |
| --- | --- | --- | --- | --- | --- |
| sign-in | pass | pass | pass, pass | pass, pass | pass, pass |
| monthly view | pass | pass | pass, pass | pass, pass | pass, pass |
| outlook | pass | pass | pass, pass | pass, pass | pass, pass |
| payment matches | pass | pass | pass, pass | pass, pass | pass, pass |
| accounts (TXN-UI) | pass | pass | pass, pass | pass, pass | pass, pass |
| transactions (TXN-UI) | pass | pass | pass, pass | pass, pass | pass, pass |
| commitments | pass | pass | pass, pass | pass, pass | pass, pass |
| new commitment | pass | pass | pass, pass | pass, pass | pass, pass |
| bank connections | pass | pass | pass, pass | pass, pass | pass, pass |
| settings | pass | pass | pass, pass | pass, pass | pass, pass |
| deployment settings | pass | pass | pass, pass | pass, pass | pass, pass |
| rules list (empty state) | pass | pass | pass, pass | pass, pass | pass, pass |

Findings from this run: enabling best-practice rules reported `heading-order` on payment matches (the card title was an h3 directly under the h1); fixed (h2) and re-run clean. Earlier findings are in accessibility.md.

The accounts and transactions rows were added with the accounts and transactions screens (ADR-0083): `make e2e` exited 0 with 105 tests passed on that branch, including these two screens in all eight modes of `accessibility.spec.ts` (real binary, simulated bank) and `web/e2e/transactions.spec.ts` (stubbed API: states, redaction, keyboard-only journey, reflow at 320 px, 640 px and 320 px with 200% text). The deferred monthly view and the carried-in monthly view (A11Y-DEF) were added to the same spec: a plan is saved in the setup for the Gym payment, the next month shows its moved summary and the month after lists it under "Carried in from earlier months". Both are scanned in all eight modes with the same rules. `make e2e` exited 0 with 113 tests passed on that branch; these two screens have no row in the table above, and the result is that run's, not a table entry. The detail pages (balance history, transaction detail) are scanned in `transactions.spec.ts` only, in the default size and mode. The other rows keep the results of the run described above.

## Limits of these results

- Reduced motion is Playwright emulation: the run asserts the media query matches and no infinite animation runs. It is not a check of the OS setting.
- "200% zoom" is a 640 px viewport, not a browser zoom; 200% text-only resize and 400% zoom are covered only by the 320 px runs.
- The rules screen is scanned in its empty state (no rules are seeded); its internals are not scanned.
- Gaps (dialogs, error, offline, stale and empty states, account, TOTP and token pages, other admin pages, suggestions page, focus-ring styling) are listed in accessibility.md.

## Manual keyboard and screen-reader checks

**Not run.** A person has not performed any of them; every row in the results table of accessibility.md reads "not run". Nothing is inferred from the automated run.
