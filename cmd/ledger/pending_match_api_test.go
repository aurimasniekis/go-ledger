package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/store"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
)

// at reads a path such as "currencies.0.pending_payments.amount.amount" of a
// JSON body, as text; a missing member is a failure, null is "null".
func at(t *testing.T, body []byte, path string) string {
	t.Helper()
	var v any
	if err := json.Unmarshal(body, &v); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	for _, k := range strings.Split(path, ".") {
		switch x := v.(type) {
		case map[string]any:
			next, ok := x[k]
			if !ok {
				t.Fatalf("no %s (%s) in %s", path, k, body)
			}
			v = next
		case []any:
			var n int
			if _, err := fmt.Sscanf(k, "%d", &n); err != nil || n >= len(x) {
				t.Fatalf("no %s (%s) in %s", path, k, body)
			}
			v = x[n]
		default:
			t.Fatalf("no %s (%s) in %s", path, k, body)
		}
	}
	if v == nil {
		return "null"
	}
	return fmt.Sprint(v)
}

// TestPendingPaymentAPI (ADR-0128): a person confirms a payment that is still
// pending at the bank; every answer says that it is pending until the bank
// books it, here with another amount, which asks.
func TestPendingPaymentAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	get := func(path string) []byte {
		t.Helper()
		rec := f.do("GET", "/api/v1"+path, "", admin)
		if rec.Code != 200 {
			t.Fatalf("%s: %d %s", path, rec.Code, rec.Body.String())
		}
		return rec.Body.Bytes()
	}
	want := func(body []byte, pairs ...string) {
		t.Helper()
		for i := 0; i < len(pairs); i += 2 {
			if got := at(t, body, pairs[i]); got != pairs[i+1] {
				t.Errorf("%s = %s, want %s", pairs[i], got, pairs[i+1])
			}
		}
	}
	bank := importFakeBank(t, f)
	hold := bank.tx(t, "CARD PURCHASE BOOKSHOP")
	id := f.createCommitmentAt(t, earlier, `{"name":"Books","kind":"service","amount":{"amount":"45.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":29},"start_date":"2026-10-01","end_date":"2026-10-31"}`)
	occ := f.occurrences(t, "month=2026-10&commitment_id="+id, "alice").Items[0].ID

	// A reader cannot; the person confirms the engine's suggestion.
	ms := matchstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	sug, err := ms.Create(context.Background(), audit.System, matches.New{TransactionID: hold.ID, OccurrenceID: occ, Amount: moneypkg.MustParse("45.00", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateSuggested})
	if err != nil {
		t.Fatal(err)
	}
	match := "/payment-matches/" + sug.Match.ID
	want(get(match), "pending", "false", "review_reason", "null", "needs_review", "false")
	want(get("/outlook/items"), "items.0.payments.0.state", "suggested", "items.0.payments.0.pending", "true")
	if rec := f.do("POST", "/api/v1"+match+"/confirm", `{"version":1}`, map[string]string{"X-Test-User": f.ids["bob"]}); rec.Code != 403 {
		t.Errorf("a reader: %d", rec.Code)
	}
	rec := f.do("POST", "/api/v1"+match+"/confirm", `{"version":1}`, admin)
	if rec.Code != 200 {
		t.Fatalf("confirm: %d %s", rec.Code, rec.Body.String())
	}
	want(rec.Body.Bytes(), "state", "confirmed", "pending", "true", "counts_as_evidence", "true", "needs_review", "false", "review_reason", "null", "transaction.countable", "false", "transaction.booking_status", "pending")
	want(get("/occurrences/"+occ), "payment.status", "paid", "payment.timing", "null", "payment.pending_amount.amount", "45.00", "payment.pending_evidence_count", "1", "payment.purged_while_pending_count", "0")
	want(get("/occurrences/summary?month=2026-10"), "items.0.evidence.0.pending", "true", "items.0.evidence.0.purged_while_pending", "false", "totals.0.paid.amount", "45.00", "totals.0.paid_pending.amount", "45.00", "totals.0.overdue.amount", "0.00")
	want(get("/outlook?currency=EUR"), "currencies.0.balance.amount", "1250.40", "currencies.0.still_due.amount", "0.00", "currencies.0.pending_payments.count", "1", "currencies.0.pending_payments.amount.amount", "45.00",
		"currencies.0.balance_less_still_due.amount", "1205.40", "currencies.0.payments_after_balance.count", "0", "converted.pending_payments.amount", "45.00", "converted.balance_less_still_due.amount", "1205.40")
	want(get("/estimate"), "currencies.0.standing.pending_payments.amount", "45.00", "currencies.0.standing.start.amount", "1205.40")

	// The bank books another amount, also in its balance.
	bank.p.Mutate(func(ds *bankingtest.Dataset) {
		a := &ds.Accounts[0]
		for i, x := range a.Transactions {
			if x.EntryReference == bankingtest.RefPendingThenBooks {
				x.Status, x.ProviderStatus, x.BookingDate, x.Amount = banking.StatusBooked, "BOOK", x.TransactionDate, moneypkg.MustParse("-40.00", "EUR")
				a.Transactions[i] = x
			}
		}
		a.Balances[0].Amount = moneypkg.MustParse("1210.40", "EUR")
	})
	bank.now = f.now.Add(time.Hour)
	bank.refresh(t)
	body := get(match)
	want(body, "pending", "false", "counts_as_evidence", "true", "needs_review", "true", "review_reason", "amount_changed", "amount.amount", "40.00", "transaction.booking_status", "booked",
		"history.2.action", "booking_changed", "history.2.by.kind", "system", "suggested_instead", "[]")
	want(get("/payment-matches?needs_review=true"), "items.0.id", sug.Match.ID)
	want(get("/occurrences/"+occ), "payment.status", "partially_paid", "payment.outstanding_amount.amount", "5.00", "payment.pending_amount.amount", "0.00")
	want(get("/outlook"), "currencies.0.pending_payments.count", "0", "currencies.0.balance_less_still_due.amount", "1205.40")
	want(get("/estimate"), "currencies.0.standing.pending_payments.amount", "0.00", "currencies.0.standing.start.amount", "1210.40")
	rec = f.do("POST", "/api/v1"+match+"/confirm", `{"version":`+at(t, body, "version")+"}", admin)
	if rec.Code != 200 {
		t.Fatalf("accept: %d %s", rec.Code, rec.Body.String())
	}
	want(rec.Body.Bytes(), "needs_review", "false", "review_reason", "null", "amount.amount", "40.00")
}

