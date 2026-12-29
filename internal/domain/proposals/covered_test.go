package proposals

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// By name alone only a commitment under the payee's name stands for a series:
// amount, rhythm and day agreeing under another name say nothing.
func TestCoveredByName(t *testing.T) {
	today := calendar.MustDate(2026, 12, 20)
	before := calendar.MustDate(2026, 12, 19)
	series := Series{Name: "Tunely", Amount: money.MustParse("9.99", "EUR"), EveryMonths: 1}
	named := func(name, amount string, end *calendar.Date) []commitments.Commitment {
		return []commitments.Commitment{{Name: name, Amount: money.MustParse(amount, "EUR"), EndDate: end,
			Schedule: commitments.Schedule{Frequency: commitments.FrequencyMonthly, Interval: 1, Day: 2}}}
	}
	for name, c := range map[string]struct {
		cs   []commitments.Commitment
		want bool
	}{
		"same payee":     {named("Tunely", "9.99", nil), true},
		"another name":   {named("Cinelo", "9.99", nil), false},
		"another amount": {named("Tunely", "15.00", nil), false},
		"ended":          {named("Tunely", "9.99", &before), false},
	} {
		if got := covered(series, c.cs, today); got != c.want {
			t.Errorf("%s: covered = %v, want %v", name, got, c.want)
		}
	}
}
