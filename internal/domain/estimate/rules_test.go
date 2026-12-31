package estimate

import (
	"fmt"
	"math/rand/v2"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
)

// The order of the rules that choose a payment's stretch, and what they fall
// back to.
func TestPlacement(t *testing.T) {
	once := func(day string) income.Choice {
		return income.Choice{Once: true, IncomeID: "i-Salary A", Scheduled: date(t, day)}
	}
	every := func(p income.Pick) income.Choice { return income.Choice{IncomeID: "i-Salary A", Pick: p} }
	tests := map[string]struct {
		change  func(s *scene)
		stretch int
		by      Placement
	}{
		"its due date":             {func(*scene) {}, 2, ByDueDate},
		"once":                     {func(s *scene) { s.choices.Occurrences["o-Insurance"] = once("2027-01-15") }, 1, ByOccurrence},
		"once, a day that is gone": {func(s *scene) { s.choices.Occurrences["o-Insurance"] = once("2027-01-16") }, 2, ByDueDate},
		"once, a skipped day": {func(s *scene) {
			s.choices.Occurrences["o-Insurance"] = once("2027-01-15")
			s.days[0].Decision = income.Skipped
		}, 1, ByDueDate},
		"every time":               {func(s *scene) { s.choices.Commitments["c-Insurance"] = every(income.OnOrBefore) }, 1, ByCommitment},
		"every time, no day after": {func(s *scene) { s.choices.Commitments["c-Insurance"] = every(income.After) }, 2, ByDueDate},
		"a skipped day falls back": {func(s *scene) {
			s.choices.Commitments["c-Insurance"] = every(income.OnOrBefore)
			s.days[0].Decision = income.Skipped
		}, 1, ByDueDate},
		"by its date overrides every time": {func(s *scene) {
			s.choices.Commitments["c-Insurance"] = every(income.OnOrBefore)
			s.choices.Occurrences["o-Insurance"] = income.Choice{Once: true}
		}, 2, ByDueDate},
		"a gone once falls back to every": {func(s *scene) {
			s.choices.Commitments["c-Insurance"] = every(income.OnOrBefore)
			s.choices.Occurrences["o-Insurance"] = once("2027-01-16")
		}, 1, ByCommitment},
		"another currency falls back": {func(s *scene) {
			s.choices.Commitments["c-Insurance"] = every(income.OnOrBefore)
			s.days[0].Amount = amount(t, "1100.00", "USD")
		}, 1, ByDueDate},
		"a day that arrived is now": {func(s *scene) {
			s.choices.Commitments["c-Insurance"] = every(income.OnOrBefore)
			s.arrived("Salary A", "2027-01-11", "1100.00")
		}, 0, ByCommitment},
		"a day after the window is the last": {func(s *scene) {
			s.salary("Salary A", "2027-02-15", "1100.00", income.Exact)
			s.choices.Commitments["c-Insurance"] = every(income.After)
		}, 2, ByCommitment},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			s := exampleA(t)
			tt.change(s)
			l := line(t, s.estimate("2027-01-31"), "EUR")
			for n, st := range l.Stretches {
				for _, p := range st.Items {
					if p.Name == "Insurance" && (n != tt.stretch || p.PlacedBy != tt.by) {
						t.Errorf("in stretch %d by %s, want %d by %s", n, p.PlacedBy, tt.stretch, tt.by)
					}
				}
			}
		})
	}
	// Overdue comes before any choice; a deferral before the choice for every
	// time and after the one for this time.
	s := exampleA(t).defer_("Insurance", "2027-01-31", "").defer_("Internet", "2027-01-30", "")
	s.choices.Commitments["c-Phone"] = every(income.OnOrBefore)
	s.choices.Commitments["c-Internet"] = every(income.OnOrBefore)
	s.choices.Occurrences["o-Insurance"] = once("2027-01-15")
	got := map[string]Placement{}
	for _, st := range line(t, s.estimate("2027-01-31"), "EUR").Stretches {
		for _, p := range st.Items {
			got[p.Name] = p.PlacedBy
		}
	}
	if got["Phone"] != ByOverdue || got["Internet"] != ByDeferral || got["Insurance"] != ByOccurrence {
		t.Errorf("%v", got)
	}
}

func TestStretchesAndNames(t *testing.T) {
	s := exampleA(t).salary("Bonus", "2027-01-29", "10.00", income.Exact).salary("Cashback", "2027-01-20", "5.00", income.Exact).salary("Salary A", "2027-01-22", "50.00", income.Exact)
	s.days[3].StartsStretch = false
	l := line(t, s.estimate("2027-01-31"), "EUR")
	var got []string
	for _, st := range l.Stretches {
		for _, x := range st.Starts {
			got = append(got, fmt.Sprintf("%s %s %v", x.On.String()[8:], x.Name, x.NameWithDate))
		}
	}
	same(t, "starts", fmt.Sprint(got), "[15 Salary A true 22 Salary A true 29 Salary B false 29 Bonus false]")
	if n := len(l.Stretches); n != 4 {
		t.Errorf("%d stretches, want 4: two on one day start one, a small sum none", n)
	}
	// One payer of two incomes.
	s = exampleA(t)
	s.days[0].PayerKey, s.days[1].PayerKey = "employer", "employer"
	if l = line(t, s.estimate("2027-01-31"), "EUR"); !l.Stretches[1].Starts[0].NameWithDate || !l.Stretches[2].Starts[0].NameWithDate {
		t.Error("two salaries of one payer need the date")
	}
	// Without income there is one stretch.
	s = exampleA(t)
	s.days = nil
	if l = line(t, s.estimate("2027-01-31"), "EUR"); len(l.Stretches) != 1 || len(l.Stretches[0].Items) != 6 {
		t.Errorf("%s", table(l))
	}
}

