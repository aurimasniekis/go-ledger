package occurrences

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// LeftOver reports whether e is a due date left over by a change of schedule,
// which the person may remove (ADR-0027): an unpaid occurrence, not cancelled
// and without an active status override, that is not due after today and lies in a
// month the terms t schedule nothing in. A month t does schedule is that
// month's obligation (the slot rule), whatever its stored date.
//
// pending is the effective date of the latest change of the terms, zero when
// none is recorded. While it is after today nothing is left over (C-SCHED-6):
// what the present schedule has is still owed, and only the latest terms are
// stored, so its dates cannot be told from older ones. from is then the date
// from which e is left over, and nil otherwise.
func (t Terms) LeftOver(e Existing, today, pending calendar.Date) (leftOver bool, from *calendar.Date) {
	if e.Paid || e.Override || e.CancelledAt != nil {
		return false, nil
	}
	if _, scheduled := t.DueIn(e.Month); scheduled {
		return false, nil
	}
	if pending.After(today) {
		return false, &pending
	}
	return !e.DueDate.After(today), nil
}

// LeftOverReason says why an occurrence may not be removed as left over.
type LeftOverReason string

// Reasons of [NotLeftOverError].
const (
	NotLeftOverPaid      LeftOverReason = "it has payment evidence"
	NotLeftOverOverride  LeftOverReason = "it has a status override"
	NotLeftOverScheduled LeftOverReason = "the schedule has a due date in its month"
	NotLeftOverNotDue    LeftOverReason = "it is not due yet"
	// NotLeftOverPending is completed with the date by [NotLeftOverError.Why].
	NotLeftOverPending LeftOverReason = "a change of schedule is still ahead"
)

// NotLeftOverError refuses the removal of an occurrence that is not left over.
// The whole edit is then refused.
type NotLeftOverError struct {
	OccurrenceID string
	Reason       LeftOverReason
	// From is when the pending change takes effect ([NotLeftOverPending]).
	From calendar.Date
}

// Why is the reason as a person reads it.
func (e *NotLeftOverError) Why() string {
	if e.Reason != NotLeftOverPending {
		return string(e.Reason)
	}
	return string(e.Reason) + ": the date is owed until it takes effect, and can be removed from " + e.From.String()
}

func (e *NotLeftOverError) Error() string {
	return "occurrences: occurrence " + e.OccurrenceID + " cannot be removed: " + e.Why()
}

// UnknownRemovalError means an occurrence named for removal is not an open
// occurrence of the commitment (unknown, another commitment's, cancelled, or
// removed by the edit itself).
type UnknownRemovalError struct{ OccurrenceID string }

func (e *UnknownRemovalError) Error() string {
	return "occurrences: " + e.OccurrenceID + " is not an open occurrence of this commitment"
}

// Removal is what removing named left-over occurrences did.
type Removal struct {
	// Months are the months of the removed occurrences, oldest first.
	Months []calendar.YearMonth
	// Deleted counts the rows deleted; Cancelled those kept as cancelled
	// because deleted payments or deferral plans still refer to them (D31).
	Deleted, Cancelled int
}

// LeftOverRemovedEvent is the audit event for removing left-over due dates. It
// carries the first and last month and the counts, never amounts or names, so
// that it stays within an audit value's size for any number of dates.
func LeftOverRemovedEvent(actor audit.Actor, commitmentID string, r Removal, at time.Time) audit.Event {
	return audit.Event{Action: audit.OccurrencesLeftOverRemoved, Actor: actor, TargetType: TargetType, TargetID: commitmentID, At: at,
		Details: map[string]string{
			"first_month":          r.Months[0].String(),
			"last_month":           r.Months[len(r.Months)-1].String(),
			"removed":              strconv.Itoa(r.Deleted),
			"cancelled_referenced": strconv.Itoa(r.Cancelled),
		}}
}

// Outcome is what an edit does to one occurrence.
type Outcome string

