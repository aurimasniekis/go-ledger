package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// monthSummaryItem is what TestMonthSummaryKindPaidAndUpcoming reads of a
// monthly view item (ADR-0096).
type monthSummaryItem struct {
	ID             string  `json:"id"`
	CommitmentName string  `json:"commitment_name"`
	CommitmentKind *string `json:"commitment_kind"`
	Payment        struct {
		Status string `json:"status"`
	} `json:"payment"`
	Evidence []struct {
		Kind    string                  `json:"kind"`
		ID      string                  `json:"id"`
		Amount  struct{ Amount string } `json:"amount"`
		Date    string                  `json:"date"`
		Counted bool                    `json:"counted"`
		Bank    *struct {
			Source           string  `json:"source"`
			TransactionID    *string `json:"transaction_id"`
			BookingDate      *string `json:"booking_date"`
			Description      *string `json:"description"`
			BankTextRedacted bool    `json:"bank_text_redacted"`
			PurgedAt         *string `json:"purged_at"`
		} `json:"bank"`
	} `json:"evidence"`
	Paid *struct {
		Date       string `json:"date"`
		Kind       string `json:"kind"`
		EvidenceID string `json:"evidence_id"`
		ByOverride bool   `json:"by_override"`
	} `json:"paid"`
}

type monthSummaryTotals struct {
	Currency      string                  `json:"currency"`
	Outstanding   struct{ Amount string } `json:"outstanding"`
	Overdue       struct{ Amount string } `json:"overdue"`
	Upcoming      struct{ Amount string } `json:"upcoming"`
	OverdueCount  int                     `json:"overdue_count"`
	UpcomingCount int                     `json:"upcoming_count"`
}

