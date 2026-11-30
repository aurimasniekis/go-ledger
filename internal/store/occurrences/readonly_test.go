package occurrences_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

func (f *fixture) rowCounts(t *testing.T) string {
	t.Helper()
	var occ, hz int
	err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM commitment_occurrences").Scan(&occ); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM commitment_occurrence_horizons").Scan(&hz)
	})
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("occurrences=%d horizons=%d", occ, hz)
}

// TestReadOnlyListWritesNothingAndEqualsList: the read-only reader returns the
// same occurrences (apart from their IDs, which are not stored yet) that List
// returns after it has materialised them, and leaves the database untouched.
// TestReadOnlyPendingCursorIsGoneOnceStored is the store-level repro of the
// month read failing under a concurrent materialisation: a pending: cursor
// stops existing the moment List stores the month (the caller restarts the
// month, see monthview.MonthScoped).
func TestReadOnlyPendingCursorIsGoneOnceStored(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	f.create(t, commitments.Monthly(1, 20), "2026-01-01", "1.00")
	f.create(t, commitments.Monthly(1, 5), "2026-01-01", "2.00")
	ro := f.occ.ReadOnly()
	page, err := ro.List(ctx, occurrences.ListFilter{Month: ym("2026-03"), Limit: 1})
	if err != nil || len(page) != 2 || !strings.HasPrefix(page[0].ID, "pending:") {
		t.Fatalf("page: %+v %v", page, err)
	}
	if _, err := f.occ.List(ctx, occurrences.ListFilter{Month: ym("2026-03"), Limit: 100}); err != nil {
		t.Fatal(err)
	}
	if _, err := ro.List(ctx, occurrences.ListFilter{Month: ym("2026-03"), Limit: 1, After: page[0].ID}); !errors.Is(err, occurrences.ErrCursorGone) {
		t.Fatalf("stale pending cursor: %v", err)
	}
}

func TestReadOnlyListWritesNothingAndEqualsList(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	f.create(t, commitments.Monthly(1, 20), "2026-01-01", "1.00")
	f.create(t, commitments.Monthly(1, 5), "2026-01-01", "2.00")
	ro := f.occ.ReadOnly()
	before := f.rowCounts(t)

	filters := []occurrences.ListFilter{
		{Month: ym("2026-03"), Limit: 100},
		{From: d("2026-02-10"), To: d("2026-03-10"), Limit: 100},
	}
	var got [][]occurrences.Occurrence
	for _, flt := range filters {
		l, err := ro.List(ctx, flt)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, l)
	}
	// Paging by a pending cursor works.
	page, err := ro.List(ctx, occurrences.ListFilter{Month: ym("2026-03"), Limit: 1})
	if err != nil || len(page) != 2 {
		t.Fatalf("page: %+v %v", page, err)
	}
	rest, err := ro.List(ctx, occurrences.ListFilter{Month: ym("2026-03"), Limit: 1, After: page[0].ID})
	if err != nil || len(rest) != 1 || rest[0].CommitmentID != page[1].CommitmentID {
		t.Fatalf("after pending cursor: %+v %v", rest, err)
	}
	if after := f.rowCounts(t); after != before || before != "occurrences=0 horizons=0" {
		t.Fatalf("read-only list wrote: before %s after %s", before, after)
	}

	for i, flt := range filters {
		want, err := f.occ.List(ctx, flt)
		if err != nil {
			t.Fatal(err)
		}
		if len(want) == 0 || len(want) != len(got[i]) {
			t.Fatalf("filter %d: want %d, got %d", i, len(want), len(got[i]))
		}
		for k := range want {
			a, b := want[k], got[i][k]
			if a.CommitmentID != b.CommitmentID || a.Month != b.Month || a.DueDate != b.DueDate || !a.Amount.Identical(b.Amount) || a.Version != b.Version {
				t.Errorf("filter %d row %d: stored %+v, read-only %+v", i, k, a, b)
			}
		}
	}
	// Once stored, the read-only reader returns the stored rows.
	again, err := ro.List(ctx, filters[0])
	if err != nil || len(again) != 2 || again[0].ID == "" || strings.HasPrefix(again[0].ID, "pending:") {
		t.Fatalf("after storing: %+v %v", again, err)
	}
	if _, err := ro.List(ctx, occurrences.ListFilter{Month: ym("2026-03"), Limit: 1, After: "pending:gone:2026-03"}); !errors.Is(err, occurrences.ErrCursorGone) {
		t.Fatalf("gone cursor: %v", err)
	}
}
