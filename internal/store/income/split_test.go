package income_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func on(day int) income.Schedule {
	return income.Schedule{Kind: income.DayOfMonth, Every: 1, Day: day, Weekend: income.WeekendSame}
}

// twice is a salary with 40 % on one day and the rest on another.
func (e *env) twice(whole string, first, last int) income.SplitFields {
	f := income.SplitFields{Fields: e.fields(0, whole), Parts: []income.Part{
		{Share: income.SharePercent, Percent: money.MustParseDecimal("40"), Schedule: on(first)}, {Share: income.ShareRest, Schedule: on(last)}}}
	f.Schedule = income.Schedule{}
	return f
}

func (e *env) createSplit(f income.SplitFields) income.Split {
	e.t.Helper()
	s, err := e.s.CreateSplit(e.ctx, alice, f)
	e.must(err)
	return s
}

func (e *env) updateSplit(s income.Split, f income.SplitFields) income.Split {
	e.t.Helper()
	out, err := e.s.UpdateSplit(e.ctx, alice, s.ID, s.Version, f)
	e.must(err)
	return out
}

func (e *env) at(day string) {
	d := date(day)
	e.now = time.Date(d.Year(), d.Month(), d.Day(), 9, 0, 0, 0, time.UTC)
}

func show(s income.Split) string {
	out := s.Amount.Amount().String() + ":"
	for _, p := range s.Parts {
		out += fmt.Sprintf(" %s %s %d", p.Share, p.Amount.Amount(), p.Schedule.Day)
	}
	return out + fmt.Sprintf(" former %d", len(s.Former))
}

