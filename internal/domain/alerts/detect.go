package alerts

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// Lookback is how many months before the current one the detectors read
// occurrences from. An alert about an occurrence older than that is neither
// raised nor resolved by a run: it stays as it is.
const Lookback = 13

// openLimit is the most open alerts one run reconciles (the store lists at
// most 500). A single person's Ledger stays far below it.
const openLimit = 500

// ConnectionLister lists bank connections; the bank-facts store implements it.
type ConnectionLister interface {
	Connections(ctx context.Context) ([]banking.Connection, error)
}

// CommitmentLister pages commitments; the commitment store implements it.
type CommitmentLister interface {
	List(ctx context.Context, f commitments.ListFilter) ([]commitments.Commitment, error)
}

// Months reads one month of occurrences with their derived payment state;
// [monthview.Service] implements it.
type Months interface {
	Month(ctx context.Context, month calendar.YearMonth, today calendar.Date) (monthview.Summary, error)
}

// Detector scans stored data for the alert kinds (ADR-0065, ADR-0125), raises
// what holds and resolves what stopped holding. It reads only; it never changes
// a bank fact, a commitment or a payment.
//
// A dismissed alert is never touched: a person's dismissal sticks (ADR-0065
// section 7), so a condition that still holds is not raised again, and one
// that stopped holding stays dismissed. A kind's keys name the stretch of the
// trouble, so the same trouble coming back later is raised again.
type Detector struct {
	Alerts      *Service
	Store       Store
	Connections ConnectionLister
	Commitments CommitmentLister
	Months      Months
	Refreshes   Refreshes
	Balances    Balances
	Payments    Payments
	Budgets     Budgets
	Proposals   Proposals
	Contracts   Contracts
	Assistant   Assistant
	Jobs        Jobs
	Incomes     Incomes
	// Zone places an instant on a date.
	Zone calendar.Zone
	// Today returns today in the reporting zone; Now is the clock.
	Today func() (calendar.Date, error)
	Now   func() time.Time
	// Settings returns each kind's settings in force; nil means [Defaults].
	Settings func() Settings

	mu      sync.Mutex
	checked map[Kind]time.Time
}

// Report counts what one run did.
type Report struct {
	Raised   int
	Resolved int
	// Delivery lists channel failures and wording failures of newly raised
	// alerts; the alerts themselves stand.
	Delivery []error
}

// LastChecked is when a run last judged the kind; zero when none did since the
// server started.
func (d *Detector) LastChecked(k Kind) time.Time {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.checked[k]
}

// Available reports whether the detector can check the kind here.
func (d *Detector) Available(k Kind) bool {
	switch k {
	case KindConsentExpiring:
		return d.Connections != nil
	case KindBankRefreshFailing:
		return d.Connections != nil && d.Refreshes != nil
	case KindUnmatchedOverdue, KindDueSoon, KindAmountChanged:
		return d.Months != nil && d.Commitments != nil
	case KindLowBalance:
		return d.Balances != nil
	case KindUnusualPayment, KindChargedTwice:
		return d.Payments != nil
	case KindBudgetNear, KindBudgetOver:
		return d.Budgets != nil
	case KindRecurringFound:
		return d.Proposals != nil
	case KindContractEnding:
		return d.Contracts != nil
	case KindAssistantStopped:
		return d.Assistant != nil
	case KindJobFailing:
		return d.Jobs != nil
	case KindIncomeLate, KindIncomeDifferent:
		return d.Incomes != nil
	}
	return false
}

// found is what the reads of one run say holds, by kind. A kind that is
// absent could not be read: its alerts are left as they are.
type found struct {
	want map[Kind]map[string]Condition
	// inScope, when set for a kind, limits resolving to the alerts the run
	// could see the condition for.
	inScope map[Kind]func(Alert) bool
}

func (f found) add(k Kind, c Condition, ok bool) {
	if ok {
		f.want[k][c.Key] = c
	}
}

func (f found) open(kinds ...Kind) {
	for _, k := range kinds {
		f.want[k] = map[string]Condition{}
	}
}

