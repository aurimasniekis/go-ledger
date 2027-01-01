package estimate

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
)

const (
	// MaxMonthsAhead bounds until: months after this month.
	MaxMonthsAhead = 12
	// lateBack is how many days back an income that did not come is listed.
	lateBack = 62
	// chosenDays is how far around the window the days of a chosen salary are
	// looked for: the longest schedule is a year.
	chosenDays = 372
)

// ErrUntil is returned for an until outside today and the last month allowed.
var ErrUntil = errors.New("until must be from today to the end of the 12th month after this month")

// Service builds estimates.
type Service struct {
	Outlook interface {
		Build(ctx context.Context, r outlook.Request) (outlook.Outlook, error)
	}
	Income interface {
		Snapshot(ctx context.Context, from, to calendar.Date) (income.Snapshot, error)
	}
	Choices func(ctx context.Context) (income.Choices, error)
	Facts   proposals.FactReader
	// Waiting are the occurrences a bank payment is suggested for.
	Waiting func(ctx context.Context) (map[string]bool, error)
	Today   func() (calendar.Date, error)
}

// Request says what to estimate.
type Request struct {
	// Until is the last day; zero means the end of next month.
	Until calendar.Date
	// Currency is the reporting currency; zero for none.
	Currency money.Currency
	// Balances is whether the caller may see bank balances. Without it the
	// estimate has no standing and names no account.
	Balances bool
}

// Estimate is the answer.
type Estimate struct {
	AsOf          calendar.Date
	Until         calendar.Date
	BalancesShown bool
	Lines         []Line
	Accounts      []outlook.Account
	Converted     *Converted
	// Checked is when each account was last read.
	Checked map[banking.AccountID]time.Time
	// Rows are the occurrences of the window.
	Rows []monthview.Row
}

// Converted is the estimate in one reporting currency. It has no lowest point:
// money in one currency does not pay for the other.
type Converted struct {
	Currency money.Currency
	End      Point
	Days     []Point
	Included []ConvertedCurrency
	Excluded []outlook.Exclusion
}

// ConvertedCurrency is a currency in the converted figure.
type ConvertedCurrency struct {
	outlook.RateUse
	// FromZero is set when it has no counted balance.
	FromZero bool
}

// Until resolves the last day of an estimate: the end of next month when none
// is asked for.
func Until(asked, today calendar.Date) (calendar.Date, error) {
	next, err := today.YearMonth().AddMonths(1)
	if err != nil {
		return calendar.Date{}, err
	}
	most, err := today.YearMonth().AddMonths(MaxMonthsAhead)
	if err != nil {
		return calendar.Date{}, err
	}
	if asked.IsZero() {
		return next.Last(), nil
	}
	if asked.Before(today) || asked.After(most.Last()) {
		return calendar.Date{}, ErrUntil
	}
	return asked, nil
}

