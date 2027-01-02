// Package monthview builds the monthly view of commitment occurrences: every
// occurrence of one reporting month with its derived payment state, and exact
// per-currency totals (task C4, ADR-0034).
//
// It is the read logic behind GET /api/v1/occurrences/summary and is meant to
// be reused by the MCP list_occurrences tool (task P-MCP2), so no HTTP types
// appear here. All arithmetic is exact decimal arithmetic in Go ([money]);
// amounts in different currencies are never combined.
//
// The totals describe recorded commitments only. They are not a statement of
// money that is safe to spend.
package monthview

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// pageSize is how many occurrences one read of the store fetches; a month is
// read to its end page by page.
const pageSize = 200

// Row is one occurrence with its derived payment state.
type Row struct {
	Occurrence occurrences.Occurrence
	State      payments.State
	// CommitmentName is the name of the commitment the occurrence belongs
	// to; empty when the Service has no Commitments.
	CommitmentName string
	// CommitmentKind is that commitment's kind (ADR-0096); empty when the
	// Service has no Commitments.
	CommitmentKind commitments.Kind
	// CommitmentAmount is the commitment's amount today when this date should
	// say that it still expects another one (ADR-0129); nil otherwise.
	CommitmentAmount *money.Money
	// Evidence is the payment evidence behind State (manual payments and
	// confirmed bank matches, in any currency), newest facts as stored.
	Evidence []payments.Evidence
	// Deferral is the occurrence's active deferral plan (DF1, ADR-0050), nil
	// when it has none or the Service has no Deferrals. It never changes
	// State: a deferred occurrence keeps its due date, its outstanding amount
	// and, past its due date, its overdue status (D7).
	Deferral *deferrals.Plan
	// Paid says when and on what evidence a paid occurrence was paid
	// (ADR-0096); nil unless State.Status is paid.
	Paid *Paid
}

// Paid dates a paid occurrence by one piece of its payment evidence
// (ADR-0096). It is derived on every read, like the status, never stored.
type Paid struct {
	// Date is the date of Evidence: a manual payment's recorded date, or the
	// date a bank match counts on (the transaction's booking date, else its
	// value or transaction date).
	Date calendar.Date
	// Evidence is the latest piece of evidence in the occurrence's currency,
	// or, when none is in that currency (a "paid" status override over
	// evidence in another currency), the latest piece overall.
	Evidence payments.Evidence
	// ByOverride is true when the paid status comes from the user's status
	// override, not from the evidence covering the amount.
	ByOverride bool
}

// PaidOf derives [Paid] for an occurrence whose payment state is st; nil
// unless st is paid and some evidence exists. Evidence is read in the order
// the payments store returns it (by date, then identifier), so the last one
// is the latest.
func PaidOf(o occurrences.Occurrence, st payments.State, evidence []payments.Evidence) *Paid {
	if st.Status != payments.StatusPaid || len(evidence) == 0 {
		return nil
	}
	pick := -1
	for i, e := range evidence {
		if e.Amount.Currency() == o.Amount.Currency() && (pick < 0 || !e.Date.Before(evidence[pick].Date)) {
			pick = i
		}
	}
	if pick < 0 {
		for i, e := range evidence {
			if pick < 0 || !e.Date.Before(evidence[pick].Date) {
				pick = i
			}
		}
	}
	e := evidence[pick]
	return &Paid{Date: e.Date, Evidence: e, ByOverride: st.Derived != payments.StatusPaid}
}

