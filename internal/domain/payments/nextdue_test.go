package payments_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

func ymOf(s string) calendar.YearMonth {
	v, err := calendar.ParseYearMonth(s)
	if err != nil {
		panic(err)
	}
	return v
}

// stored is a stored occurrence of commitment c due on due for 50.00 EUR.
func stored(id, c, due string) occurrences.Occurrence {
	return occurrences.Occurrence{ID: id, CommitmentID: c, Month: d(due).YearMonth(), DueDate: d(due), Amount: money.MustParse("50.00", "EUR"), Version: 1}
}

func monthly(start string) occurrences.Terms {
	return occurrences.Terms{Amount: money.MustParse("50.00", "EUR"), Schedule: commitments.Monthly(1, 15), Start: d(start)}
}

// factsOf serves facts from a map and records each call's IDs.
type factsOf struct {
	m     map[string]payments.Facts
	calls [][]string
}

func (f *factsOf) get(_ context.Context, ids []string) (map[string]payments.Facts, error) {
	f.calls = append(f.calls, slices.Clone(ids))
	out := map[string]payments.Facts{}
	for _, id := range ids {
		if v, ok := f.m[id]; ok {
			out[id] = v
		}
	}
	return out, nil
}

func paidBy(amount string) payments.Facts {
	return payments.Facts{Evidence: []payments.Evidence{{Kind: payments.EvidenceManual, ID: "01JD3Y4C8V9M2Q7W5R6T0XZBN9",
		Amount: money.MustParse(amount, "EUR"), Date: d("2026-12-01")}}}
}

func show(n payments.Next) string {
	id := n.Occurrence.ID
	if id == "" {
		id = "planned"
	}
	return fmt.Sprintf("%s %s %s %s", n.Occurrence.DueDate, n.Occurrence.Amount, n.Status, id)
}