// Build returns the estimate for r.
func (s Service) Build(ctx context.Context, r Request) (Estimate, error) {
	today, err := s.Today()
	if err != nil {
		return Estimate{}, fmt.Errorf("estimate: resolving today: %w", err)
	}
	until, err := Until(r.Until, today)
	if err != nil {
		return Estimate{}, err
	}
	o, err := s.Outlook.Build(ctx, outlook.Request{Through: until.YearMonth(), Currency: r.Currency, Balances: true})
	if err != nil {
		return Estimate{}, err
	}
	from, err := today.AddDays(-chosenDays)
	if err != nil {
		return Estimate{}, err
	}
	to, err := until.AddDays(chosenDays)
	if err != nil {
		return Estimate{}, err
	}
	snap, err := s.Income.Snapshot(ctx, from, to)
	if err != nil {
		return Estimate{}, err
	}
	choices, err := s.Choices(ctx)
	if err != nil {
		return Estimate{}, err
	}
	waiting, err := s.Waiting(ctx)
	if err != nil {
		return Estimate{}, err
	}
	starts, ahead, err := s.starts(ctx, o, today, until)
	if err != nil {
		return Estimate{}, err
	}

	out := Estimate{AsOf: today, Until: until, BalancesShown: true, Accounts: o.Accounts, Checked: map[banking.AccountID]time.Time{}, Rows: o.Rows}
	in := map[money.Currency]*Input{}
	of := func(c money.Currency) *Input {
		if in[c] == nil {
			in[c] = &Input{Currency: c, Start: starts[c], Ahead: ahead[c], Incomes: []Income{}}
		}
		return in[c]
	}
	for _, l := range o.Currencies {
		of(l.Currency)
	}
	for _, row := range o.Rows {
		principal, fees := outlook.Owed(row)
		amount := add(principal, fees)
		if amount.Sign() <= 0 {
			continue
		}
		p := Payment{OccurrenceID: row.Occurrence.ID, CommitmentID: row.Occurrence.CommitmentID, Name: row.CommitmentName,
			Due: row.Occurrence.DueDate, Amount: amount, Fees: fees, Waits: waiting[row.Occurrence.ID]}
		p.Planned, _ = outlook.PlannedDate(row)
		p.Once, p.Every = choices.For(p.CommitmentID, p.OccurrenceID)
		i := of(amount.Currency())
		i.Payments = append(i.Payments, p)
	}
	for id, a := range snap.Accounts {
		out.Checked[id] = a.CheckedAt
	}
	oldest, err := today.AddDays(-lateBack)
	if err != nil {
		return Estimate{}, err
	}
	for _, d := range snap.Days {
		i := of(d.Amount.Currency())
		j := Judge(d, accountOf(o, d, snap), today)
		if d.Done() {
			j.Counted, j.On, j.Reason = d.Remaining(), calendar.Date{}, ""
		}
		i.Around = append(i.Around, j)
		if !d.Done() && !d.Expected.Before(oldest) && !d.Expected.After(until) {
			i.Incomes = append(i.Incomes, j)
		}
	}
	for _, i := range in {
		// A currency with neither a balance nor anything in the window says
		// nothing.
		if i.Start == nil && len(i.Payments) == 0 && len(i.Incomes) == 0 && !slices.ContainsFunc(o.Currencies, func(l outlook.CurrencyLine) bool { return l.Currency == i.Currency }) {
			continue
		}
		out.Lines = append(out.Lines, Compute(today, until, *i))
	}
	slices.SortFunc(out.Lines, func(a, b Line) int { return strings.Compare(a.Currency.Code(), b.Currency.Code()) })
	if o.Converted != nil {
		out.Converted = convert(out.Lines, *o.Converted)
	}
	if !r.Balances {
		out.hide()
	}
	return out, nil
}

// hide takes away every figure and name that needs the bank balances.
func (e *Estimate) hide() {
	e.BalancesShown, e.Accounts, e.Converted, e.Checked = false, nil, nil, nil
	for n := range e.Lines {
		l := &e.Lines[n]
		l.Start, l.End, l.Lowest, l.PaymentsFirst, l.Ahead = nil, nil, nil, nil, Ahead{}
		// A day there only for what the bank booked says that it did.
		l.Days = slices.DeleteFunc(l.Days, func(d Day) bool {
			return d.Income.Sign() == 0 && d.Payments.Sign() == 0 && d.Date != e.AsOf && d.Date != e.Until
		})
		for i := range l.Days {
			l.Days[i].End, l.Days[i].Ahead = nil, Ahead{}
		}
		for i := range l.Stretches {
			l.Stretches[i].Ahead = Ahead{}
			l.Stretches[i].After, l.Stretches[i].InBank, l.Stretches[i].Lowest = nil, nil, nil
		}
	}
}

// accountOf says whether income into a day's account counts.
func accountOf(o outlook.Outlook, d income.Day, snap income.Snapshot) Account {
	if d.AccountID == "" {
		return Account{Reason: ReasonNoAccount}
	}
	out := Account{Reason: ReasonNoBalance, Checked: snap.Checked(d.AccountID)}
	for _, a := range o.Accounts {
		if a.ID != d.AccountID {
			continue
		}
		switch a.NotCounted {
		case "":
			for _, b := range a.Balances {
				if b.Amount.Currency() == d.Amount.Currency() {
					out.Reason, out.PendingInBalance = "", b.Type != banking.BalanceBooked
				}
			}
		case outlook.NotCountedPurpose, outlook.NotCountedOwed:
			out.Reason = ReasonNotCounted
		case outlook.NotCountedDisconnected:
			out.Reason = ReasonDisconnected
		}
	}
	return out
}

