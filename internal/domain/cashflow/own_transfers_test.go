package cashflow

import (
	"slices"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

func kind(k, origin string) rowOpt { return func(r *Row) { r.Kind, r.KindOrigin = k, origin } }

var assistantSays = kind("own_transfer", "model")

// TestFindTransfers is the one rule of own transfers (ADR-0088): the person's
// mark wins both ways; without one both a kind and a pair are needed.
func TestFindTransfers(t *testing.T) {
	out := func(opts ...rowOpt) Row { return row(accA, "2026-12-10", "-500.00", "EUR", opts...) }
	in := func(opts ...rowOpt) Row { return row(accB, "2026-12-11", "500.00", "EUR", opts...) }
	cases := []struct {
		name string
		rows []Row
		// left and check are per row, in order.
		left  []LeftBy
		check []bool
		pairs int
	}{
		{"both proofs, either side's kind", []Row{out(), in(assistantSays)}, []LeftBy{LeftByAssistant, LeftByAssistant}, []bool{false, false}, 0},
		{"the person's kind or rule", []Row{out(kind("own_transfer", "rule")), in(assistantSays)}, []LeftBy{LeftByPerson, LeftByPerson}, []bool{false, false}, 0},
		{"a pair alone", []Row{out(), in()}, []LeftBy{"", ""}, []bool{true, true}, 1},
		{"a kind alone", []Row{out(assistantSays)}, []LeftBy{""}, []bool{true}, 0},
		{"the person's other kind", []Row{out(assistantSays), in(kind("income", "user"))}, []LeftBy{"", ""}, []bool{true, true}, 1},
		{"the assistant's other kind", []Row{out(assistantSays), in(kind("income", "model"))}, []LeftBy{LeftByAssistant, LeftByAssistant}, []bool{false, false}, 0},
		{"not a transfer, one side", []Row{out(assistantSays, marked(MarkNotOwnTransfer)), in(assistantSays)}, []LeftBy{"", ""}, []bool{false, true}, 0},
		{"marked, no other side", []Row{out(marked(MarkOwnTransfer))}, []LeftBy{LeftByMark}, []bool{false}, 0},
		{"marked, the other side only paired", []Row{out(marked(MarkOwnTransfer)), in()}, []LeftBy{LeftByMark, ""}, []bool{false, false}, 0},
		{"marked, the other side recognised", []Row{out(marked(MarkOwnTransfer)), in(assistantSays)}, []LeftBy{LeftByMark, LeftByAssistant}, []bool{false, false}, 0},
		{"two possible other sides", []Row{out(assistantSays), in(), row(accC, "2026-12-10", "500.00", "EUR")}, []LeftBy{"", "", ""}, []bool{true, false, false}, 0},
		{"same account", []Row{out(assistantSays), row(accA, "2026-12-10", "500.00", "EUR", assistantSays)}, []LeftBy{"", ""}, []bool{true, true}, 0},
		{"pending other side", []Row{out(assistantSays), in(status(banking.StatusPending))}, []LeftBy{"", ""}, []bool{true, false}, 0},
		{"another currency", []Row{out(assistantSays), row(accB, "2026-12-10", "500.00", "GBP", assistantSays)}, []LeftBy{"", ""}, []bool{true, true}, 0},
		{"four days apart", []Row{out(assistantSays), row(accB, "2026-12-14", "500.00", "EUR")}, []LeftBy{"", ""}, []bool{true, false}, 0},
		{"another scale", []Row{out(assistantSays), row(accB, "2026-12-10", "500.0", "EUR")}, []LeftBy{LeftByAssistant, LeftByAssistant}, []bool{false, false}, 0},
	}
	for _, c := range cases {
		got := FindTransfers(c.rows)
		var left []LeftBy
		var check []bool
		for _, r := range c.rows {
			left = append(left, got.LeftOut[r.ID])
			check = append(check, got.Check[r.ID])
		}
		if !slices.Equal(left, c.left) || !slices.Equal(check, c.check) || len(got.Pairs) != c.pairs {
			t.Errorf("%s: left %q check %v pairs %d", c.name, left, check, len(got.Pairs))
		}
	}
}

// TestComputeLeavesRecognisedTransfersOut: both sides leave money in and money
// out, the assistant's part is named, a mark takes one back and undoing the
// mark leaves it out again.
func TestComputeLeavesRecognisedTransfersOut(t *testing.T) {
	rows := []Row{
		row(accA, "2026-12-01", "-500.00", "EUR", assistantSays),
		row(accB, "2026-12-01", "500.00", "EUR"),
		row(accA, "2026-12-02", "-80.00", "EUR", marked(MarkOwnTransfer)),
		row(accA, "2026-12-03", "-10.00", "EUR"),
		row(accA, "2026-12-04", "-25.00", "EUR", assistantSays),
	}
	compute := func() Line {
		res, err := Compute(d("2026-12-01").YearMonth(), d("2026-12-20"), Facts{Rows: rows}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return lineOf(t, res, "EUR")
	}
	l := compute()
	flow(t, "counted", l.Counted, 2, "0.00", "35.00")
	flow(t, "left out", l.OwnTransfers, 3, "500.00", "580.00")
	flow(t, "by the assistant", l.ByAssistant, 2, "500.00", "500.00")
	flow(t, "to check", l.Possible, 1, "0.00", "25.00")

	rows[1].Mark = MarkNotOwnTransfer
	l = compute()
	flow(t, "counted after not a transfer", l.Counted, 4, "500.00", "535.00")
	flow(t, "left out after not a transfer", l.OwnTransfers, 1, "0.00", "80.00")

	rows[1].Mark = ""
	flow(t, "counted after undo", compute().Counted, 2, "0.00", "35.00")
}

// TestComputePairsAcrossTheSpansEdge: the other side may be in the month
// before the comparison, and a second candidate further out still counts.
func TestComputePairsAcrossTheSpansEdge(t *testing.T) {
	rows := []Row{
		row(accB, "2026-09-28", "500.00", "EUR"),
		row(accA, "2026-10-01", "-500.00", "EUR", assistantSays),
	}
	month := d("2026-11-01").YearMonth()
	_, compare, _, err := Spans(month, d("2026-11-20"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := Compute(month, d("2026-11-20"), Facts{Rows: rows}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !compare.Contains(rows[1].Date) {
		t.Fatal("the outgoing side should be in the comparison")
	}
	if got := lineOf(t, res, "EUR").Previous; got.Count != 0 {
		t.Fatalf("the recognised side still counts in the comparison: %+v", got)
	}
}
