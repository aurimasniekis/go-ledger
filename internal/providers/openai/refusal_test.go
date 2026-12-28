package openai_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
)

// A rejection names its reason only where the documentation supports one.
func TestRefusalReasons(t *testing.T) {
	for name, tc := range map[string]struct {
		status int
		body   string
		want   decisions.Refusal
	}{
		"unknown model":        {404, string(fixture(t, "error_model_not_found.json")), decisions.RefusalModelNotFound},
		"unknown model as 400": {400, string(fixture(t, "error_model_not_found.json")), decisions.RefusalModelNotFound},
		"another 404":          {404, "", decisions.RefusalOther},
		"key":                  {401, string(fixture(t, "error_auth.json")), decisions.RefusalKey},
		"region":               {403, "", decisions.RefusalOther},
		"quota":                {429, string(fixture(t, "error_quota.json")), decisions.RefusalSpendLimit},
		"key spend limit":      {429, `{"error":{"code":"api_key_spend_limit_exceeded"}}`, decisions.RefusalSpendLimit},
		"bad request":          {400, "", decisions.RefusalRequest},
		"unprocessable":        {422, "", decisions.RefusalRequest},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := client(t, newStub(t, reply{status: tc.status, body: []byte(tc.body)})).Call(context.Background(), catRequest())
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