// CurrencyTotals are the exact totals of the occurrences of one currency.
//
//   - Due is the sum of the occurrence amounts.
//   - Paid is the sum of payment evidence in that currency. It can exceed Due
//     (see Overpaid) and can be below Due - Outstanding when a "paid" status
//     override settles an occurrence the evidence does not cover; the
//     override is a user decision and is visible on the row. With an
//     "unpaid" override the evidence still counts in Paid while Outstanding
//     is the full amount, so Paid + Outstanding can exceed Due.
//   - PaidPending is the part of Paid that is still pending at the bank
//     (ADR-0128).
//   - Outstanding is the sum of what is still owed, as derived per occurrence;
//     occurrences "not recorded" (due before their commitment was created,
//     D38 1a) owe nothing here, and neither does one paid within the match
//     tolerance (D39 5a).
//   - Overdue is the part of Outstanding that belongs to occurrences past their
//     original due date, whether or not a grace period is documented (D7).
//   - Overpaid is informational: evidence above an occurrence's amount.
//   - Upcoming is the part of Outstanding that is not overdue: occurrences
//     not paid whose due date is today or later (ADR-0096). Upcoming +
//     Overdue = Outstanding.
//
// Evidence in a different currency is never converted and is counted in none
// of the totals; Unconverted counts the occurrences that have some.
//
// The planned figures (DF1, ADR-0050) place each outstanding amount in the
// month it is planned to be paid ([deferrals.PlannedMonth]), so an amount is
// planned in exactly one month and never counted twice:
//
//   - DeferredOut is the part of Outstanding whose active deferral plan
//     falls in a later month; it is still owed (and overdue, past its due
//     date) here, but planned there.
//   - CarriedIn is the outstanding amount of occurrences of earlier months
//     whose active plan falls in this month.
//   - Adjustments sums the explicit fees and charges of the active plans
//     planned in this month that are still planned: neither removed nor marked
//     paid (D-DF 2). They count whether or not the occurrence's principal is
//     paid, even when it was cancelled, and each under its own currency; a
//     plan never adds one by itself (D14), and a fee is never payment
//     evidence for the occurrence.
//   - Planned = Outstanding - DeferredOut + CarriedIn + Adjustments.
//
// Two occurrences of 50 EUR still owed, one of them deferred into the month
// of the other, plan 100 EUR there and nothing in the deferred one's month.
type CurrencyTotals struct {
	Currency     money.Currency
	Due          money.Money
	Paid         money.Money
	PaidPending  money.Money
	Outstanding  money.Money
	Overdue      money.Money
	Overpaid     money.Money
	Upcoming     money.Money
	Occurrences  int
	OverdueCount int
	// UpcomingCount counts the occurrences in Upcoming.
	UpcomingCount int
	Unconverted   int
	Planned       money.Money
	DeferredOut   money.Money
	CarriedIn     money.Money
	Adjustments   money.Money
}

// Summary is one reporting month.
type Summary struct {
	Month calendar.YearMonth
	// AsOf is today in the reporting zone: the date statuses were derived for.
	AsOf calendar.Date
	Rows []Row
	// CarriedIn are occurrences of earlier months whose active deferral plan
	// falls in this month (DF1), due-date ordered; empty without Deferrals.
	// They are not this month's occurrences: they count only in the planned
	// figures of the totals.
	CarriedIn []Row
	Totals    []CurrencyTotals // one per currency, sorted by currency code
	// LatestChange is the newest UpdatedAt among the month's occurrences,
	// when occurrences were last created or rewritten; nil for an empty
	// month. It is not the age of any bank data.
	LatestChange *time.Time
}

// Service reads months. Grace may be nil (no grace period is known).
type Service struct {
	Occurrences occurrences.Reader
	Payments    payments.Store
	Grace       payments.GraceFunc
	// Today resolves today in the reporting zone for [Service.Current].
	Today func() (calendar.Date, error)
	// Commitments names each row's commitment. Nil leaves names empty.
	Commitments interface {
		Get(ctx context.Context, id string) (commitments.Commitment, error)
	}
	// Deferrals reads deferral plans (DF1). Nil leaves Row.Deferral and
	// CarriedIn empty and plans every outstanding amount in its own month.
	Deferrals deferrals.Reader
}

// Current is [Service.Month] for today in the reporting zone, as given by
// Today. Callers (HTTP, MCP) use it so the zone and the horizon are applied in
// one place.
func (s Service) Current(ctx context.Context, month calendar.YearMonth) (Summary, error) {
	if s.Today == nil {
		return Summary{}, fmt.Errorf("monthview: no Today function configured")
	}
	today, err := s.Today()
	if err != nil {
		return Summary{}, fmt.Errorf("monthview: resolving today: %w", err)
	}
	return s.Month(ctx, month, today)
}