func TestSplit(t *testing.T) {
	e := newEnv(t)
	s := e.createSplit(e.twice("2500.00", 12, 28))
	if got := show(s); got != "2500.00: percent 1000.00 12 rest 1500.00 28 former 0" || s.Version != 1 {
		t.Fatalf("created %s, version %d", got, s.Version)
	}
	e.want("the first part is near", "01-12 1000.00")
	e.at("2027-01-22")
	e.must(e.s.Prepare(e.ctx))
	first, last := s.Parts[0].IncomeID, s.Parts[1].IncomeID

	// The second part comes early, then the salary rises: what arrived keeps its
	// amount, and the raise begins with the next days.
	pay := e.tx("1", "2027-01-22", "1500.00", "EUR", banking.StatusBooked)
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: last, Scheduled: date("2027-01-28"), TransactionID: pay}}); err != nil || n != 1 {
		t.Fatalf("linked %d %v", n, err)
	}
	f := s.SplitFields
	f.Amount = money.MustParse("3000.00", "EUR")
	if _, err := e.s.UpdateSplit(e.ctx, alice, s.ID, 9, f); err == nil {
		t.Error("a stale write")
	}
	before := s.SplitFields
	s = e.updateSplit(s, f)
	if got := show(s); got != "3000.00: percent 1200.00 12 rest 1800.00 28 former 0" || s.Parts[0].IncomeID != first || s.Parts[1].IncomeID != last {
		t.Errorf("raised: %s", got)
	}
	const arrived = " [confirmed auto 1500.00 01-22 counts=true]"
	e.at("2027-02-22")
	e.must(e.s.Prepare(e.ctx))
	e.want("after the raise", "01-12 1000.00, 01-28 1500.00"+arrived+", 02-12 1200.00, 02-28 1800.00")

	// Undone: the salary of before, as one write.
	s = e.updateSplit(s, before)
	e.want("undone", "01-12 1000.00, 01-28 1500.00"+arrived+", 02-12 1200.00, 02-28 1500.00")

	// A part taken away ends and keeps its past; naming it again brings it back.
	two := s.SplitFields
	three := two
	three.Parts = []income.Part{two.Parts[0], {Share: income.ShareAmount, Amount: money.MustParse("500.00", "EUR"), Schedule: on(26)}, two.Parts[1]}
	s = e.updateSplit(s, three)
	if got := show(s); got != "2500.00: percent 1000.00 12 amount 500.00 26 rest 1000.00 28 former 0" {
		t.Errorf("three parts: %s", got)
	}
	middle := s.Parts[1].IncomeID
	e.want("three parts", "01-12 1000.00, 01-28 1500.00"+arrived+", 02-12 1200.00, 02-26 500.00, 02-28 1000.00")
	s = e.updateSplit(s, two)
	if got := show(s); got != "2500.00: percent 1000.00 12 rest 1500.00 28 former 1" || s.Former[0] != middle {
		t.Errorf("two again: %s", got)
	}
	e.want("two again", "01-12 1000.00, 01-28 1500.00"+arrived+", 02-12 1200.00, 02-28 1500.00")
	three.Parts[1].IncomeID = middle
	s = e.updateSplit(s, three)
	if got := show(s); got != "2500.00: percent 1000.00 12 amount 500.00 26 rest 1000.00 28 former 0" || s.Parts[1].IncomeID != middle {
		t.Errorf("brought back: %s", got)
	}
	e.want("brought back", "01-12 1000.00, 01-28 1500.00"+arrived+", 02-12 1200.00, 02-26 500.00, 02-28 1000.00")
	s = e.updateSplit(s, income.SplitFields{Fields: two.Fields, Parts: []income.Part{{IncomeID: middle, Share: income.SharePercent, Percent: money.MustParseDecimal("10"), Schedule: on(26)}, {IncomeID: first, Share: income.ShareRest, Schedule: on(12)}}})
	if got := show(s); got != "2500.00: percent 250.00 26 rest 2250.00 12 former 1" {
		t.Errorf("another order: %s", got)
	}
	e.at("2027-05-10")
	e.must(e.s.Prepare(e.ctx))
	if got := e.days(); !strings.Contains(got, "01-28 1500.00"+arrived) || strings.Contains(got, "03-28") || strings.Contains(got, "02-28") || !strings.Contains(got, "03-12 2250.00") {
		t.Errorf("the part that ended: %s", got)
	}
	if all, err := e.s.Splits(e.ctx); err != nil || len(all) != 1 || show(all[0]) != show(s) {
		t.Errorf("listed %v %v", all, err)
	}

	// What is not valid is refused as a whole.
	version := s.Version
	bad := s.SplitFields
	bad.Amount = money.MustParse("0.01", "EUR")
	if _, ok := errors.AsType[*commitments.ValidationError](func() error { _, err := e.s.UpdateSplit(e.ctx, alice, s.ID, version, bad); return err }()); !ok {
		t.Error("a part of nothing was taken")
	}
	foreign := e.create(e.fields(5, "10.00"))
	bad = s.SplitFields
	bad.Parts = []income.Part{{IncomeID: foreign.ID, Share: income.ShareAmount, Amount: money.MustParse("1.00", "EUR"), Schedule: on(5)}, bad.Parts[1]}
	if _, ok := errors.AsType[*commitments.ValidationError](func() error { _, err := e.s.UpdateSplit(e.ctx, alice, s.ID, version, bad); return err }()); !ok {
		t.Error("another income became a part")
	}
	if _, ok := errors.AsType[*commitments.ValidationError](func() error { _, err := e.s.CreateSplit(e.ctx, alice, bad); return err }()); !ok {
		t.Error("a new salary took an income")
	}
	bad = s.SplitFields
	bad.AccountID = "01JZ0000000000000000000999"
	if _, err := e.s.UpdateSplit(e.ctx, alice, s.ID, version, bad); !errors.Is(err, income.ErrUnknownAccount) {
		t.Errorf("an unknown account: %v", err)
	}
	if got, err := e.s.Split(e.ctx, s.ID); err != nil || got.Version != version {
		t.Errorf("a refused write changed the salary: %v %v", got.Version, err)
	}

	if err := e.s.DeleteSplit(e.ctx, alice, s.ID, version+1); err == nil {
		t.Error("a stale delete")
	}
	e.must(e.s.DeleteSplit(e.ctx, alice, s.ID, version))
	if _, err := e.s.Split(e.ctx, s.ID); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("after the delete: %v", err)
	}
	if all, err := e.s.List(e.ctx); err != nil || len(all) != 1 || all[0].ID != foreign.ID {
		t.Errorf("left after the delete: %v %v", all, err)
	}
	if got := e.days(); strings.Contains(got, "2250") || strings.Contains(got, arrived) {
		t.Errorf("days left: %s", got)
	}
	if got := e.actions(); got != "created arrival_confirmed updated updated updated updated updated updated created deleted" {
		t.Errorf("audited %s", got)
	}
}

