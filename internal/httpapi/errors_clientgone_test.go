package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// clientGone is true only for a cancelled request whose failure is nothing
// but the cancellation: a joined fault next to it must keep the 500.
func TestClientGoneRefusesJoinedFaults(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequest(http.MethodPost, "/", nil).WithContext(ctx)
	auditErr := errors.New("audit store unavailable")
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{"cancellation", context.Canceled, true},
		{"wrapped cancellation", fmt.Errorf("refresh: %w", context.Canceled), true},
		{"join of cancellations", errors.Join(context.Canceled, context.Canceled), true},
		{"cancellation joined with a fault", errors.Join(context.Canceled, auditErr), false},
		{"fault joined with a cancellation", errors.Join(auditErr, context.Canceled), false},
		{"wrapped join with a fault", fmt.Errorf("refresh: %w", errors.Join(context.Canceled, auditErr)), false},
		{"store rollback after cancellation", fmt.Errorf("store: commit: %w: %w", context.Canceled, sql.ErrTxDone), true},
		{"rollback without a cancellation", fmt.Errorf("store: commit: %w", sql.ErrTxDone), false},
		{"rollback after cancellation joined with a fault", errors.Join(fmt.Errorf("store: commit: %w: %w", context.Canceled, sql.ErrTxDone), auditErr), false},
		{"deadline", context.DeadlineExceeded, false},
		{"cancellation joined with a deadline", errors.Join(context.Canceled, context.DeadlineExceeded), false},
		{"no cancellation", auditErr, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := clientGone(r, c.err); got != c.want {
				t.Fatalf("clientGone = %v, want %v", got, c.want)
			}
		})
	}

	live := httptest.NewRequest(http.MethodPost, "/", nil)
	if clientGone(live, context.Canceled) {
		t.Fatal("a cancellation while the request is still live is a server error")
	}
}
