package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/store"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
)

type dueView struct {
	DueDate string `json:"due_date"`
	Amount  struct {
		Amount string `json:"amount"`
	} `json:"amount"`
}

func (d dueView) String() string { return d.DueDate + " " + d.Amount.Amount }

type changePreview struct {
	Version          int64   `json:"version"`
	GeneratedThrough *string `json:"generated_through"`
	Occurrences      []struct {
		ID           *string  `json:"occurrence_id"`
		Month        string   `json:"month"`
		Outcome      string   `json:"outcome"`
		Before       *dueView `json:"before"`
		After        *dueView `json:"after"`
		LeftOver     bool     `json:"left_over"`
		LeftOverFrom *string  `json:"left_over_from"`
	} `json:"occurrences"`
}

type historyView struct {
	dueView
	ID      string `json:"id"`
	Month   string `json:"month"`
	Version int64  `json:"version"`
	Payment struct {
		Status string `json:"status"`
	} `json:"payment"`
	Evidence []struct {
		Kind string `json:"kind"`
	} `json:"evidence"`
	Paid *struct {
		Date string `json:"date"`
		Kind string `json:"kind"`
	} `json:"paid"`
	LeftOver     bool    `json:"left_over"`
	LeftOverFrom *string `json:"left_over_from"`
}

type historyPage struct {
	Items      []historyView `json:"items"`
	NextCursor *string       `json:"next_cursor"`
	LastPaid   *historyView  `json:"last_paid"`
}

func (f *apiFixture) history(t *testing.T, id, query string) historyPage {
	t.Helper()
	var p historyPage
	f.call(t, "GET", "/commitments/"+id+"/occurrences"+query, "", map[string]string{"X-Test-User": f.ids["alice"]}, 200, &p)
	return p
}

// byMonth is a commitment's whole history by month.
func (f *apiFixture) byMonth(t *testing.T, id string) map[string]historyView {
	t.Helper()
	out := map[string]historyView{}
	for _, o := range f.history(t, id, "?limit=200").Items {
		out[o.Month] = o
	}
	return out
}

func (f *apiFixture) preview(t *testing.T, id, body string) changePreview {
	t.Helper()
	var p changePreview
	f.call(t, "POST", "/commitments/"+id+"/preview", body,
		map[string]string{"X-Test-User": f.ids["alice"], "Content-Type": "application/merge-patch+json"}, 200, &p)
	return p
}

func (f *apiFixture) patchCommitment(t *testing.T, id, body string, want int) string {
	t.Helper()
	return f.call(t, "PATCH", "/commitments/"+id, body, map[string]string{"X-Test-User": f.ids["alice"]}, want, nil)
}

const (
	changeMonthly = `{"name":"Host","kind":"service","amount":{"amount":"10.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`
	toYearly      = `"schedule":{"frequency":"annual","interval":null,"month":12,"day":5},"amount":{"amount":"100.00"}`
)

