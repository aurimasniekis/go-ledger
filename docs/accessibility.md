# Accessibility: automated checks and manual record (U2)

Target: WCAG 2.2 level AA for the core journey. This page records what is checked by a tool on every CI run, what was fixed, what only a person can check, and the **results of those manual checks, which have not been run yet**.

## Automated checks (run in CI)

`web/e2e/accessibility.spec.ts` runs axe-core (`@axe-core/playwright`; tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa **and** best-practice, so landmark, region and heading rules run too) in Chromium against the real binary with its embedded UI and a simulated bank (nothing is stubbed, nothing reaches a live bank). It runs with `make e2e`, which the `e2e` job in `.github/workflows/ci.yml` already runs. There is no allow-list: any violation fails the test.

Screens: sign-in; monthly view; monthly view with a deferred occurrence (the Gym occurrence of next month, planned into the month after, on its 3rd); monthly view with the carried-in occurrence (the same Gym payment, listed in the month after); outlook; payment matches; accounts; transactions; commitments; new commitment; bank connections; settings index; deployment settings; rules list (axe only, its internals belong to X2e). Before the scans the spec connects the simulated bank, imports, records three commitments (the Gym one with a saved plan) and runs matching. Each screen is then required to show something only loaded data shows (for example the Rent commitment, an account on the outlook, a match card for Server hosting, the Example Bank connection) before it is audited, so a skeleton, error or empty screen fails instead of passing axe.

`web/e2e/signin.spec.ts` runs the same axe rules on every state of sign-in, the recovery-link page and "Page not found" at 390 px in both themes, with the API's answers stubbed, and checks 320 px with the text at 200 % for sideways scrolling. One rule is off for one state: "Checking your session…", a line shown for a moment, has no heading.

Below 1024 px the tab bar is fixed over the page, so the spec also tabs through the main screens forwards and backwards and fails when what has the focus is not fully above the bar (WCAG 2.4.11). It takes three width and text combinations: 320 px with 100 %, 390 px with 200 % and 768 px with 100 %; the new commitment form is tabbed through at 320 px and 100 % only. `transactions.spec.ts` takes all six combinations (320, 390 and 768 px, each at 100 % and 200 %) with a long feed.

A settings group page with unsaved changes has the unsaved bar above the tab bar. `settings.spec.ts` makes one edit on each of those pages and tabs through it forwards and backwards, each page at one of the six width and text combinations. A dialog or sheet above the page is left alone: the bar moves the page only for a control of the page itself. A text area taller than the room above the bar is left alone too, and the browser keeps the caret in view; the spec types into one with wrapped certificate lines at 667×375 and 844×390, 200 % text. A bar that grows while such a text area has the focus can cover the caret until the next key.

Modes (each screen in each): light; dark; reduced motion (light and dark); 320 CSS px (light and dark); "200% zoom" (light and dark). At 320 and 640 px the spec also fails on horizontal page scroll (WCAG 1.4.10), measured on the document only: content inside its own scrolling region (a wide table) is not checked for reachability, which 1.4.10 allows for tables.

- **Reduced motion is emulation only.** Playwright sets the media query; the spec asserts it matches and that no infinite animation runs, but axe has no motion rule, so these runs add no axe detection over light and dark. Checklist item 4 stays manual.
- **"200% zoom" is not a real zoom.** It is a 640 CSS px viewport (the width of a 1280 px window at 200%), with no device-pixel-ratio change and no text scaling. 200% text-only resize and 400% zoom (320 px) are covered only by the 320 px runs.

Results: see [accessibility-verification.md](accessibility-verification.md).

### Found and fixed while writing the checks

| Where | Finding | Fix |
| --- | --- | --- |
| Deployment settings table, 320 px | axe `scrollable-region-focusable`: a scrolling table that keyboard users could not reach | the wrapper is a labelled, focusable region (as the token table already is) |
| Outlook, 200% zoom (640 px) | the "commitments counted through" row did not shrink and scrolled the page sideways | the text may shrink (`sm:flex-initial`) |

### What axe cannot tell

axe finds a minority of WCAG problems. It does not judge reading order, focus order, meaningful link and button names in context, error-message clarity, whether live regions announce at the right time, or colour contrast over images and gradients. Contrast of design tokens is separately unit-tested (`web/src/lib/contrast.test.ts`). Only Chromium runs; Firefox and Safari are not covered.

Not scanned at all (named gaps): the connect-a-bank dialog and dialogs generally; error, offline, stale and empty states; the account, TOTP and API token pages; other admin pages (the rules internals, beyond the list); the suggestions page; and the focus-visible styling of the focusable scroll regions (`tabIndex=0` adds a tab stop at every width: confirm a visible focus ring by eye, axe does not judge it).

## Manual checks

**Status: no manual keyboard or screen-reader pass has been run by a person yet. Every row below is "not run". Nothing here was inferred from the automated run.** Whoever runs a pass fills in the date, tester, software versions and the result, and writes down failures with the screen and step.

Checklist, per screen of the core journey (sign-in, monthly view, outlook, payment matches, commitments and new commitment, bank connections including the connect dialog, settings):

1. Keyboard only: every control is reachable with Tab and Shift+Tab, in an order matching the visual one; focus is always visible; no keyboard trap; dialogs trap focus, close on Escape and return focus to their opener; below 1024 px the tab bar and the More sheet work (the sheet traps focus, Escape returns to More), and after following a link focus lands on the new page's h1.
2. Screen reader: the page title and one h1 are announced; landmarks (banner, navigation, main) exist; tables and lists are announced with names; every form field has a label and its error is announced; status messages (saved, connected, fetch results, stale or failed data) are announced once; amounts are read with their currency; status is never conveyed by colour alone (paid, upcoming, overdue, stale).
3. Zoom and text size: 200% browser zoom and 320 px width, no loss of content or function.
4. Reduced motion: no motion remains with the OS setting on.
5. Pointer targets are at least 24 px (44 px for the primary controls on small screens).

### Results

| Date | Tester | Screen reader and browser (versions) | Scope | Passed | Failed | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| not run | - | NVDA with Firefox | checklist 1 to 5, all screens | not run | not run | - |
| not run | - | NVDA with Chrome | checklist 1 to 5, all screens | not run | not run | - |
| not run | - | VoiceOver with Safari (macOS) | checklist 1 to 5, all screens | not run | not run | - |
| not run | - | VoiceOver with Safari (iOS) | checklist 2, 3 and 5, core screens | not run | not run | - |
| not run | - | TalkBack with Chrome (Android) | checklist 2, 3 and 5, core screens | not run | not run | - |
| not run | - | none, keyboard only | checklist 1, all screens | not run | not run | - |

The software above is a suggested matrix, not a claim that any of it was used.
