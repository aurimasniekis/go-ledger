package main

import (
	"context"
	"database/sql"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/store"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
)

// TestMerchantUsageAPI drives merchant usage (ADR-0105) as ledger serve wires
// it: usage, category and labels on the merchant list and record (redacted
// without organisation:read), the merchant_id filter on the transaction list
// and its counts (the merchant's recent transactions, paged, agreeing with
// usage.transactions, combined with category_id, refused without
// merchants:read), and used_by on organisation definitions.
func TestMerchantUsageAPI(t *testing.T) {
	f := newAPIFixture(t)
	b := importFakeBank(t, f)
	ms := merchantstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return b.now })
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	streaming, coffee := b.tx(t, "STREAMING SERVICE"), b.tx(t, "COFFEE KIOSK")
	sid, cid := string(streaming.ID), string(coffee.ID)

	// A correction makes the merchant; a reliable answer with its name for
	// another transaction resolves to it too.
	code, m, _ := admin.do("PUT", "/api/v1/transactions/"+sid+"/merchant/review", `{"decision":"corrected","name":"Streamly"}`)
	if code != 200 {
		t.Fatalf("correction: %d %v", code, m)
	}
	mid := m["merchant_id"].(string)
	if _, err := ms.RecordAnswer(context.Background(), banking.TransactionID(cid), merchants.Answer{Status: merchants.StatusIdentified, Name: "STREAMLY", Source: "curated", Confidence: 950}); err != nil {
		t.Fatal(err)
	}
	idle := admin.create(t, "/api/v1/merchants", `{"display_name":"Never Seen"}`)
	if _, ok := idle["usage"]; ok {
		t.Errorf("a write answers with the plain record, without usage: %v", idle)
	}

	cat := admin.create(t, "/api/v1/categories", `{"name":"Subscriptions"}`)
	label := admin.create(t, "/api/v1/labels", `{"name":"Monthly"}`)
	catID, labelID := cat["id"].(string), label["id"].(string)
	for _, p := range []string{"/api/v1/organisation/merchant/" + mid + "/category", "/api/v1/organisation/transaction/" + sid + "/category"} {
		if code, m, _ := admin.do("PUT", p, `{"category_id":"`+catID+`"}`); code != 200 {
			t.Fatalf("assign %s: %d %v", p, code, m)
		}
	}
	if code, m, _ := admin.do("PUT", "/api/v1/organisation/merchant/"+mid+"/labels/"+labelID, ""); code != 200 {
		t.Fatalf("label: %d %v", code, m)
	}

	wantUsage := map[string]any{"transactions": float64(2), "decisions": float64(1), "assignments": float64(2), "merged_merchants": float64(0)}
	check := func(what string, item map[string]any, redacted bool) {
		t.Helper()
		u := asMap(t, item["usage"])
		for k, v := range wantUsage {
			if u[k] != v {
				t.Errorf("%s usage.%s = %v, want %v", what, k, u[k], v)
			}
		}
		labels := asList(t, item["labels"])
		if redacted {
			if item["organisation_redacted"] != true || item["category"] != nil || len(labels) != 0 {
				t.Errorf("%s without organisation:read: %v", what, item)
			}
			return
		}
		if item["organisation_redacted"] != false || asMap(t, item["category"])["id"] != catID || asMap(t, item["category"])["name"] != "Subscriptions" ||
			len(labels) != 1 || asMap(t, labels[0])["id"] != labelID || asMap(t, labels[0])["name"] != "Monthly" {
			t.Errorf("%s organisation: %v", what, item)
		}
	}
	byID := func(items []any, id string) map[string]any {
		t.Helper()
		for _, it := range items {
			if m := asMap(t, it); m["id"] == id {
				return m
			}
		}
		t.Fatalf("no item %s in %v", id, items)
		return nil
	}

	code, list, _ := admin.do("GET", "/api/v1/merchants", "")
	if code != 200 {
		t.Fatalf("list: %d %v", code, list)
	}
	check("list item", byID(asList(t, list["items"]), mid), false)
	if u := asMap(t, byID(asList(t, list["items"]), idle["id"].(string))["usage"]); u["transactions"] != float64(0) || u["decisions"] != float64(0) {
		t.Errorf("an unused merchant: %v", u)
	}
	code, rec, hdr := admin.do("GET", "/api/v1/merchants/"+mid, "")
	if code != 200 || hdr.Get("ETag") == "" {
		t.Fatalf("record: %d %v", code, rec)
	}
	check("record", rec, false)
	// Paging: the cursor still walks every merchant.
	_, p1, _ := admin.do("GET", "/api/v1/merchants?limit=1", "")
	_, p2, _ := admin.do("GET", "/api/v1/merchants?limit=1&cursor="+p1["next_cursor"].(string), "")
	if len(asList(t, p1["items"])) != 1 || len(asList(t, p2["items"])) != 1 || asMap(t, asList(t, p2["items"])[0])["usage"] == nil {
		t.Errorf("paged merchants: %v / %v", p1, p2)
	}

	// Without organisation:read the merchant is listed, its organisation is not.
	merchantsOnly := bankCall{t: t, f: f, hdr: map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "merchants:read"}}
	_, list, _ = merchantsOnly.do("GET", "/api/v1/merchants", "")
	check("list item, merchants:read only", byID(asList(t, list["items"]), mid), true)
	_, rec, _ = merchantsOnly.do("GET", "/api/v1/merchants/"+mid, "")
	check("record, merchants:read only", rec, true)

	// The merchant's transactions: the list, its counts and usage agree.
	ids := func(page map[string]any) []string {
		var out []string
		for _, it := range asList(t, page["items"]) {
			out = append(out, asMap(t, it)["id"].(string))
		}
		return out
	}
	code, page, _ := admin.do("GET", "/api/v1/transactions?merchant_id="+mid, "")
	got := ids(page)
	slices.Sort(got)
	want := []string{sid, cid}
	slices.Sort(want)
	if code != 200 || !slices.Equal(got, want) {
		t.Fatalf("merchant transactions: %d %v, want %v", code, page, want)
	}
	if code, c, _ := admin.do("GET", "/api/v1/transactions/counts?merchant_id="+mid, ""); code != 200 || c["total"] != wantUsage["transactions"] {
		t.Errorf("counts: %d %v", code, c)
	}
	code, first, _ := admin.do("GET", "/api/v1/transactions?merchant_id="+mid+"&limit=1", "")
	if code != 200 || len(asList(t, first["items"])) != 1 || first["next_cursor"] == nil {
		t.Fatalf("first page: %d %v", code, first)
	}
	_, second, _ := admin.do("GET", "/api/v1/transactions?merchant_id="+mid+"&limit=1&cursor="+first["next_cursor"].(string), "")
	if walked := append(ids(first), ids(second)...); len(walked) != 2 || walked[0] == walked[1] || second["next_cursor"] != nil {
		t.Errorf("paged merchant transactions: %v / %v", first, second)
	}
	// Combined with category_id, a transaction must satisfy both.
	if _, page, _ := admin.do("GET", "/api/v1/transactions?merchant_id="+mid+"&category_id="+catID, ""); !slices.Equal(ids(page), []string{sid}) {
		t.Errorf("merchant and category: %v", page)
	}
	if _, c, _ := admin.do("GET", "/api/v1/transactions/counts?merchant_id="+mid+"&category_id="+catID, ""); c["total"] != float64(1) {
		t.Errorf("merchant and category counts: %v", c)
	}
	// Unknown and unused merchants select nothing; a malformed id is refused.
	for _, id := range []string{idle["id"].(string), "01JZ0000000000000000009999"} {
		if code, page, _ := admin.do("GET", "/api/v1/transactions?merchant_id="+id, ""); code != 200 || len(asList(t, page["items"])) != 0 {
			t.Errorf("merchant %s: %d %v", id, code, page)
		}
	}
	if code, m, _ := admin.do("GET", "/api/v1/transactions?merchant_id=streamly", ""); code != 400 {
		t.Errorf("malformed merchant_id: %d %v", code, m)
	}
	// Which merchant a transaction is is merchant data: merchants:read only.
	connectionsOnly := bankCall{t: t, f: f, hdr: map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read"}}
	for _, p := range []string{"/api/v1/transactions?merchant_id=" + mid, "/api/v1/transactions/counts?merchant_id=" + mid} {
		if code, m, _ := connectionsOnly.do("GET", p, ""); code != 403 {
			t.Errorf("%s without merchants:read: %d %v", p, code, m)
		}
	}
	if code, _, _ := connectionsOnly.do("GET", "/api/v1/transactions", ""); code != 200 {
		t.Errorf("the plain list with connections:read: %d", code)
	}

	// A merge moves the transactions: the merged merchant selects nothing.
	other := admin.create(t, "/api/v1/merchants", `{"display_name":"Kiosk"}`)
	oid := other["id"].(string)
	if _, err := ms.RecordAnswer(context.Background(), banking.TransactionID(cid), merchants.Answer{Status: merchants.StatusIdentified, Name: "Kiosk", Source: "curated", Confidence: 950}); err != nil {
		t.Fatal(err)
	}
	if _, c, _ := admin.do("GET", "/api/v1/transactions/counts?merchant_id="+oid, ""); c["total"] != float64(1) {
		t.Fatalf("kiosk before the merge: %v", c)
	}
	_, rec, _ = admin.do("GET", "/api/v1/merchants/"+mid, "")
	if code, m, _ := admin.do("POST", "/api/v1/merchants/"+mid+"/merge", `{"merchant_id":"`+oid+`"}`, "If-Match", hdrVersion(rec)); code != 200 {
		t.Fatalf("merge: %d %v", code, m)
	}
	_, rec, _ = admin.do("GET", "/api/v1/merchants/"+mid, "")
	if u := asMap(t, rec["usage"]); u["transactions"] != float64(2) || u["merged_merchants"] != float64(1) {
		t.Errorf("after the merge: %v", u)
	}
	if _, c, _ := admin.do("GET", "/api/v1/transactions/counts?merchant_id="+oid, ""); c["total"] != float64(0) {
		t.Errorf("the merged merchant still selects: %v", c)
	}

	// used_by on definitions, list and read.
	_, cats, _ := admin.do("GET", "/api/v1/categories", "")
	if c := byID(asList(t, cats["items"]), catID); c["used_by"] != float64(2) {
		t.Errorf("category used_by: %v", c)
	}
	if code, l, _ := admin.do("GET", "/api/v1/labels/"+labelID, ""); code != 200 || l["used_by"] != float64(1) {
		t.Errorf("label used_by: %d %v", code, l)
	}
	if code, l, _ := admin.do("PATCH", "/api/v1/labels/"+labelID, `{"name":"Each month"}`, "If-Match", hdrVersion(label)); code != 200 || l["used_by"] != nil {
		t.Errorf("a write answers without used_by: %d %v", code, l)
	}
}

