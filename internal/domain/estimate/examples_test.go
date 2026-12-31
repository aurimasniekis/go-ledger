package estimate

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

const everyday = banking.AccountID("everyday")

func date(t testing.TB, s string) calendar.Date {
	t.Helper()
	d, err := calendar.ParseDate(s)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func eur(t testing.TB, s string) money.Money { return amount(t, s, "EUR") }

func amount(t testing.TB, s, cur string) money.Money {
	t.Helper()
	m, err := money.Parse(s, cur)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// scene is a household on one day, answered from memory: the outlook, the
// income days, the choices and the booked transactions.
type scene struct {
	t        testing.TB
	today    calendar.Date
	accounts []outlook.Account
	rows     []monthview.Row
	days     []income.Day
	incoming []income.Transaction
	facts    []cashflow.Row
	choices  income.Choices
	rates    []outlook.RateUse
	checked  calendar.Date
}

func newScene(t testing.TB, today string) *scene {
	return &scene{t: t, today: date(t, today), checked: date(t, today), choices: income.Choices{Commitments: map[string]income.Choice{}, Occurrences: map[string]income.Choice{}}}
}

func (s *scene) balance(sum, cur, on string) *scene {
	s.accounts = append(s.accounts, outlook.Account{ID: everyday, Name: "Everyday", Balances: []outlook.Balance{{
		Balance: banking.Balance{Type: banking.BalanceBooked, Amount: amount(s.t, sum, cur)}, AsOf: date(s.t, on)}}})
	return s
}

func (s *scene) pay(name, due, sum string) *scene { return s.payIn(name, due, sum, "EUR") }

func (s *scene) payIn(name, due, sum, cur string) *scene {
	d, m := date(s.t, due), amount(s.t, sum, cur)
	timing := payments.StatusUpcoming
	if d.Before(s.today) {
		timing = payments.StatusOverdue
	}
	s.rows = append(s.rows, monthview.Row{CommitmentName: name,
		Occurrence: occurrences.Occurrence{ID: "o-" + name, CommitmentID: "c-" + name, Month: d.YearMonth(), DueDate: d, Amount: m},
		State:      payments.State{Status: timing, Timing: timing, Outstanding: m, Paid: amount(s.t, "0.00", cur)}})
	return s
}

func (s *scene) defer_(name, to, fee string) *scene {
	for n := range s.rows {
		if s.rows[n].CommitmentName == name {
			p := deferrals.Plan{PlannedDate: date(s.t, to)}
			if fee != "" {
				p.Adjustments = []deferrals.Adjustment{{Amount: eur(s.t, fee)}}
			}
			s.rows[n].Deferral = &p
		}
	}
	return s
}

func (s *scene) salary(name, on, sum string, kind income.AmountKind) *scene {
	s.days = append(s.days, income.Day{IncomeID: "i-" + name, Name: name, AccountID: everyday, Scheduled: date(s.t, on), Expected: date(s.t, on),
		Amount: eur(s.t, sum), Kind: kind, StartsStretch: true})
	return s
}

func (s *scene) booked(on, sum string) *scene {
	s.facts = append(s.facts, cashflow.Row{ID: banking.TransactionID(fmt.Sprint("t", len(s.facts))), AccountID: everyday, Status: banking.StatusBooked, Amount: eur(s.t, sum), Date: date(s.t, on)})
	return s
}

func (s *scene) arrived(name, on, sum string) *scene {
	for n := range s.days {
		if s.days[n].Name == name {
			s.days[n].Arrivals = append(s.days[n].Arrivals, income.Arrival{TransactionID: banking.TransactionID("a-" + on), State: income.Confirmed, Origin: income.User, Amount: eur(s.t, sum), Date: date(s.t, on), Counts: true})
		}
	}
	return s
}

func (s *scene) Build(_ context.Context, r outlook.Request) (outlook.Outlook, error) {
	o := outlook.Outlook{AsOf: s.today, Through: r.Through, Accounts: s.accounts, BalancesShown: true}
	seen := map[money.Currency]bool{}
	line := func(c money.Currency) {
		if !seen[c] {
			seen[c] = true
			o.Currencies = append(o.Currencies, outlook.CurrencyLine{Currency: c})
		}
	}
	for _, a := range s.accounts {
		for _, b := range a.Balances {
			line(b.Amount.Currency())
		}
	}
	for _, row := range s.rows {
		if row.Occurrence.Month.Compare(r.Through) <= 0 {
			o.Rows = append(o.Rows, row)
			line(row.Occurrence.Amount.Currency())
		}
	}
	if !r.Currency.IsZero() {
		o.Converted = &outlook.Converted{Currency: r.Currency, Included: s.rates}
	}
	return o, nil
}

func (s *scene) Facts(context.Context, calendar.Date, calendar.Date) (cashflow.Facts, error) {
	return cashflow.Facts{Rows: s.facts}, nil
}

type fakeIncome struct{ s *scene }

func (f fakeIncome) Snapshot(context.Context, calendar.Date, calendar.Date) (income.Snapshot, error) {
	days, _ := income.Match(f.s.days, f.s.incoming)
	return income.Snapshot{Today: f.s.today, Days: days, Accounts: map[banking.AccountID]income.AccountInfo{
		everyday: {Name: "Everyday", CheckedAt: time.Date(f.s.checked.Year(), f.s.checked.Month(), f.s.checked.Day(), 12, 0, 0, 0, time.UTC)}}}, nil
}

func (s *scene) estimate(until string) Estimate {
	s.t.Helper()
	return s.request(Request{Until: date(s.t, until), Balances: true})
}

func (s *scene) request(r Request) Estimate {
	s.t.Helper()
	svc := Service{Outlook: s, Income: fakeIncome{s}, Facts: s, Today: func() (calendar.Date, error) { return s.today, nil },
		Choices: func(context.Context) (income.Choices, error) { return s.choices, nil },
		Waiting: func(context.Context) (map[string]bool, error) { return map[string]bool{"o-Electricity": true}, nil }}
	e, err := svc.Build(context.Background(), r)
	if err != nil {
		s.t.Fatal(err)
	}
	return e
}

func line(t testing.TB, e Estimate, cur string) Line {
	t.Helper()
	for _, l := range e.Lines {
		if l.Currency.Code() == cur {
			return l
		}
	}
	t.Fatalf("no %s line", cur)
	return Line{}
}

func point(p *Point) string {
	if p == nil {
		return "-"
	}
	s := p.Amount.Amount().String() + " " + p.Date.String()[5:]
	if p.About {
		s = "about " + s
	}
	return s
}

func sum(m *money.Money) string {
	if m == nil {
		return "-"
	}
	return m.Amount().String()
}

func days(l Line) string {
	var out []string
	for _, d := range l.Days {
		out = append(out, d.Date.String()[8:]+" "+sum(d.End))
	}
	return strings.Join(out, ", ")
}

// table writes the stretches: dates, in, out, after, in the bank, lowest.
func table(l Line) string {
	var out []string
	for _, s := range l.Stretches {
		names := []string{}
		for _, x := range s.Starts {
			names = append(names, x.Name)
		}
		out = append(out, fmt.Sprintf("%s-%s %s | %s %s %s | bank %s | low %s", s.From.String()[8:], s.To.String()[8:], strings.Join(names, "+"),
			s.Income.Amount(), s.Payments.Amount(), sum(s.After), point(s.InBank), point(s.Lowest)))
	}
	return strings.Join(out, "\n")
}

func same(t *testing.T, what, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s:\n got %s\nwant %s", what, got, want)
	}
}

// exampleA is worked example A of the plan: two salaries.
func exampleA(t testing.TB) *scene {
	return newScene(t, "2027-01-11").balance("640.00", "EUR", "2027-01-11").
		salary("Salary A", "2027-01-15", "1100.00", income.Exact).salary("Salary B", "2027-01-29", "1400.00", income.About).
		pay("Phone", "2027-01-08", "30.00").pay("Electricity", "2027-01-13", "90.00").pay("Rent", "2027-01-18", "850.00").
		pay("Internet", "2027-01-25", "35.00").pay("Gym", "2027-01-30", "45.00").pay("Insurance", "2027-01-31", "120.00")
}

const daysOfA = "11 610.00, 13 520.00, 15 1620.00, 18 770.00, 25 735.00, 29 2135.00, 30 2090.00, 31 1970.00"

func TestExampleA(t *testing.T) {
	l := line(t, exampleA(t).estimate("2027-01-31"), "EUR")
	same(t, "days", days(l), daysOfA)
	same(t, "lowest", point(l.Lowest)+" / "+point(l.PaymentsFirst)+" / "+point(l.End), "520.00 01-13 / - / about 1970.00 01-31")
	same(t, "totals", l.Income.Amount().String()+" "+l.Payments.Amount().String(), "2500.00 1170.00")
	same(t, "stretches", table(l), `11-14  | 0.00 120.00 520.00 | bank - | low 520.00 01-13
15-28 Salary A | 1100.00 885.00 735.00 | bank - | low 735.00 01-25
29-31 Salary B | 1400.00 165.00 1970.00 | bank - | low about 1970.00 01-31`)
	for _, s := range l.Stretches {
		for _, x := range s.Starts {
			if x.NameWithDate {
				t.Errorf("%s needs no date", x.Name)
			}
		}
	}
	first := l.Stretches[0].Items
	if first[0].PlacedBy != ByOverdue || first[1].PlacedBy != ByDueDate || !first[1].Waits || first[0].Waits {
		t.Errorf("items: %+v", first)
	}
}

// Insurance paid from Salary A, every time and only this time.
func TestExampleB(t *testing.T) {
	for _, once := range []bool{false, true} {
		s := exampleA(t)
		if once {
			s.choices.Occurrences["o-Insurance"] = income.Choice{Once: true, IncomeID: "i-Salary A", Scheduled: date(t, "2027-01-15")}
		} else {
			// The last salary on or before the 31st is B's own; A has the 15th.
			s.choices.Commitments["c-Insurance"] = income.Choice{IncomeID: "i-Salary A", Pick: income.OnOrBefore}
		}
		l := line(t, s.estimate("2027-01-31"), "EUR")
		same(t, "days", days(l), daysOfA)
		same(t, "lowest", point(l.Lowest), "520.00 01-13")
		same(t, "stretches", table(l), `11-14  | 0.00 120.00 520.00 | bank - | low 520.00 01-13
15-28 Salary A | 1100.00 1005.00 615.00 | bank 735.00 01-28 | low -
29-31 Salary B | 1400.00 45.00 1970.00 | bank - | low about 1970.00 01-31`)
	}
}

// Internet paid from Salary B, which comes after its due date.
func TestExampleC(t *testing.T) {
	s := exampleA(t)
	s.choices.Commitments["c-Internet"] = income.Choice{IncomeID: "i-Salary B", Pick: income.After}
	l := line(t, s.estimate("2027-01-31"), "EUR")
	same(t, "days", days(l), daysOfA)
	same(t, "stretches", table(l), `11-14  | 0.00 120.00 520.00 | bank - | low 520.00 01-13
15-28 Salary A | 1100.00 850.00 770.00 | bank 735.00 01-28 | low -
29-31 Salary B | 1400.00 200.00 1970.00 | bank - | low about 1970.00 01-31`)
	moved := l.Stretches[2].Items[0]
	if moved.Name != "Internet" || moved.Date != date(t, "2027-01-25") || !moved.Salary.After(moved.Date) || moved.PlacedBy != ByCommitment {
		t.Errorf("the moved payment: %+v", moved)
	}
}

func TestExampleD(t *testing.T) {
	l := line(t, newScene(t, "2027-01-11").balance("500.00", "EUR", "2027-01-11").salary("Salary", "2027-01-15", "2000.00", income.Exact).
		pay("Rent", "2027-01-15", "800.00").estimate("2027-01-31"), "EUR")
	same(t, "figures", point(l.Lowest)+" / "+point(l.PaymentsFirst)+" / "+point(l.End), "500.00 01-11 / -300.00 01-15 / 1700.00 01-31")
}

func TestExampleE(t *testing.T) {
	late := func(today string) *scene {
		return newScene(t, today).balance("300.00", "EUR", "2027-01-14").salary("Salary", "2027-01-12", "2000.00", income.Exact).pay("Rent", "2027-01-15", "800.00")
	}
	l := line(t, late("2027-01-14").estimate("2027-01-31"), "EUR")
	same(t, "on the 14th", point(l.Lowest)+" / "+point(l.PaymentsFirst)+" / "+point(l.End), "300.00 01-14 / -500.00 01-15 / 1500.00 01-31")
	same(t, "counts on", l.Incomes[0].On.String(), "2027-01-15")
	l = line(t, late("2027-01-16").estimate("2027-01-31"), "EUR")
	same(t, "on the 16th", point(l.End)+" "+string(l.Incomes[0].Reason), "-500.00 01-31 late")
	// The bank was last read before the days of waiting were over.
	s := late("2027-01-16")
	s.checked = date(t, "2027-01-14")
	l = line(t, s.estimate("2027-01-31"), "EUR")
	same(t, "not read since", point(l.End)+" "+string(l.Incomes[0].Reason), "-500.00 01-31 not_checked")
}

func TestExampleF(t *testing.T) {
	scene := func(on string) *scene {
		return newScene(t, "2027-01-14").balance("300.00", "EUR", "2027-01-13").salary("Salary", "2027-01-14", "2000.00", income.About).
			arrived("Salary", on, "2050.00").booked(on, "2050.00").booked("2027-01-14", "-30.00")
	}
	l := line(t, scene("2027-01-14").estimate("2027-01-31"), "EUR")
	same(t, "after the balance", l.Start.Amount().Amount().String()+" "+point(l.End)+" "+fmt.Sprint(len(l.Incomes)), "2320.00 2320.00 01-31 0")
	l = line(t, scene("2027-01-13").estimate("2027-01-31"), "EUR")
	same(t, "in the balance", l.Start.Amount().Amount().String(), "270.00")
}

func TestExampleG(t *testing.T) {
	scene := func() *scene {
		return newScene(t, "2027-01-28").balance("1500.00", "EUR", "2027-01-28").salary("Salary", "2027-01-29", "2000.00", income.Exact)
	}
	part := scene().arrived("Salary", "2027-01-28", "1200.00")
	l := line(t, part.estimate("2027-01-31"), "EUR")
	same(t, "one part", l.Incomes[0].Counted.Amount().String()+" "+days(l), "800.00 28 1500.00, 29 2300.00, 31 2300.00")
	part.days[0].Decision = income.Complete
	l = line(t, part.estimate("2027-01-31"), "EUR")
	same(t, "that is all of it", point(l.End), "1500.00 01-31")
	asked := scene()
	asked.days[0].PayerKey = "employer"
	asked.incoming = []income.Transaction{{ID: "a", AccountID: everyday, Amount: eur(t, "1200.00"), Date: date(t, "2027-01-28"), Keys: []string{"employer"}}}
	l = line(t, asked.estimate("2027-01-31"), "EUR")
	same(t, "only asked about", l.Incomes[0].Counted.Amount().String()+" of "+l.Incomes[0].InQuestion.Amount().String(), "800.00 of 1200.00")
	// A pending one is in question only where the balance can hold it.
	asked.incoming[0].Pending = true
	l = line(t, asked.estimate("2027-01-31"), "EUR")
	same(t, "pending, booked balance", l.Incomes[0].Counted.Amount().String(), "2000.00")
	asked.accounts[0].Balances[0].Type = banking.BalanceExpected
	l = line(t, asked.estimate("2027-01-31"), "EUR")
	same(t, "pending, expected balance", l.Incomes[0].Counted.Amount().String(), "800.00")
}

func TestExampleH(t *testing.T) {
	scene := func() *scene {
		return newScene(t, "2027-01-11").balance("500.00", "EUR", "2027-01-11").pay("Water", "2027-01-10", "100.00").defer_("Water", "2027-02-05", "5.00")
	}
	l := line(t, scene().estimate("2027-01-31"), "EUR")
	same(t, "until January", point(l.End)+" later "+l.LaterTotal.Amount().String(), "500.00 01-31 later 105.00")
	l = line(t, scene().estimate("2027-02-28"), "EUR")
	same(t, "until February", days(l), "11 500.00, 05 395.00, 28 395.00")
	if p := l.Stretches[0].Items[0]; p.PlacedBy != ByDeferral || p.Fees.Amount().String() != "5.00" {
		t.Errorf("%+v", p)
	}
	// A plan whose date passed counts today.
	l = line(t, newScene(t, "2027-02-10").balance("500.00", "EUR", "2027-02-10").pay("Water", "2027-01-10", "100.00").defer_("Water", "2027-02-05", "5.00").estimate("2027-02-28"), "EUR")
	same(t, "missed", days(l), "10 395.00, 28 395.00")
}

func TestExampleI(t *testing.T) {
	s := newScene(t, "2027-01-11").balance("1000.00", "EUR", "2027-01-11").salary("Salary", "2027-01-29", "2000.00", income.Exact).payIn("Hosting", "2027-01-20", "45.00", "USD")
	rate, err := money.ParseDecimal("0.90")
	if err != nil {
		t.Fatal(err)
	}
	s.rates = []outlook.RateUse{{Currency: money.MustParseCurrency("EUR")}, {Currency: money.MustParseCurrency("USD"), Rate: &fx.Rate{Value: rate}}}
	e := s.request(Request{Until: date(t, "2027-01-31"), Currency: money.MustParseCurrency("EUR"), Balances: true})
	l := line(t, e, "EUR")
	same(t, "EUR", point(l.Lowest)+" / "+point(l.End), "1000.00 01-11 / 3000.00 01-31")
	usd := line(t, e, "USD")
	if usd.Start != nil || usd.End != nil || usd.Lowest != nil || usd.Payments.Amount().String() != "45.00" || len(usd.Stretches[0].Items) != 1 {
		t.Errorf("USD: %+v", usd)
	}
	same(t, "converted", point(&e.Converted.End), "2959.50 01-31")
	if !e.Converted.Included[1].FromZero {
		t.Error("USD starts at zero")
	}
}

// Without connections:read nothing says how much there is.
func TestHidden(t *testing.T) {
	e := exampleA(t).request(Request{Until: date(t, "2027-01-31")})
	l := e.Lines[0]
	if e.BalancesShown || len(e.Accounts) != 0 || l.Start != nil || l.End != nil || l.Lowest != nil || l.PaymentsFirst != nil {
		t.Errorf("%+v", l)
	}
	for _, d := range l.Days {
		if d.End != nil {
			t.Error("a day has an end")
		}
	}
	for _, s := range l.Stretches {
		if s.After != nil || s.InBank != nil || s.Lowest != nil {
			t.Error("a stretch has a standing")
		}
	}
	same(t, "payments", l.Payments.Amount().String(), "1170.00")
}