// No route leaves a part without its salary: not the ones for one income, and
// not the database.
func TestPartStaysInItsSalary(t *testing.T) {
	e := newEnv(t)
	s := e.createSplit(e.twice("2500.00", 12, 28))
	first := e.get(s.Parts[0].IncomeID)
	if first.Split == nil || first.Split.SplitID != s.ID || first.Split.Part != 1 || first.Split.Parts != 2 {
		t.Fatalf("the part: %+v", first.Split)
	}
	if _, err := e.s.Update(e.ctx, alice, first.ID, first.Version, first.Fields); !errors.Is(err, income.ErrPart) {
		t.Errorf("changed alone: %v", err)
	}
	if err := e.s.Delete(e.ctx, alice, first.ID, first.Version); !errors.Is(err, income.ErrPart) {
		t.Errorf("deleted alone: %v", err)
	}
	other := e.createSplit(e.twice("100.00", 1, 2))
	for what, q := range map[string]string{
		"delete":       "DELETE FROM expected_incomes WHERE id = ?",
		"no salary":    "UPDATE expected_incomes SET split_id = NULL, part = NULL, share = NULL, percent = NULL WHERE id = ?",
		"another one":  "UPDATE expected_incomes SET split_id = '" + other.ID + "', part = 3 WHERE id = ?",
		"no share":     "UPDATE expected_incomes SET share = NULL WHERE id = ?",
		"same place":   "UPDATE expected_incomes SET part = 2 WHERE id = ?",
		"weekly":       "UPDATE expected_incomes SET schedule = 'every_weeks', day = NULL WHERE id = ?",
		"100 per cent": "UPDATE expected_incomes SET percent = '100' WHERE id = ?",
	} {
		if err := e.exec(q, first.ID); err == nil {
			t.Errorf("%s: the database took it", what)
		}
	}
	single := e.create(e.fields(5, "10.00"))
	if err := e.exec("UPDATE expected_incomes SET split_id = ? WHERE id = ?", s.ID, single.ID); err == nil {
		t.Error("a single income was put into a salary")
	}
}

// One salary has one payer and one account: both are learned and lost together.
func TestSplitPayerAndPurge(t *testing.T) {
	e := newEnv(t)
	s := e.createSplit(e.twice("2500.00", 12, 28))
	first, twelve := s.Parts[0].IncomeID, date("2027-01-12")
	pay := e.tx("1", "2027-01-11", "1000.00", "EUR", banking.StatusBooked)
	e.must(e.s.SetArrival(e.ctx, alice, first, twelve, e.version(first, "2027-01-12"), pay, income.Confirmed, "acme"))
	got, err := e.s.Split(e.ctx, s.ID)
	e.must(err)
	if got.PayerKey != "acme" || got.Version != 2 || e.get(s.Parts[1].IncomeID).PayerKey != "acme" {
		t.Errorf("the payer: %q, version %d", got.PayerKey, got.Version)
	}
	plan, err := storetest.PurgeConnection(e.ctx, e.db, e.conn.ID, e.now.Add(time.Hour))
	e.must(err)
	if plan.IncomeArrivals != 1 || plan.IncomesWithoutAccount != 1 {
		t.Errorf("plan %+v", plan)
	}
	got, err = e.s.Split(e.ctx, s.ID)
	e.must(err)
	if got.AccountID != "" || got.Version != 3 || show(got) != show(s) {
		t.Errorf("after the purge: %+v", got)
	}
	e.want("after the purge", "01-12 1000.00 [confirmed user 1000.00 01-11 counts=true]")
}

// What the deletion says loses its account counts a salary paid in parts once.
func TestPurgeCountsASplitSalaryOnce(t *testing.T) {
	e := newEnv(t)
	s := e.createSplit(e.twice("2500.00", 12, 28))
	single := e.create(e.fields(5, "10.00"))
	plan, err := storetest.PurgeConnection(e.ctx, e.db, e.conn.ID, e.now.Add(time.Hour))
	e.must(err)
	if plan.IncomesWithoutAccount != 2 {
		t.Errorf("counted %d, want 2", plan.IncomesWithoutAccount)
	}
	for _, id := range []string{s.Parts[0].IncomeID, s.Parts[1].IncomeID, single.ID} {
		if got := e.get(id); got.AccountID != "" {
			t.Errorf("%s kept its account", id)
		}
	}
}

