package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
)

// cancellingRefresher stands in for a manual refresh the client cancelled:
// it cancels the request, then reports the cancelled run.
type cancellingRefresher struct{ cancel context.CancelFunc }

func (c cancellingRefresher) Request(context.Context) (fx.RunStatus, error) {
	c.cancel()
	return fx.RunStatus{Outcome: fx.RunFailed}, context.Canceled
}
func (cancellingRefresher) Last() (fx.RunStatus, bool) { return fx.RunStatus{}, false }
func (cancellingRefresher) LastSuccess() time.Time     { return time.Time{} }

// recordingAudit keeps the events and fails with err when it is set.
type recordingAudit struct {
	err    error
	events []audit.Event
}

func (a *recordingAudit) Record(_ context.Context, e audit.Event) error {
	a.events = append(a.events, e)
	return a.err
}

// A manual refresh cut short by the client is audited and answered as 499,
// but a failing audit record next to it is a real fault: 500 and an error log.
func TestRatesRefreshCancelledByClient(t *testing.T) {
	cases := []struct {
		name       string
		auditErr   error
		wantStatus int
		wantError  bool
	}{
		{"audit recorded", nil, StatusClientClosedRequest, false},
		{"audit fails", errors.New("audit store unavailable"), http.StatusInternalServerError, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var buf bytes.Buffer
			log := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
			p := authz.UserPrincipal(consentOwner, authz.RoleAdministrator)
			s := New(testConfig(), log, WithAuthenticators(fixed(p, nil)))

			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			aud := &recordingAudit{err: c.auditErr}
			registerRates(s, &RatesDeps{
				Lister:    struct{ fx.Lister }{},
				Policy:    struct{ RatePolicy }{},
				Refresher: cancellingRefresher{cancel: cancel},
				Audit:     aud,
			}, time.Now)

			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, RatesRefreshesPath, nil).WithContext(ctx)
			req.Header.Set("X-Test-Auth", "1")
			s.Handler().ServeHTTP(rec, req)
			if rec.Code != c.wantStatus {
				t.Fatalf("status %d, want %d (%s); log: %s", rec.Code, c.wantStatus, rec.Body.String(), buf.String())
			}
			if len(aud.events) != 1 || aud.events[0].Details["outcome"] != "cancelled" {
				t.Fatalf("audit events = %+v, want one cancelled refresh", aud.events)
			}
			if c.wantStatus == http.StatusInternalServerError && !strings.Contains(rec.Body.String(), "internal_error") {
				t.Errorf("body %s lacks internal_error", rec.Body.String())
			}

			// The fault is logged once at error level, with its cause; a
			// client cancellation logs nothing above info.
			failed, errorLines := 0, 0
			for _, l := range logLines(t, &buf) {
				if l["level"] != "ERROR" {
					continue
				}
				errorLines++
				if l["msg"] == "request failed" {
					failed++
					if c.auditErr != nil && !strings.Contains(fmt.Sprint(l["error"]), c.auditErr.Error()) {
						t.Errorf("request failed error = %v, want it to carry %q", l["error"], c.auditErr)
					}
				}
			}
			if c.wantError && failed != 1 {
				t.Errorf("request failed lines at error level = %d, want 1", failed)
			}
			if !c.wantError && errorLines != 0 {
				t.Errorf("error-level lines = %d, want none for a client cancellation", errorLines)
			}
		})
	}
}