// Outcomes of [Change].
const (
	OutcomeKeptPaid   Outcome = "kept_paid"   // has payment evidence: never changed
	OutcomeKeptUnpaid Outcome = "kept_unpaid" // stays as it is, still unpaid
	// OutcomeKeptOverride has an active status override: never changed.
	OutcomeKeptOverride Outcome = "kept_override"
	OutcomeRewritten    Outcome = "rewritten" // same occurrence, new date or amount
	OutcomeRemoved      Outcome = "removed"   // deleted, or cancelled when history refers to it
	OutcomeCreated      Outcome = "created"
)

// Change is one occurrence before and after an edit.
type Change struct {
	// ID is empty for an occurrence that is not stored before the edit
	// (created by it, or only materialised by it).
	ID      string
	Month   calendar.YearMonth
	Outcome Outcome
	// Before is nil for a created occurrence; After is nil for a removed one.
	Before, After *Planned
	// LeftOver marks a kept occurrence that [Terms.LeftOver] allows to remove;
	// LeftOverFrom is set instead while a change is still ahead.
	LeftOver     bool
	LeftOverFrom *calendar.Date
}

// Compare tells what turned the occurrences before into after under the new
// terms next, ordered by due date, then ID. Both lists hold the commitment's
// occurrences that are not cancelled.
func Compare(before, after []Existing, next Terms, today, pending calendar.Date) []Change {
	planned := func(e Existing) *Planned {
		return &Planned{Month: e.Month, DueDate: e.DueDate, Amount: e.Amount}
	}
	byID := make(map[string]Existing, len(after))
	for _, e := range after {
		byID[e.ID] = e
	}
	out := make([]Change, 0, len(before)+len(after))
	seen := make(map[string]bool, len(before))
	for _, b := range before {
		seen[b.ID] = true
		c := Change{ID: b.ID, Month: b.Month, Before: planned(b)}
		a, ok := byID[b.ID]
		switch {
		case !ok:
			c.Outcome = OutcomeRemoved
		// A paid or overridden date changes only when the edit names it.
		case b.Paid && a.Amount.Identical(b.Amount):
			c.Outcome, c.After = OutcomeKeptPaid, planned(a)
		case b.Override && a.Amount.Identical(b.Amount):
			c.Outcome, c.After = OutcomeKeptOverride, planned(a)
		case a.DueDate != b.DueDate || !a.Amount.Identical(b.Amount):
			c.Outcome, c.After = OutcomeRewritten, planned(a)
		default:
			c.Outcome, c.After = OutcomeKeptUnpaid, planned(a)
			c.LeftOver, c.LeftOverFrom = next.LeftOver(a, today, pending)
		}
		out = append(out, c)
	}
	for _, a := range after {
		if !seen[a.ID] {
			out = append(out, Change{Month: a.Month, Outcome: OutcomeCreated, After: planned(a)})
		}
	}
	date := func(c Change) calendar.Date {
		if c.After != nil {
			return c.After.DueDate
		}
		return c.Before.DueDate
	}
	slices.SortStableFunc(out, func(a, b Change) int {
		if c := date(a).Compare(date(b)); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

// Preview is what an edit of a commitment would do to its occurrences.
type Preview struct {
	Version   int64 // the commitment's version the preview is based on
	Effective calendar.Date
	Changes   []Change
	// Through is the last month materialised after the edit; HasThrough is
	// false when nothing is. Later months follow the new terms.
	Through    calendar.YearMonth
	HasThrough bool
	// Next is the first due date after Through that the new terms schedule
	// from today on, nil when there is none.
	Next *Planned
}

// EditPreviewer answers what an edit would do without storing anything;
// internal/store/commitments implements it by running the edit itself and
// rolling it back, so the two cannot disagree.
type EditPreviewer interface {
	PreviewEdit(ctx context.Context, actor audit.Actor, commitmentID string, expected int64, f commitments.Fields, effective, today calendar.Date, sel commitments.Selection) (Preview, error)
}

// HistoryReader reads a commitment's stored occurrences of all months, without
// cancelled ones, newest first, with the effective date of the latest change of
// its terms (zero when none is recorded). It never materialises.
type HistoryReader interface {
	History(ctx context.Context, commitmentID string) ([]Existing, calendar.Date, error)
}