// The person ends an income and adds the same salary in parts from the next
// month: the past stays and nothing is expected or claimed twice.
func TestFromOneIncomeToASplitOne(t *testing.T) {
	e := newEnv(t)
	old := e.create(e.fields(28, "2500.00"))
	e.at("2027-01-29")
	e.must(e.s.Prepare(e.ctx))
	pay := e.tx("1", "2027-01-29", "2500.00", "EUR", banking.StatusBooked)
	e.must(e.s.SetArrival(e.ctx, alice, old.ID, date("2027-01-28"), e.version(old.ID, "2027-01-28"), pay, income.Confirmed, "acme"))
	old = e.get(old.ID)
	f := old.Fields
	f.End = date("2027-01-31")
	if _, err := e.s.Update(e.ctx, alice, old.ID, old.Version, f); err != nil {
		t.Fatal(err)
	}
	in := e.twice("2500.00", 1, 28)
	in.Start, in.PayerKey = date("2027-02-01"), "acme"
	in.Parts[0] = income.Part{Share: income.ShareAmount, Amount: money.MustParse("1250.00", "EUR"), Schedule: on(1)}
	s := e.createSplit(in)
	const past = "01-28 2500.00 [confirmed user 2500.00 01-29 counts=true]"
	e.want("the past stays", past+", 02-01 1250.00")
	// The payment is near the first part and is the old one's.
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: s.Parts[0].IncomeID, Scheduled: date("2027-02-01"), TransactionID: pay}}); err != nil || n != 0 {
		t.Errorf("claimed by the new salary: %d %v", n, err)
	}
	if err := e.s.SetArrival(e.ctx, alice, s.Parts[0].IncomeID, date("2027-02-01"), e.version(s.Parts[0].IncomeID, "2027-02-01"), pay, income.Confirmed, ""); !errors.Is(err, income.ErrLinkedElsewhere) {
		t.Errorf("claimed by hand: %v", err)
	}
	e.at("2027-03-10")
	e.must(e.s.Prepare(e.ctx))
	e.want("each month once", past+", 02-01 1250.00, 02-28 1250.00, 03-01 1250.00")
	e.must(e.db.ReadTx(e.ctx, func(ctx context.Context, tx *sql.Tx) error {
		var n int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM expected_income_arrivals").Scan(&n); err != nil || n != 1 {
			t.Errorf("%d links, want 1: %v", n, err)
		}
		return nil
	}))
}

// seen returns the days of January and February 2027 as the person sees them.
func (e *env) seen() []income.Day {
	e.t.Helper()
	all, err := e.s.List(e.ctx)
	e.must(err)
	stored, err := e.s.StoredDays(e.ctx)
	e.must(err)
	of := map[string][]income.Day{}
	for _, d := range stored {
		of[d.IncomeID] = append(of[d.IncomeID], d)
	}
	n := e.now
	return income.AllDays(all, of, date("2027-01-01"), date("2027-02-28"), date(n.Format(time.DateOnly)))
}

func (e *env) expected() string { return e.list(false) }

// list leaves out the late days on request: they stand for nothing, and which of
// them a change replaces depends on when the income was last saved (point 3).
func (e *env) list(noLate bool) string {
	e.t.Helper()
	var out []string
	for _, d := range e.seen() {
		if noLate && !d.HasArrival() && d.Expected.DaysUntil(date(e.now.Format(time.DateOnly))) > income.WaitDays {
			continue
		}
		s := d.Expected.String()[5:] + " " + d.Amount.Amount().String()
		if d.HasArrival() {
			s += " here"
		}
		out = append(out, s)
	}
	slices.Sort(out)
	return strings.Join(out, ", ")
}