// TestPendingPaymentDroppedAPI: the payment a person matched is dropped; the
// occurrence is due again, and another suggestion is named.
func TestPendingPaymentDroppedAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	bank := importFakeBank(t, f)
	id := f.createCommitmentAt(t, earlier, `{"name":"Hotel","kind":"service","amount":{"amount":"70.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":30},"start_date":"2026-10-01","end_date":"2026-10-31"}`)
	occ := f.occurrences(t, "month=2026-10&commitment_id="+id, "alice").Items[0].ID
	rec := f.do("POST", "/api/v1/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"70.00","currency":"EUR"}}`, bank.tx(t, "HOTEL HOLD").ID, occ), admin)
	if rec.Code != 201 || at(t, rec.Body.Bytes(), "pending") != "true" {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	m := at(t, rec.Body.Bytes(), "id")
	var hold banking.Transaction
	bank.p.Mutate(func(ds *bankingtest.Dataset) {
		a := &ds.Accounts[0]
		kept := a.Transactions[:0]
		for _, x := range a.Transactions {
			if x.Description != "HOTEL HOLD" {
				kept = append(kept, x)
			} else {
				hold = x
			}
		}
		a.Transactions = kept
	})
	bank.now = f.now.Add(time.Hour)
	bank.refresh(t)
	ms := matchstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	sug, err := ms.Create(context.Background(), audit.System, matches.New{TransactionID: bank.tx(t, "RENT 2026-10").ID, OccurrenceID: occ, Amount: moneypkg.MustParse("70.00", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateSuggested})
	if err != nil {
		t.Fatal(err)
	}
	body := f.do("GET", "/api/v1/payment-matches/"+m, "", admin).Body.Bytes()
	for path, want := range map[string]string{"state": "confirmed", "pending": "false", "counts_as_evidence": "false", "needs_review": "true", "review_reason": "pending_dropped", "suggested_instead.0": sug.Match.ID, "history.1.action": "dropped"} {
		if got := at(t, body, path); got != want {
			t.Errorf("%s = %s, want %s", path, got, want)
		}
	}
	if o := f.getOccurrence(t, occ); o.Payment.Status != "overdue" {
		t.Errorf("dropped: %+v", o.Payment)
	}
	rec = f.do("GET", "/api/v1/audit?action=payment_match.dropped", "", admin)
	if rec.Code != 200 || at(t, rec.Body.Bytes(), "items.0.actor_kind") != "system" {
		t.Errorf("audit: %d %s", rec.Code, rec.Body.String())
	}

	// The person records it by hand and the bank reports it again: it does not
	// count beside the record until they say that it is the same payment.
	rec = f.do("POST", "/api/v1/occurrences/"+occ+"/manual-payments", `{"amount":{"amount":"70.00","currency":"EUR"},"paid_on":"2026-11-01"}`, admin)
	if rec.Code != 201 {
		t.Fatalf("record: %d %s", rec.Code, rec.Body.String())
	}
	record := at(t, rec.Body.Bytes(), "id")
	bank.p.Mutate(func(ds *bankingtest.Dataset) { ds.Accounts[0].Transactions = append(ds.Accounts[0].Transactions, hold) })
	bank.now = bank.now.Add(time.Hour)
	bank.refresh(t)
	body = f.do("GET", "/api/v1/payment-matches/"+m, "", admin).Body.Bytes()
	for path, want := range map[string]string{"pending": "false", "counts_as_evidence": "false", "needs_review": "true", "review_reason": "already_paid", "history.2.action": "returned"} {
		if got := at(t, body, path); got != want {
			t.Errorf("returned: %s = %s, want %s", path, got, want)
		}
	}
	if o := f.getOccurrence(t, occ); o.Payment.Status != "paid" || o.Payment.Paid.Amount != "70.00" {
		t.Errorf("returned: %+v", o.Payment)
	}
	version := at(t, body, "version")
	if rec = f.do("POST", "/api/v1/payment-matches/"+m+"/confirm", `{"version":`+version+"}", admin); rec.Code != 409 || at(t, rec.Body.Bytes(), "code") != "occurrence_overpaid" {
		t.Errorf("confirm beside the record: %d %s", rec.Code, rec.Body.String())
	}
	rec = f.do("POST", "/api/v1/payment-matches/"+m+"/confirm-replacing", fmt.Sprintf(`{"version":%s,"manual_payment_ids":[%q]}`, version, record), admin)
	if rec.Code != 200 || at(t, rec.Body.Bytes(), "counts_as_evidence") != "true" || at(t, rec.Body.Bytes(), "needs_review") != "false" {
		t.Errorf("confirm replacing: %d %s", rec.Code, rec.Body.String())
	}
	if o := f.getOccurrence(t, occ); o.Payment.Status != "paid" || o.Payment.Paid.Amount != "70.00" {
		t.Errorf("replaced: %+v", o.Payment)
	}
}

// TestPendingPaymentMCP: a person's assistant confirms a pending payment for
// them, creating a match or from a suggestion, and sees that it is pending.
func TestPendingPaymentMCP(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	bank := importFakeBankInto(t, f.db)
	secret, _ := f.token(t, f.admin, "commitments:write", "banking:read")
	c := f.connect(t, secret)
	occurrence := func(name, amount string, day int) string {
		t.Helper()
		id := decodeJSONText[struct{ ID string }](t, call(t, c, "create_commitment", map[string]any{"name": name, "kind": "service", "amount": map[string]any{"amount": amount, "currency": "EUR"},
			"schedule": map[string]any{"version": 1, "frequency": "monthly", "interval": 1, "day": day}, "start_date": "2026-10-01"})).ID
		return decodeJSONText[struct{ Items []struct{ ID string } }](t, call(t, c, "list_occurrences", map[string]any{"month": "2026-10", "commitment_id": []string{id}})).Items[0].ID
	}
	hotel, books := occurrence("Hotel", "70.00", 30), occurrence("Books", "45.00", 29)
	res := call(t, c, "create_payment_match", map[string]any{"transaction_id": string(bank.tx(t, "HOTEL HOLD").ID), "occurrence_id": hotel, "amount": map[string]any{"amount": "70.00", "currency": "EUR"}})
	if res.IsError || at(t, []byte(resultText(res)), "pending") != "true" {
		t.Fatalf("create: %s", resultText(res))
	}
	run := decodeJSONText[matchingRunJSON](t, call(t, c, "run_payment_matching", nil))
	if run.Confirmed != 0 {
		t.Errorf("the engine confirmed a pending payment: %+v", run)
	}
	queue := decodeJSONText[struct{ Items []mcpMatch }](t, call(t, c, "list_payment_matches", map[string]any{"state": []string{"suggested"}, "occurrence_id": []string{books}}))
	if len(queue.Items) != 1 {
		t.Fatalf("suggestions: %+v", queue)
	}
	res = call(t, c, "confirm_payment_match", map[string]any{"id": queue.Items[0].ID, "version": queue.Items[0].Version})
	if res.IsError || at(t, []byte(resultText(res)), "pending") != "true" || at(t, []byte(resultText(res)), "state") != "confirmed" {
		t.Errorf("confirm: %s", resultText(res))
	}
	if got := at(t, []byte(resultText(call(t, c, "get_occurrence", map[string]any{"id": books}))), "payment.pending_amount.amount"); got != "45.00" {
		t.Errorf("pending amount %s", got)
	}
}
