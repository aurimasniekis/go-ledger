package main

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

// TestOccurrencesDueDateRangeAPI covers listing by due-date range across a
// month boundary: the same items as the month reads, paging bound to the
// range, validation and the grant.
func TestOccurrencesDueDateRangeAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	f.createCommitment(t, strings.Replace(monthEndBody, `"day":31`, `"day":5`, 1))
	f.createCommitment(t, strings.Replace(monthEndBody, `"day":31`, `"day":25`, 1))

	p := f.occurrences(t, url.Values{"due_date[gte]": {"2026-11-21"}, "due_date[lte]": {"2026-12-10"}}.Encode(), "alice")
	if len(p.Items) != 2 || p.Items[0].DueDate != "2026-11-25" || p.Items[1].DueDate != "2026-12-05" || p.NextCursor != nil {
		t.Fatalf("range across a month boundary: %+v", p)
	}
	for _, it := range p.Items {
		if it.CommitmentName != "VPS" {
			t.Errorf("commitment_name missing: %+v", it)
		}
	}
	// The bounds are inclusive.
	if one := f.occurrences(t, "due_date[gte]=2026-11-25&due_date[lte]=2026-11-25", "alice"); len(one.Items) != 1 || one.Items[0].DueDate != "2026-11-25" {
		t.Fatalf("inclusive bounds: %+v", one)
	}
	// Paging is by (due date, id) and the cursor is bound to the range.
	rng := url.Values{"due_date[gte]": {"2026-11-01"}, "due_date[lte]": {"2027-01-31"}, "limit": {"2"}}
	p1 := f.occurrences(t, rng.Encode(), "alice")
	if len(p1.Items) != 2 || p1.NextCursor == nil || p1.Items[0].DueDate != "2026-11-05" || p1.Items[1].DueDate != "2026-11-25" {
		t.Fatalf("first page: %+v", p1)
	}
	rng.Set("cursor", *p1.NextCursor)
	p2 := f.occurrences(t, rng.Encode(), "alice")
	if len(p2.Items) != 2 || p2.Items[0].DueDate != "2026-12-05" || p2.NextCursor == nil {
		t.Fatalf("second page: %+v", p2)
	}
	rng.Set("due_date[lte]", "2027-01-30")
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	if rec := f.do("GET", "/api/v1/occurrences?"+rng.Encode(), "", admin); rec.Code != 400 || errFields(t, rec.Body.Bytes()) != "cursor" {
		t.Errorf("cursor with another range: %d %s", rec.Code, rec.Body.String())
	}

	bad := []struct{ query, field string }{
		{"month=2026-11&due_date[gte]=2026-11-01&due_date[lte]=2026-11-30", "month"},
		{"due_date[gte]=2026-11-01", "due_date[gte]"},
		{"due_date[lte]=2026-11-01", "due_date[gte]"},
		{"due_date[gte]=2026-11-30&due_date[lte]=2026-11-01", "due_date[lte]"},
		{"due_date[gte]=2026-01-01&due_date[lte]=2027-01-02", "due_date[lte]"}, // 367 days
		{"due_date[gte]=2031-01-01&due_date[lte]=2031-12-31", "due_date[lte]"}, // beyond 60 months ahead
		{"due_date[gte]=nope&due_date[lte]=2026-11-01", "due_date[gte]"},
		{"due_date=2026-11-01", "due_date"},
	}
	for _, b := range bad {
		if rec := f.do("GET", "/api/v1/occurrences?"+b.query, "", admin); rec.Code != 400 || errFields(t, rec.Body.Bytes()) != b.field {
			t.Errorf("%s: %d %s", b.query, rec.Code, rec.Body.String())
		}
	}
	// A year (366 days apart inclusive) is accepted.
	if rec := f.do("GET", "/api/v1/occurrences?due_date[gte]=2026-01-01&due_date[lte]=2026-12-31", "", admin); rec.Code != 200 {
		t.Errorf("a year: %d %s", rec.Code, rec.Body.String())
	}
}