// A change in the middle of a month never expects money again that a kept day
// stands for (C-INCOME-3 for the parts of a salary).
func TestSplitChangedInTheMonth(t *testing.T) {
	amount := func(v string, day int) income.Part {
		return income.Part{Share: income.ShareAmount, Amount: money.MustParse(v, "EUR"), Schedule: on(day)}
	}
	rest := func(day int) income.Part { return income.Part{Share: income.ShareRest, Schedule: on(day)} }
	type step struct {
		whole string
		parts []income.Part
		want  string
	}
	two := []income.Part{amount("1000.00", 12), rest(28)}
	three := []income.Part{amount("1000.00", 12), amount("500.00", 14), rest(28)}
	for _, tt := range []struct {
		name  string
		parts []income.Part
		// pay is what comes for the day of January with the number, on the day of the change.
		pay   map[int]string
		today string
		steps []step
	}{
		{"a day not here yet moves", two, nil, "2027-01-13", []step{
			{"2500.00", []income.Part{amount("1000.00", 15), rest(28)}, "01-15 1000.00, 01-28 1500.00, 02-15 1000.00, 02-28 1500.00"},
			{"2500.00", two, "01-12 1000.00, 01-28 1500.00, 02-12 1000.00, 02-28 1500.00"}}},
		{"a day that arrived moves", two, map[int]string{12: "1000.00"}, "2027-01-13", []step{
			{"2500.00", []income.Part{amount("1000.00", 16), rest(28)}, "01-12 1000.00 here, 01-28 1500.00, 02-16 1000.00, 02-28 1500.00"}}},
		{"the rest came early and moves", two, map[int]string{28: "1500.00"}, "2027-01-26", []step{
			{"2500.00", []income.Part{amount("1000.00", 12), rest(30)}, "01-12 1000.00, 01-28 1500.00 here, 02-12 1000.00, 02-28 1500.00"}}},
		{"three parts to two, and back", three, map[int]string{12: "1000.00", 14: "500.00"}, "2027-01-14", []step{
			{"2500.00", two, "01-12 1000.00 here, 01-14 500.00 here, 01-28 1000.00, 02-12 1000.00, 02-28 1500.00"},
			{"2500.00", three, "01-12 1000.00 here, 01-14 500.00 here, 01-28 1000.00, 02-12 1000.00, 02-14 500.00, 02-28 1000.00"}}},
		{"two parts to three", two, map[int]string{12: "1000.00"}, "2027-01-13", []step{
			{"2500.00", []income.Part{amount("600.00", 12), amount("700.00", 20), rest(28)}, "01-12 1000.00 here, 01-20 700.00, 01-28 800.00, 02-12 600.00, 02-20 700.00, 02-28 1200.00"}}},
		{"what was expected counts, not what came", three, map[int]string{12: "1200.00", 14: "300.00"}, "2027-01-14", []step{
			{"2500.00", two, "01-12 1000.00 here, 01-14 500.00 here, 01-28 1000.00, 02-12 1000.00, 02-28 1500.00"}}},
		{"a raise reaches the open part", two, map[int]string{12: "1000.00"}, "2027-01-13", []step{
			{"3000.00", two, "01-12 1000.00 here, 01-28 2000.00, 02-12 1000.00, 02-28 2000.00"}}},
		{"less, then nothing left, then as before", two, map[int]string{12: "1000.00"}, "2027-01-13", []step{
			{"1200.00", []income.Part{amount("400.00", 12), rest(28)}, "01-12 1000.00 here, 01-28 200.00, 02-12 400.00, 02-28 800.00"},
			{"900.00", []income.Part{amount("400.00", 12), rest(28)}, "01-12 1000.00 here, 02-12 400.00, 02-28 500.00"},
			{"2500.00", two, "01-12 1000.00 here, 01-28 1500.00, 02-12 1000.00, 02-28 1500.00"}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			f := e.twice("2500.00", 12, 28)
			f.Parts = tt.parts
			s := e.createSplit(f)
			e.at(tt.today)
			e.must(e.s.Prepare(e.ctx))
			for n, p := range s.Parts {
				if v := tt.pay[p.Schedule.Day]; v != "" {
					day := fmt.Sprintf("2027-01-%d", p.Schedule.Day)
					pay := e.tx(fmt.Sprint(n), tt.today, v, "EUR", banking.StatusBooked)
					e.must(e.s.SetArrival(e.ctx, alice, p.IncomeID, date(day), e.version(p.IncomeID, day), pay, income.Confirmed, ""))
				}
			}
			for _, st := range tt.steps {
				got, err := e.s.Split(e.ctx, s.ID)
				e.must(err)
				f.Amount, f.Parts = money.MustParse(st.whole, "EUR"), st.parts
				got = e.updateSplit(got, f)
				if have := e.expected(); have != st.want {
					t.Errorf("%s:\n got %s\nwant %s", show(got), have, st.want)
				}
				// Reading the days near again changes nothing.
				e.must(e.s.Prepare(e.ctx))
				if have := e.expected(); have != st.want {
					t.Errorf("prepared %s:\n got %s\nwant %s", show(got), have, st.want)
				}
			}
		})
	}
}

