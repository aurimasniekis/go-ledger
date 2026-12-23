package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/store"
)

type nextDuePage struct {
	Items []struct {
		ID      string `json:"id"`
		NextDue *struct {
			DueDate string `json:"due_date"`
			Amount  struct {
				Amount   string `json:"amount"`
				Currency string `json:"currency"`
			} `json:"amount"`
			OccurrenceID *string `json:"occurrence_id"`
			Status       string  `json:"status"`
		} `json:"next_due"`
	} `json:"items"`
}

// stored counts the stored occurrences and states the horizons.
func storedState(t *testing.T, db *store.DB) string {
	t.Helper()
	var n int
	var h sql.NullString
	err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM commitment_occurrences").Scan(&n); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT group_concat(commitment_id || ':' || generated_through, ' ') FROM"+
			" (SELECT * FROM commitment_occurrence_horizons ORDER BY commitment_id)").Scan(&h)
	})
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("%d occurrences, horizons %s", n, h.String)
}

// TestListCommitmentsNextDue checks next_due on GET /commitments across
// recurrence kinds (C-UI-S8-1), and that the list materialises nothing.
func TestListCommitmentsNextDue(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	body := func(name, amount, schedule, start, end string) string {
		e := "null"
		if end != "" {
			e = `"` + end + `"`
		}
		return `{"name":"` + name + `","kind":"service","amount":{"amount":"` + amount + `","currency":"EUR"},"schedule":` + schedule +
			`,"start_date":"` + start + `","end_date":` + e + `}`
	}
	monthly := f.createCommitmentAt(t, earlier, body("Monthly", "10.00", `{"version":1,"frequency":"monthly","interval":1,"day":15}`, "2026-01-01", ""))
	dueToday := f.createCommitmentAt(t, earlier, body("Today", "11.00", `{"version":1,"frequency":"monthly","interval":1,"day":2}`, "2026-01-01", ""))
	yearly := f.createCommitmentAt(t, earlier, body("Domain", "20.00", `{"version":1,"frequency":"annual","month":8,"day":10}`, "2020-08-10", ""))
	halfYearly := f.createCommitmentAt(t, earlier, body("Insurance", "300.00", `{"version":1,"frequency":"monthly","interval":6,"day":1}`, "2026-03-01", ""))
	ended := f.createCommitmentAt(t, earlier, body("Old", "5.00", `{"version":1,"frequency":"monthly","interval":1,"day":15}`, "2026-01-01", "2026-11-30"))
	notStarted := f.createCommitmentAt(t, earlier, body("Later", "7.50", `{"version":1,"frequency":"monthly","interval":1,"day":5}`, "2027-02-01", ""))

	// Reading December stores December's occurrences (November's monthly one stays unpaid: overdue).
	dec := f.occurrences(t, "month=2026-12", "alice")
	var monthlyDec string
	for _, o := range dec.Items {
		if o.CommitmentID == monthly {
			monthlyDec = o.ID
		}
	}
	if monthlyDec == "" {
		t.Fatal("no December occurrence of the monthly commitment")
	}

	list := func() map[string]string {
		t.Helper()
		before := storedState(t, f.db)
		rec := f.do("GET", "/api/v1/commitments", "", map[string]string{"X-Test-User": f.ids["bob"]})
		if rec.Code != 200 {
			t.Fatalf("list: %d %s", rec.Code, rec.Body.String())
		}
		if after := storedState(t, f.db); after != before {
			t.Fatalf("GET /commitments wrote: %s -> %s", before, after)
		}
		var p nextDuePage
		if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, it := range p.Items {
			if it.NextDue == nil {
				out[it.ID] = "null"
				continue
			}
			occ := "null"
			if it.NextDue.OccurrenceID != nil {
				occ = *it.NextDue.OccurrenceID
			}
			out[it.ID] = fmt.Sprintf("%s %s %s %s %s", it.NextDue.DueDate, it.NextDue.Amount.Amount, it.NextDue.Amount.Currency, it.NextDue.Status, occ)
		}
		return out
	}
	check := func(stage string, got map[string]string, want map[string]string) {
		t.Helper()
		for id, w := range want {
			if got[id] != w {
				t.Errorf("%s: next_due of %s = %q, want %q", stage, id, got[id], w)
			}
		}
	}
	got := list()
	var todayOcc string
	for _, o := range dec.Items {
		if o.CommitmentID == dueToday {
			todayOcc = o.ID
		}
	}
	check("first", got, map[string]string{
		monthly:    "2026-12-15 10.00 EUR upcoming " + monthlyDec,
		dueToday:   "2026-12-02 11.00 EUR due " + todayOcc,
		yearly:     "2027-08-10 20.00 EUR upcoming null",
		halfYearly: "2027-03-01 300.00 EUR upcoming null",
		ended:      "null",
		notStarted: "2027-02-05 7.50 EUR upcoming null",
	})

	// Paying December in advance moves next_due to January, which is not
	// stored yet; the list still stores nothing.
	rec := f.do("POST", "/api/v1/occurrences/"+monthlyDec+"/manual-payments", `{"amount":{"amount":"10.00","currency":"EUR"},"paid_on":"2026-12-01"}`,
		map[string]string{"X-Test-User": f.ids["alice"]})
	if rec.Code != 201 {
		t.Fatalf("pay: %d %s", rec.Code, rec.Body.String())
	}
	check("after paying December", list(), map[string]string{monthly: "2027-01-15 10.00 EUR upcoming null"})
}