// changeFixture is a commitment read through September 2026, today June 15,
// with February paid, March partly paid, April overridden as unpaid, and the
// months of those three after the first materialisation.
func changeFixture(t *testing.T, body string) (*apiFixture, string) {
	t.Helper()
	f := newAPIFixture(t)
	f.now = time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC)
	id := f.createCommitmentAt(t, earlier, body)
	f.occurrences(t, "month=2026-09", "alice")
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	have := f.byMonth(t, id)
	pay := func(month, amount string) {
		if o, ok := have[month]; ok {
			f.call(t, "POST", "/occurrences/"+o.ID+"/manual-payments",
				fmt.Sprintf(`{"amount":{"amount":%q,"currency":"EUR"},"paid_on":"%s-06"}`, amount, month), admin, 201, nil)
		}
	}
	pay("2026-02", "10.00")
	pay("2026-03", "4.00")
	if o, ok := have["2026-04"]; ok {
		f.call(t, "PUT", "/occurrences/"+o.ID+"/status-override", `{"status":"unpaid","reason":"disputed"}`,
			map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"1"`}, 200, nil)
	}
	return f, id
}

// TestPreviewEqualsEdit saves each previewed edit and compares what it did
// with what the preview said, occurrence by occurrence. Paid, partly paid and
// overridden ones never change.
func TestPreviewEqualsEdit(t *testing.T) {
	yearly := strings.Replace(changeMonthly, `"frequency":"monthly","interval":1,"day":5`, `"frequency":"annual","month":3,"day":5`, 1)
	monthEnd := strings.Replace(changeMonthly, `"day":5`, `"day":31`, 1)
	for name, c := range map[string]struct{ body, edit string }{
		"monthly to yearly":             {changeMonthly, toYearly},
		"yearly to monthly":             {yearly, `"schedule":{"frequency":"monthly","interval":1,"month":null,"day":5}`},
		"every three months":            {changeMonthly, `"schedule":{"interval":3}`},
		"day moved past the month end":  {monthEnd, `"schedule":{"day":1}`},
		"day moved to the month end":    {changeMonthly, `"schedule":{"day":31}`},
		"amount":                        {changeMonthly, `"amount":{"amount":"12.50"}`},
		"start date later":              {changeMonthly, `"start_date":"2026-05-01"`},
		"start date earlier":            {changeMonthly, `"start_date":"2025-11-01"`},
		"end date earlier":              {changeMonthly, `"end_date":"2026-07-31"`},
		"end date in the past":          {changeMonthly, `"end_date":"2026-01-31"`},
		"reaching back":                 {changeMonthly, toYearly + `,"effective_from":"2026-01-01"`},
		"effective later":               {changeMonthly, toYearly + `,"effective_from":"2026-08-01"`},
		"effective beyond what is read": {changeMonthly, `"amount":{"amount":"12.50"},"effective_from":"2027-02-01"`},
		"name only":                     {changeMonthly, `"name":"Hosting"`},
	} {
		t.Run(name, func(t *testing.T) {
			f, id := changeFixture(t, c.body)
			body := "{" + c.edit + `,"version":1}`
			before := f.byMonth(t, id)
			audited := len(f.auditList(t, "?limit=200", "alice", 200).Items)
			p := f.preview(t, id, body)
			// The preview stored nothing.
			if after := f.byMonth(t, id); !maps.EqualFunc(before, after, func(a, b historyView) bool { return a.ID == b.ID && a.Version == b.Version && a.String() == b.String() }) {
				t.Fatalf("the preview changed the occurrences: %v then %v", before, after)
			}
			if n := len(f.auditList(t, "?limit=200", "alice", 200).Items); n != audited || p.Version != 1 {
				t.Fatalf("the preview was audited (%d entries, then %d) or based on version %d", audited, n, p.Version)
			}
			f.patchCommitment(t, id, body, 200)
			after := f.byMonth(t, id)
			want := map[string]string{}
			for _, o := range p.Occurrences {
				if o.Outcome != "removed" {
					want[o.Month] = o.After.String()
				}
				old, had := before[o.Month]
				switch {
				case o.Outcome == "created":
					if o.ID != nil || had {
						t.Errorf("%s: created with id %v, existed %t", o.Month, o.ID, had)
					}
				case o.ID != nil && (!had || old.ID != *o.ID || o.Before.String() != old.String()):
					t.Errorf("%s %s: before %s, was %s", o.Month, o.Outcome, o.Before, old)
				}
				if o.ID != nil && o.Outcome != "removed" && after[o.Month].ID != *o.ID {
					t.Errorf("%s %s: id changed", o.Month, o.Outcome)
				}
				if o.LeftOver != after[o.Month].LeftOver && o.Outcome == "kept_unpaid" {
					t.Errorf("%s: left over %t in the preview, %t afterwards", o.Month, o.LeftOver, after[o.Month].LeftOver)
				}
			}
			got := map[string]string{}
			for m, o := range after {
				got[m] = o.String()
			}
			if !maps.Equal(want, got) {
				t.Errorf("preview says %v\nsaved edit gave %v", want, got)
			}
			for _, month := range []string{"2026-02", "2026-03", "2026-04"} {
				if old, had := before[month]; had && (after[month].ID != old.ID || after[month].String() != old.String()) {
					t.Errorf("%s with payment or override changed: %s to %s", month, old, after[month])
				}
			}
		})
	}
}

// TestUndoneOverride: an override that was only undone protects nothing, but
// its history stays: where the row would be removed it is cancelled, and in a
// month the new terms schedule it is rewritten. An active one is shown as
// kept_override.
func TestUndoneOverride(t *testing.T) {
	f, id := changeFixture(t, changeMonthly)
	have := f.byMonth(t, id)
	admin := func(ifMatch string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "If-Match": ifMatch}
	}
	for _, m := range []string{"2026-05", "2026-07", "2026-08"} {
		o := have[m]
		f.call(t, "PUT", "/occurrences/"+o.ID+"/status-override", `{"status":"unpaid","reason":"disputed"}`, admin(`"1"`), 200, nil)
		f.call(t, "DELETE", "/occurrences/"+o.ID+"/status-override", "", admin(`"2"`), 200, nil)
	}
	// Removing a left-over one later cancels it.
	f.patchCommitment(t, id, `{"version":1,"schedule":{"interval":3}}`, 200)
	p := f.preview(t, id, `{"version":2,"amount":{"amount":"12.00"},"remove_occurrences":["`+have["2026-05"].ID+`"]}`)
	outcomes := map[string]string{}
	for _, o := range p.Occurrences {
		outcomes[o.Month] = o.Outcome
	}
	if outcomes["2026-04"] != "kept_override" || outcomes["2026-05"] != "removed" || outcomes["2026-07"] != "rewritten" {
		t.Fatalf("preview %v", outcomes)
	}
	f.patchCommitment(t, id, `{"version":2,"remove_occurrences":["`+have["2026-05"].ID+`"]}`, 200)
	// May was left over, August had no date in the new schedule: both are
	// cancelled, with their ids, and count nowhere.
	for _, m := range []string{"2026-05", "2026-08"} {
		var o struct {
			CancelledReason *string `json:"cancelled_reason"`
		}
		f.call(t, "GET", "/occurrences/"+have[m].ID, "", map[string]string{"X-Test-User": f.ids["alice"]}, 200, &o)
		if o.CancelledReason == nil || *o.CancelledReason != "terms_change" {
			t.Errorf("%s: not cancelled: %v", m, o.CancelledReason)
		}
		if _, listed := f.byMonth(t, id)[m]; listed {
			t.Errorf("%s is still listed", m)
		}
	}
	if n := f.countRows(t, "SELECT COUNT(*) FROM occurrence_status_overrides WHERE state = 'undone'"); n != 3 {
		t.Errorf("%d undone overrides left, want 3", n)
	}
}

// TestLeftOverRemoval is the monthly commitment that became yearly: its
// unpaid old due dates are named and removed on request only.
func TestLeftOverRemoval(t *testing.T) {
	f, id := changeFixture(t, changeMonthly)
	have := f.byMonth(t, id)
	f.patchCommitment(t, id, "{"+toYearly+`,"version":1}`, 200)

	var left []string
	for m, o := range f.byMonth(t, id) {
		if o.LeftOver {
			left = append(left, m)
		}
	}
	slices.Sort(left)
	if want := []string{"2026-01", "2026-05", "2026-06"}; !slices.Equal(left, want) {
		t.Fatalf("left over %v, want %v", left, want)
	}
	remove := func(version int, ids ...string) string {
		b, _ := json.Marshal(map[string]any{"version": version, "remove_occurrences": ids})
		return string(b)
	}
	now := f.byMonth(t, id)
	// Each refusal refuses the whole request.
	for name, c := range map[string]struct {
		id     string
		status int
		want   string
	}{
		"paid":        {have["2026-02"].ID, 409, "payment evidence"},
		"partly paid": {have["2026-03"].ID, 409, "payment evidence"},
		"overridden":  {have["2026-04"].ID, 409, "status override"},
		"removed":     {have["2026-07"].ID, 400, "remove_occurrences"},
		"unknown":     {"01JD3Y4C8V9M2Q7W5R6T0XZBNT", 400, "remove_occurrences"},
	} {
		if body := f.patchCommitment(t, id, remove(2, have["2026-01"].ID, c.id), c.status); !strings.Contains(body, c.want) {
			t.Errorf("%s: %s", name, body)
		}
	}
	if got := f.byMonth(t, id); len(got) != len(now) {
		t.Fatalf("a refused request removed something: %v", got)
	}
	f.patchCommitment(t, id, remove(1, have["2026-01"].ID), 409) // stale version
	f.call(t, "PATCH", "/commitments/"+id, remove(2, have["2026-01"].ID), map[string]string{"X-Test-User": f.ids["bob"]}, 403, nil)

	// A preview of the removal says it, and stores nothing.
	p := f.preview(t, id, remove(2, have["2026-01"].ID))
	var removed []string
	for _, o := range p.Occurrences {
		if o.Outcome == "removed" {
			removed = append(removed, o.Month)
		}
	}
	if !slices.Equal(removed, []string{"2026-01"}) || len(f.byMonth(t, id)) != len(now) {
		t.Fatalf("preview removes %v", removed)
	}

	// May's only payment was deleted: it is cancelled, not deleted.
	f.payAndDeleteOn(t, "2026-05", "2026-05-06")
	f.patchCommitment(t, id, remove(2, have["2026-01"].ID, have["2026-05"].ID), 200)
	got := f.byMonth(t, id)
	if _, ok := got["2026-01"]; ok {
		t.Error("January is still there")
	}
	if _, ok := got["2026-05"]; ok {
		t.Error("May is still there")
	}
	if d := f.auditAction(t, "occurrences.left_over_removed"); d["first_month"] != "2026-01" || d["last_month"] != "2026-05" || d["removed"] != "1" || d["cancelled_referenced"] != "1" {
		t.Errorf("audit %v", d)
	}
	// Not created again by a later read.
	if n := len(f.occurrences(t, "month=2026-01", "alice").Items) + len(f.occurrences(t, "month=2026-05", "alice").Items); n != 0 {
		t.Errorf("%d removed occurrences came back", n)
	}
	// In the same step as an edit, judged by the new terms.
	f.patchCommitment(t, id, `{"version":3,"name":"Host yearly","amount":{"amount":"90.00"},"remove_occurrences":["`+have["2026-06"].ID+`"]}`, 200)
	if _, ok := f.byMonth(t, id)["2026-06"]; ok {
		t.Error("June is still there")
	}
}

// TestCommitmentHistory reads the due dates across months, newest first.
func TestCommitmentHistory(t *testing.T) {
	f, id := changeFixture(t, changeMonthly)
	first := f.history(t, id, "?limit=4")
	if len(first.Items) != 4 || first.Items[0].Month != "2026-09" || first.NextCursor == nil {
		t.Fatalf("first page %+v", first)
	}
	// February is paid in full; March only partly, so it is not "paid last".
	if first.LastPaid == nil || first.LastPaid.Month != "2026-02" || first.LastPaid.Paid.Date != "2026-02-06" ||
		first.LastPaid.Paid.Kind != "manual_payment" || first.LastPaid.Evidence[0].Kind != "manual_payment" {
		t.Fatalf("last paid %+v", first.LastPaid)
	}
	rest := f.history(t, id, "?limit=100&cursor="+*first.NextCursor)
	if len(rest.Items) != 5 || rest.Items[0].Month != "2026-05" || rest.Items[4].Month != "2026-01" || rest.NextCursor != nil || rest.LastPaid == nil {
		t.Fatalf("second page %+v", rest)
	}
	// A due date the schedule has is not left over.
	if body := f.patchCommitment(t, id, `{"version":1,"remove_occurrences":["`+rest.Items[4].ID+`"]}`, 409); !strings.Contains(body, "due date in its month") {
		t.Errorf("scheduled: %s", body)
	}
	// Reading stores no new month.
	p := f.preview(t, id, `{"version":1}`)
	if p.GeneratedThrough == nil || *p.GeneratedThrough != "2026-09" {
		t.Fatalf("generated through %v", p.GeneratedThrough)
	}
	other := f.createCommitment(t, changeMonthly)
	if got := f.history(t, other, ""); len(got.Items) != 0 || got.LastPaid != nil {
		t.Fatalf("an unread commitment has occurrences: %+v", got)
	}
	f.call(t, "GET", "/commitments/01JD3Y4C8V9M2Q7W5R6T0XZBNT/occurrences", "", map[string]string{"X-Test-User": f.ids["alice"]}, 404, nil)
}

// TestLeftOverWithMatches: a bank match keeps its occurrence and is shown as
// what paid it; suggestions and rejections go with a removed left-over one.
func TestLeftOverWithMatches(t *testing.T) {
	f := newAPIFixture(t)
	bank := importFakeBank(t, f)
	f.now = time.Date(2026, 11, 15, 10, 0, 0, 0, time.UTC)
	id := f.createCommitmentAt(t, earlier, `{"name":"Rent","kind":"service","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-08-01"}`)
	f.occurrences(t, "month=2026-11", "alice")
	have := f.byMonth(t, id)
	rent := bank.tx(t, "RENT 2026-10")
	st := matchstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	amount, _ := moneypkg.Parse("70.00", "EUR")
	actor := audit.Actor{Kind: audit.ActorUser, UserID: f.ids["alice"]}
	f.call(t, "POST", "/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, rent.ID, have["2026-10"].ID),
		map[string]string{"X-Test-User": f.ids["alice"]}, 201, nil)
	hold := bank.tx(t, "HOTEL HOLD")
	sug, err := st.Create(context.Background(), actor, matches.New{TransactionID: hold.ID, OccurrenceID: have["2026-09"].ID, Amount: amount, Origin: matches.OriginModel, State: matches.StateSuggested})
	if err != nil {
		t.Fatal(err)
	}
	rej, err := st.Create(context.Background(), actor, matches.New{TransactionID: hold.ID, OccurrenceID: have["2026-08"].ID, Amount: amount, Origin: matches.OriginModel, State: matches.StateSuggested})
	if err != nil {
		t.Fatal(err)
	}
	f.call(t, "POST", "/payment-matches/"+rej.Match.ID+"/reject", "", map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"1"`}, 200, nil)
	f.patchCommitment(t, id, `{`+toYearly+`,"version":1}`, 200)
	got := f.byMonth(t, id)
	if p := got["2026-10"]; p.LeftOver || p.Paid == nil || p.Paid.Kind != "bank_transaction" || p.Paid.Date == "" {
		t.Fatalf("matched October: %+v", p)
	}
	f.patchCommitment(t, id, fmt.Sprintf(`{"version":2,"remove_occurrences":[%q]}`, have["2026-10"].ID), 409)
	f.patchCommitment(t, id, fmt.Sprintf(`{"version":2,"remove_occurrences":[%q,%q]}`, have["2026-08"].ID, have["2026-09"].ID), 200)
	for _, m := range []string{sug.Match.ID, rej.Match.ID} {
		f.call(t, "GET", "/payment-matches/"+m, "", map[string]string{"X-Test-User": f.ids["alice"]}, 404, nil)
	}
}

