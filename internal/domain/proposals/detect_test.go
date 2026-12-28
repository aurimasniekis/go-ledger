package proposals_test

import (
	"fmt"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
)

var today, _ = calendar.ParseDate("2026-12-28")

func payments(key string, amounts string, dates ...string) []proposals.Payment {
	var out []proposals.Payment
	for i, s := range dates {
		d, err := calendar.ParseDate(s)
		if err != nil {
			panic(err)
		}
		out = append(out, proposals.Payment{ID: banking.TransactionID(fmt.Sprintf("%s%02d", key, i)), Date: d,
			Amount: money.MustParse(amounts, "EUR"), Key: key, Name: key})
	}
	return out
}

func TestDetect(t *testing.T) {
	join := func(ps ...[]proposals.Payment) []proposals.Payment {
		var out []proposals.Payment
		for _, p := range ps {
			out = append(out, p...)
		}
		return out
	}
	for _, c := range []struct {
		name  string
		in    []proposals.Payment
		every []int
	}{
		{"monthly", payments("tram", "28.00", "2026-10-02", "2026-11-02", "2026-12-02"), []int{1}},
		{"five days either way", payments("a", "9", "2026-10-07", "2026-11-02", "2026-12-07"), []int{1}},
		{"six days is too far", payments("a", "9", "2026-10-09", "2026-11-02", "2026-12-08"), nil},
		{"month ends", payments("a", "9", "2026-09-30", "2026-10-31", "2026-11-30", "2026-12-28"), []int{1}},
		{"two are not enough", payments("a", "9", "2026-11-02", "2026-12-02"), nil},
		{"quarterly", payments("a", "30", "2026-05-10", "2026-08-10", "2026-11-10"), []int{3}},
		{"yearly", payments("a", "30", "2024-12-20", "2025-12-20", "2026-12-20"), []int{12}},
		{"ended long ago", payments("a", "9", "2026-01-02", "2026-02-02", "2026-03-02"), nil},
		{"amount 10 % off", join(payments("a", "100", "2026-10-02", "2026-11-02"), payments("a", "110", "2026-12-02")), []int{1}},
		{"amount over 10 % off", join(payments("a", "100", "2026-10-02", "2026-11-02"), payments("a", "110.01", "2026-12-02")), nil},
		{"weekly is not proposed", payments("shop", "20", "2026-10-02", "2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11", "2026-12-18", "2026-12-25"), nil},
		{"a subscription beside other purchases", join(payments("big", "12.99", "2026-10-02", "2026-11-02", "2026-12-02"), payments("big", "80", "2026-10-11", "2026-11-19")), []int{1}},
		{"two amounts are two series", join(payments("host", "20", "2026-10-02", "2026-11-02", "2026-12-02"), payments("host", "40", "2026-10-15", "2026-11-15", "2026-12-15")), []int{1, 1}},
	} {
		got := proposals.Detect(c.in, today)
		var every []int
		for _, s := range got {
			every = append(every, s.EveryMonths)
		}
		if fmt.Sprint(every) != fmt.Sprint(c.every) {
			t.Errorf("%s: got %v, want %v", c.name, every, c.every)
		}
	}
}
