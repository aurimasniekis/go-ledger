# ADR-0094: Weekly series in the cash flow

Status: accepted. Backend for the Home "Money in" and "Money out" bars (spec W3/W4). It extends [ADR-0088](0088-cash-flow-and-transfer-marks.md) without changing it, and answers the deviation recorded in [ADR-0092](0092-home-at-root.md) (`/cash-flow` had no series).

## Decision

1. **Shape.** Each `GET /cash-flow` currency line gains `weekly` (the period) and `previous_weekly` (compare_to). Each entry is `from`, `to` (inclusive dates), `count`, `money_in` and `money_out` (exact decimals in the line's currency, zero or more). Every line has every week of its spans, including weeks with nothing (zero amounts), so a client draws bars from the server's data only.
2. **Week start.** Weeks start on **Monday** and end on Sunday (ISO 8601). Ledger has no week-start setting, and a locale-dependent start would make the same month show different bars to different clients. A week is cut at the span's ends: the first and last week of a month, and the last week of a month so far, may be short. The weeks tile the span exactly: every date is in one week.
3. **Reporting zone.** A transaction is placed by its bank calendar date (ADR-0088 point 1), which is never shifted into a zone, so weeks are calendar weeks of those dates. The reporting zone decides only "today", which ends the current month's span; the boundaries of the spans, and so of the weeks, follow from it.
4. **Same rules as the totals.** A week counts exactly the transactions the totals count: booked, still reported, not superseded; marked own transfers are left out; possible pairs are counted; pending is not counted. The week is filled in the same step that fills the total, so per currency the weeks add up exactly to `money_in`, `money_out` and `transaction_count` (and the previous weeks to the previous_* figures). Tests assert this.
5. **Not converted.** Series are per currency, never added across currencies (ADR-0005).

## Consequences

- The response grows by about five weeks per span per currency; no new query.
- The Home tiles read the series in a later change; this one does not touch the UI. That change is the ADR-0092 amendment "Weekly bars on Money in and Money out".