// Month returns the occurrences of month, due-date ordered, with their payment
// state as of today and the per-currency totals. A month later than
// [occurrences.HorizonLimit] allows fails with [occurrences.ErrBeyondHorizon].
func (s Service) Month(ctx context.Context, month calendar.YearMonth, today calendar.Date) (Summary, error) {
	return s.MonthScoped(ctx, month, today, nil)
}

// MonthScoped is [Service.Month] restricted to the occurrences of the
// commitments in only (nil: every commitment; an empty non-nil set: none). The
// rows, the carried-in rows and every total cover only those commitments, so a
// scoped summary is never mistaken for the whole month: callers say so where
// they present it (task O3).
func (s Service) MonthScoped(ctx context.Context, month calendar.YearMonth, today calendar.Date, only map[string]struct{}) (Summary, error) {
	// A page cursor can name an occurrence that is planned but not stored
	// ("pending:..."), and a concurrent read that materialises the month
	// replaces it by a stored one: the cursor is gone, the pages read so far
	// are a mix, so the month is read again from the start (bounded).
	var err error
	for try := 0; try < maxMonthRestarts; try++ {
		var sum Summary
		if sum, err = s.monthScopedOnce(ctx, month, today, only); !errors.Is(err, occurrences.ErrCursorGone) {
			return sum, err
		}
	}
	return Summary{}, fmt.Errorf("monthview: month %s changed under the read %d times: %w", month, maxMonthRestarts, err)
}

// maxMonthRestarts bounds how often MonthScoped restarts a month whose page
// cursor disappeared while it was read.
const maxMonthRestarts = 3

func (s Service) monthScopedOnce(ctx context.Context, month calendar.YearMonth, today calendar.Date, only map[string]struct{}) (Summary, error) {
	in := func(id string) bool {
		if only == nil {
			return true
		}
		_, ok := only[id]
		return ok
	}
	if month.Compare(occurrences.HorizonLimit(today)) > 0 {
		return Summary{}, occurrences.ErrBeyondHorizon
	}
	out := Summary{Month: month, AsOf: today, Rows: []Row{}, CarriedIn: []Row{}, Totals: []CurrencyTotals{}}
	names := map[string]commitments.Commitment{}
	nameOf := func(id string) (commitments.Commitment, error) {
		if s.Commitments == nil {
			return commitments.Commitment{}, nil
		}
		if c, ok := names[id]; ok {
			return c, nil
		}
		c, err := s.Commitments.Get(ctx, id)
		if err != nil {
			return commitments.Commitment{}, err
		}
		names[id] = c
		return c, nil
	}
	after := ""
	for {
		items, err := s.Occurrences.List(ctx, occurrences.ListFilter{Month: month, After: after, Limit: pageSize})
		if err != nil {
			return Summary{}, err
		}
		more := len(items) > pageSize
		if more {
			items = items[:pageSize]
		}
		if len(items) > 0 {
			ids := make([]string, len(items))
			for i, o := range items {
				ids[i] = o.ID
			}
			facts, err := s.Payments.Facts(ctx, ids)
			if err != nil {
				return Summary{}, err
			}
			plans := map[string]deferrals.Plan{}
			if s.Deferrals != nil {
				if plans, err = s.Deferrals.Active(ctx, ids); err != nil {
					return Summary{}, err
				}
			}
			for _, o := range items {
				if !in(o.CommitmentID) {
					continue
				}
				c, err := nameOf(o.CommitmentID)
				if err != nil {
					return Summary{}, err
				}
				row := newRow(ctx, o, facts[o.ID], today, s.Grace, c)
				if p, ok := plans[o.ID]; ok {
					row.Deferral = &p
				}
				out.Rows = append(out.Rows, row)
			}
			after = items[len(items)-1].ID
		}
		if !more {
			break
		}
	}
	if s.Deferrals != nil {
		carried, err := s.carriedIn(ctx, month, today, nameOf, in)
		if err != nil {
			return Summary{}, err
		}
		out.CarriedIn = carried
	}
	out.Totals, out.LatestChange = totalsOf(month, out.Rows, out.CarriedIn)
	return out, nil
}

