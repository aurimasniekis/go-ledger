package ledgerclient

import (
	"context"
	"io"
	"net/http"
	"slices"
	"testing"
)

// TestCashFlowRequestShape checks the paths, query, If-Match and bodies of the
// cash-flow and transfer-mark methods.
func TestCashFlowRequestShape(t *testing.T) {
	const id = "01JD3Y4C8V9M2Q7W5R6T0XZBNA"
	var seen []string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("If-Match")+" "+string(b))
		switch {
		case r.URL.Path == "/api/v1/cash-flow":
			writeJSON(w, 200, CashFlow{Month: "2026-11", Currencies: []CashFlowCurrency{{Currency: "EUR"}}})
		case r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			writeJSON(w, 200, TransferMark{TransactionID: id, Mark: TransferMarkOwn, Version: 2})
		}
	})
	ctx := context.Background()
	if cf, err := c.GetCashFlow(ctx, ""); err != nil || cf.Month != "2026-11" || len(cf.Currencies) != 1 {
		t.Fatalf("cash flow: %+v %v", cf, err)
	}
	if _, err := c.GetCashFlow(ctx, "2026-10"); err != nil {
		t.Fatal(err)
	}
	if m, err := c.GetTransactionTransferMark(ctx, id); err != nil || m.Version != 2 {
		t.Fatalf("mark: %+v %v", m, err)
	}
	if _, err := c.SetTransactionTransferMark(ctx, id, TransferMarkOwn, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := c.SetTransactionTransferMark(ctx, id, TransferMarkNotOwn, 2); err != nil {
		t.Fatal(err)
	}
	if err := c.ClearTransactionTransferMark(ctx, id, 3); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"GET /api/v1/cash-flow  ",
		"GET /api/v1/cash-flow?month=2026-10  ",
		"GET /api/v1/transactions/" + id + "/transfer-mark  ",
		"PUT /api/v1/transactions/" + id + "/transfer-mark  {\"mark\":\"own_transfer\"}",
		"PUT /api/v1/transactions/" + id + "/transfer-mark \"2\" {\"mark\":\"not_own_transfer\"}",
		"DELETE /api/v1/transactions/" + id + "/transfer-mark \"3\" ",
	}
	if !slices.Equal(seen, want) {
		t.Errorf("requests:\n%q\nwant\n%q", seen, want)
	}
}
