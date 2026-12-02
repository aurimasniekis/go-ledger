package occurrences_test

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// horizons returns every horizon row as "commitment:through".
func (f *fixture) horizons(t *testing.T) string {
	t.Helper()
	var out string
	err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT coalesce(group_concat(commitment_id || ':' || generated_through, ' '), '') FROM"+
			" (SELECT commitment_id, generated_through FROM commitment_occurrence_horizons ORDER BY commitment_id)").Scan(&out)
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// TestAheadAndNextDueAcrossRecurrenceKinds reads what decides the next due
// occurrence of monthly, yearly, every-N-months, ended and not yet started
// commitments, and checks that reading it stores nothing.
func TestAheadAndNextDueAcrossRecurrenceKinds(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	today := d("2026-03-15") // the fixture's clock
	monthly := f.create(t, commitments.Monthly(1, 15), "2026-01-01", "10.00")
	paidAhead := f.create(t, commitments.Monthly(1, 15), "2026-01-01", "11.00")
	yearly := f.create(t, commitments.Annual(time.August, 10), "2025-08-10", "120.00")
	quarterly := f.create(t, commitments.Monthly(3, 1), "2026-02-01", "30.00")
	notStarted := f.create(t, commitments.Monthly(1, 15), "2026-09-01", "12.00")
	end := d("2026-02-28")
	ended, err := f.cs.Create(ctx, alice, commitments.Fields{Name: "Old", Kind: commitments.KindServer,
		Amount: money.MustParse("9.00", "EUR"), Schedule: commitments.Monthly(1, 15), StartDate: d("2025-01-01"), EndDate: &end})
	if err != nil {
		t.Fatal(err)
	}
	deleted := f.create(t, commitments.Monthly(1, 15), "2026-01-01", "13.00")
	if err := f.cs.Delete(ctx, alice, deleted.ID, deleted.Version); err != nil {
		t.Fatal(err)
	}
	f.month(t, "2026-04") // materialise everything through April

	ids := []string{monthly.ID, paidAhead.ID, yearly.ID, quarterly.ID, notStarted.ID, ended.ID, deleted.ID, "01JD3Y4C8V9M2Q7W5R6T0XZBNZ"}
	before, beforeH := f.all(t), f.horizons(t)
	ahead, err := f.occ.Ahead(ctx, ids, today)
	if err != nil {
		t.Fatal(err)
	}
	if after, afterH := f.all(t), f.horizons(t); after != before || afterH != beforeH {
		t.Fatalf("Ahead wrote:\noccurrences %s\n         -> %s\nhorizons %s\n      -> %s", before, after, beforeH, afterH)
	}
	if _, ok := ahead[deleted.ID]; ok {
		t.Error("a deleted commitment is read ahead")
	}
	if len(ahead) != 6 {
		t.Errorf("read %d commitments ahead, want 6", len(ahead))
	}
	for _, c := range []commitments.Commitment{monthly, yearly, quarterly, notStarted, ended} {
		a := ahead[c.ID]
		if !a.Terms.Equal(occurrences.TermsOf(c.Fields)) {
			t.Errorf("%s: terms %+v, want the commitment's", c.Name, a.Terms)
		}
		if !a.HasThrough || a.Through != ym("2026-04") {
			t.Errorf("%s: through %v (%v), want 2026-04", c.Amount, a.Through, a.HasThrough)
		}
		for _, o := range a.Stored {
			if o.CommitmentID != c.ID || o.Month.Compare(ym("2026-03")) < 0 {
				t.Errorf("%s: stored %+v is not the commitment's from March on", c.Amount, o)
			}
		}
	}
	stored := func(id string) string {
		var out string
		for _, o := range ahead[id].Stored {
			out += o.DueDate.String() + " "
		}
		return out
	}
	if got := stored(monthly.ID); got != "2026-03-15 2026-04-15 " {
		t.Errorf("monthly stored %q", got)
	}
	if got := stored(quarterly.ID); got != "" { // February is before today's month, May after the horizon
		t.Errorf("quarterly stored %q", got)
	}

	// March of paidAhead is paid in advance.
	var paidMarch string
	for _, o := range ahead[paidAhead.ID].Stored {
		if o.Month == ym("2026-03") {
			paidMarch = o.ID
		}
	}
	facts := func(_ context.Context, ids []string) (map[string]payments.Facts, error) {
		out := map[string]payments.Facts{}
		for _, id := range ids {
			if id == paidMarch {
				out[id] = payments.Facts{Evidence: []payments.Evidence{{Kind: payments.EvidenceManual, ID: "01JD3Y4C8V9M2Q7W5R6T0XZBNP",
					OccurrenceID: id, Amount: money.MustParse("11.00", "EUR"), Date: d("2026-03-01")}}}
			}
		}
		return out, nil
	}
	next, err := payments.NextDue(ctx, ahead, facts, today)
	if err != nil {
		t.Fatal(err)
	}
	show := func(id string) string {
		n, ok := next[id]
		if !ok {
			return "none"
		}
		return fmt.Sprintf("%s %s %s stored=%v", n.Occurrence.DueDate, n.Occurrence.Amount, n.Status, n.Occurrence.ID != "")
	}
	for _, c := range []struct {
		name, id, want string
	}{
		{"monthly", monthly.ID, "2026-03-15 10.00 EUR due stored=true"},
		{"monthly paid ahead", paidAhead.ID, "2026-04-15 11.00 EUR upcoming stored=true"},
		{"yearly", yearly.ID, "2026-08-10 120.00 EUR upcoming stored=false"},
		{"every 3 months", quarterly.ID, "2026-05-01 30.00 EUR upcoming stored=false"},
		{"not started", notStarted.ID, "2026-09-15 12.00 EUR upcoming stored=false"},
		{"ended", ended.ID, "none"},
	} {
		if got := show(c.id); got != c.want {
			t.Errorf("%s: next due %s, want %s", c.name, got, c.want)
		}
	}
	if after := f.all(t); after != before {
		t.Errorf("next due wrote occurrences: %s", after)
	}
}
