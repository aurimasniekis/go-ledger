package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

// A changed price and the due dates that already have a payment (ADR-0129).

type priceDue struct {
	ID               string  `json:"id"`
	Month            string  `json:"month"`
	Version          int64   `json:"version"`
	Amount           amount  `json:"amount"`
	CommitmentAmount *amount `json:"commitment_amount"`
	AmountChange     *struct {
		Previous     amount `json:"previous_amount"`
		ThisDateOnly bool   `json:"this_date_only"`
	} `json:"amount_change"`
	Payment struct {
		Status      string `json:"status"`
		Paid        amount `json:"paid_amount"`
		Outstanding amount `json:"outstanding_amount"`
	} `json:"payment"`
}

type amount struct {
	Amount   string `json:"amount"`
	Currency string `json:"currency"`
}

type priceSummary struct {
	Items  []priceDue `json:"items"`
	Totals []struct {
		Due         amount `json:"due"`
		Outstanding amount `json:"outstanding"`
		Overdue     amount `json:"overdue"`
	} `json:"totals"`
}

type pricePreview struct {
	Occurrences []struct {
		ID    *string `json:"occurrence_id"`
		Month string  `json:"month"`
		Kept  *struct {
			New     amount `json:"new_amount"`
			Paid    amount `json:"paid_amount"`
			Before  string `json:"status_before"`
			After   string `json:"status_after"`
			Matches bool   `json:"paid_matches_new_amount"`
		} `json:"kept_amount"`
	} `json:"occurrences"`
}

func (f *apiFixture) priceDue(t *testing.T, id string) priceDue {
	t.Helper()
	var o priceDue
	f.call(t, "GET", "/occurrences/"+id, "", map[string]string{"X-Test-User": f.ids["alice"]}, 200, &o)
	return o
}

func (f *apiFixture) priceMonth(t *testing.T, month, id string) (priceDue, priceSummary) {
	t.Helper()
	var s priceSummary
	f.call(t, "GET", "/occurrences/summary?month="+month, "", map[string]string{"X-Test-User": f.ids["alice"]}, 200, &s)
	for _, o := range s.Items {
		if o.ID == id {
			return o, s
		}
	}
	t.Fatalf("%s is not in %s", id, month)
	return priceDue{}, s
}

func (f *apiFixture) setExpected(t *testing.T, id string, version int64, value, currency string, want int) string {
	t.Helper()
	return f.call(t, "PUT", "/occurrences/"+id+"/expected-amount",
		fmt.Sprintf(`{"version":%d,"amount":{"amount":%q,"currency":%q}}`, version, value, currency),
		map[string]string{"X-Test-User": f.ids["alice"]}, want, nil)
}

func (f *apiFixture) undoExpected(t *testing.T, id string, version int64, want int) {
	t.Helper()
	f.call(t, "DELETE", "/occurrences/"+id+"/expected-amount", "",
		map[string]string{"X-Test-User": f.ids["alice"], "If-Match": fmt.Sprintf(`"%d"`, version)}, want, nil)
}

// priceFixture is a monthly commitment of 10.00 due on the 2nd, today
// November 15, with the months from September stored.
func priceFixture(t *testing.T) (*apiFixture, string, map[string]historyView) {
	t.Helper()
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 15, 10, 0, 0, 0, time.UTC)
	id := f.createCommitmentAt(t, earlier, `{"name":"Host","kind":"service","amount":{"amount":"10.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-09-01"}`)
	f.occurrences(t, "month=2027-01", "alice")
	return f, id, f.byMonth(t, id)
}

func (f *apiFixture) payPrice(t *testing.T, occurrence, value string) {
	t.Helper()
	f.call(t, "POST", "/occurrences/"+occurrence+"/manual-payments",
		fmt.Sprintf(`{"amount":{"amount":%q,"currency":"EUR"},"paid_on":"2026-11-03"}`, value),
		map[string]string{"X-Test-User": f.ids["alice"]}, 201, nil)
}

