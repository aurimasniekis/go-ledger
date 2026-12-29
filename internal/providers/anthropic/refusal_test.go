package anthropic_test

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
)

// A rejection names its reason only where the documentation supports one.
func TestRefusalReasons(t *testing.T) {
	model, err := os.ReadFile("testdata/error_404_model.json")
	if err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		status int
		body   string
		want   decisions.Refusal
	}{
		"unknown model": {404, string(model), decisions.RefusalModelNotFound},
		"another 404":   {404, "", decisions.RefusalOther},
		"key":           {401, `{"type":"error","error":{"type":"authentication_error"}}`, decisions.RefusalKey},
		"permission":    {403, "", decisions.RefusalKey},
		"billing":       {402, "", decisions.RefusalSpendLimit},
		"spend cap":     {429, `{"error":{"message":"SECRET-ECHO","details":{"error_code":"enforced_spend_limit_reached"}}}`, decisions.RefusalSpendLimit},
		"bad request":   {400, "", decisions.RefusalRequest},
		"too large":     {413, "", decisions.RefusalRequest},
		"unprocessable": {422, "", decisions.RefusalRequest},
	} {
		t.Run(name, func(t *testing.T) {
			s, _ := server(t, reply(tc.status, tc.body))
			_, err := client(t, s).Call(context.Background(), categorisation())
			var pe *decisions.ProviderError
			if !errors.As(err, &pe) || pe.Kind != decisions.KindRejected || pe.Refusal != tc.want || pe.Status != tc.status {
				t.Fatalf("%+v, want %s with HTTP %d", pe, tc.want, tc.status)
			}
			if strings.Contains(err.Error(), "SECRET-ECHO") {
				t.Fatalf("error holds the response: %v", err)
			}
		})
	}
}