// Run runs every detector once. A detector that cannot read its data does not
// raise or resolve anything of its kind (so a read failure never resolves an
// alert wrongly); its error is returned after the others have run. A kind that
// is switched off has no condition, so its open alerts are resolved.
func (d *Detector) Run(ctx context.Context) (Report, error) {
	today, err := d.Today()
	if err != nil {
		return Report{}, fmt.Errorf("alerts: resolving today: %w", err)
	}
	set := Defaults()
	if d.Settings != nil {
		set = d.Settings()
	}
	f := found{want: map[Kind]map[string]Condition{}, inScope: map[Kind]func(Alert) bool{}}
	var rep Report
	var errs []error
	on := func(k Kind) bool { return d.Available(k) && set[k].Enabled }
	for _, k := range Kinds() {
		if d.Available(k) && !set[k].Enabled {
			f.open(k)
		}
	}
	for _, detect := range []struct {
		kinds []Kind
		run   func(context.Context, calendar.Date, Settings, found) error
	}{
		{[]Kind{KindConsentExpiring}, d.consent},
		{[]Kind{KindBankRefreshFailing}, d.refreshFailing},
		{[]Kind{KindUnmatchedOverdue, KindDueSoon, KindAmountChanged}, d.occurrenceBased},
		{[]Kind{KindLowBalance}, d.lowBalance},
		{[]Kind{KindUnusualPayment, KindChargedTwice}, d.paymentBased},
		{[]Kind{KindBudgetNear, KindBudgetOver}, d.budgets},
		{[]Kind{KindRecurringFound}, d.recurring},
		{[]Kind{KindContractEnding}, d.contracts},
		{[]Kind{KindAssistantStopped}, d.assistant},
		{[]Kind{KindJobFailing}, d.jobs},
		{[]Kind{KindIncomeLate, KindIncomeDifferent}, d.incomes},
	} {
		if !slices.ContainsFunc(detect.kinds, on) {
			continue
		}
		read := found{want: map[Kind]map[string]Condition{}, inScope: map[Kind]func(Alert) bool{}}
		read.open(detect.kinds...)
		if err := detect.run(ctx, today, set, read); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", detect.kinds[0], err))
			continue
		}
		for _, k := range detect.kinds {
			if on(k) {
				f.want[k], f.inScope[k] = read.want[k], read.inScope[k]
			}
		}
	}
	for _, k := range Kinds() {
		want, read := f.want[k]
		if !read {
			continue
		}
		if err := d.reconcile(ctx, k, want, f.inScope[k], &rep); err != nil {
			errs = append(errs, err)
			continue
		}
		d.mu.Lock()
		if d.checked == nil {
			d.checked = map[Kind]time.Time{}
		}
		d.checked[k] = d.now().UTC()
		d.mu.Unlock()
	}
	return rep, errors.Join(errs...)
}

func (d *Detector) now() time.Time {
	if d.Now != nil {
		return d.Now()
	}
	return time.Now()
}

// consent finds the connections that hold a consent (active, or needing a new
// one) that ends soon or has ended.
func (d *Detector) consent(ctx context.Context, today calendar.Date, set Settings, f found) error {
	conns, err := d.Connections.Connections(ctx)
	if err != nil {
		return err
	}
	for _, c := range conns {
		if c.Status != banking.ConnectionActive && c.Status != banking.ConnectionReconnectRequired {
			continue
		}
		if c.ConsentValidUntil.IsZero() {
			continue
		}
		expires, err := d.Zone.DateOf(c.ConsentValidUntil)
		if err != nil {
			continue
		}
		cond, ok := ConsentExpiring(string(c.ID), expires, today, set[KindConsentExpiring].Value)
		f.add(KindConsentExpiring, cond, ok)
	}
	return nil
}

// occurrenceBased reads the occurrences of the lookback window once and builds
// the overdue and the amount-change conditions from them.
//
// A commitment's amount changed when the most recent matched bank payment of
// one of its past, non-cancelled occurrences differs from that occurrence's
// expected amount (a price rise, say) and the commitment's current amount does
// not already equal what was paid. It stops holding when the commitment is
// updated to match or a later matched payment equals the expected amount.
// Manual payments are not bank payments, a partly paid occurrence is not a
// price change, and an occurrence whose bank match was confirmed short within
// the commitment's tolerance is a gap the person accepted (decision
// C-L6e-amount-change addendum). None of them is a baseline. Amounts compare
// numerically. Nothing is converted: a different currency is reported as a
// currency difference.
func (d *Detector) occurrenceBased(ctx context.Context, today calendar.Date, set Settings, f found) error {
	latest := map[string]paidRow{}
	// The months ahead that a due-soon window can reach.
	ahead := set[KindDueSoon].Value/28 + 1
	for i := -Lookback; i <= ahead; i++ {
		month, err := today.YearMonth().AddMonths(i)
		if err != nil {
			return err
		}
		sum, err := d.Months.Month(ctx, month, today)
		if err != nil {
			return fmt.Errorf("month %s: %w", month, err)
		}
		for _, r := range sum.Rows {
			o := r.Occurrence
			if r.State.Status == payments.StatusOverdue && r.State.Outstanding.Sign() > 0 && o.DueDate.DaysUntil(today) >= set[KindUnmatchedOverdue].Value {
				cond, ok := UnmatchedOverdue(o.ID, o.DueDate, today, r.State.Outstanding)
				f.add(KindUnmatchedOverdue, cond, ok)
			}
			if r.State.Status != payments.StatusCancelled {
				cond, ok := DueSoon(o.ID, o.DueDate, today, r.State.Outstanding, set[KindDueSoon].Value)
				f.add(KindDueSoon, cond, ok)
			}
			if o.DueDate.Before(today) && isBaseline(r) {
				if p, ok := latestBankPayment(r); ok {
					if prev, ok := latest[o.CommitmentID]; !ok || p.date.After(prev.date) || (p.date == prev.date && prev.row.Occurrence.DueDate.Before(o.DueDate)) {
						latest[o.CommitmentID] = p
					}
				}
			}
		}
	}
	after := ""
	for {
		page, err := d.Commitments.List(ctx, commitments.ListFilter{After: after, Limit: 200})
		if err != nil {
			return err
		}
		for _, c := range page {
			if r, ok := latest[c.ID]; ok {
				if r.paid.Equal(c.Amount) {
					continue // the commitment was updated to match
				}
				cond, ok := AmountChanged(c.ID, r.row.Occurrence.ID, r.row.Occurrence.Amount, r.paid)
				f.add(KindAmountChanged, cond, ok)
			}
		}
		if len(page) <= 200 {
			break
		}
		after = page[199].ID
	}
	first, err := today.YearMonth().AddMonths(-Lookback)
	if err != nil {
		return err
	}
	f.inScope[KindUnmatchedOverdue] = func(a Alert) bool {
		due, err := calendar.ParseDate(a.Facts["due_date"])
		return err == nil && due.YearMonth().Compare(first) >= 0
	}
	return nil
}