// carriedIn reads the occurrences of earlier months whose active plan falls in
// month, with their payment state as of today.
func (s Service) carriedIn(ctx context.Context, month calendar.YearMonth, today calendar.Date, nameOf func(string) (commitments.Commitment, error), in func(string) bool) ([]Row, error) {
	plans, err := s.Deferrals.PlannedIn(ctx, month)
	if err != nil {
		return nil, err
	}
	var ids []string
	byID := map[string]deferrals.Plan{}
	for _, p := range plans {
		ids = append(ids, p.OccurrenceID)
		byID[p.OccurrenceID] = p
	}
	out := []Row{}
	if len(ids) == 0 {
		return out, nil
	}
	facts, err := s.Payments.Facts(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		o, err := s.Occurrences.Get(ctx, id)
		if err != nil {
			return nil, err
		}
		if o.Month.Compare(month) >= 0 || !in(o.CommitmentID) {
			continue // planned within its own month: already a row; or outside the scope
		}
		c, err := nameOf(o.CommitmentID)
		if err != nil {
			return nil, err
		}
		p := byID[id]
		row := newRow(ctx, o, facts[id], today, s.Grace, c)
		row.Deferral = &p
		out = append(out, row)
	}
	slices.SortStableFunc(out, func(a, b Row) int {
		if c := a.Occurrence.DueDate.Compare(b.Occurrence.DueDate); c != 0 {
			return c
		}
		return strings.Compare(a.Occurrence.ID, b.Occurrence.ID)
	})
	return out, nil
}

// newRow derives a row's payment state, and its paid date when paid, from
// its facts; c is its commitment (the zero value without Commitments).
func newRow(ctx context.Context, o occurrences.Occurrence, f payments.Facts, today calendar.Date, grace payments.GraceFunc, c commitments.Commitment) Row {
	st := payments.Derive(ctx, o, f, today, grace)
	return Row{Occurrence: o, State: st, CommitmentName: c.Name, CommitmentKind: c.Kind, Evidence: f.Evidence, Paid: PaidOf(o, st, f.Evidence),
		CommitmentAmount: NewerAmount(o, st, c.Amount, today)}
}

// NewerAmount is the commitment's amount current when the occurrence o, in the
// payment state st, still expects another one and that is worth saying; nil
// otherwise, and for an unknown commitment (the zero amount).
func NewerAmount(o occurrences.Occurrence, st payments.State, current money.Money, today calendar.Date) *money.Money {
	if current.Currency().IsZero() {
		return nil
	}
	settled := false
	if st.Status == payments.StatusPaid {
		c, err := st.Paid.Cmp(o.Amount)
		settled = st.OverrideApplied || (err == nil && c == 0)
	}
	if m, ok := o.NewerAmount(current, today, settled); ok {
		return &m
	}
	return nil
}

type accum struct {
	due, paid, paidPending, outstanding, overdue, overpaid, upcoming money.Totals
	planned, deferredOut, carriedIn, adjustments                     money.Totals
	n, overdueN, upcomingN, unconverted                              int
}

// owed is what a row still owes in the totals: its outstanding amount, but
// nothing for an occurrence "not recorded" (D38 1a). A cancelled row is
// skipped before this.
func owed(st payments.State, zero money.Money) money.Money {
	if st.Status != payments.StatusPaid && st.Timing == payments.StatusNotRecorded {
		return zero
	}
	return st.Outstanding
}

// planAdjustments is what a row's active plan adds to its planned month: its
// adjustments that are neither removed nor marked paid, whatever the
// occurrence's principal owes.
func planAdjustments(r Row) []money.Money {
	if r.Deferral == nil || !r.Deferral.Active() {
		return nil
	}
	var out []money.Money
	for _, a := range r.Deferral.Adjustments {
		if a.Planned() {
			out = append(out, a.Amount)
		}
	}
	return out
}

