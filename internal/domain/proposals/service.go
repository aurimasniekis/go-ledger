package proposals

import (
	"context"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// historyMonths is how far back series are looked for: three payments of a
// yearly series.
const historyMonths = 37

// Text is what the bank wrote about a payment, and whether a confirmed payment
// match already says what it paid.
type Text struct {
	Counterparty string
	Description  string
	Matched      bool
	// The bank's facts a proposal lists beside the text.
	AccountID banking.AccountID
	Date      calendar.Date
	Amount    money.Money
}

// The reads detection is composed of.
type (
	// FactReader reads the facts the cash flow counts.
	FactReader interface {
		Facts(ctx context.Context, from, to calendar.Date) (cashflow.Facts, error)
	}
	// TextReader reads the payments' texts and matches.
	TextReader interface {
		Texts(ctx context.Context) (map[banking.TransactionID]Text, error)
	}
	// MerchantReader reads the resolved merchants and their names.
	MerchantReader interface {
		AllResolved(ctx context.Context) (map[banking.TransactionID]string, error)
		GetEntity(ctx context.Context, id string) (merchants.Entity, error)
	}
	// CommitmentReader lists the recorded commitments.
	CommitmentReader interface {
		List(ctx context.Context, f commitments.ListFilter) ([]commitments.Commitment, error)
	}
)

// Service finds series in the payments and keeps the proposals up to date.
// Proposals are derived from bank facts: refreshing them changes no fact and
// decides nothing for the person.
type Service struct {
	Store       Store
	Facts       FactReader
	Texts       TextReader
	Merchants   MerchantReader
	Commitments CommitmentReader
}

// payments returns the outgoing payments that count and that no commitment is
// known to have been paid with.
func (s Service) payments(ctx context.Context, today calendar.Date) ([]Payment, error) {
	m, err := today.YearMonth().AddMonths(-historyMonths)
	if err != nil {
		return nil, err
	}
	facts, err := s.Facts.Facts(ctx, m.First(), today)
	if err != nil {
		return nil, err
	}
	texts, err := s.Texts.Texts(ctx)
	if err != nil {
		return nil, err
	}
	resolved, err := s.Merchants.AllResolved(ctx)
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	var out []Payment
	transfers := cashflow.FindTransfers(facts.Rows)
	for _, r := range facts.Rows {
		t := texts[r.ID]
		if !transfers.Counts(r) || r.Amount.Sign() >= 0 || t.Matched {
			continue
		}
		p := Payment{ID: r.ID, Date: r.Date, Amount: r.Amount.Abs()}
		if id := resolved[r.ID]; id != "" {
			if _, ok := names[id]; !ok {
				e, err := s.Merchants.GetEntity(ctx, id)
				if err != nil {
					return nil, err
				}
				names[id] = e.DisplayName
			}
			p.Key, p.Name, p.MerchantID = id, names[id], id
		} else {
			name := strings.TrimSpace(t.Counterparty)
			if name == "" {
				name = strings.TrimSpace(t.Description)
			}
			p.Key, p.Name = aliasKey(name), name
		}
		if p.Key != "" {
			out = append(out, p)
		}
	}
	return out, nil
}

// aliasKey is [merchants.AliasKey], empty for a name that makes none.
func aliasKey(name string) string {
	k, ok := merchants.AliasKey(name)
	if !ok {
		return ""
	}
	return k
}

// covered reports whether a recorded commitment already stands for the series:
// one of a similar amount under the payee's name, or, under any name, one of
// exactly the amount that falls due as often and at the time the payments are
// made. paid is the date of the latest payment, zero when not known.
func covered(s Series, paid calendar.Date, cs []commitments.Commitment, today calendar.Date) bool {
	name := aliasKey(s.Name)
	for _, c := range cs {
		if c.EndDate != nil && c.EndDate.Before(today) || !Same(c.Amount, s.Amount) {
			continue
		}
		other := aliasKey(c.Name)
		if name != "" && other != "" && (strings.Contains(name, other) || strings.Contains(other, name)) {
			return true
		}
		if exact(c.Amount, s.Amount) && !paid.IsZero() && dueAsPaid(c.Schedule, s.EveryMonths, paid) {
			return true
		}
	}
	return false
}

func exact(a, b money.Money) bool {
	n, err := a.Cmp(b)
	return err == nil && n == 0
}

// dueDays is how far from its due day a payment may be made and still be read
// as that commitment's, under another name.
const dueDays = 3

// dueAsPaid reports whether the schedule falls due every given number of
// months, within [dueDays] of the day (and, yearly, in the month) paid.
func dueAsPaid(s commitments.Schedule, every int, paid calendar.Date) bool {
	months := s.Interval
	if s.Frequency == commitments.FrequencyAnnual {
		months = 12
	}
	if months != every {
		return false
	}
	// The due date nearest the payment, also across a month's end.
	for _, shift := range []int{-1, 0, 1} {
		ym, err := paid.YearMonth().AddMonths(shift)
		if err != nil || s.Frequency == commitments.FrequencyAnnual && ym.First().Month() != s.Month {
			continue
		}
		due, err := ym.First().AddDays(min(s.Day, ym.Last().Day()) - 1)
		if err != nil {
			continue
		}
		if days := due.DaysUntil(paid); days >= -dueDays && days <= dueDays {
			return true
		}
	}
	return false
}

const commitmentPage = 200

func (s Service) commitments(ctx context.Context) ([]commitments.Commitment, error) {
	var out []commitments.Commitment
	f := commitments.ListFilter{Limit: commitmentPage}
	for {
		cs, err := s.Commitments.List(ctx, f)
		if err != nil {
			return nil, err
		}
		if len(cs) <= commitmentPage {
			return append(out, cs...), nil
		}
		out = append(out, cs[:commitmentPage]...)
		f.After = cs[commitmentPage-1].ID
	}
}

// Refresh looks for series and records what changed, then returns every
// proposal, newest first. An open proposal that a recorded commitment now
// stands for, or whose payments no longer count, is left out.
func (s Service) Refresh(ctx context.Context, today calendar.Date) ([]Proposal, error) {
	ps, err := s.payments(ctx, today)
	if err != nil {
		return nil, err
	}
	cs, err := s.commitments(ctx)
	if err != nil {
		return nil, err
	}
	var found []Series
	for _, series := range Detect(ps, today) {
		if !covered(series, series.Payments[len(series.Payments)-1].Date, cs, today) {
			found = append(found, series)
		}
	}
	stored, err := s.Store.List(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.Store.Apply(ctx, Reconcile(stored, found)); err != nil {
		return nil, err
	}
	all, err := s.Store.List(ctx)
	if err != nil {
		return nil, err
	}
	// The payments that still count and that no commitment was paid with.
	dates := map[banking.TransactionID]calendar.Date{}
	for _, p := range ps {
		dates[p.ID] = p.Date
	}
	out := all[:0]
	for _, p := range all {
		var last calendar.Date
		if n := len(p.TransactionIDs); n > 0 {
			last = dates[p.TransactionIDs[n-1]]
		}
		// An open proposal whose payments no longer count (own transfers, or
		// matched since) is left out; it is back when they count again.
		counting := 0
		for _, id := range p.TransactionIDs {
			if _, ok := dates[id]; ok {
				counting++
			}
		}
		if p.State == StateOpen && len(p.TransactionIDs) > 0 && counting < 2 {
			continue
		}
		if p.State == StateOpen && covered(Series{Name: p.Name, Amount: p.Amount, EveryMonths: p.EveryMonths}, last, cs, today) {
			continue
		}
		out = append(out, p)
	}
	return out, nil
}
