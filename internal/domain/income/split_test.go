package income

import (
	"fmt"
	"strconv"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func percent(s string) Part { return Part{Share: SharePercent, Percent: money.MustParseDecimal(s)} }
func fixed(amount, currency string) Part {
	return Part{Share: ShareAmount, Amount: money.MustParse(amount, currency)}
}

var rest = Part{Share: ShareRest}

func TestDivide(t *testing.T) {
	for _, tt := range []struct {
		name, whole string
		parts       []Part
		want        string
	}{
		{"40 % and the rest", "2500.00 EUR", []Part{percent("40"), rest}, "1000.00 1500.00"},
		{"an amount and the rest", "2500 EUR", []Part{fixed("900", "EUR"), rest}, "900.00 1600.00"},
		{"what does not divide evenly", "1000.01 EUR", []Part{percent("33.33"), percent("33.33"), rest}, "333.30 333.30 333.41"},
		{"half a cent goes to the even one", "0.05 EUR", []Part{percent("50"), rest}, "0.02 0.03"},
		{"no decimals", "100001 JPY", []Part{percent("40"), rest}, "40000 60001"},
		{"no decimals, a tie", "5 JPY", []Part{percent("50"), rest}, "2 3"},
		{"three decimals", "100.001 KWD", []Part{percent("33.33"), rest}, "33.330 66.671"},
		{"four parts", "2500.00 EUR", []Part{percent("10"), fixed("100.50", "EUR"), percent("0.01"), rest}, "250.00 100.50 0.25 2149.25"},
		{"nothing left", "2500.00 EUR", []Part{fixed("2500.00", "EUR"), rest}, "parts"},
		{"less than nothing left", "2500.00 EUR", []Part{percent("60"), percent("60"), rest}, "parts"},
		{"rounded away the rest", "0.01 EUR", []Part{percent("99"), rest}, "parts"},
		{"a part of nothing", "0.10 EUR", []Part{percent("1"), rest}, "parts[0].percent"},
		{"finer than a cent", "2500.005 EUR", []Part{percent("40"), rest}, "amount"},
		{"a part finer than a yen", "2500 JPY", []Part{fixed("0.5", "JPY"), rest}, "parts[0].amount"},
		{"another currency", "2500.00 EUR", []Part{fixed("10.00", "USD"), rest}, "parts[0].amount"},
		{"100 %", "2500.00 EUR", []Part{percent("100"), rest}, "parts[0].percent"},
		{"0 %", "2500.00 EUR", []Part{percent("0"), rest}, "parts[0].percent"},
		{"three decimals of a percentage", "2500.00 EUR", []Part{percent("33.333"), rest}, "parts[0].percent"},
		{"no rest", "2500.00 EUR", []Part{percent("40"), percent("60")}, "parts[1].share"},
		{"the rest first", "2500.00 EUR", []Part{rest, rest}, "parts[0].share"},
		{"one part", "2500.00 EUR", []Part{rest}, "parts"},
		{"five parts", "2500.00 EUR", []Part{percent("1"), percent("1"), percent("1"), percent("1"), rest}, "parts"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			amount, currency, _ := strings.Cut(tt.whole, " ")
			whole := money.MustParse(amount, currency)
			got, errs := Divide(whole, tt.parts)
			var out []string
			for _, e := range errs {
				out = append(out, e.Field)
			}
			sum, _ := money.Zero(whole.Currency(), 0)
			for _, m := range got {
				out = append(out, m.Amount().String())
				sum, _ = sum.Add(m)
			}
			if s := strings.Join(out, " "); s != tt.want {
				t.Errorf("got %s, want %s", s, tt.want)
			}
			if len(errs) == 0 && !sum.Equal(whole) {
				t.Errorf("the parts add up to %s, not %s", sum, whole)
			}
		})
	}
}

// Whatever the whole and the percentage, the parts add up to it exactly.
func TestDivideAlwaysAddsUp(t *testing.T) {
	for _, currency := range []string{"EUR", "JPY", "KWD"} {
		scale, _ := money.MustParseCurrency(currency).MinorUnits()
		for n := int64(1000); n < 200000; n += 7919 {
			whole, err := money.New(money.NewDecimal(n, scale), money.MustParseCurrency(currency))
			if err != nil {
				t.Fatal(err)
			}
			for p := int64(1); p < 5000; p += 373 {
				got, errs := Divide(whole, []Part{{Share: SharePercent, Percent: money.NewDecimal(p, 2)}, {Share: SharePercent, Percent: money.NewDecimal(p, 2)}, rest})
				if len(errs) > 0 {
					continue // a part of nothing
				}
				sum := got[0]
				for _, m := range got[1:] {
					sum, _ = sum.Add(m)
				}
				if !sum.Equal(whole) || got[0].Amount().Scale() != scale || got[2].Amount().Scale() != scale {
					t.Fatalf("%s at %d/100 %%: %v", whole, p, got)
				}
			}
		}
	}
}

func goodSplit(t *testing.T) SplitFields {
	first, last := percent("40"), rest
	first.Schedule, last.Schedule = Schedule{DayOfMonth, 1, 15, WeekendBefore}, Schedule{LastWorkingDay, 1, 0, WeekendSame}
	return SplitFields{Fields: Fields{Name: "Salary", Amount: eur(t, "2500.00"), Kind: Exact, Start: date(t, "2027-01-01")}, Parts: []Part{first, last}}
}