// TestLeftOverRemovalOfMany: as many as one request may name (500), and just
// past what one audit value could list (33); the entry says how many and the
// range.
func TestLeftOverRemovalOfMany(t *testing.T) {
	for _, n := range []int{33, 500} {
		t.Run(strconv.Itoa(n), func(t *testing.T) {
			f := newAPIFixture(t)
			f.now = time.Date(2026, 6, 15, 10, 0, 0, 0, time.UTC)
			id := f.createCommitmentAt(t, earlier, strings.Replace(changeMonthly, "2026-01-01", "1980-01-01", 1))
			f.occurrences(t, "month=2026-06", "alice")
			f.patchCommitment(t, id, "{"+toYearly+`,"version":1}`, 200)
			var ids, months []string
			cursor := ""
			for len(ids) < n {
				p := f.history(t, id, "?limit=200"+cursor)
				for _, o := range p.Items {
					if o.LeftOver && len(ids) < n {
						ids, months = append(ids, o.ID), append(months, o.Month)
					}
				}
				if p.NextCursor == nil {
					break
				}
				cursor = "&cursor=" + *p.NextCursor
			}
			if len(ids) != n {
				t.Fatalf("%d left over, want %d", len(ids), n)
			}
			b, _ := json.Marshal(map[string]any{"version": 2, "remove_occurrences": ids})
			removed := 0
			for _, o := range f.preview(t, id, string(b)).Occurrences {
				if o.Outcome == "removed" {
					removed++
				}
			}
			if removed != n {
				t.Fatalf("the preview removes %d, want %d", removed, n)
			}
			f.patchCommitment(t, id, string(b), 200)
			d := f.auditAction(t, "occurrences.left_over_removed")
			slices.Sort(months)
			if d["removed"] != strconv.Itoa(n) || d["cancelled_referenced"] != "0" || d["first_month"] != months[0] || d["last_month"] != months[n-1] {
				t.Errorf("audit %v, want %d from %s to %s", d, n, months[0], months[n-1])
			}
		})
	}
}