// monthSummaryItems reads the items and totals of a month as h sees them.
func monthSummaryItems(t *testing.T, f *apiFixture, month string, h map[string]string) (map[string]monthSummaryItem, []monthSummaryTotals) {
	t.Helper()
	rec := f.do("GET", "/api/v1/occurrences/summary?month="+month, "", h)
	if rec.Code != 200 {
		t.Fatalf("month summary: %d %s", rec.Code, rec.Body.String())
	}
	var s struct {
		Items  []monthSummaryItem   `json:"items"`
		Totals []monthSummaryTotals `json:"totals"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	out := map[string]monthSummaryItem{}
	for _, it := range s.Items {
		out[it.ID] = it
	}
	return out, s.Totals
}

// TestMonthSummaryKindPaidAndUpcoming covers ADR-0096 through the API: each
// item's commitment kind; a bank match dated by the transaction's booking date
// with the bank's description (redacted without banking:read); a manual
// payment dated by its recorded date; a "paid" override over partial
// evidence; an "unpaid" override that leaves the evidence visible but the
// occurrence overdue; and per-currency upcoming totals (still due, not
// overdue) in two currencies, never mixed.
func TestMonthSummaryKindPaidAndUpcoming(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	reader := map[string]string{"X-Test-User": f.ids["bob"]}
	bank := importFakeBank(t, f)
	rentTx := bank.tx(t, "RENT 2026-10")

	commitment := func(name, kind, amount, currency string, day int) string {
		id := f.createCommitmentAt(t, earlier, fmt.Sprintf(`{"name":%q,"kind":%q,"amount":{"amount":%q,"currency":%q},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":%d},"start_date":"2026-01-01"}`, name, kind, amount, currency, day))
		return f.occurrences(t, "month=2026-11&commitment_id="+id, "alice").Items[0].ID
	}
	rent := commitment("Rent", "service", "800.00", "EUR", 2)       // bank match: paid
	vps := commitment("VPS", "server", "10.00", "EUR", 5)           // overdue
	loan := commitment("Loan", "debt_repayment", "30.00", "EUR", 3) // manual payment, "unpaid" override: overdue
	cloud := commitment("Cloud", "server", "7.50", "EUR", 27)       // upcoming
	gym := commitment("Gym", "subscription", "20.00", "EUR", 21)    // due today, "paid" override over 15.00
	domain := commitment("Domain", "domain", "12.00", "USD", 10)    // manual payment in USD: paid
	news := commitment("News", "subscription", "5.00", "USD", 28)   // upcoming

	post := func(path, body string, hdr map[string]string, want int) string {
		t.Helper()
		rec := f.do("POST", path, body, hdr)
		if rec.Code != want {
			t.Fatalf("POST %s: %d %s", path, rec.Code, rec.Body.String())
		}
		var out struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.ID
	}
	match := post("/api/v1/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, rentTx.ID, rent), admin, 201)
	domainPay := post("/api/v1/occurrences/"+domain+"/manual-payments", `{"amount":{"amount":"12.00","currency":"USD"},"paid_on":"2026-11-09"}`, admin, 201)
	post("/api/v1/occurrences/"+loan+"/manual-payments", `{"amount":{"amount":"30.00","currency":"EUR"},"paid_on":"2026-11-03"}`, admin, 201)
	gymPay := post("/api/v1/occurrences/"+gym+"/manual-payments", `{"amount":{"amount":"15.00","currency":"EUR"},"paid_on":"2026-11-20"}`, admin, 201)
	override := func(occ, body string) {
		t.Helper()
		version := f.getOccurrence(t, occ).Version
		rec := f.do("PUT", "/api/v1/occurrences/"+occ+"/status-override", body, map[string]string{"X-Test-User": f.ids["alice"], "If-Match": fmt.Sprintf("%q", fmt.Sprint(version))})
		if rec.Code != 200 && rec.Code != 201 {
			t.Fatalf("override %s: %d %s", occ, rec.Code, rec.Body.String())
		}
	}
	override(loan, `{"status":"unpaid","reason":"the transfer bounced"}`)
	override(gym, `{"status":"paid","reason":"the rest was waived"}`)

	items, totals := monthSummaryItems(t, f, "2026-11", admin)
	kinds := map[string]string{rent: "service", vps: "server", loan: "debt_repayment", cloud: "server", gym: "subscription", domain: "domain", news: "subscription"}
	for id, want := range kinds {
		if it := items[id]; it.CommitmentKind == nil || *it.CommitmentKind != want {
			t.Errorf("%s kind: %v, want %s", it.CommitmentName, it.CommitmentKind, want)
		}
	}

	// The bank match: dated by the booking date, with the bank's own text,
	// apart from the allocated amount.
	r := items[rent]
	if r.Payment.Status != "paid" || r.Paid == nil || r.Paid.Kind != "bank_transaction" || r.Paid.EvidenceID != match || r.Paid.Date != "2026-10-02" || r.Paid.ByOverride {
		t.Fatalf("rent paid: %+v", r)
	}
	if len(r.Evidence) != 1 || r.Evidence[0].Bank == nil {
		t.Fatalf("rent evidence: %+v", r.Evidence)
	}
	e := r.Evidence[0]
	if e.Kind != "bank_transaction" || e.ID != match || e.Amount.Amount != "800.00" || !e.Counted || e.Bank.Source != "bank" || e.Bank.TransactionID == nil || *e.Bank.TransactionID != string(rentTx.ID) ||
		e.Bank.BookingDate == nil || *e.Bank.BookingDate != "2026-10-02" || e.Bank.Description == nil || *e.Bank.Description != "RENT 2026-10" || e.Bank.BankTextRedacted || e.Bank.PurgedAt != nil {
		t.Errorf("rent bank evidence: %+v %+v", e, *e.Bank)
	}

	// The manual payment: dated by its recorded date, no bank member.
	d := items[domain]
	if d.Payment.Status != "paid" || d.Paid == nil || d.Paid.Kind != "manual_payment" || d.Paid.EvidenceID != domainPay || d.Paid.Date != "2026-11-09" || d.Paid.ByOverride ||
		len(d.Evidence) != 1 || d.Evidence[0].Bank != nil || d.Evidence[0].Date != "2026-11-09" {
		t.Errorf("domain: %+v", d)
	}
	// The "paid" override over partial evidence says so.
	g := items[gym]
	if g.Payment.Status != "paid" || g.Paid == nil || !g.Paid.ByOverride || g.Paid.EvidenceID != gymPay || g.Paid.Date != "2026-11-20" {
		t.Errorf("gym: %+v", g)
	}
	// The "unpaid" override: evidence listed, not paid, so no paid date.
	if l := items[loan]; l.Payment.Status != "overdue" || l.Paid != nil || len(l.Evidence) != 1 {
		t.Errorf("loan: %+v", l)
	}
	for _, id := range []string{vps, cloud, news} {
		if it := items[id]; it.Paid != nil || len(it.Evidence) != 0 {
			t.Errorf("%s: %+v", it.CommitmentName, it)
		}
	}

	// Upcoming per currency: still due and not overdue; upcoming + overdue =
	// outstanding.
	if len(totals) != 2 {
		t.Fatalf("totals: %+v", totals)
	}
	eur, usd := totals[0], totals[1]
	if eur.Currency != "EUR" || eur.Outstanding.Amount != "47.50" || eur.Overdue.Amount != "40.00" || eur.Upcoming.Amount != "7.50" || eur.OverdueCount != 2 || eur.UpcomingCount != 1 {
		t.Errorf("EUR totals: %+v", eur)
	}
	if usd.Currency != "USD" || usd.Outstanding.Amount != "5.00" || usd.Overdue.Amount != "0.00" || usd.Upcoming.Amount != "5.00" || usd.OverdueCount != 0 || usd.UpcomingCount != 1 {
		t.Errorf("USD totals: %+v", usd)
	}

	// Without banking:read the bank's text is redacted, the bank facts stay.
	items, _ = monthSummaryItems(t, f, "2026-11", reader)
	if e := items[rent].Evidence[0]; e.Bank == nil || e.Bank.Description != nil || !e.Bank.BankTextRedacted || e.Bank.BookingDate == nil || *e.Bank.BookingDate != "2026-10-02" || e.Bank.TransactionID == nil {
		t.Errorf("reader's rent evidence: %+v", items[rent].Evidence)
	}
	if strings.Contains(f.do("GET", "/api/v1/occurrences/summary?month=2026-11", "", reader).Body.String(), "RENT 2026-10") {
		t.Error("the reader's month summary carries the bank description")
	}
}