func TestNextDueSkipsWhatIsSettled(t *testing.T) {
	today := d("2026-12-02")
	cancelled := stored("c1-dec", "c1", "2026-12-15")
	cancelled.CancelledAt = ptrTime(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))
	ahead := map[string]occurrences.Ahead{
		// Unpaid this month.
		"a": {Terms: monthly("2025-01-01"), Through: ymOf("2027-01"), HasThrough: true,
			Stored: []occurrences.Occurrence{stored("a-dec", "a", "2026-12-15"), stored("a-jan", "a", "2027-01-15")}},
		// Paid ahead for December: January is next; overdue November is not next.
		"b": {Terms: monthly("2025-01-01"), Through: ymOf("2027-01"), HasThrough: true,
			Stored: []occurrences.Occurrence{stored("b-dec", "b", "2026-12-15"), stored("b-jan", "b", "2027-01-15")}},
		// Everything stored is paid: the first month after the horizon is planned.
		"c": {Terms: monthly("2025-01-01"), Through: ymOf("2026-12"), HasThrough: true,
			Stored: []occurrences.Occurrence{stored("c-dec", "c", "2026-12-15")}},
		// Partially paid stays next due.
		"d": {Terms: monthly("2025-01-01"), Through: ymOf("2026-12"), HasThrough: true,
			Stored: []occurrences.Occurrence{stored("d-dec", "d", "2026-12-15")}},
		// A cancelled month is skipped, not planned again.
		"e": {Terms: monthly("2025-01-01"), Through: ymOf("2026-12"), HasThrough: true,
			Stored: []occurrences.Occurrence{func() occurrences.Occurrence { o := cancelled; o.ID, o.CommitmentID = "e-dec", "e"; return o }()}},
		// A "paid" override with some evidence settles it.
		"f": {Terms: monthly("2025-01-01"), Through: ymOf("2026-12"), HasThrough: true,
			Stored: []occurrences.Occurrence{stored("f-dec", "f", "2026-12-15")}},
		// Due today.
		"g": {Terms: occurrences.Terms{Amount: money.MustParse("50.00", "EUR"), Schedule: commitments.Monthly(1, 2), Start: d("2025-01-01")},
			Through: ymOf("2026-12"), HasThrough: true, Stored: []occurrences.Occurrence{stored("g-dec", "g", "2026-12-02")}},
		// Never materialised: planned from the terms.
		"h": {Terms: monthly("2025-01-01")},
		// Ended: nothing.
		"i": {Terms: func() occurrences.Terms { t := monthly("2025-01-01"); t.End = ptrDate(d("2026-11-30")); return t }()},
	}
	ov := &payments.Override{ID: "01JD3Y4C8V9M2Q7W5R6T0XZBN8", OccurrenceID: "f-dec", Status: payments.OverridePaid, Reason: "settled"}
	f := &factsOf{m: map[string]payments.Facts{
		"b-dec": paidBy("50.00"),
		"c-dec": paidBy("60.00"),
		"d-dec": paidBy("20.00"),
		"f-dec": {Evidence: paidBy("10.00").Evidence, Override: ov},
	}}
	got, err := payments.NextDue(context.Background(), ahead, f.get, today)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"a": "2026-12-15 50.00 EUR upcoming a-dec",
		"b": "2027-01-15 50.00 EUR upcoming b-jan",
		"c": "2027-01-15 50.00 EUR upcoming planned",
		"d": "2026-12-15 50.00 EUR partially_paid d-dec",
		"e": "2027-01-15 50.00 EUR upcoming planned",
		"f": "2027-01-15 50.00 EUR upcoming planned",
		"g": "2026-12-02 50.00 EUR due g-dec",
		"h": "2026-12-15 50.00 EUR upcoming planned",
	}
	for id, w := range want {
		n, ok := got[id]
		if !ok {
			t.Errorf("%s: no next due, want %s", id, w)
			continue
		}
		if s := show(n); s != w {
			t.Errorf("%s: next due %s, want %s", id, s, w)
		}
		if n.Occurrence.CommitmentID != id {
			t.Errorf("%s: commitment %q", id, n.Occurrence.CommitmentID)
		}
	}
	if n, ok := got["i"]; ok {
		t.Errorf("ended commitment has next due %s", show(n))
	}
	if len(got) != len(want) {
		t.Errorf("got %d next due occurrences, want %d", len(got), len(want))
	}
	// Facts are read in rounds: the first undecided occurrence of each
	// commitment, then only b's January after its paid December.
	if len(f.calls) != 2 || strings.Join(f.calls[1], ",") != "b-jan" {
		t.Errorf("facts calls %v, want two rounds, the second only b-jan", f.calls)
	}
	for _, id := range f.calls[0] {
		if id == "a-jan" || id == "b-jan" {
			t.Errorf("first round read %s, a later occurrence", id)
		}
	}
}

func TestNextDueIgnoresStoredOccurrencesBeforeToday(t *testing.T) {
	// The overdue November occurrence is the monthly view's; next due is December's.
	ahead := map[string]occurrences.Ahead{"a": {Terms: monthly("2025-01-01"), Through: ymOf("2026-12"), HasThrough: true,
		Stored: []occurrences.Occurrence{stored("a-nov", "a", "2026-11-15"), stored("a-dec", "a", "2026-12-15")}}}
	f := &factsOf{}
	got, err := payments.NextDue(context.Background(), ahead, f.get, d("2026-11-20"))
	if err != nil {
		t.Fatal(err)
	}
	if s := show(got["a"]); s != "2026-12-15 50.00 EUR upcoming a-dec" {
		t.Errorf("next due %s", s)
	}
}

func TestNextDueReturnsTheFactsError(t *testing.T) {
	boom := errors.New("boom")
	ahead := map[string]occurrences.Ahead{"a": {Terms: monthly("2025-01-01"), Through: ymOf("2026-12"), HasThrough: true,
		Stored: []occurrences.Occurrence{stored("a-dec", "a", "2026-12-15")}}}
	_, err := payments.NextDue(context.Background(), ahead, func(context.Context, []string) (map[string]payments.Facts, error) { return nil, boom }, d("2026-12-02"))
	if !errors.Is(err, boom) {
		t.Errorf("err = %v, want boom", err)
	}
}

func ptrTime(t time.Time) *time.Time         { return &t }
func ptrDate(v calendar.Date) *calendar.Date { return &v }