// TestPriceAlreadyEdited is the price edited without naming the paid date: it
// stays as it was, the row says so, and setting the amount of that date makes
// it paid. The payments stay, and it can be undone.
func TestPriceAlreadyEdited(t *testing.T) {
	f, id, have := priceFixture(t)
	nov := have["2026-11"].ID
	f.payPrice(t, nov, "9.00")

	var p pricePreview
	f.call(t, "POST", "/commitments/"+id+"/preview", `{"version":1,"amount":{"amount":"9.00"}}`,
		map[string]string{"X-Test-User": f.ids["alice"], "Content-Type": "application/merge-patch+json"}, 200, &p)
	offered := map[string]bool{}
	for _, c := range p.Occurrences {
		if c.Kept != nil {
			offered[c.Month] = c.Kept.Matches
			if c.Month == "2026-11" && (c.Kept.Before != "partially_paid" || c.Kept.After != "paid" || c.Kept.Paid.Amount != "9.00") {
				t.Errorf("November %+v", *c.Kept)
			}
		}
	}
	// Paid exactly the new amount is offered ticked; unpaid earlier ones are
	// offered unticked; later ones follow the edit and are not offered.
	if len(offered) != 3 || !offered["2026-11"] || offered["2026-09"] || offered["2026-10"] {
		t.Fatalf("offered %v", offered)
	}

	f.patchCommitment(t, id, `{"version":1,"amount":{"amount":"9.00"}}`, 200)
	o, _ := f.priceMonth(t, "2026-11", nov)
	if o.Amount.Amount != "10.00" || o.Payment.Status != "partially_paid" || o.CommitmentAmount == nil || o.CommitmentAmount.Amount != "9.00" {
		t.Fatalf("after the edit %+v", o)
	}
	if next := f.byMonth(t, id)["2026-12"]; next.Amount.Amount != "9.00" {
		t.Fatalf("December %s", next.Amount.Amount)
	}
	payments := f.countRows(t, "SELECT COUNT(*) FROM manual_payments WHERE amount = '9.00' AND deleted_at IS NULL")

	// A preview stores nothing.
	var would priceDue
	f.call(t, "POST", "/occurrences/"+nov+"/expected-amount/preview", fmt.Sprintf(`{"version":%d,"amount":{"amount":"9.00","currency":"EUR"}}`, o.Version),
		map[string]string{"X-Test-User": f.ids["alice"]}, 200, &would)
	if would.Payment.Status != "paid" || f.priceDue(t, nov).Amount.Amount != "10.00" {
		t.Fatalf("preview %+v", would)
	}

	f.setExpected(t, nov, o.Version+1, "9.00", "EUR", 409)
	f.setExpected(t, nov, o.Version, "9.00", "USD", 400)
	f.setExpected(t, nov, o.Version, "0", "EUR", 400)
	// September and October are unpaid (10.00 each); November still owes 1.00.
	if got := f.outlookOverdue(t)["EUR"]; got != "3 21.00 EUR" {
		t.Errorf("outlook overdue before %s", got)
	}
	f.setExpected(t, nov, o.Version, "9.00", "EUR", 200)
	if got := f.outlookOverdue(t)["EUR"]; got != "2 20.00 EUR" {
		t.Errorf("outlook overdue after %s", got)
	}
	after, s := f.priceMonth(t, "2026-11", nov)
	if after.Amount.Amount != "9.00" || after.Payment.Status != "paid" || after.Payment.Outstanding.Amount != "0.00" || after.CommitmentAmount != nil ||
		after.AmountChange == nil || after.AmountChange.Previous.Amount != "10.00" || !after.AmountChange.ThisDateOnly {
		t.Fatalf("after %+v", after)
	}
	if tot := s.Totals[0]; tot.Due.Amount != "9.00" || tot.Outstanding.Amount != "0.00" || tot.Overdue.Amount != "0.00" {
		t.Errorf("totals %+v", tot)
	}
	// The same amount again changes nothing, whatever the version.
	f.setExpected(t, nov, 1, "9.00", "EUR", 200)
	if got := f.priceDue(t, nov); got.Version != after.Version {
		t.Errorf("version %d, want %d", got.Version, after.Version)
	}
	if d := f.auditAction(t, "occurrence.amount_changed"); d["scope"] != "date" || d["currency"] != "EUR" {
		t.Errorf("audit %v", d)
	}
	f.undoExpected(t, nov, after.Version, 200)
	back := f.priceDue(t, nov)
	if back.Amount.Amount != "10.00" || back.Payment.Status != "partially_paid" || back.AmountChange != nil {
		t.Fatalf("undone %+v", back)
	}
	f.undoExpected(t, nov, back.Version, 404)
	if n := f.countRows(t, "SELECT COUNT(*) FROM manual_payments WHERE amount = '9.00' AND deleted_at IS NULL"); n != payments {
		t.Errorf("payments %d, want %d", n, payments)
	}
}

// TestPriceAppliedWithTheEdit names dates in the edit itself: a paid one, and
// the ones after it when the price went up.
func TestPriceAppliedWithTheEdit(t *testing.T) {
	f, id, have := priceFixture(t)
	oct, nov := have["2026-10"].ID, have["2026-11"].ID
	f.payPrice(t, oct, "10.00")
	f.payPrice(t, nov, "11.00")
	body, _ := json.Marshal(map[string]any{"version": 1, "amount": map[string]string{"amount": "11.00"},
		"apply_amount_to_occurrences": []string{nov}})
	f.patchCommitment(t, id, string(body), 200)
	got := f.byMonth(t, id)
	for month, want := range map[string]string{"2026-09": "10.00", "2026-10": "10.00", "2026-11": "11.00", "2026-12": "11.00", "2027-01": "11.00"} {
		if got[month].Amount.Amount != want {
			t.Errorf("%s: %s, want %s", month, got[month].Amount.Amount, want)
		}
	}
	if o := f.priceDue(t, nov); o.Payment.Status != "paid" || o.AmountChange == nil || o.AmountChange.ThisDateOnly {
		t.Errorf("November %+v", o)
	}
	// Naming a paid date without a new price makes it partly paid.
	f.patchCommitment(t, id, fmt.Sprintf(`{"version":2,"apply_amount_to_occurrences":[%q]}`, oct), 200)
	if o := f.priceDue(t, oct); o.Amount.Amount != "11.00" || o.Payment.Status != "partially_paid" {
		t.Errorf("October %+v", o)
	}
	// An unknown id refuses the whole edit.
	f.patchCommitment(t, id, `{"version":3,"amount":{"amount":"12.00"},"apply_amount_to_occurrences":["01JD3Y4C8V9M2Q7W5R6T0XZBNT"]}`, 400)
	if got := f.byMonth(t, id)["2026-12"]; got.Amount.Amount != "11.00" {
		t.Errorf("a refused edit changed December: %s", got.Amount.Amount)
	}
}

