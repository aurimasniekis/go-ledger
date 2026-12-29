package proposals

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// A commitment for the same payments closes a proposal, whatever it is called:
// the car lease and the leasing company are one cost.
func TestCoveredByACommitmentOfAnotherName(t *testing.T) {
	today := calendar.MustDate(2026, 12, 20)
	paid := calendar.MustDate(2026, 12, 1)
	series := Series{Name: "Northwind Finance", Amount: money.MustParse("289.00", "EUR"), EveryMonths: 1}
	lease := func(amount string, s commitments.Schedule) []commitments.Commitment {
		return []commitments.Commitment{{Name: "Car lease", Amount: money.MustParse(amount, "EUR"), Schedule: s}}
	}
	monthly := func(every, day int) commitments.Schedule {
		return commitments.Schedule{Frequency: commitments.FrequencyMonthly, Interval: every, Day: day}
	}
	for name, c := range map[string]struct {
		cs   []commitments.Commitment
		want bool
	}{
		"same amount, cadence and day": {lease("289.00", monthly(1, 1)), true},
		"due across the month's end":   {lease("289.00", monthly(1, 30)), true},
		"another amount":               {lease("290.00", monthly(1, 1)), false},
		"another cadence":              {lease("289.00", monthly(3, 1)), false},
		"another time of the month":    {lease("289.00", monthly(1, 15)), false},
	} {
		if got := covered(series, paid, c.cs, today); got != c.want {
			t.Errorf("%s: covered = %v, want %v", name, got, c.want)
		}
	}
}