func TestValidateSplit(t *testing.T) {
	if errs := goodSplit(t).Validate(); len(errs) != 0 {
		t.Fatalf("%v", errs)
	}
	for field, change := range map[string]func(f *SplitFields){
		"name":                      func(f *SplitFields) { f.Name = "" },
		"amount":                    func(f *SplitFields) { f.Amount = eur(t, "0.00") },
		"parts":                     func(f *SplitFields) { f.Parts = f.Parts[1:] },
		"parts[0].schedule.day":     func(f *SplitFields) { f.Parts[0].Schedule.Day = 32 },
		"parts[1].schedule.weekend": func(f *SplitFields) { f.Parts[1].Schedule.Weekend = "" },
		"parts[0].schedule":         func(f *SplitFields) { f.Parts[0].Schedule = Schedule{EveryWeeks, 1, 0, WeekendSame} },
		"parts[1].schedule":         func(f *SplitFields) { f.Parts[0].Schedule.Day = 31 },
	} {
		f := goodSplit(t)
		change(&f)
		if errs := f.Validate(); len(errs) != 1 || errs[0].Field != field {
			t.Errorf("%s: %v", field, errs)
		}
	}
}

func TestPlace(t *testing.T) {
	s := Split{SplitFields: SplitFields{Parts: []Part{{IncomeID: "a", Schedule: Schedule{Day: 10}}, {IncomeID: "b", Share: ShareRest, Schedule: Schedule{Day: 20}}}}, Former: []string{"old"}}
	// A name, or the day of a part without one.
	for in, want := range map[string]string{
		"20 _":    "b _",
		"5 20":    "a b",
		"20 10":   "b a",
		"a 20 5":  "a b _",
		"5 rest":  "a b",
		"rest":    "b",
		"b rest":  "b a",
		"_ _":     "a b",
		"_ _ _":   "a b _",
		"a _ b":   "a _ b",
		"_ b":     "a b",
		"_ a":     "_ a",
		"b a":     "b a",
		"old b":   "old b",
		"a a":     "parts[1].income_id",
		"other b": "parts[0].income_id",
	} {
		var parts []Part
		for _, id := range strings.Fields(in) {
			p := Part{IncomeID: strings.Trim(id, "_")}
			if day, err := strconv.Atoi(id); err == nil {
				p = Part{Schedule: Schedule{Day: day}}
			}
			if id == "rest" {
				p = Part{Share: ShareRest, Schedule: Schedule{Day: 10}}
			}
			parts = append(parts, p)
		}
		got, errs := s.Place(parts)
		var out []string
		for _, p := range got {
			if p.IncomeID == "" {
				p.IncomeID = "_"
			}
			out = append(out, p.IncomeID)
		}
		if len(errs) > 0 {
			out = []string{errs[0].Field}
		}
		if g := strings.Join(out, " "); g != want {
			t.Errorf("%s: got %s, want %s", in, g, want)
		}
	}
}

func TestCombineOffers(t *testing.T) {
	today := date(t, "2027-01-11")
	twice := []string{"2026-10-15 1000.00", "2026-10-30 1500.00", "2026-11-13 1000.00", "2026-11-30 1500.00", "2026-12-15 1000.00", "2026-12-31 1500.00"}
	show := func(txns []Transaction) string {
		var out []string
		found, err := Find(t.Context(), txns, today)
		if err != nil {
			t.Fatal(err)
		}
		for _, o := range Combine(found) {
			if !ValidKey(o.Key) {
				t.Errorf("key %s", o.Key)
			}
			if o.Split == nil {
				out = append(out, fmt.Sprintf("%s %s %d x%d", o.PayerName, o.Draft.Schedule.Kind, o.Draft.Schedule.Every, len(o.Payments)))
				continue
			}
			s := fmt.Sprintf("%s %s %s from %s x%d next %s:", o.PayerName, o.Split.Amount.Amount(), o.Split.Kind, o.Split.Start, len(o.Payments), o.Next.Expected)
			for i, m := range o.Split.Incomes() {
				s += fmt.Sprintf(" %s %d %s", o.Split.Parts[i].Share, m.Schedule.monthDay(), m.Amount.Amount())
			}
			out = append(out, s)
		}
		return strings.Join(out, "; ")
	}
	for _, tt := range []struct {
		name, want string
		txns       []Transaction
	}{
		{"twice a month", "acme 2500.00 exact from 2027-01-15 x6 next 2027-01-15: amount 15 1000.00 rest 31 1500.00", series(t, acme, twice...)},
		{"twice a month, one varies", "acme 2500.00 about from 2027-01-15 x6 next 2027-01-15: amount 15 1000.00 rest 31 1500.00",
			series(t, acme, "2026-10-15 1000.00", "2026-10-30 1500.00", "2026-11-13 1000.00", "2026-11-30 1500.00", "2026-12-15 1000.00", "2026-12-31 1510.00")},
		{"two payers", "acme day_of_month 1 x3; beta last_working_day 1 x3",
			append(series(t, acme, twice[0], twice[2], twice[4]), series(t, beta, twice[1], twice[3], twice[5])...)},
		{"every two weeks is no split", "acme every_weeks 2 x6", series(t, acme, "2026-10-23 700.00", "2026-11-06 700.00", "2026-11-20 700.00", "2026-12-04 700.00", "2026-12-18 700.00", "2027-01-01 700.00")},
		{"once a month", "acme last_working_day 1 x3", series(t, acme, twice[1], twice[3], twice[5])},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := show(tt.txns); got != tt.want {
				t.Errorf("\n got %s\nwant %s", got, tt.want)
			}
		})
	}
	if a := "00112233445566778899aabb-s2-15"; !SameSeries(a, "00112233445566778899aabb-s2-16") || SameSeries(a, "00112233445566778899aabb-m1-15") || SameSeries(a, "00112233445566778899aabb-s3-15") {
		t.Error("the same split of two keys")
	}
}