// A day the salary needs no more cannot be answered or paid from.
func TestSplitDayNotNeeded(t *testing.T) {
	e := newEnv(t)
	s := e.createSplit(e.twice("2500.00", 12, 28))
	e.at("2027-01-22")
	e.must(e.s.Prepare(e.ctx))
	first, last := s.Parts[0].IncomeID, s.Parts[1].IncomeID
	pay := e.tx("1", "2027-01-12", "1000.00", "EUR", banking.StatusBooked)
	e.must(e.s.SetArrival(e.ctx, alice, first, date("2027-01-12"), e.version(first, "2027-01-12"), pay, income.Confirmed, ""))
	f := s.SplitFields
	f.Amount = money.MustParse("900.00", "EUR")
	e.updateSplit(s, f)
	more := e.tx("2", "2027-01-22", "540.00", "EUR", banking.StatusBooked)
	day := date("2027-01-28")
	if err := e.s.Decide(e.ctx, alice, last, day, e.version(last, "2027-01-28"), income.Skipped); !errors.Is(err, income.ErrNoDay) {
		t.Errorf("decided: %v", err)
	}
	if err := e.s.SetArrival(e.ctx, alice, last, day, e.version(last, "2027-01-28"), more, income.Confirmed, ""); !errors.Is(err, income.ErrNoDay) {
		t.Errorf("linked: %v", err)
	}
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: last, Scheduled: day, TransactionID: more}}); err != nil || n != 0 {
		t.Errorf("linked by the job: %d %v", n, err)
	}
}

func part(v string, day int) income.Part {
	return income.Part{Share: income.ShareAmount, Amount: money.MustParse(v, "EUR"), Schedule: on(day)}
}

func rest(day int) income.Part { return income.Part{Share: income.ShareRest, Schedule: on(day)} }

// parts creates a salary on the 11th of January and lets the days with a payment
// arrive on their day.
func (e *env) parts(whole string, came map[int]string, parts ...income.Part) income.Split {
	e.t.Helper()
	f := e.twice(whole, 12, 28)
	f.Parts = parts
	s := e.createSplit(f)
	for _, p := range s.Parts {
		if v := came[p.Schedule.Day]; v != "" {
			day := fmt.Sprintf("2027-01-%02d", p.Schedule.Day)
			e.at(day)
			e.must(e.s.Prepare(e.ctx))
			e.pay(p.IncomeID, day, v)
		}
	}
	return s
}

// pay links a new payment of today to a day.
func (e *env) pay(id, day, v string) {
	e.t.Helper()
	e.paid++
	tx := e.tx(fmt.Sprint("p", e.paid), e.now.Format(time.DateOnly), v, "EUR", banking.StatusBooked)
	e.must(e.s.SetArrival(e.ctx, alice, id, date(day), e.version(id, day), tx, income.Confirmed, ""))
}

// to changes the salary to a whole and parts, without naming them.
func (e *env) to(s income.Split, whole string, parts ...income.Part) income.Split {
	e.t.Helper()
	got, err := e.s.Split(e.ctx, s.ID)
	e.must(err)
	f := got.SplitFields
	f.Amount, f.Parts = money.MustParse(whole, "EUR"), parts
	return e.updateSplit(got, f)
}

func (e *env) sees(what, want string) {
	e.t.Helper()
	if got := e.expected(); !strings.HasPrefix(got, want+", 02-") {
		e.t.Errorf("%s:\n got %s\nwant %s", what, got, want)
	}
}

// A part moved to today or into the days of waiting is lowered like a later one.
func TestSplitPartMovedToToday(t *testing.T) {
	for day, on := range map[int]string{18: "01-18", 20: "01-20", 21: "01-21"} {
		e := newEnv(t)
		s := e.parts("2500.00", map[int]string{12: "1000.00", 14: "500.00"}, part("1000.00", 12), part("500.00", 14), rest(28))
		e.at("2027-01-20")
		e.to(s, "2500.00", part("1000.00", 12), rest(day))
		e.sees("the rest moved", "01-12 1000.00 here, 01-14 500.00 here, "+on+" 1000.00")
	}
	e := newEnv(t)
	s := e.parts("2500.00", map[int]string{12: "1000.00"}, part("1000.00", 12), rest(28))
	e.at("2027-01-20")
	e.to(s, "1200.00", part("400.00", 12), rest(20))
	e.sees("less, and moved", "01-12 1000.00 here, 01-20 200.00")
}

