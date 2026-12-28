package typesafe_test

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
		"key":                         {401, fixture(t, "error_401.json"), decisions.RefusalKey},
		"bad request":                 {400, fixture(t, "error_400.json"), decisions.RefusalRequest},
		"validation":                  {422, fixture(t, "error_422.json"), decisions.RefusalRequest},
		"forbidden is not documented": {403, "", decisions.RefusalOther},
		"404 is not documented":       {404, "", decisions.RefusalOther},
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
