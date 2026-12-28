package openrouter_test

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
		"unknown model": {404, fixture(t, "error_404_model.json"), decisions.RefusalModelNotFound},
		"another 404":   {404, "{}", decisions.RefusalOther},
		"key":           {401, fixture(t, "error_401.json"), decisions.RefusalKey},
		"credits":       {402, fixture(t, "error_402_credits.json"), decisions.RefusalSpendLimit},
		"key limit":     {403, fixture(t, "error_403_key_limit.json"), decisions.RefusalSpendLimit},
		"guardrail":     {403, fixture(t, "error_403_guardrail.json"), decisions.RefusalOther},
		"bad request":   {400, "{}", decisions.RefusalRequest},
		"precondition":  {412, "{}", decisions.RefusalOther},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := client(t, newFake(t, reply{tc.status, tc.body, nil}), nil).Call(context.Background(), choiceRequest())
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