// What a day stood for is expected of the others once it is late, without a
// save or the job, and a payment then fits.
func TestSplitAfterAWaitingDayIsLate(t *testing.T) {
	e := newEnv(t)
	s := e.parts("2500.00", map[int]string{12: "1000.00"}, part("1000.00", 12), part("500.00", 14), rest(26))
	e.at("2027-01-15")
	s = e.to(s, "2500.00", part("1000.00", 12), rest(26))
	for _, day := range []string{"2027-01-15", "2027-01-17"} {
		e.at(day)
		e.sees(day, "01-12 1000.00 here, 01-14 500.00, 01-26 1000.00")
	}
	e.at("2027-01-18")
	e.sees("late", "01-12 1000.00 here, 01-14 500.00, 01-26 1500.00")
	e.at("2027-01-26")
	e.must(e.s.Prepare(e.ctx))
	last := s.Parts[1].IncomeID
	tx := e.tx("rest", "2027-01-26", "1500.00", "EUR", banking.StatusBooked)
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: last, Scheduled: date("2027-01-26"), TransactionID: tx}}); err != nil || n != 1 {
		t.Fatalf("linked %d %v", n, err)
	}
	const all = "01-12 1000.00 here, 01-14 500.00, 01-26 1500.00 here"
	e.sees("came", all)
	// A day that came keeps what it was expected with, also when the late one
	// comes after all.
	e.pay(s.Former[0], "2027-01-14", "500.00")
	e.sees("the late one came", "01-12 1000.00 here, 01-14 500.00 here, 01-26 1500.00 here")

	// A payment while the other day still waits: it was expected with less.
	e = newEnv(t)
	s = e.parts("2500.00", map[int]string{12: "1000.00"}, part("1000.00", 12), part("500.00", 14), rest(16))
	e.at("2027-01-15")
	s = e.to(s, "2500.00", part("1000.00", 12), rest(16))
	e.pay(s.Parts[1].IncomeID, "2027-01-16", "1000.00")
	e.at("2027-01-25")
	e.sees("it keeps what it was expected with", "01-12 1000.00 here, 01-14 500.00, 01-16 1000.00 here")
}

// Sending the parts of before brings back a day that was left with nothing,
// also on its day and in its days of waiting.
func TestSplitUndoOnTheDay(t *testing.T) {
	for _, day := range []string{"2027-01-27", "2027-01-28", "2027-01-29", "2027-01-31"} {
		e := newEnv(t)
		s := e.parts("2500.00", map[int]string{12: "1000.00"}, part("1000.00", 12), rest(28))
		e.at("2027-01-13")
		e.to(s, "900.00", part("400.00", 12), rest(28))
		e.sees("nothing left", "01-12 1000.00 here")
		e.at(day)
		e.must(e.s.Prepare(e.ctx))
		s = e.to(s, "2500.00", part("1000.00", 12), rest(28))
		e.sees("back on "+day, "01-12 1000.00 here, 01-28 1500.00")
		e.pay(s.Parts[1].IncomeID, "2027-01-28", "1500.00")
	}
}

