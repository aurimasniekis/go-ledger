# ADR-0085: Layout holds under wider system fonts

Status: accepted. Refines ADR-0064 (primary navigation) without changing it: the links are still in the header row from lg up and behind the Menu button below.

## Context

The UI uses the system font stack (`ui-sans-serif, system-ui, …`) and ships no font. The continuous-integration runner resolves it to DejaVu Sans, which is wider than the fonts on the machines the layout was tuned on. Four end-to-end checks failed there while passing locally: the header needed three rows at 1024 px, and three screens scrolled sideways at 320 px (a single-sign-on button, and the "as obtained" timestamps of the accounts and transactions screens at 200% text size). The same widths can occur on a user's machine, so these are layout faults, not test faults. They were reproduced locally by pointing Chromium's fontconfig at DejaVu Sans.

## Decision

1. **Header links are compact from lg.** The links keep their text size but use 6 px (`px-1.5`) horizontal padding and no extra gap in the header row, so the nine links of an administrator fit in the 992 px content width in DejaVu Sans, with the active link semibold. Below lg nothing changes (full-size, 44 px targets).
2. **Wide labels wrap instead of overflowing.** The single-sign-on re-authentication button may wrap its label (`max-w-full`, `whitespace-normal`). `InstantText` takes a `wrap` option that drops `whitespace-nowrap`, so a timestamp may break at its space (the date and the time of day each stay whole: digits and hyphens do not break); the accounts and transactions screens use it. Elsewhere timestamps stay on one line as before.
3. **Tests are unchanged.** No assertion was loosened and no test font is pinned; the product ships no font.

## Consequences

- The e2e checks pass under both Nimbus Sans (local) and DejaVu Sans (CI).
- A font wider still can again push the header to a third row; the Menu breakpoint is the fallback to move if that is reported.