// TestPreviewByTokenStoresOnlyTheTokenUse: a preview made with an API token is
// a write request, so it is audited as one; nothing of the edit is.
func TestPreviewByTokenStoresOnlyTheTokenUse(t *testing.T) {
	f, id := changeFixture(t, changeMonthly)
	before := len(f.auditList(t, "?limit=200", "alice", 200).Items)
	f.call(t, "POST", "/commitments/"+id+"/preview", "{"+toYearly+`,"version":1}`,
		map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "commitments:write", "Content-Type": "application/merge-patch+json"}, 200, nil)
	var added []string
	for _, e := range f.auditList(t, "?limit=200", "alice", 200).Items {
		added = append(added, e.Action)
	}
	added = added[before:] // oldest first
	if !slices.Equal(added, []string{"token.write_used"}) {
		t.Errorf("a preview by token stored %v", added)
	}
}

// TestPendingChangeLeavesNothingOver: while a change of schedule is still
// ahead, what the present schedule has is owed, also from its due day on
// (C-SCHED-6). The list, the preview and the removal agree; once the change is
// in effect the date is left over.
func TestPendingChangeLeavesNothingOver(t *testing.T) {
	f, id := changeFixture(t, changeMonthly)
	july := f.byMonth(t, id)["2026-07"].ID
	later := "{" + toYearly + `,"effective_from":"2026-08-01","version":1}`
	f.patchCommitment(t, id, later, 200)
	remove := `{"version":2,"remove_occurrences":["` + july + `"]}`
	// Unpaid, not overridden and not in the yearly schedule: they can be left
	// over once it is in effect.
	oldOnly := map[string]bool{"2026-01": true, "2026-05": true, "2026-06": true, "2026-07": true}
	for _, day := range []int{5, 31} { // July's due day, and the day before the change
		f.now = time.Date(2026, 7, day, 10, 0, 0, 0, time.UTC)
		for month, o := range f.byMonth(t, id) {
			if o.LeftOver || (o.LeftOverFrom != nil) != oldOnly[month] || (o.LeftOverFrom != nil && *o.LeftOverFrom != "2026-08-01") {
				t.Errorf("July %d: %s in the list: left over %t from %v", day, month, o.LeftOver, o.LeftOverFrom)
			}
		}
		for _, o := range f.preview(t, id, `{"version":2}`).Occurrences {
			if o.LeftOver || (o.LeftOverFrom != nil) != oldOnly[o.Month] {
				t.Errorf("July %d: %s in the preview: left over %t from %v", day, o.Month, o.LeftOver, o.LeftOverFrom)
			}
		}
		for _, path := range []string{"/preview", ""} {
			method := "POST"
			if path == "" {
				method = "PATCH"
			}
			body := f.call(t, method, "/commitments/"+id+path, remove,
				map[string]string{"X-Test-User": f.ids["alice"], "Content-Type": "application/merge-patch+json"}, 409, nil)
			if !strings.Contains(body, "still ahead") || !strings.Contains(body, "2026-08-01") {
				t.Errorf("July %d %s: %s", day, method, body)
			}
		}
	}
	f.now = time.Date(2026, 8, 1, 10, 0, 0, 0, time.UTC)
	if !f.byMonth(t, id)["2026-07"].LeftOver {
		t.Error("July is not left over once the change is in effect")
	}
	f.patchCommitment(t, id, remove, 200)
}