// hdrVersion is the If-Match value of a resource's version.
func hdrVersion(m map[string]any) string {
	return `"` + strconv.FormatInt(int64(m["version"].(float64)), 10) + `"`
}

// TestMerchantUsageCountsEachPaymentOnce checks the countable rule of usage.transactions (ADR-0105) on
// pending rows of the fixture: a pending row its booking superseded is listed under merchant_id but never
// counted, so the payment counts once through the booking; a pending row the provider no longer reports is
// listed but never counted. The count is the length of the countable list, walked to the end. The
// merchant_id grant and cap are checked before the category filter.
func TestMerchantUsageCountsEachPaymentOnce(t *testing.T) {
	f := newAPIFixture(t)
	b := importFakeBank(t, f)
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	ctx := context.Background()
	pending, stale := string(b.tx(t, "CARD PURCHASE BOOKSHOP").ID), string(b.tx(t, "HOTEL HOLD").ID)
	var mid string
	for _, id := range []string{pending, stale} {
		code, m, _ := admin.do("PUT", "/api/v1/transactions/"+id+"/merchant/review", `{"decision":"corrected","name":"Corner Kiosk"}`)
		if code != 200 {
			t.Fatalf("decide %s: %d %v", id, code, m)
		}
		mid = m["merchant_id"].(string)
	}
	// The bank books the pending row under its reference with a new amount: the importer inserts the
	// booking as a new row and links the pending row to it as superseded (ADR-0020).
	b.p.Mutate(func(d *bankingtest.Dataset) {
		for i := range d.Accounts {
			for j, x := range d.Accounts[i].Transactions {
				if x.EntryReference == bankingtest.RefPendingThenBooks {
					d.Accounts[i].Transactions[j].Status, d.Accounts[i].Transactions[j].ProviderStatus = banking.StatusBooked, "BOOK"
					d.Accounts[i].Transactions[j].Amount = moneypkg.MustParse("-46.00", "EUR")
					d.Accounts[i].Transactions[j].BookingDate = calendar.MustDate(2026, time.October, 31)
					d.Accounts[i].Transactions[j].ValueDate = calendar.MustDate(2026, time.October, 31)
				}
			}
		}
	})
	b.now = b.now.Add(time.Hour)
	b.refresh(t)
	bookshop := func() []banking.StoredTransaction {
		t.Helper()
		accs, err := b.facts.Accounts(ctx, b.conn.ID)
		if err != nil {
			t.Fatal(err)
		}
		var out []banking.StoredTransaction
		for _, a := range accs {
			txs, err := b.facts.Transactions(ctx, a.ID)
			if err != nil {
				t.Fatal(err)
			}
			for _, x := range txs {
				if x.Description == "CARD PURCHASE BOOKSHOP" {
					out = append(out, x)
				}
			}
		}
		return out
	}
	var booking, old banking.StoredTransaction
	for _, x := range bookshop() {
		if x.Status == banking.StatusBooked {
			booking = x
		} else if string(x.ID) == pending {
			old = x
		}
	}
	if booking.ID == "" || string(old.SupersededBy) != string(booking.ID) {
		t.Fatalf("the booking did not supersede the pending row: pending %+v booking %+v", old, booking)
	}
	booked := string(booking.ID)
	// The other pending row is one the bank no longer reports.
	if err := f.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE bank_transactions SET no_longer_reported_at = ? WHERE id = ?", store.Timestamp{Time: b.now}, stale)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	sorted := func(ids ...string) []string {
		slices.Sort(ids)
		return ids
	}
	walk := func(query string) []string {
		t.Helper()
		var out []string
		cursor := ""
		for {
			p := "/api/v1/transactions?" + query + "&limit=1"
			if cursor != "" {
				p += "&cursor=" + cursor
			}
			code, page, _ := admin.do("GET", p, "")
			if code != 200 {
				t.Fatalf("walk %s: %d %v", query, code, page)
			}
			for _, it := range asList(t, page["items"]) {
				out = append(out, asMap(t, it)["id"].(string))
			}
			next, ok := page["next_cursor"].(string)
			if !ok {
				return sorted(out...)
			}
			cursor = next
		}
	}
	code, rec, _ := admin.do("GET", "/api/v1/merchants/"+mid, "")
	if code != 200 || asMap(t, rec["usage"])["transactions"] != float64(1) {
		t.Fatalf("usage.transactions counts the booking once: %d %v", code, rec)
	}
	if got := walk("merchant_id=" + mid + "&countable=true"); !slices.Equal(got, []string{booked}) {
		t.Errorf("countable list = %v, want only the booking %s", got, booked)
	}
	if got := walk("merchant_id=" + mid + "&countable=false"); !slices.Equal(got, sorted(pending, stale)) {
		t.Errorf("not countable list = %v, want the superseded and the no longer reported rows", got)
	}
	if got := walk("merchant_id=" + mid); !slices.Equal(got, sorted(pending, stale, booked)) {
		t.Errorf("the merchant lists every row it resolves: %v", got)
	}
	if _, c, _ := admin.do("GET", "/api/v1/transactions/counts?merchant_id="+mid+"&countable=true", ""); c["total"] != float64(1) {
		t.Errorf("countable counts: %v", c)
	}
	if _, c, _ := admin.do("GET", "/api/v1/transactions/counts?merchant_id="+mid, ""); c["total"] != float64(3) {
		t.Errorf("merchant counts list every row: %v", c)
	}
	if code, m, _ := admin.do("GET", "/api/v1/transactions?countable=maybe", ""); code != 400 {
		t.Errorf("countable is true or false: %d %v", code, m)
	}

	// merchant_id is refused, even when the category filter selects nothing, without merchants:read.
	unused := admin.create(t, "/api/v1/categories", `{"name":"Unused"}`)["id"].(string)
	orgOnly := bankCall{t: t, f: f, hdr: map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read,organisation:read"}}
	if code, m, _ := orgOnly.do("GET", "/api/v1/transactions?category_id="+unused+"&merchant_id="+mid, ""); code != 403 {
		t.Errorf("an empty category filter answers before the merchants:read check: %d %v", code, m)
	}
	// More merchants than MaxSelected are refused, as a category filter is. The values are distinct: repeats are one filter.
	var many strings.Builder
	for i := 1; i <= 5001; i++ {
		s := strconv.Itoa(i)
		many.WriteString("&merchant_id=01JZ" + strings.Repeat("0", 22-len(s)) + s)
	}
	if code, m, _ := admin.do("GET", "/api/v1/transactions?limit=1"+many.String(), ""); code != 400 {
		t.Errorf("more than MaxSelected merchants: %d %v", code, m)
	}
}
