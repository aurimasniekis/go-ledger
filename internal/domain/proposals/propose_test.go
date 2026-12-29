package proposals_test

import (
	"context"
	"errors"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
)

// memory is the store and the reads Propose needs.
type memory struct {
	proposals.Store
	rows  []cashflow.Row
	texts map[banking.TransactionID]proposals.Text
	all   []proposals.Proposal
}

func (m *memory) Facts(context.Context, calendar.Date, calendar.Date) (cashflow.Facts, error) {
	return cashflow.Facts{Rows: m.rows}, nil
}
func (m *memory) Texts(context.Context) (map[banking.TransactionID]proposals.Text, error) {
	return m.texts, nil
}
func (m *memory) AllResolved(context.Context) (map[banking.TransactionID]string, error) {
	return nil, nil
}
func (m *memory) GetEntity(context.Context, string) (merchants.Entity, error) {
	return merchants.Entity{}, nil
}
func (m *memory) List(context.Context) ([]proposals.Proposal, error) { return m.all, nil }
func (m *memory) Apply(_ context.Context, c proposals.Change) error {
	m.all = append(m.all, c.Create...)
	return nil
}

type none struct{}

func (none) List(context.Context, commitments.ListFilter) ([]commitments.Commitment, error) {
	return nil, nil
}

// TestPropose: the assistant's series needs two payments, keeps the rule for
// what a series is and stays away once dismissed.
func TestPropose(t *testing.T) {
	m := &memory{texts: map[banking.TransactionID]proposals.Text{}}
	for id, r := range map[banking.TransactionID][2]string{
		"a": {"2026-10-05", "-9.99"}, "b": {"2026-11-05", "-9.99"}, "c": {"2026-11-20", "-50.00"},
	} {
		d, err := calendar.ParseDate(r[0])
		if err != nil {
			t.Fatal(err)
		}
		m.rows = append(m.rows, cashflow.Row{ID: id, Status: banking.StatusBooked, Date: d, Amount: money.MustParse(r[1], "EUR")})
		m.texts[id] = proposals.Text{Description: "STREAMING"}
	}
	s := proposals.Service{Store: m, Facts: m, Texts: m, Merchants: m, Commitments: none{}}
	today := calendar.MustDate(2026, 11, 21)
	suggest := func(looks proposals.Looks, ids ...banking.TransactionID) (proposals.Proposal, error) {
		return s.Propose(context.Background(), proposals.Suggestion{TransactionIDs: ids, Name: "Streaming", Looks: looks}, today)
	}
	for _, ids := range [][]banking.TransactionID{{"a"}, {"a", "c"}, {"a", "missing"}} {
		if _, err := suggest(proposals.LooksSubscription, ids...); !errors.Is(err, proposals.ErrNotASeries) {
			t.Errorf("%v: %v", ids, err)
		}
	}
	if _, err := suggest("gym", "a", "b"); !errors.Is(err, proposals.ErrSuggestion) {
		t.Errorf("looks: %v", err)
	}
	p, err := suggest(proposals.LooksContract, "a", "b")
	if err != nil || p.Origin != proposals.OriginModel || p.EveryMonths != 1 || p.Looks != proposals.LooksContract || p.Name != "Streaming" {
		t.Fatalf("proposed: %v %+v", err, p)
	}
	if _, err := suggest(proposals.LooksContract, "a", "b"); err != nil || len(m.all) != 1 {
		t.Errorf("again: %v, %d proposals", err, len(m.all))
	}
	// Once its payments are own transfers it is no cost: gone while they are
	// marked so, back when the mark is taken off.
	m.all[0].State = proposals.StateOpen
	for _, mark := range []cashflow.Mark{cashflow.MarkOwnTransfer, ""} {
		for i := range m.rows {
			m.rows[i].Mark = mark
		}
		got, err := s.Refresh(context.Background(), today)
		if want := map[bool]int{true: 0, false: 1}[mark != ""]; err != nil || len(got) != want {
			t.Errorf("mark %q: %v, %d proposals, want %d", mark, err, len(got), want)
		}
	}
	m.all[0].State = proposals.StateDismissed
	if _, err := suggest(proposals.LooksContract, "a", "b"); !errors.Is(err, proposals.ErrDismissed) {
		t.Errorf("dismissed: %v", err)
	}
}

type one struct{ c commitments.Commitment }

func (o one) List(context.Context, commitments.ListFilter) ([]commitments.Commitment, error) {
	return []commitments.Commitment{o.c}, nil
}

// TestProposeBesideAConfirmedPayment: a series one of whose payments is
// confirmed as a running commitment's is that commitment's, also for the
// payments not yet matched; an ended commitment stands for none.
func TestProposeBesideAConfirmedPayment(t *testing.T) {
	m := &memory{texts: map[banking.TransactionID]proposals.Text{}}
	for id, date := range map[banking.TransactionID]string{"a": "2026-09-05", "b": "2026-10-05", "c": "2026-11-05"} {
		d, err := calendar.ParseDate(date)
		if err != nil {
			t.Fatal(err)
		}
		m.rows = append(m.rows, cashflow.Row{ID: id, Status: banking.StatusBooked, Date: d, Amount: money.MustParse("-289.00", "EUR")})
		m.texts[id] = proposals.Text{Description: "NORTHWIND"}
	}
	m.texts["a"] = proposals.Text{Description: "NORTHWIND", PaidFor: []string{"lease"}}
	today := calendar.MustDate(2026, 11, 21)
	ended := calendar.MustDate(2026, 11, 20)
	for name, c := range map[string]struct {
		end  *calendar.Date
		want error
	}{"running": {nil, proposals.ErrCovered}, "ended": {&ended, nil}} {
		m.all = nil
		s := proposals.Service{Store: m, Facts: m, Texts: m, Merchants: m,
			Commitments: one{commitments.Commitment{ID: "lease", Name: "Car lease", Amount: money.MustParse("289.00", "EUR"), EndDate: c.end}}}
		_, err := s.Propose(context.Background(), proposals.Suggestion{TransactionIDs: []banking.TransactionID{"b", "c"}, Name: "Northwind", Looks: proposals.LooksContract}, today)
		if !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
}
