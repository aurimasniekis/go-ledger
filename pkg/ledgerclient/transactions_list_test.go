package ledgerclient

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// The S5 filters (transfer, category_id, q), the amount orders and the counts
// call (ADR-0099). The counts send the filters only.
func TestBankTransactionFiltersAndCounts(t *testing.T) {
	const id = "01JD3Y4C8V9M2Q7W5R6T0XZBNA"
	var seen []string
	five := 5
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.RequestURI())
		if r.URL.Path == "/api/v1/transactions/counts" {
			writeJSON(w, 200, BankTransactionCounts{Total: 7, Pending: 1, Suggested: &five, Unmatched: &five, OwnTransfer: 2, PossibleOwnTransfer: 3})
			return
		}
		writeJSON(w, 200, Page[BankTransaction]{Items: []BankTransaction{{ID: id}}})
	})
	ctx := context.Background()
	f := BankTransactionFilter{ListOptions: ListOptions{Limit: 2}, Oldest: true, Order: "amount_desc", Transfers: []string{"own_transfer", "possible"},
		CategoryIDs: []string{id}, Search: "coffee kiosk"}
	if _, err := c.ListBankTransactions(ctx, f); err != nil {
		t.Fatal(err)
	}
	got, err := c.CountBankTransactions(ctx, f)
	if err != nil || got.Total != 7 || got.Suggested == nil || *got.Suggested != 5 || got.OwnTransfer != 2 || got.PossibleOwnTransfer != 3 {
		t.Fatalf("counts: %+v %v", got, err)
	}
	want := []string{
		"GET /api/v1/transactions?category_id=" + id + "&limit=2&order=amount_desc&q=coffee+kiosk&transfer=own_transfer&transfer=possible",
		"GET /api/v1/transactions/counts?category_id=" + id + "&q=coffee+kiosk&transfer=own_transfer&transfer=possible",
	}
	if strings.Join(seen, "\n") != strings.Join(want, "\n") {
		t.Errorf("requests:\n%s\nwant:\n%s", strings.Join(seen, "\n"), strings.Join(want, "\n"))
	}
}
