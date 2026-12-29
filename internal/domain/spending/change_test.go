package spending

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func TestCompare(t *testing.T) {
	eur := func(s string) money.Money { return money.MustParse(s, "EUR") }
	for _, c := range []struct{ now, before, direction, amount string }{
		{"186.40", "213.42", ChangeLess, "27.02"},
		{"312.40", "300.00", ChangeSame, "12.40"}, // within 12 percent
		{"9.00", "4.00", ChangeSame, "5.00"},      // within 5
		{"9.01", "4.00", ChangeMore, "5.01"},
		{"0.00", "0.00", ChangeSame, "0.00"},
	} {
		got := compare(eur(c.now), eur(c.before), usualTolerance, usualFloor)
		if got.Direction != c.direction || !got.Amount.Equal(eur(c.amount)) {
			t.Errorf("%s against %s: %s %s", c.now, c.before, got.Direction, got.Amount)
		}
	}
	// With no tolerance every difference shows.
	if got := compare(eur("10.01"), eur("10.00"), 0, 0); got.Direction != ChangeMore {
		t.Errorf("exact: %s", got.Direction)
	}
	a := Amounts{Out: eur("316.60"), Payments: 9}
	if avg := a.Average(); avg == nil || !avg.Equal(eur("35.18")) {
		t.Errorf("average: %v", avg)
	}
}