// TestCLILastPaid: the command for a commitment's due dates names the one paid
// last, in the table and in the JSON.
func TestCLILastPaid(t *testing.T) {
	due := map[string]any{"id": "o1", "due_date": "2026-02-05", "amount": map[string]string{"amount": "10.00", "currency": "EUR"},
		"payment": map[string]string{"status": "paid"}, "paid": map[string]string{"date": "2026-02-06", "kind": "manual_payment"}}
	for name, last := range map[string]any{"paid": due, "none": nil} {
		rec := &bodyRecorder{}
		h := rec.handler(map[string]any{"items": []any{}, "next_cursor": nil, "last_paid": last})
		for _, all := range []string{"--all=false", "--all"} {
			rc, out, errb := cliRun(t, h, "5s", "commitments", "occurrences", "c1", all)
			want := "last paid: (none)"
			if last != nil {
				want = "last paid: 2026-02-05, 10.00 EUR, paid on 2026-02-06 (o1)"
			}
			if rc != 0 || !strings.Contains(out, want) {
				t.Errorf("%s %s: %d %q %s", name, all, rc, out, errb)
			}
			rc, out, errb = cliRun(t, h, "5s", "commitments", "occurrences", "c1", all, "--output", "json")
			var got struct {
				LastPaid *struct {
					ID string `json:"id"`
				} `json:"last_paid"`
			}
			if err := json.Unmarshal([]byte(out), &got); rc != 0 || err != nil || (got.LastPaid != nil) != (last != nil) || !strings.Contains(out, `"last_paid"`) {
				t.Errorf("%s %s --json: %d %q %v %s", name, all, rc, out, err, errb)
			}
		}
	}
}
