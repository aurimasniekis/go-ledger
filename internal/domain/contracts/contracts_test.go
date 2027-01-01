package contracts_test

import (
	"context"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/contracts"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

func date(s string) calendar.Date {
	d, err := calendar.ParseDate(s)
	if err != nil {
		panic(err)
	}
	return d
}

func eur(s string) money.Money { return money.MustParse(s, "EUR") }

var today = date("2026-12-28")

// due builds a payment on the 5th of a month with the given evidence.
func due(on string, paid ...money.Money) contracts.Due {
	d := date(on)
	o := occurrences.Occurrence{ID: on, Month: d.YearMonth(), DueDate: d, Amount: eur("100.00")}
	var ev []payments.Evidence
	for _, m := range paid {
		ev = append(ev, payments.Evidence{Kind: payments.EvidenceManual, Amount: m, Date: d})
	}
	st := payments.Derive(context.Background(), o, payments.Facts{Evidence: ev}, today, nil)
	return contracts.Due{OccurrenceID: on, Month: o.Month, Date: d, Amount: o.Amount, State: &st, Evidence: ev}
}

func terms(end string) commitments.Fields {
	e := date(end)
	return commitments.Fields{Amount: eur("100.00"), StartDate: date("2026-09-01"), EndDate: &e, Schedule: commitments.Monthly(1, 5)}
}

func planned(on string) contracts.Due {
	d := date(on)
	return contracts.Due{Month: d.YearMonth(), Date: d, Amount: eur("100.00")}
}

func check(t *testing.T, what string, got money.Money, want string) {
	t.Helper()
	if got.Amount().String() != want {
		t.Errorf("%s = %s, want %s", what, got.Amount(), want)
	}
}

func TestPartialManualAndOtherCurrencyPayments(t *testing.T) {
	dues := []contracts.Due{
		due("2026-09-05", eur("100.00")),
		due("2026-10-05", eur("40.00"), eur("10.00")),
		due("2026-11-05", money.MustParse("100.00", "USD")),
		due("2026-12-05"),
		planned("2027-01-05"), planned("2027-02-05"),
	}
	f := contracts.Fields{Kind: contracts.KindLease, Final: eur("500.00"), Deposit: eur("200.00"), Total: eur("1300.00")}
	got, err := contracts.Compute(f, terms("2027-02-05"), dues, today)
	if err != nil {
		t.Fatal(err)
	}
	check(t, "paid", got.Paid, "150.00")
	check(t, "left", got.Left, "450.00")
	check(t, "calculated", got.Calculated, "1300.00")
	check(t, "difference", got.Difference, "0.00")
	if got.ProgressPermille != 250 || got.PaidCount != 1 || got.Count != 6 || got.OtherCurrency != 1 {
		t.Errorf("%+v", got)
	}
	if got.Unrecorded != 2 || got.Next == nil || got.Next.Date != date("2027-01-05") || got.Next.Number != 5 {
		t.Errorf("unrecorded %d next %+v", got.Unrecorded, got.Next)
	}
	if got.MonthsLeft != 1 || got.DaysLeft != 8 {
		t.Errorf("left %d months %d days", got.MonthsLeft, got.DaysLeft)
	}
}

// A payment still pending at the bank is paid so far, and named (ADR-0128).
func TestPendingPaymentsAreInPaidAndNamed(t *testing.T) {
	o := occurrences.Occurrence{ID: "p", Month: date("2026-12-05").YearMonth(), DueDate: date("2026-12-05"), Amount: eur("100.00")}
	st := payments.Derive(context.Background(), o, payments.Facts{Evidence: []payments.Evidence{
		{Kind: payments.EvidenceBankTransaction, Amount: eur("60.00"), Date: o.DueDate, Pending: true}, {Kind: payments.EvidenceManual, Amount: eur("40.00"), Date: o.DueDate}}}, today, nil)
	got, err := contracts.Compute(contracts.Fields{Kind: contracts.KindLease}, terms("2026-12-05"), []contracts.Due{due("2026-11-05", eur("100.00")), {OccurrenceID: "p", Month: o.Month, Date: o.DueDate, Amount: o.Amount, State: &st}}, today)
	if err != nil {
		t.Fatal(err)
	}
	check(t, "paid", got.Paid, "200.00")
	check(t, "paid pending", got.PaidPending, "60.00")
	check(t, "left", got.Left, "0.00")
}

// Payments made before Ledger had the transactions: they cover the oldest
// payments without a record, and the rest came before the first one.
func TestPaidBeforeLedger(t *testing.T) {
	dues := []contracts.Due{
		due("2026-09-05"), due("2026-10-05"), due("2026-11-05", eur("100.00")), due("2026-12-05"), planned("2027-01-05"),
	}
	f := contracts.Fields{Kind: contracts.KindLoan, PaidBefore: eur("500.00"), PaidBeforeCount: 5, Total: eur("900.00")}
	got, err := contracts.Compute(f, terms("2027-01-05"), dues, today)
	if err != nil {
		t.Fatal(err)
	}
	check(t, "paid", got.Paid, "600.00")
	check(t, "left, the missed December included", got.Left, "200.00")
	if got.Payments[0].Status != contracts.StatusPaidBefore || got.Payments[1].Status != contracts.StatusPaidBefore || got.Payments[3].Status != contracts.StatusOpen {
		t.Errorf("statuses %+v", got.Payments)
	}
	// Three of the five came before the first occurrence.
	if got.PaidCount != 6 || got.Count != 8 || got.Payments[0].Number != 4 {
		t.Errorf("counts %d of %d, first %d", got.PaidCount, got.Count, got.Payments[0].Number)
	}
	// The entered total does not meet the figures: shown, not corrected.
	check(t, "calculated", got.Calculated, "800.00")
	check(t, "difference", got.Difference, "100.00")
}

func TestOnlyAFixedTermNeedsAnEnd(t *testing.T) {
	c := terms("2027-01-05")
	for _, k := range contracts.Kinds() {
		if errs := (contracts.Fields{Kind: k}).Validate(c); len(errs) != 0 {
			t.Errorf("%s with an end: %v", k, errs)
		}
	}
	c.EndDate = nil
	for _, k := range contracts.Kinds() {
		errs := contracts.Fields{Kind: k}.Validate(c)
		if refused := len(errs) == 1 && errs[0].Field == "end_date"; refused != (k == contracts.KindFixedTerm) || len(errs) > 1 {
			t.Errorf("%s without an end: %v", k, errs)
		}
	}
}

func TestNeedsAKindAndItsCurrency(t *testing.T) {
	c := terms("2027-01-05")
	errs := contracts.Fields{Kind: "boat", Total: money.MustParse("1", "USD"), Final: eur("0")}.Validate(c)
	got := map[string]bool{}
	for _, e := range errs {
		got[e.Field] = true
	}
	for _, f := range []string{"kind", "total.currency", "final.amount"} {
		if !got[f] {
			t.Errorf("no error for %s: %v", f, errs)
		}
	}
}