// isBaseline reports whether an occurrence's bank payment may be the baseline
// of the amount-change alert: not cancelled, not partly paid, no manual
// payment among its evidence, nothing that is or was last seen pending (the bank
// may still book another amount, ADR-0128), no confirmed shortfall within tolerance, and
// no status that comes from an applied override (decision C-L6e-amount-override).
func isBaseline(r monthview.Row) bool {
	s := r.State
	return s.Status != payments.StatusCancelled && s.Status != payments.StatusPartiallyPaid &&
		s.ManualEvidenceCount == 0 && s.PendingEvidenceCount == 0 && s.PurgedPendingCount == 0 && s.Shortfall.Sign() <= 0 && !s.OverrideApplied
}

// paidRow is the most recent matched bank payment of an occurrence: what was
// paid (the bank evidence in the currency of its newest piece) and when.
type paidRow struct {
	row  monthview.Row
	paid money.Money
	date calendar.Date
}

// latestBankPayment sums the occurrence's bank evidence in the currency of the
// newest piece; false when it has no bank evidence.
func latestBankPayment(r monthview.Row) (paidRow, bool) {
	var newest *payments.Evidence
	for i := range r.Evidence {
		ev := &r.Evidence[i]
		if ev.Kind == payments.EvidenceBankTransaction && ev.Amount.IsValid() && (newest == nil || ev.Date.After(newest.Date)) {
			newest = ev
		}
	}
	if newest == nil {
		return paidRow{}, false
	}
	sum := newest.Amount
	for i := range r.Evidence {
		ev := &r.Evidence[i]
		if ev != newest && ev.Kind == payments.EvidenceBankTransaction && ev.Amount.IsValid() && ev.Amount.Currency() == sum.Currency() {
			s, err := sum.Add(ev.Amount)
			if err != nil {
				return paidRow{}, false
			}
			sum = s
		}
	}
	return paidRow{row: r, paid: sum, date: newest.Date}, true
}

// reconcile raises every wanted condition and resolves the open alerts of the
// kind that are no longer wanted. inScope, when set, limits resolving to the
// alerts a run could see the condition for.
func (d *Detector) reconcile(ctx context.Context, kind Kind, want map[string]Condition, inScope func(Alert) bool, rep *Report) error {
	keys := make([]string, 0, len(want))
	for k := range want {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	var errs []error
	for _, k := range keys {
		res, err := d.Alerts.Raise(ctx, audit.System, want[k])
		if err != nil {
			errs = append(errs, fmt.Errorf("raising %s: %w", kind, err))
			continue
		}
		if res.Created {
			rep.Raised++
			if res.WordingErr != nil {
				rep.Delivery = append(rep.Delivery, res.WordingErr)
			}
			for _, e := range res.Delivery {
				rep.Delivery = append(rep.Delivery, e)
			}
		}
	}
	open, err := d.Store.List(ctx, StateOpen, openLimit)
	if err != nil {
		return errors.Join(append(errs, fmt.Errorf("listing open %s alerts: %w", kind, err))...)
	}
	for _, a := range open {
		if a.Kind != kind {
			continue
		}
		if _, still := want[a.Key]; still || (inScope != nil && !inScope(a)) {
			continue
		}
		if _, err := d.Alerts.Resolve(ctx, audit.System, a.ID); err != nil {
			if !errors.Is(err, ErrNotOpen) { // a person dismissed it meanwhile
				errs = append(errs, fmt.Errorf("resolving %s: %w", kind, err))
			}
			continue
		}
		rep.Resolved++
	}
	return errors.Join(errs...)
}
