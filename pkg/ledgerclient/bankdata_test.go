package ledgerclient

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// TestBankDataRequestShape checks the paths and query strings of the read
// methods for accounts, balance snapshots and transactions.
func TestBankDataRequestShape(t *testing.T) {
	const id = "01JD3Y4C8V9M2Q7W5R6T0XZBNA"
	var seen []string
	next := "cur"
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.RequestURI())
		switch {
		case strings.HasSuffix(r.URL.Path, "/balances"):
			writeJSON(w, 200, Page[BalanceSnapshot]{Items: []BalanceSnapshot{{ID: id}}})
		case r.URL.Path == "/api/v1/bank-accounts":
			writeJSON(w, 200, Page[BankAccountEntry]{Items: []BankAccountEntry{{ID: id}}})
		case r.URL.Path == "/api/v1/transactions" && r.URL.Query().Get("cursor") == "":
			writeJSON(w, 200, Page[BankTransaction]{Items: []BankTransaction{{ID: id}}, NextCursor: &next})
		case r.URL.Path == "/api/v1/transactions":
			writeJSON(w, 200, Page[BankTransaction]{Items: []BankTransaction{{ID: id + "2"}}})
		case strings.HasPrefix(r.URL.Path, "/api/v1/transactions/"):
			writeJSON(w, 200, BankTransaction{ID: id})
		default:
			writeJSON(w, 200, BankAccountEntry{ID: id})
		}
	})
	ctx := context.Background()
	yes, no := true, false
	if p, err := c.ListBankAccounts(ctx, BankAccountFilter{ListOptions: ListOptions{Limit: 5}, ConnectionIDs: []string{id}, Providers: []string{"a", "b"}, Currencies: []string{"EUR"}, NoLongerReported: &no}); err != nil || len(p.Items) != 1 {
		t.Fatalf("accounts: %v %v", p, err)
	}
	if a, err := c.GetBankAccount(ctx, id); err != nil || a.ID != id {
		t.Fatalf("account: %v %v", a, err)
	}
	if p, err := c.ListBankAccountBalances(ctx, id, BalanceSnapshotFilter{Oldest: true, Types: []string{"booked"}, ObtainedFrom: "2026-11-01T00:00:00Z", ObtainedBefore: "2026-11-02T00:00:00Z"}); err != nil || len(p.Items) != 1 {
		t.Fatalf("balances: %v %v", p, err)
	}
	if _, err := c.ListBankTransactions(ctx, BankTransactionFilter{AccountIDs: []string{id}, From: "2026-10-01", To: "2026-10-31", Statuses: []string{"booked", "pending"}, Reported: &yes, MatchStates: []string{"unmatched"}}); err != nil {
		t.Fatal(err)
	}
	all, err := Collect(c.AllBankTransactions(ctx, BankTransactionFilter{Oldest: true}))
	if err != nil || len(all) != 2 {
		t.Fatalf("walk: %v %v", all, err)
	}
	if tx, err := c.GetBankTransaction(ctx, id); err != nil || tx.ID != id {
		t.Fatalf("transaction: %v %v", tx, err)
	}
	want := []string{
		"GET /api/v1/bank-accounts?connection_id=" + id + "&currency=EUR&limit=5&no_longer_reported=false&provider=a&provider=b",
		"GET /api/v1/bank-accounts/" + id,
		"GET /api/v1/bank-accounts/" + id + "/balances?obtained_at%5Bgte%5D=2026-11-01T00%3A00%3A00Z&obtained_at%5Blt%5D=2026-11-02T00%3A00%3A00Z&order=oldest&type=booked",
		"GET /api/v1/transactions?account_id=" + id + "&date%5Bgte%5D=2026-10-01&date%5Blte%5D=2026-10-31&match_state=unmatched&reported=true&status=booked&status=pending",
		"GET /api/v1/transactions?order=oldest",
		"GET /api/v1/transactions?cursor=cur&order=oldest",
		"GET /api/v1/transactions/" + id,
	}
	if strings.Join(seen, "\n") != strings.Join(want, "\n") {
		t.Errorf("requests:\n%s\nwant:\n%s", strings.Join(seen, "\n"), strings.Join(want, "\n"))
	}
}