func TestNotCounted(t *testing.T) {
	for reason, change := range map[Reason]func(s *scene){
		ReasonNoAccount:    func(s *scene) { s.days[0].AccountID = "" },
		ReasonNotCounted:   func(s *scene) { s.accounts[0].NotCounted = outlook.NotCountedPurpose },
		ReasonDisconnected: func(s *scene) { s.accounts[0].NotCounted = outlook.NotCountedDisconnected },
		ReasonNoBalance:    func(s *scene) { s.accounts[0].Balances = nil },
	} {
		s := exampleA(t)
		change(s)
		l := line(t, s.estimate("2027-01-31"), "EUR")
		if i := l.Incomes[0]; i.Reason != reason || i.Counted.Sign() != 0 || !i.On.IsZero() {
			t.Errorf("%s: %+v", reason, i)
		}
	}
}

func TestUntil(t *testing.T) {
	today := date(t, "2027-01-11")
	for asked, want := range map[string]string{"": "2027-02-28", "2027-01-11": "2027-01-11", "2028-01-31": "2028-01-31", "2028-02-01": "", "2027-01-10": ""} {
		var d calendar.Date
		if asked != "" {
			d = date(t, asked)
		}
		got, err := Until(d, today)
		if want == "" && err == nil || want != "" && (err != nil || got != date(t, want)) {
			t.Errorf("until %q: %v %v", asked, got, err)
		}
	}
}

