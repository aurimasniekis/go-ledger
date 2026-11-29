package auth

import (
	"context"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
)

// reauthStore implements only what ReauthenticateOIDC touches.
type reauthStore struct {
	Store
	link     OIDCLink
	sessions []Session
	markedAt time.Time
	events   []audit.Event
}

func (s *reauthStore) OIDCLinkByUser(context.Context, string) (OIDCLink, error) { return s.link, nil }
func (s *reauthStore) ListSessions(context.Context, string) ([]Session, error) {
	return append([]Session(nil), s.sessions...), nil
}
func (s *reauthStore) MarkAuthenticated(_ context.Context, _ string, at time.Time, _ string, ev ...audit.Event) error {
	s.markedAt = at
	s.events = append(s.events, ev...)
	return nil
}

type reauthPrincipals struct{}

func (reauthPrincipals) Principal(context.Context, string) (authz.Principal, error) {
	return authz.Principal{}, nil
}

type reauthRecorder struct{}

func (reauthRecorder) Record(context.Context, audit.Event) error { return nil }

func TestReauthenticateOIDCRecordsFlowStartButAuditsCompletion(t *testing.T) {
	now := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	cfg := DefaultConfig()
	cfg.OIDC = OIDCPolicy{Enabled: true, Issuer: "https://idp.example"}
	for name, c := range map[string]struct {
		started time.Time
		want    time.Time
	}{
		"zero":   {time.Time{}, now},
		"future": {now.Add(time.Minute), now},
		"past":   {now.Add(-7 * time.Minute), now.Add(-7 * time.Minute)},
		"equal":  {now, now},
	} {
		t.Run(name, func(t *testing.T) {
			st := &reauthStore{
				link:     OIDCLink{UserID: "u1", Issuer: "https://idp.example", Subject: "sub"},
				sessions: []Session{{ID: "s1", UserID: "u1", LastSeenAt: now, ExpiresAt: now.Add(time.Hour), CreatedAt: now}},
			}
			svc, err := NewService(cfg, st, reauthPrincipals{}, NewArgon2id(cheap, 1), reauthRecorder{}, Options{Now: func() time.Time { return now }})
			if err != nil {
				t.Fatal(err)
			}
			got, err := svc.ReauthenticateOIDC(context.Background(), "u1", "s1", OIDCIdentity{Issuer: "https://idp.example", Subject: "sub"}, c.started)
			if err != nil {
				t.Fatal(err)
			}
			if !got.Equal(c.want) || !st.markedAt.Equal(c.want) {
				t.Errorf("returned %v, session authenticated_at %v, want %v", got, st.markedAt, c.want)
			}
			if len(st.events) != 1 || st.events[0].Action != audit.Reauthenticated || !st.events[0].At.Equal(now) {
				t.Errorf("audit events %+v: want one auth.reauthenticated at completion %v", st.events, now)
			}
		})
	}
}