// TestPriceOfOneDateSurvivesEdits: an amount set for one date is neither
// rewritten by a later change of the commitment nor by a read, unless the
// change names the date.
func TestPriceOfOneDateSurvivesEdits(t *testing.T) {
	f, id, have := priceFixture(t)
	dec := have["2026-12"].ID
	f.setExpected(t, dec, f.priceDue(t, dec).Version, "7.50", "EUR", 200)
	f.patchCommitment(t, id, `{"version":1,"amount":{"amount":"12.00"},"schedule":{"day":20}}`, 200)
	f.occurrences(t, "month=2026-12", "alice")
	got := f.byMonth(t, id)
	if d := got["2026-12"]; d.Amount.Amount != "7.50" || d.DueDate != "2026-12-20" {
		t.Errorf("December %s", d)
	}
	if got["2027-01"].Amount.Amount != "12.00" {
		t.Errorf("January %s", got["2027-01"])
	}
	f.patchCommitment(t, id, fmt.Sprintf(`{"version":2,"amount":{"amount":"13.00"},"apply_amount_to_occurrences":[%q]}`, dec), 200)
	o := f.priceDue(t, dec)
	if o.Amount.Amount != "13.00" || o.AmountChange == nil || o.AmountChange.ThisDateOnly || o.AmountChange.Previous.Amount != "7.50" {
		t.Fatalf("named December %+v", o)
	}
	// Undone, it is December's own amount again.
	f.undoExpected(t, dec, o.Version, 200)
	o = f.priceDue(t, dec)
	if o.Amount.Amount != "7.50" || o.AmountChange == nil || !o.AmountChange.ThisDateOnly {
		t.Fatalf("restored December %+v", o)
	}
	// A named date follows later edits again, and an edit that writes over a
	// change leaves nothing stale to restore.
	f.patchCommitment(t, id, fmt.Sprintf(`{"version":3,"amount":{"amount":"14.00"},"apply_amount_to_occurrences":[%q]}`, dec), 200)
	f.patchCommitment(t, id, `{"version":4,"amount":{"amount":"15.00"}}`, 200)
	o = f.priceDue(t, dec)
	if o.Amount.Amount != "15.00" || o.AmountChange != nil {
		t.Fatalf("December %+v", o)
	}
	f.undoExpected(t, dec, o.Version, 404)
	// A change of currency does not keep an own amount in the old one.
	f.setExpected(t, dec, o.Version, "5.00", "EUR", 200)
	f.patchCommitment(t, id, `{"version":5,"amount":{"amount":"15.00","currency":"USD"}}`, 200)
	if o = f.priceDue(t, dec); o.Amount.Currency != "USD" || o.AmountChange != nil {
		t.Errorf("December after the currency change %+v", o)
	}
}

// TestPriceWithABankMatch: the match and the bank facts are untouched by a
// change of the expected amount, and a recorded tolerance is not re-derived.
func TestPriceWithABankMatch(t *testing.T) {
	f := newAPIFixture(t)
	bank := importFakeBank(t, f)
	f.now = time.Date(2026, 11, 15, 10, 0, 0, 0, time.UTC)
	id := f.createCommitmentAt(t, earlier, `{"name":"Rent","kind":"service","amount":{"amount":"900.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-10-01"}`)
	f.occurrences(t, "month=2026-10", "alice")
	oct := f.byMonth(t, id)["2026-10"].ID
	rent := bank.tx(t, "RENT 2026-10")
	f.call(t, "POST", "/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, rent.ID, oct),
		map[string]string{"X-Test-User": f.ids["alice"]}, 201, nil)
	snapshot := func() string {
		var out string
		if err := f.db.ReadTx(t.Context(), func(ctx context.Context, tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT group_concat(id || state || amount || version || coalesce(tolerance_amount, '-')) FROM payment_matches").Scan(&out)
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := snapshot()
	f.setExpected(t, oct, f.priceDue(t, oct).Version, "800.00", "EUR", 200)
	if o := f.priceDue(t, oct); o.Payment.Status != "paid" || o.Payment.Paid.Amount != "800.00" {
		t.Fatalf("October %+v", o)
	}
	if after := snapshot(); after != before {
		t.Errorf("matches changed: %s to %s", before, after)
	}
}