// Random changes, arrivals and passing days: on every day, what is expected and
// what days that were there already stand for is at most the whole, nothing is
// lost, and it does not matter when the salary was last saved or the job ran.
func TestSplitRandomChanges(t *testing.T) {
	for seed := range uint64(8) {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			r := rand.New(rand.NewPCG(seed, 7))
			random := func() (string, []income.Part) {
				days, n := r.Perm(28), 2+r.IntN(3)
				var parts []income.Part
				sum := 0
				for i := range n - 1 {
					v := 100 * (1 + r.IntN(10))
					sum += v
					parts = append(parts, part(fmt.Sprintf("%d.00", v), 1+days[i]))
				}
				return fmt.Sprintf("%d.00", sum+100*(1+r.IntN(15))), append(parts, rest(1+days[n-1]))
			}
			// b is saved and prepared every day, a only when something changes.
			a, b := newEnv(t), newEnv(t)
			whole, parts := random()
			sa, sb := a.parts(whole, nil, parts...), b.parts(whole, nil, parts...)
			twin := map[string]string{}
			pair := func() {
				for i := range sa.Parts {
					twin[sa.Parts[i].IncomeID] = sb.Parts[i].IncomeID
				}
			}
			pair()
			type key struct {
				id string
				on calendar.Date
			}
			// kept are the open days that were there before the last change.
			kept := map[key]bool{}
			var story []string
			for n := range 48 {
				now := time.Date(2027, 1, 11+n, 9, 0, 0, 0, time.UTC)
				a.now, b.now = now, now
				today := date(now.Format(time.DateOnly))
				before := map[key]calendar.Date{}
				for _, d := range a.seen() {
					before[key{d.IncomeID, d.Scheduled}] = d.Expected
				}
				if r.IntN(7) == 0 {
					whole, parts := random()
					if r.IntN(2) == 0 {
						// One part goes or moves, the others stay.
						at := r.IntN(len(sa.Parts))
						parts, whole = nil, sa.Amount.Amount().String()
						for i, p := range sa.Parts {
							if i == at && i < len(sa.Parts)-1 && len(sa.Parts) > 2 {
								continue
							}
							if i == at {
								p.Schedule = on(1 + r.IntN(28))
							}
							p.IncomeID = ""
							parts = append(parts, p)
						}
					}
					f := sa.SplitFields
					f.Amount, f.Parts = money.MustParse(whole, "EUR"), parts
					if len(f.Validate()) == 0 {
						story = append(story, fmt.Sprintf("%s: %s", today, show(income.Split{SplitFields: f})))
						sa, sb = a.to(sa, whole, parts...), b.to(sb, whole, parts...)
						pair()
						kept = map[key]bool{}
						for _, d := range a.seen() {
							k := key{d.IncomeID, d.Scheduled}
							if was, ok := before[k]; ok && was == d.Expected && !d.Expected.After(today) {
								kept[k] = true
							}
						}
					}
				}
				if seen := a.seen(); r.IntN(4) == 0 && len(seen) > 0 {
					d := seen[r.IntN(len(seen))]
					if gap := d.Expected.DaysUntil(today); !d.HasArrival() && gap >= -6 && gap <= 8 && slices.ContainsFunc(b.seen(), func(o income.Day) bool { return o.IncomeID == twin[d.IncomeID] && o.Scheduled == d.Scheduled }) {
						v := d.Amount.Amount().String()
						if r.IntN(3) == 0 {
							v = "123.00"
						}
						story = append(story, fmt.Sprintf("%s: %s came for %s", today, v, d.Scheduled))
						for e, id := range map[*env]string{a: d.IncomeID, b: twin[d.IncomeID]} {
							e.must(e.s.Prepare(e.ctx))
							e.pay(id, d.Scheduled.String(), v)
						}
					}
				}
				b.must(b.s.Prepare(b.ctx))
				got, err := b.s.Split(b.ctx, sb.ID)
				b.must(err)
				f := got.SplitFields
				f.Notes = fmt.Sprint(n)
				sb = b.updateSplit(got, f)
				if x, y := a.list(true), b.list(true); x != y {
					t.Fatalf("%s: saved daily it differs\n a %s\n b %s\n%s", today, x, y, strings.Join(story, "\n"))
				}

				whole := sa.Amount.Amount()
				zero := whole.Sub(whole)
				amount := map[string]money.Decimal{}
				for _, p := range sa.Parts {
					amount[p.IncomeID] = p.Amount.Amount()
				}
				type month struct {
					stands, open money.Decimal
					lowered      bool
				}
				months := map[calendar.YearMonth]*month{}
				of := func(d calendar.Date) *month {
					m := d.YearMonth()
					if months[m] == nil {
						months[m] = &month{stands: zero, open: zero}
					}
					return months[m]
				}
				visible := map[key]bool{}
				for _, d := range a.seen() {
					k, m := key{d.IncomeID, d.Scheduled}, of(d.Scheduled)
					visible[k] = true
					late := d.Expected.DaysUntil(today) > income.WaitDays
					switch {
					case d.HasArrival(), !late && kept[k]:
						m.stands = m.stands.Add(d.Amount.Amount())
					case !late:
						m.open = m.open.Add(d.Amount.Amount())
						m.lowered = m.lowered || d.Amount.Amount().Cmp(amount[d.IncomeID]) < 0
					}
				}
				stored, err := a.s.StoredDays(a.ctx)
				a.must(err)
				for _, d := range stored {
					k := key{d.IncomeID, d.Scheduled}
					if _, now := amount[d.IncomeID]; now && !visible[k] && !kept[k] && d.Expected.DaysUntil(today) <= income.WaitDays && d.Scheduled.Compare(date("2027-02-28")) <= 0 {
						of(d.Scheduled).lowered = true
					}
				}
				for m, v := range months {
					sum := v.stands.Add(v.open)
					if v.open.Sign() > 0 && sum.Cmp(whole) > 0 || v.lowered && sum.Cmp(whole) < 0 {
						t.Fatalf("%s: %s expects %s beside %s, of %s: %s\n%s", today, m, v.open, v.stands, whole, a.expected(), strings.Join(story, "\n"))
					}
				}
			}
		})
	}
}
