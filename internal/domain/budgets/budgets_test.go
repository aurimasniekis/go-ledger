package budgets_test

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/budgets"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func month(s string) calendar.YearMonth {
	m, err := calendar.ParseYearMonth(s)
	if err != nil {
		panic(err)
	}
	return m
}

func eur(s string) money.Money { return money.MustParse(s, "EUR") }

func TestAmountHistory(t *testing.T) {
	b := budgets.Budget{Amounts: []budgets.Amount{
		{From: month("2026-10"), Amount: eur("100")}, {From: month("2027-01"), Amount: eur("150")}, {From: month("2027-03")},
	}}
	for m, want := range map[string]string{"2026-09": "", "2026-10": "100", "2026-12": "100", "2027-01": "150", "2027-02": "150", "2027-03": ""} {
		got, ok := b.In(month(m))
		if ok != (want != "") || ok && got.Amount().String() != want {
			t.Errorf("%s: %v %v, want %q", m, got, ok, want)
		}
	}
}

func TestStand(t *testing.T) {
	today, err := calendar.ParseDate("2026-12-28")
	if err != nil {
		t.Fatal(err)
	}
	first, err := calendar.ParseDate("2026-12-02")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		amount, used, m string
		today           calendar.Date
		state           budgets.State
		left            string
	}{
		{"160.00", "186.40", "2026-12", today, budgets.StateOver, "-26.40"},
		{"25.00", "23.98", "2026-12", today, budgets.StateNear, "1.02"},
		{"130.00", "118.90", "2026-12", today, budgets.StateOK, "11.10"},
		{"250.00", "219.35", "2026-12", today, budgets.StateOK, "30.65"},
		{"100.00", "20.00", "2026-12", first, budgets.StateOK, "80.00"},
		{"100.00", "60.00", "2026-12", first, budgets.StateNear, "40.00"},
		{"100.00", "100.00", "2026-11", today, budgets.StateOK, "0.00"},
		{"100.00", "-5.00", "2026-12", today, budgets.StateOK, "105.00"},
	} {
		s, err := budgets.Stand(eur(c.amount), eur(c.used), month(c.m), c.today)
		if err != nil {
			t.Fatal(err)
		}
		if s.State != c.state || s.Left.Amount().String() != c.left {
			t.Errorf("%s of %s in %s: %s %s, want %s %s", c.used, c.amount, c.m, s.State, s.Left.Amount(), c.state, c.left)
		}
	}
	if _, err := budgets.Stand(eur("1"), money.MustParse("1", "USD"), month("2026-12"), today); err == nil {
		t.Error("currencies were mixed")
	}
}
