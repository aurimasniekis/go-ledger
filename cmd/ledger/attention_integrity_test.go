package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// attentionOverdue reads the overdue part of GET /attention as "count amount"
// per currency.
func (f *apiFixture) attentionOverdue(t *testing.T) map[string]string {
	t.Helper()
	rec := f.do("GET", "/api/v1/attention", "", map[string]string{"X-Test-User": f.ids["alice"]})
	if rec.Code != 200 {
		t.Fatalf("GET /attention: %d %s", rec.Code, rec.Body.String())
	}
	var a struct {
		Overdue []struct {
			Currency string       `json:"currency"`
			Count    int          `json:"count"`
			Amount   outlookMoney `json:"amount"`
		} `json:"overdue"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, l := range a.Overdue {
		if l.Count > 0 {
			out[l.Currency] = fmt.Sprintf("%d %s", l.Count, l.Amount.String())
		}
	}
	return out
}

func (f *apiFixture) outlookOverdue(t *testing.T) map[string]string {
	t.Helper()
	_, body := f.outlook(t, "", map[string]string{"X-Test-User": f.ids["alice"]})
	var o outlookByPurpose
	if err := json.Unmarshal([]byte(body), &o); err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, l := range o.Currencies {
		if l.OverdueCount > 0 {
			out[l.Currency] = fmt.Sprintf("%d %s", l.OverdueCount, l.Overdue.String())
		}
	}
	return out
}

// TestAttentionEqualsOutlookAfterMaterialising is the integrity test of the
// read-only /attention (ADR-0087): for each state a commitment can be in, the
// overdue figures /attention gives while occurrences are still unstored equal
// the ones /outlook gives after it has stored them, and /attention stored
// nothing. Today is 2026-10-20 and the commitment starts 2026-01-01.
func TestAttentionEqualsOutlookAfterMaterialising(t *testing.T) {
	const gym = `{"name":"Gym","kind":"subscription","amount":{"amount":"50.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":%d},"start_date":"2026-01-01"%s}`
	type fx = *apiFixture
	store := func(f fx, id, month string) []string {
		items := f.occurrences(t, "month="+month+"&commitment_id="+id, "alice").Items
		ids := make([]string, len(items))
		for i, it := range items {
			ids[i] = it.ID
		}
		return ids
	}
	pay := func(f fx, occ string) {
		t.Helper()
		if rec := f.do("POST", "/api/v1/occurrences/"+occ+"/manual-payments", `{"amount":{"amount":"50.00","currency":"EUR"},"paid_on":"2026-02-01"}`, f.admin()); rec.Code != 201 {
			t.Fatalf("pay: %d %s", rec.Code, rec.Body.String())
		}
	}
	defer_ := func(f fx, occ, planned string) {
		t.Helper()
		body := `{"occurrence_id":"` + occ + `","plan_type":"personal","planned_date":"` + planned + `"}`
		if rec := f.do("POST", "/api/v1/deferral-plans", body, f.admin()); rec.Code != 201 {
			t.Fatalf("defer: %d %s", rec.Code, rec.Body.String())
		}
	}
	cases := []struct {
		name  string
		body  string
		setup func(f fx, id string)
		want  string // "count amount" of EUR, from the spec of the case
	}{
		{"no horizon", fmt.Sprintf(gym, 15, ""), func(fx, string) {}, "10 500.00 EUR"},
		{"partial horizon", fmt.Sprintf(gym, 15, ""), func(f fx, id string) { store(f, id, "2026-04") }, "10 500.00 EUR"},
		{"deferral planned in the future", fmt.Sprintf(gym, 15, ""), func(f fx, id string) {
			defer_(f, store(f, id, "2026-03")[0], "2026-12-20")
		}, "10 500.00 EUR"},
		{"deferral planned in the past", fmt.Sprintf(gym, 15, ""), func(f fx, id string) {
			defer_(f, store(f, id, "2026-03")[0], "2026-05-20")
		}, "10 500.00 EUR"},
		{"manual payment", fmt.Sprintf(gym, 15, ""), func(f fx, id string) { pay(f, store(f, id, "2026-01")[0]) }, "9 450.00 EUR"},
		{"unpaid override", fmt.Sprintf(gym, 15, ""), func(f fx, id string) {
			jan, feb := store(f, id, "2026-01")[0], store(f, id, "2026-02")[0]
			pay(f, jan)
			pay(f, feb)
			if rec := f.do("PUT", "/api/v1/occurrences/"+feb+"/status-override", `{"status":"unpaid","reason":"disputed"}`,
				map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"2"`}); rec.Code != 200 {
				t.Fatalf("override: %d %s", rec.Code, rec.Body.String())
			}
		}, "9 450.00 EUR"},
		{"ended commitment", fmt.Sprintf(gym, 15, `,"end_date":"2026-06-30"`), func(f fx, id string) { store(f, id, "2026-02") }, "6 300.00 EUR"},
		{"20-day leeway", fmt.Sprintf(gym, 15, `,"leeway":{"kind":"period","days":20}`), func(fx, string) {}, "10 500.00 EUR"},
		{"due today", fmt.Sprintf(gym, 20, ""), func(fx, string) {}, "9 450.00 EUR"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newAPIFixture(t)
			f.now = time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)
			id := f.createCommitmentAt(t, earlier, c.body)
			c.setup(f, id)
			rows := func() int { return f.countRows(t, "SELECT count(*) FROM commitment_occurrences") }
			before := rows()
			att := f.attentionOverdue(t)
			if after := rows(); after != before {
				t.Fatalf("GET /attention stored occurrences: %d -> %d", before, after)
			}
			out := f.outlookOverdue(t)
			if att["EUR"] != out["EUR"] || len(att) != len(out) {
				t.Fatalf("attention %v, outlook after materialising %v", att, out)
			}
			if att["EUR"] != c.want {
				t.Errorf("overdue %q, want %q", att["EUR"], c.want)
			}
		})
	}
}

// TestAttentionSurvivesConcurrentMaterialising: a month of more than 200
// occurrences is read in several pages; a concurrent read that stores it must
// never turn /attention into a 500 (F1 of the #281 review).
func TestAttentionSurvivesConcurrentMaterialising(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 230; i++ {
		f.createCommitmentAt(t, earlier, strings.Replace(`{"name":"C#","kind":"subscription","amount":{"amount":"1.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":15},"start_date":"2026-10-01"}`, "#", fmt.Sprint(i), 1))
	}
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	var wg sync.WaitGroup
	codes := make(chan string, 32)
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			path := "/api/v1/attention"
			if i%2 == 1 {
				path = "/api/v1/occurrences?month=2026-10&limit=1"
			}
			if rec := f.do("GET", path, "", admin); rec.Code != 200 {
				codes <- fmt.Sprintf("%s: %d %s", path, rec.Code, rec.Body.String())
			}
		}(i)
	}
	wg.Wait()
	close(codes)
	for c := range codes {
		t.Error(c)
	}
	if got := f.attentionOverdue(t)["EUR"]; got != "230 230.00 EUR" {
		t.Errorf("overdue %q", got)
	}
}
