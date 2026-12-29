package proposals

import (
	"context"
	"slices"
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

// Text is what the bank wrote about a payment, and what confirmed payment
// matches say it paid.
type Text struct {
	Counterparty string
	Description  string
	// PaidFor are the commitments it is a confirmed payment of.
	PaidFor []string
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
// known to have been paid with, and the payments of the series a running
// commitment is confirmed to have been paid with: those it names, and those
// that make a series with one of them.
func (s Service) payments(ctx context.Context, today calendar.Date, cs []commitments.Commitment) ([]Payment, map[banking.TransactionID]bool, error) {
	m, err := today.YearMonth().AddMonths(-historyMonths)
	if err != nil {
		return nil, nil, err
	}
	facts, err := s.Facts.Facts(ctx, m.First(), today)
	if err != nil {
		return nil, nil, err
	}
	texts, err := s.Texts.Texts(ctx)
	if err != nil {
		return nil, nil, err
	}
	resolved, err := s.Merchants.AllResolved(ctx)
	if err != nil {
		return nil, nil, err
	}
	running := map[string]bool{}
	for _, c := range cs {
		running[c.ID] = !ended(c, today)
	}
	paid := map[banking.TransactionID]bool{}
	for id, t := range texts {
		if slices.ContainsFunc(t.PaidFor, func(c string) bool { return running[c] }) {
			paid[id] = true
		}
	}
	names := map[string]string{}
	var out, all []Payment
	transfers := cashflow.FindTransfers(facts.Rows)
	for _, r := range facts.Rows {
		t := texts[r.ID]
		if !transfers.Counts(r) || r.Amount.Sign() >= 0 {
			continue
		}
		p := Payment{ID: r.ID, Date: r.Date, Amount: r.Amount.Abs()}
		if id := resolved[r.ID]; id != "" {
			if _, ok := names[id]; !ok {
				e, err := s.Merchants.GetEntity(ctx, id)
				if err != nil {
					return nil, nil, err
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
		if p.Key == "" {
			continue
		}
		all = append(all, p)
		if len(t.PaidFor) == 0 {
			out = append(out, p)
		}
	}
	for _, series := range Detect(all, today) {
		if sharesPayment(series, paid) {
			for _, p := range series.Payments {
				paid[p.ID] = true
			}
		}
	}
	return out, paid, nil
}

// sharesPayment reports whether one of the series' payments is in the set.
func sharesPayment(s Series, ids map[banking.TransactionID]bool) bool {
	return slices.ContainsFunc(s.Payments, func(p Payment) bool { return ids[p.ID] })
}

func ended(c commitments.Commitment, today calendar.Date) bool {
	return c.EndDate != nil && c.EndDate.Before(today)
}

// aliasKey is [merchants.AliasKey], empty for a name that makes none.
func aliasKey(name string) string {
	k, ok := merchants.AliasKey(name)
	if !ok {
		return ""
	}
	return k
}

// covered reports whether a recorded commitment stands for the series by name:
// one of a similar amount under the payee's name. A commitment of another name
// stands for a series only through a confirmed payment of it.
func covered(s Series, cs []commitments.Commitment, today calendar.Date) bool {
	name := aliasKey(s.Name)
	for _, c := range cs {
		if ended(c, today) || !Same(c.Amount, s.Amount) {
			continue
		}
		other := aliasKey(c.Name)
		if name != "" && other != "" && (strings.Contains(name, other) || strings.Contains(other, name)) {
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
	cs, err := s.commitments(ctx)
	if err != nil {
		return nil, err
	}
	ps, paid, err := s.payments(ctx, today, cs)
	if err != nil {
		return nil, err
	}
	var found []Series
	for _, series := range Detect(ps, today) {
		if !sharesPayment(series, paid) && !covered(series, cs, today) {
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
	counted := map[banking.TransactionID]bool{}
	for _, p := range ps {
		counted[p.ID] = true
	}
	out := all[:0]
	for _, p := range all {
		// An open proposal whose payments no longer count (own transfers, or
		// matched since) is left out; it is back when they count again.
		counting, confirmed := 0, false
		for _, id := range p.TransactionIDs {
			if counted[id] {
				counting++
			}
			confirmed = confirmed || paid[id]
		}
		if p.State == StateOpen && (confirmed || len(p.TransactionIDs) > 0 && counting < 2 ||
			covered(Series{Name: p.Name, Amount: p.Amount}, cs, today)) {
			continue
		}
		out = append(out, p)
	}
	return out, nil
}