// TestEquations checks on random households what must always hold: everything
// owed is in exactly one stretch or planned for later, the stretches and the
// days add up to one end, and a choice moves no day.
func TestEquations(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	today := date(t, "2027-01-11")
	at := func(lo, hi int) string { d, _ := today.AddDays(lo + r.IntN(hi-lo)); return d.String() }
	cents := func(n int) string { v := 1 + r.IntN(n); return fmt.Sprintf("%d.%02d", v/100, v%100) }
	total := func(ms ...money.Money) money.Money {
		v, err := money.Sum(ms...)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	for n := range 400 {
		s := newScene(t, today.String()).balance(cents(300000), "EUR", at(-9, 1))
		for i := range r.IntN(4) {
			s.salary(fmt.Sprint("S", i%3), at(-10, 50), cents(250000), []income.AmountKind{income.Exact, income.About}[r.IntN(2)])
			s.days[i].StartsStretch = r.IntN(4) > 0
		}
		for range r.IntN(6) {
			s.booked(at(-12, 3), []string{"", "-"}[r.IntN(2)]+cents(90000))
		}
		for i := range r.IntN(12) {
			name := fmt.Sprint("P", i)
			due := at(-400, 48)
			s.pay(name, due, cents(90000))
			if r.IntN(4) == 0 {
				d, _ := date(t, due).AddDays(1 + r.IntN(60))
				s.defer_(name, d.String(), []string{"", cents(900)}[r.IntN(2)])
			}
		}
		until := "2027-02-28"
		plain := line(t, s.estimate(until), "EUR")
		for i := range s.rows {
			c := income.Choice{IncomeID: fmt.Sprint("i-S", r.IntN(3)), Pick: []income.Pick{income.OnOrBefore, income.After}[r.IntN(2)]}
			if r.IntN(2) == 0 {
				s.choices.Commitments[s.rows[i].Occurrence.CommitmentID] = c
			} else if len(s.days) > 0 {
				s.choices.Occurrences[s.rows[i].Occurrence.ID] = income.Choice{Once: true, IncomeID: c.IncomeID, Scheduled: s.days[0].Scheduled}
			}
		}
		l := line(t, s.estimate(until), "EUR")
		if days(l) != days(plain) || point(l.Lowest) != point(plain.Lowest) || point(l.PaymentsFirst) != point(plain.PaymentsFirst) {
			t.Fatalf("case %d: a choice moved a day", n)
		}
		zero := eur(t, "0.00")
		in, out, dayIn, dayOut, owed := zero, zero, zero, zero, zero
		// Booked for a day after today: apart from income and payments.
		booked, dayAhead, stretchAhead := zero, zero, zero
		for _, f := range s.facts {
			if f.Date.After(today) {
				booked = add(booked, f.Amount)
			}
		}
		seen := map[string]int{}
		next := today
		for _, st := range l.Stretches {
			if st.From != next {
				t.Fatalf("case %d: a gap before %s", n, st.From)
			}
			next, _ = st.To.AddDays(1)
			in, out, stretchAhead = total(in, st.Income), total(out, st.Payments), st.Ahead.to(stretchAhead)
			items := zero
			for _, p := range st.Items {
				seen[p.OccurrenceID]++
				items = total(items, p.Amount)
			}
			if !items.Equal(st.Payments) || (st.Lowest == nil) == (st.InBank == nil) {
				t.Fatalf("case %d: %s", n, table(l))
			}
		}
		for _, p := range l.Later {
			seen[p.OccurrenceID]++
		}
		for _, d := range l.Days {
			dayIn, dayOut, dayAhead = total(dayIn, d.Income), total(dayOut, d.Payments), d.Ahead.to(dayAhead)
		}
		for _, row := range s.rows {
			principal, fees := outlook.Owed(row)
			owed = total(owed, principal, fees)
			if seen[row.Occurrence.ID] != 1 {
				t.Fatalf("case %d: %s is in %d places", n, row.CommitmentName, seen[row.Occurrence.ID])
			}
		}
		end := l.Ahead.to(sub(add(l.Start.Amount(), l.Income), l.Payments))
		last := l.Stretches[len(l.Stretches)-1]
		if !l.Ahead.to(zero).Equal(booked) || !dayAhead.Equal(booked) || !stretchAhead.Equal(booked) || !in.Equal(l.Income) || !out.Equal(l.Payments) || !dayIn.Equal(l.Income) || !dayOut.Equal(l.Payments) ||
			!total(l.Payments, l.LaterTotal).Equal(owed) || !end.Equal(l.End.Amount) || !last.After.Equal(end) || last.To != date(t, until) {
			t.Fatalf("case %d does not add up: %s\n%s", n, days(l), table(l))
		}
	}
}

// What the bank booked with a date after today counts on that date: the
// arrival and the match have closed the income and the commitment already.
func TestBookedAhead(t *testing.T) {
	s := newScene(t, "2027-01-15").balance("2250.40", "EUR", "2027-01-15").salary("Salary", "2027-01-18", "1000.00", income.Exact).
		arrived("Salary", "2027-01-18", "1000.00").booked("2027-01-18", "1000.00").booked("2027-01-19", "-800.00").booked("2027-02-01", "-5.00")
	e := s.estimate("2027-01-31")
	l := line(t, e, "EUR")
	same(t, "days", days(l), "15 2250.40, 18 3250.40, 19 2450.40, 31 2450.40")
	same(t, "apart", fmt.Sprint(sum(l.Ahead.In), " ", sum(l.Ahead.Out), " ", l.Income.Amount(), " ", l.Payments.Amount()), "1000.00 800.00 0.00 0.00")
	same(t, "stretch", table(l), "15-31  | 0.00 0.00 2450.40 | bank - | low 2250.40 01-15")
	// In and out on one day: the other order is lower.
	s.booked("2027-01-18", "-2400.00")
	same(t, "payments first", point(line(t, s.estimate("2027-01-31"), "EUR").PaymentsFirst), "-149.60 01-18")
	// Without balances nothing says that the bank booked something.
	hidden := line(t, s.request(Request{Until: date(t, "2027-01-31")}), "EUR")
	if hidden.Ahead.In != nil || len(hidden.Days) != 2 || hidden.Days[0].Ahead.In != nil || hidden.Stretches[0].Ahead.Out != nil {
		t.Errorf("shown without balances: %+v", hidden)
	}
}

// The lowest point counts what is there now as well as the ends of days.
func TestLowestCountsTheStart(t *testing.T) {
	at := func() *scene { return newScene(t, "2027-01-11").balance("640.00", "EUR", "2027-01-11") }
	for name, tt := range map[string]struct {
		scene *scene
		want  string
	}{
		"income today that is not here yet": {at().salary("Salary", "2027-01-11", "597.66", income.About), "640.00 01-11 / - / about 1237.66 01-31"},
		"payments only":                     {at().pay("Rent", "2027-01-15", "800.00"), "-160.00 01-15 / - / -160.00 01-31"},
		"nothing at all":                    {at(), "640.00 01-11 / - / 640.00 01-31"},
		"payments first is above the start": {at().salary("Salary", "2027-01-11", "1000.00", income.Exact).
			salary("Other", "2027-01-15", "500.00", income.Exact).pay("Rent", "2027-01-15", "300.00"),
			"640.00 01-11 / - / 1840.00 01-31"},
		"a day that ends at the start": {at().salary("Salary", "2027-01-15", "100.00", income.Exact).pay("Rent", "2027-01-20", "100.00"),
			"640.00 01-11 / - / 640.00 01-31"},
	} {
		t.Run(name, func(t *testing.T) {
			l := line(t, tt.scene.estimate("2027-01-31"), "EUR")
			same(t, "lowest / payments first / end", point(l.Lowest)+" / "+point(l.PaymentsFirst)+" / "+point(l.End), tt.want)
		})
	}
}