// starts works out where each currency with a counted balance stands today.
// Every booked transaction after its own account's balance date counts, own
// transfers included, so that one rule covers a salary, a rent and groceries;
// only a payment confirmed while it was pending counts as in the outlook, in the
// balance or in Pending, whatever its booking date (ADR-0128). A
// bank also books with a date that is still to come (the next working day):
// those until the last day are returned apart, for their own dates.
func (s Service) starts(ctx context.Context, o outlook.Outlook, today, until calendar.Date) (map[money.Currency]*Start, map[money.Currency][]Booking, error) {
	type held struct {
		account  banking.AccountID
		currency money.Currency
	}
	asOf := map[held]calendar.Date{}
	out := map[money.Currency]*Start{}
	oldest := today
	for _, a := range o.Accounts {
		if a.NotCounted != "" {
			continue
		}
		for _, b := range a.Balances {
			cur := b.Amount.Currency()
			asOf[held{a.ID, cur}] = b.AsOf
			if b.AsOf.Before(oldest) {
				oldest = b.AsOf
			}
			st := out[cur]
			if st == nil {
				z := zeroOf(cur)
				st = &Start{Balance: z, From: b.AsOf, To: b.AsOf, BookedIn: z, BookedOut: z, Recorded: z, Pending: z}
				out[cur] = st
			}
			st.Balance = add(st.Balance, b.Amount)
			if b.AsOf.Before(st.From) {
				st.From = b.AsOf
			}
			if b.AsOf.After(st.To) {
				st.To = b.AsOf
			}
			st.Stale = st.Stale || a.Freshness.Stale
		}
	}
	if len(out) == 0 {
		return out, nil, nil
	}
	for _, l := range o.Currencies {
		if st := out[l.Currency]; st != nil && l.PendingPayments != nil {
			st.Pending = add(st.Pending, l.PendingPayments.Amount)
		}
	}
	// What of a booked transaction the outlook has counted already.
	counted := map[string]money.Money{}
	for _, c := range o.Confirmed {
		if !c.Booked {
			continue
		}
		v := c.Amount
		if have, ok := counted[c.TransactionID]; ok {
			v = add(v, have)
		}
		counted[c.TransactionID] = v
	}
	covered := outlook.Cover(o.Confirmed)
	ahead := map[money.Currency][]Booking{}
	facts, err := s.Facts.Facts(ctx, oldest, until)
	if err != nil {
		return nil, nil, err
	}
	for _, r := range facts.Rows {
		since, ok := asOf[held{r.AccountID, r.Amount.Currency()}]
		if !ok || r.Status != banking.StatusBooked || r.NoLongerReported || r.Superseded || !r.Date.After(since) || r.Date.After(until) {
			continue
		}
		if c, ok := counted[string(r.ID)]; ok {
			if r.Amount = add(r.Amount, c); r.Amount.Sign() == 0 {
				continue
			}
		}
		if r.Date.After(today) {
			ahead[r.Amount.Currency()] = append(ahead[r.Amount.Currency()], Booking{Date: r.Date, Amount: r.Amount})
			continue
		}
		st := out[r.Amount.Currency()]
		if r.Amount.Sign() > 0 {
			st.BookedIn = add(st.BookedIn, r.Amount)
		} else {
			st.BookedOut = add(st.BookedOut, r.Amount.Abs())
		}
	}
	for _, row := range o.Rows {
		if row.State.Status == payments.StatusCancelled {
			continue
		}
		for _, e := range row.Evidence {
			st := out[e.Amount.Currency()]
			if e.Kind == payments.EvidenceManual && st != nil && e.Amount.Currency() == row.Occurrence.Amount.Currency() && e.Date.After(st.From) {
				st.Recorded = add(st.Recorded, covered.Rest(e.OccurrenceID, e.Amount))
			}
		}
	}
	return out, ahead, nil
}

// convert adds up the ends of the days, each currency at the outlook's rate.
func convert(lines []Line, o outlook.Converted) *Converted {
	out := &Converted{Currency: o.Currency, Included: []ConvertedCurrency{}, Excluded: o.Excluded, Days: []Point{}}
	type track struct {
		start money.Money
		days  []Day
	}
	var tracks []track
	standing := false
	var dates []calendar.Date
	for _, l := range lines {
		n := slices.IndexFunc(o.Included, func(u outlook.RateUse) bool { return u.Currency == l.Currency })
		if n < 0 {
			continue
		}
		t := track{start: zeroOf(l.Currency)}
		if l.Start != nil {
			t.start, standing = l.Start.Amount(), true
		}
		at := t.start
		for _, d := range l.Days {
			at = d.after(at)
			end := at
			d.End = &end
			t.days = append(t.days, d)
			if !slices.Contains(dates, d.Date) {
				dates = append(dates, d.Date)
			}
		}
		tracks = append(tracks, t)
		out.Included = append(out.Included, ConvertedCurrency{RateUse: o.Included[n], FromZero: l.Start == nil})
	}
	if !standing {
		return nil
	}
	slices.SortFunc(dates, calendar.Date.Compare)
	for _, date := range dates {
		p := Point{Date: date, Amount: zeroOf(o.Currency)}
		for _, t := range tracks {
			end := t.start
			for _, d := range t.days {
				if !d.Date.After(date) {
					end = *d.End
					p.About = p.About || d.About
				}
			}
			if v, ok := o.Apply(end); ok {
				p.Amount = add(p.Amount, v)
			}
		}
		out.Days = append(out.Days, p)
	}
	out.End = out.Days[len(out.Days)-1]
	return out
}
