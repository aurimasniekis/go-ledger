package ledgerclient

import (
	"context"
	"net/http"
	"testing"
)

func TestPresentation(t *testing.T) {
	const id = "01JZ0000000000000000000001"
	var got []string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Method+" "+r.URL.Path)
		switch {
		case r.Method == http.MethodGet:
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("png"))
		case r.Method == http.MethodDelete && r.URL.Path == "/api/v1/merchants/"+id+"/logo":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost:
			writeJSON(w, 200, MerchantLogo{MerchantID: id, Status: "stored"})
		default:
			writeJSON(w, 200, TransactionPresented{TransactionID: id, Presentation: TransactionPresentation{Title: &ShownText{Value: "Rent"}}})
		}
	})
	ctx := context.Background()
	if p, err := c.SetTransactionDetail(ctx, id, DetailTitle, "Rent"); err != nil || p.Presentation.Title.Value != "Rent" {
		t.Errorf("%+v %v", p, err)
	}
	if _, err := c.ResetTransactionDetail(ctx, id, DetailKind); err != nil {
		t.Error(err)
	}
	if _, err := c.SetTransactionFeeOf(ctx, id, nil); err != nil {
		t.Error(err)
	}
	if _, err := c.ResetTransactionFeeOf(ctx, id); err != nil {
		t.Error(err)
	}
	if b, err := c.GetMerchantLogo(ctx, id); err != nil || string(b) != "png" {
		t.Errorf("%q %v", b, err)
	}
	if err := c.DeleteMerchantLogo(ctx, id); err != nil {
		t.Error(err)
	}
	if l, err := c.RefreshMerchantLogo(ctx, id); err != nil || l.Status != "stored" {
		t.Errorf("%+v %v", l, err)
	}
	tx, m := "/api/v1/transactions/"+id, "/api/v1/merchants/"+id
	want := []string{"PUT " + tx + "/details/title", "DELETE " + tx + "/details/kind", "PUT " + tx + "/fee-of", "DELETE " + tx + "/fee-of",
		"GET " + m + "/logo", "DELETE " + m + "/logo", "POST " + m + "/logo/refresh"}
	for i := range want {
		if i >= len(got) || got[i] != want[i] {
			t.Fatalf("asked %v, want %v", got, want)
		}
	}
}
