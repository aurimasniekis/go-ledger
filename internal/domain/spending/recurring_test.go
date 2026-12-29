package spending_test

import (
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
)

func TestRecurring(t *testing.T) {
	terms := func(amount string, s commitments.Schedule, end string) occurrences.Terms {
		tm := occurrences.Terms{Amount: money.MustParse(amount, "EUR"), Schedule: s, Start: date("2025-01-01")}
		if end != "" {
			d := date(end)
			tm.End = &d
		}
		return tm
	}
	got, err := spending.ComputeRecurring([]spending.Commitment{
		{ID: "rent", Terms: terms("780.00", commitments.Monthly(1, 1), ""), Groups: []string{"home"}},
		{ID: "insurance", Terms: terms("462.00", commitments.Annual(time.March, 2), ""), Groups: []string{"car"}},
		{ID: "ending", Terms: terms("10.00", commitments.Monthly(1, 15), "2027-02-15"), Groups: nil},
		{ID: "ended", Terms: terms("99.00", commitments.Monthly(1, 15), "2026-12-01"), Groups: []string{"home"}},
	}, false, date("2026-12-28"))
	if err != nil {
		t.Fatal(err)
	}
	eur := got.Currencies[0]
	if got.From != month("2026-12") || got.To != month("2027-11") {
		t.Errorf("span %v %v", got.From, got.To)
	}
	want(t, "year", eur.Year, "9852.00") // 12 rents, one insurance, three of the ending one
	want(t, "average month", eur.Month, "821.00")
	want(t, "march less often", eur.Months[3].LessOften, "462.00")
	if len(eur.Groups) != 3 || eur.Groups[0].Key != "home" || eur.Groups[1].Key != "car" || eur.Groups[2].Key != "" {
		t.Fatalf("groups %+v", eur.Groups)
	}
	if eur.Groups[0].Costs[0].Next != date("2027-01-01") {
		t.Errorf("next %v", eur.Groups[0].Costs[0].Next)
	}
}
