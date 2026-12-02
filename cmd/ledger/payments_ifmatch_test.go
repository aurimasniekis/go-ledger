package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// TestRecordManualPaymentIfMatch checks the optional occurrence precondition
// of POST /occurrences/{id}/manual-payments (C-UI-S6-2, ADR-0101): a client
// that names the occurrence version it saw cannot record the same payment
// twice, because the first record moves the version on. Without If-Match the
// create works as before.
func TestRecordManualPaymentIfMatch(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	ifMatch := func(v string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "If-Match": v}
	}
	id := f.createCommitmentAt(t, earlier, monthEndBody) // 10.00 EUR on month ends
	occID := f.occurrences(t, "month=2026-10&commitment_id="+id, "alice").Items[0].ID
	base := "/api/v1/occurrences/" + occID
	const body = `{"amount":{"amount":"10.00","currency":"EUR"},"paid_on":"2026-11-01"}`
	count := func() int {
		t.Helper()
		rec := f.do("GET", base+"/manual-payments", "", admin)
		var page struct {
			Items []json.RawMessage `json:"items"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
			t.Fatalf("list: %v %s", err, rec.Body.String())
		}
		return len(page.Items)
	}

	if rec := f.do("POST", base+"/manual-payments", body, ifMatch(`"1"`)); rec.Code != 201 {
		t.Fatalf("first record with If-Match: %d %s", rec.Code, rec.Body.String())
	}
	if o := f.getOccurrence(t, occID); o.Version != 2 || o.Payment.Status != "paid" {
		t.Fatalf("after the record: v%d %s", o.Version, o.Payment.Status)
	}
	// The same press again, still naming the version it saw: refused, nothing recorded.
	rec := f.do("POST", base+"/manual-payments", body, ifMatch(`"1"`))
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), `"code":"version_conflict"`) || !strings.Contains(rec.Body.String(), `"current_version":2`) {
		t.Fatalf("second record on a stale version: %d %s", rec.Code, rec.Body.String())
	}
	if n := count(); n != 1 {
		t.Fatalf("a refused record was stored: %d records", n)
	}
	if o := f.getOccurrence(t, occID); o.Version != 2 {
		t.Fatalf("a refused record changed the occurrence: v%d", o.Version)
	}
	// A malformed precondition is a validation error, not a create.
	if rec := f.do("POST", base+"/manual-payments", body, ifMatch("*")); rec.Code != 400 || !strings.Contains(rec.Body.String(), `"field":"If-Match"`) {
		t.Fatalf("If-Match *: %d %s", rec.Code, rec.Body.String())
	}
	// The current version is accepted (a deliberate second payment), and a create without If-Match works as before.
	if rec := f.do("POST", base+"/manual-payments", body, ifMatch(`"2"`)); rec.Code != 201 {
		t.Fatalf("record on the current version: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("POST", base+"/manual-payments", body, admin); rec.Code != 201 {
		t.Fatalf("record without If-Match: %d %s", rec.Code, rec.Body.String())
	}
	if n := count(); n != 3 {
		t.Fatalf("records: %d, want 3", n)
	}
}
