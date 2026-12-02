# ADR-0103: Server-computed next due date on the commitments list

Status: accepted. Follow-up of the Commitments screen ([ADR-0102](0102-commitments-list-and-form.md)), control decision C-UI-S8-1: the list read its "Next due" column from the occurrences in Home's window (today to the end of next month), so a yearly or every-N-months commitment due later showed "Not before <window end>". This ADR replaces that column's source; the rest of ADR-0102 stands. Nothing it adds is stored, so there is no migration.

## Decision

1. **`next_due` on every item of `GET /commitments`.** `{due_date, amount, occurrence_id, status}` or null. It is the earliest occurrence due **today or later** in the reporting time zone that is still owed: not paid (by its payment evidence or by a "paid" status override, the same derivation as everywhere else, ADR-0031) and not cancelled. `status` is `upcoming`, `due` (due today) or `partially_paid`; `amount` is the occurrence's full amount in the commitment's currency; `occurrence_id` is null while the occurrence is not stored yet. null means the commitment schedules nothing more that is owed (it has ended, or what is left before its end date is paid).
2. **Never an overdue occurrence.** An unpaid occurrence due before today is not `next_due`: overdue ones stay the monthly view's and the occurrence list's (`GET /occurrences/summary`, `GET /occurrences`), and the Commitments screen keeps showing a past-due occurrence of this month from the month summary (C-UI-S8-3).
3. **No materialisation.** Reading the list stores nothing. The stored occurrences decide the months already materialised (paid ones are skipped, a cancelled month is not planned again); the months after a commitment's horizon are planned in memory from its current amount, schedule, start and end dates with the generator materialisation uses (`occurrences.Ahead.NextPlanned`), so the date is the one the first read of that month would store. The search is bounded (at most a few spans of the longest interval, 120 months) and stops at the end date or the end of the calendar.
4. **Reads.** Per page, one read transaction gives each commitment's terms, horizon and stored occurrences from today's month on (`occstore.Store.Ahead`). Payment facts are then read in rounds: the earliest undecided stored occurrence of each commitment per round, so later ones are read only when earlier ones are paid. Usually one round.
5. **Where it is.** Only `GET /commitments` (the `ListedCommitment` schema). `GET /commitments/{id}` and the write responses keep the plain `Commitment`: the Terraform provider manages definitions, and a value that changes with the date has no place in its state. The Go client's `ListCommitments` returns `ListedCommitment` (a `Commitment` plus `NextDue`); the MCP tool `list_commitments` passes it through and says what it means.
6. **The Commitments screen** shows `next_due` in its Next due column and its phone feed, orders by it, and says "Nothing more due" when it is null for a commitment that has not ended. It no longer reads an occurrence range for that column.

## Consequences

- A yearly or every-N-months commitment shows its real next date; ordering by next due puts it where it belongs instead of after every dated row.
- The facts and the stored occurrences are read in separate transactions; an edit or a payment between them can make one answer briefly stale, as with any list read. The next read is right.
- Deferral plans (ADR-0050) do not move `next_due`: it is the occurrence's due date, not a planned payment date.
- A list page costs one more read transaction plus the facts rounds; the planning is in memory and cheap.
