package alerts

// The two alerts about expected income (ADR-0126). There is one per day of an
// income, and the message names neither the income nor its payer.

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// IncomeLate is the condition for a day more than days past that is not
// complete, not skipped and without an open question, of an income that runs,
// whose account was read after the day was that far past. An account that was
// not read since says nothing: that day is never called late.
func IncomeLate(d IncomeDay, today calendar.Date, days int) (Condition, bool) {
	if d.Done || d.Skipped || d.Question || d.Ended || d.Missing.Sign() <= 0 ||
		d.Expected.DaysUntil(today) <= days || d.Checked.IsZero() || d.Expected.DaysUntil(d.Checked) <= days {
		return Condition{}, false
	}
	facts := map[string]string{"scheduled_date": d.Scheduled.String(), "expected_date": d.Expected.String()}
	moneyFacts("expected_", d.Amount, facts)
	moneyFacts("missing_", d.Missing, facts)
	msg := fmt.Sprintf("Expected on %s: %s has not come.", d.Expected, d.Missing)
	if d.Arrived.Sign() > 0 {
		msg = fmt.Sprintf("Expected on %s: %s of %s has not come.", d.Expected, d.Missing, d.Amount)
	}
	return Condition{Kind: KindIncomeLate, ObjectType: ObjectIncome, ObjectID: d.IncomeID,
		Key: "income_late:" + d.IncomeID + ":" + d.Scheduled.String(), Facts: facts, Message: msg}, true
}

// IncomeDifferent is the condition for a complete day whose arrivals differ
// from the expected amount by more than percent, either way. differs is false
// for a day as expected; ok is false for a day that says nothing (not
// complete, skipped, with nothing arrived, or with what the income is now
// expected with: that day keeps its amount, but its alert goes away).
func IncomeDifferent(d IncomeDay, percent int) (c Condition, differs, ok bool) {
	if !d.Done || d.Skipped || d.Arrived.Sign() <= 0 || d.Arrived.Currency() != d.Amount.Currency() {
		return Condition{}, false, false
	}
	if near(d.Arrived, d.Amount, percent) {
		return Condition{}, false, true
	}
	if near(d.Arrived, d.Now, percent) {
		return Condition{}, false, false
	}
	facts := map[string]string{"scheduled_date": d.Scheduled.String(), "expected_date": d.Expected.String()}
	moneyFacts("expected_", d.Amount, facts)
	moneyFacts("arrived_", d.Arrived, facts)
	// The amounts are in the key: another amount or link is another alert.
	return Condition{Kind: KindIncomeDifferent, ObjectType: ObjectIncome, ObjectID: d.IncomeID,
		Key:     "income_different:" + d.IncomeID + ":" + d.Scheduled.String() + ":" + normalised(d.Amount) + ":" + normalised(d.Arrived),
		Facts:   facts,
		Message: fmt.Sprintf("Expected %s on %s, and %s came in.", d.Amount, d.Expected, d.Arrived)}, true, true
}

// near reports whether arrived is within percent of expected, either way.
// Amounts in two currencies are not compared: they are not near.
func near(arrived, expected money.Money, percent int) bool {
	off, err := arrived.Sub(expected)
	return err == nil && off.Abs().Amount().Mul(money.NewDecimal(100, 0)).Cmp(expected.Amount().Mul(money.NewDecimal(int64(percent), 0))) <= 0
}

func (d *Detector) incomes(ctx context.Context, today calendar.Date, set Settings, f found) error {
	month, err := today.YearMonth().AddMonths(-Lookback)
	if err != nil {
		return err
	}
	from := month.First()
	days, err := d.Incomes.Days(ctx, from, today)
	if err != nil {
		return err
	}
	slices.SortStableFunc(days, func(a, b IncomeDay) int {
		if c := strings.Compare(a.IncomeID, b.IncomeID); c != 0 {
			return c
		}
		return a.Expected.Compare(b.Expected)
	})
	// The differing days of an income since its last one as expected.
	var differing []Condition
	keep := func() {
		for _, c := range differing {
			f.add(KindIncomeDifferent, c, true)
		}
		differing = differing[:0]
	}
	for i, day := range days {
		if i > 0 && days[i-1].IncomeID != day.IncomeID {
			keep()
		}
		late, ok := IncomeLate(day, today, set[KindIncomeLate].Value)
		f.add(KindIncomeLate, late, ok)
		if c, differs, ok := IncomeDifferent(day, set[KindIncomeDifferent].Value); ok {
			if differs {
				differing = append(differing, c)
			} else {
				differing = differing[:0]
			}
		}
	}
	keep()
	// An older day than was read keeps its alert as it is.
	inScope := func(a Alert) bool {
		on, err := calendar.ParseDate(a.Facts["expected_date"])
		return err == nil && !on.Before(from)
	}
	f.inScope[KindIncomeLate], f.inScope[KindIncomeDifferent] = inScope, inScope
	return nil
}
