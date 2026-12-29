package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
)

// fakeAttention answers every member with fixed counts. The route tests ask
// only which dependencies the handler reads.
type fakeAttention struct{}

func (fakeAttention) Matches(context.Context) (matches.Counts, error) {
	return matches.Counts{Suggested: 2, NeedsReview: 1, ToReview: 2}, nil
}
func (fakeAttention) PendingSuggestions(context.Context) (int, error) {
	return 3, nil
}
func (fakeAttention) AssistantQuestions(context.Context) (int, error) { return 5, nil }

func (fakeAttention) OpenAlerts(context.Context) (map[string]int, error) {
	return map[string]int{"overdue": 1}, nil
}
func (fakeAttention) UnmatchedOutgoing(context.Context, calendar.Date) (int, error) {
	return 0, nil
}

// A service wired without a dependency a request needs answers 503 with a
// clear error, not a panic and not a null that reads as "no grant". A caller
// that needs only decisions:read is served without bank connections wired.
func TestAttentionUnwiredDependencies(t *testing.T) {
	cases := []struct {
		name   string
		grants authz.Grants
		deps   Deps
		want   int
	}{
		{"commitments read without the attention source", authz.Grants{grantCommitmentsRead}, Deps{}, http.StatusServiceUnavailable},
		{"decisions read without the attention source", authz.Grants{grantDecisionsRead}, Deps{}, http.StatusServiceUnavailable},
		{"connections read without banking", authz.Grants{grantConnectionsRead}, Deps{Attention: fakeAttention{}}, http.StatusServiceUnavailable},
		{"decisions read needs no banking", authz.Grants{grantDecisionsRead}, Deps{Attention: fakeAttention{}}, http.StatusOK},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p := authz.TokenPrincipal(consentToken, consentOwner, authz.RoleAdministrator, c.grants)
			s := New(testConfig(), apiServer(t).log, WithAuthenticators(fixed(p, nil)))
			c.deps.Zone = calendar.ZoneFunc(func() calendar.Zone { return calendar.MustLoadZone("Pacific/Auckland") })
			c.deps.Now = func() time.Time { return time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC) }
			RegisterAPI(s, c.deps)
			rec := consentReq(s, "GET", AttentionPath, "", nil)
			if rec.Code != c.want {
				t.Fatalf("status %d, want %d (%s)", rec.Code, c.want, rec.Body.String())
			}
			if c.want != http.StatusOK {
				return
			}
			var got map[string]json.RawMessage
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if string(got["suggestions_pending"]) != "3" {
				t.Errorf("suggestions_pending = %s, want 3", got["suggestions_pending"])
			}
			for _, m := range []string{"matches", "connections", "unmatched_outgoing", "overdue"} {
				if string(got[m]) != "null" {
					t.Errorf("%s = %s, want null (no grant)", m, got[m])
				}
			}
		})
	}
}