func totalsOf(month calendar.YearMonth, rows, carried []Row) ([]CurrencyTotals, *time.Time) {
	by := map[money.Currency]*accum{}
	get := func(cur money.Currency, zero money.Money) *accum {
		a := by[cur]
		if a == nil {
			a = &accum{}
			by[cur] = a
		}
		// Every total gets an entry (a zero when nothing applies) so each
		// currency reports all figures.
		for _, t := range []*money.Totals{&a.due, &a.paid, &a.paidPending, &a.outstanding, &a.overdue, &a.overpaid, &a.upcoming, &a.planned, &a.deferredOut, &a.carriedIn, &a.adjustments} {
			_ = t.Add(zero)
		}
		return a
	}
	// addAdjustments adds a row's plan adjustments under the adjustments' own
	// currency, never the occurrence's: a fee can then never silently vanish.
	addAdjustments := func(r Row) {
		for _, adj := range planAdjustments(r) {
			zero, _ := money.Zero(adj.Currency(), adj.Amount().Scale())
			a := get(adj.Currency(), zero)
			_ = a.planned.Add(adj)
			_ = a.adjustments.Add(adj)
		}
	}
	var latest time.Time
	for _, r := range rows {
		o, st := r.Occurrence, r.State
		if o.UpdatedAt.After(latest) {
			latest = o.UpdatedAt
		}
		if st.Status == payments.StatusCancelled {
			// A cancelled occurrence is owed nothing: it adds to no total and no
			// count. A fee recorded on its plan is still owed.
			if deferrals.PlannedMonth(o, r.Deferral) == month {
				addAdjustments(r)
			}
			continue
		}
		cur := o.Amount.Currency()
		zero, _ := money.Zero(cur, o.Amount.Amount().Scale())
		a := get(cur, zero)
		overdue, upcoming := zero, zero
		outstanding := owed(st, zero)
		switch {
		case st.Status == payments.StatusPaid:
		case st.Timing == payments.StatusOverdue:
			overdue = st.Outstanding
			a.overdueN++
		case st.Timing == payments.StatusUpcoming || st.Timing == payments.StatusDue:
			// Still due and not overdue (ADR-0096); "not recorded" owes
			// nothing and is neither.
			upcoming = outstanding
			a.upcomingN++
		}
		if deferrals.PlannedMonth(o, r.Deferral) != month {
			_ = a.deferredOut.Add(outstanding)
		} else {
			_ = a.planned.Add(outstanding)
			addAdjustments(r)
		}
		// Add only fails for a Money without a currency, which cannot occur
		// here: every figure derives from the occurrence's amount.
		_ = a.due.Add(o.Amount)
		_ = a.paid.Add(st.Paid)
		_ = a.paidPending.Add(st.Pending)
		_ = a.outstanding.Add(outstanding)
		_ = a.overdue.Add(overdue)
		_ = a.overpaid.Add(st.Overpaid)
		_ = a.upcoming.Add(upcoming)
		a.n++
		if len(st.Unconverted) > 0 {
			a.unconverted++
		}
	}
	for _, r := range carried {
		o, st := r.Occurrence, r.State
		if st.Status == payments.StatusCancelled {
			addAdjustments(r)
			continue
		}
		cur := o.Amount.Currency()
		zero, _ := money.Zero(cur, o.Amount.Amount().Scale())
		a := get(cur, zero)
		outstanding := owed(st, zero)
		_ = a.carriedIn.Add(outstanding)
		_ = a.planned.Add(outstanding)
		addAdjustments(r)
	}
	currencies := make([]money.Currency, 0, len(by))
	for cur := range by {
		currencies = append(currencies, cur)
	}
	slices.SortFunc(currencies, func(a, b money.Currency) int { return strings.Compare(a.Code(), b.Code()) })
	out := make([]CurrencyTotals, 0, len(by))
	for _, cur := range currencies {
		a := by[cur]
		get := func(t *money.Totals) money.Money { m, _ := t.Get(cur); return m }
		out = append(out, CurrencyTotals{Currency: cur, Due: get(&a.due), Paid: get(&a.paid), PaidPending: get(&a.paidPending), Outstanding: get(&a.outstanding),
			Overdue: get(&a.overdue), Overpaid: get(&a.overpaid), Upcoming: get(&a.upcoming), Occurrences: a.n, OverdueCount: a.overdueN, UpcomingCount: a.upcomingN, Unconverted: a.unconverted,
			Planned: get(&a.planned), DeferredOut: get(&a.deferredOut), CarriedIn: get(&a.carriedIn), Adjustments: get(&a.adjustments)})
	}
	if latest.IsZero() {
		return out, nil
	}
	return out, &latest
}
