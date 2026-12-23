package auth

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	userstore "github.com/aurimasniekis/go-ledger/internal/store/users"
)

// TestDeleteOtherSessions keeps the current session and every other user's
// sessions, and records the events with the count in the same transaction.
func TestDeleteOtherSessions(t *testing.T) {
	ctx := context.Background()
	s, _, al, alice, bob := setup(t)
	t0 := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)
	for i, x := range []auth.Session{
		session("01JD3Y4C8V9M2Q7W5R6T0XZBA1", alice, hexOf('1'), t0),
		session("01JD3Y4C8V9M2Q7W5R6T0XZBA2", alice, hexOf('2'), t0),
		session("01JD3Y4C8V9M2Q7W5R6T0XZBA3", alice, hexOf('3'), t0),
		session("01JD3Y4C8V9M2Q7W5R6T0XZBB1", bob, hexOf('4'), t0),
	} {
		if err := s.CreateSession(ctx, x); err != nil {
			t.Fatal(i, err)
		}
	}
	var counts []int
	events := func(n int) []audit.Event {
		counts = append(counts, n)
		return []audit.Event{{Action: audit.OtherSessionsEnded, Actor: audit.Actor{Kind: audit.ActorUser, UserID: alice}, TargetType: "user", TargetID: alice, At: t0,
			Details: map[string]string{"sessions_ended": "x"}}}
	}
	every := func(auth.Session) bool { return true }
	n, err := s.DeleteOtherSessions(ctx, alice, "01JD3Y4C8V9M2Q7W5R6T0XZBA2", every, events)
	if err != nil || n != 2 {
		t.Fatalf("ended %d, %v; want 2", n, err)
	}
	left, err := s.ListSessions(ctx, alice)
	if err != nil || len(left) != 1 || left[0].ID != "01JD3Y4C8V9M2Q7W5R6T0XZBA2" {
		t.Fatalf("alice's sessions after: %+v %v", left, err)
	}
	if b, err := s.ListSessions(ctx, bob); err != nil || len(b) != 1 {
		t.Fatalf("bob's sessions were touched: %+v %v", b, err)
	}
	if n, err := s.DeleteOtherSessions(ctx, alice, "01JD3Y4C8V9M2Q7W5R6T0XZBA2", every, events); err != nil || n != 0 {
		t.Fatalf("second call ended %d, %v", n, err)
	}
	if len(counts) != 2 || counts[0] != 2 || counts[1] != 0 {
		t.Errorf("events saw %v, want [2 0]", counts)
	}
	got, err := al.List(ctx, audit.Filter{Actions: []audit.Action{audit.OtherSessionsEnded}, Limit: 10})
	if err != nil || len(got) != 2 {
		t.Fatalf("audit %+v %v", got, err)
	}
	// A session that is not live is deleted but not counted.
	for i, id := range []string{"01JD3Y4C8V9M2Q7W5R6T0XZBA5", "01JD3Y4C8V9M2Q7W5R6T0XZBA6"} {
		if err := s.CreateSession(ctx, session(id, alice, hexOf(byte('6'+i)), t0)); err != nil {
			t.Fatal(err)
		}
	}
	oneLive := func(x auth.Session) bool { return x.ID == "01JD3Y4C8V9M2Q7W5R6T0XZBA5" }
	if n, err := s.DeleteOtherSessions(ctx, alice, "01JD3Y4C8V9M2Q7W5R6T0XZBA2", oneLive, events); err != nil || n != 1 {
		t.Fatalf("ended %d, %v; want 1 live of 2", n, err)
	}
	if left, _ := s.ListSessions(ctx, alice); len(left) != 1 || counts[len(counts)-1] != 1 {
		t.Errorf("%d sessions left and events saw %v, want 1 left and a last count of 1", len(left), counts)
	}
	// A failing audit write rolls the deletion back.
	if err := s.CreateSession(ctx, session("01JD3Y4C8V9M2Q7W5R6T0XZBA4", alice, hexOf('5'), t0)); err != nil {
		t.Fatal(err)
	}
	bad := func(int) []audit.Event { return []audit.Event{{Action: "no.such_action", Actor: audit.System, At: t0}} }
	if _, err := s.DeleteOtherSessions(ctx, alice, "01JD3Y4C8V9M2Q7W5R6T0XZBA2", every, bad); err == nil {
		t.Fatal("an unknown audit action was accepted")
	}
	if left, _ := s.ListSessions(ctx, alice); len(left) != 2 {
		t.Errorf("%d sessions after a failed audit write, want 2 (rolled back)", len(left))
	}
}

// TestUserSecurityFromRecordedData derives the security fields from the
// credential tables and the audit log as the auth store writes them.
func TestUserSecurityFromRecordedData(t *testing.T) {
	ctx := context.Background()
	s, db, al, alice, bob := setup(t)
	us := userstore.New(db, al, nil, nil)
	t0 := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)

	sec, err := us.Security(ctx, []string{alice, bob, "01JD3Y4C8V9M2Q7W5R6T0XZBZZ"})
	if err != nil {
		t.Fatal(err)
	}
	if len(sec) != 2 {
		t.Errorf("%d entries, want 2 (an unknown ID has none)", len(sec))
	}
	if a := sec[alice]; a.TwoFactorEnabled || a.SSOLinked || a.LastSignInAt != nil || a.PasswordChangedAt != nil {
		t.Errorf("new user: %+v, want nothing recorded", a)
	}

	// A password, set and then changed: the latest setting counts; a
	// rehash keeps the date.
	if _, err := s.SetPassword(ctx, alice, hash1, "", t0, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetPassword(ctx, alice, hash1, "", t0.Add(time.Hour), nil); err != nil {
		t.Fatal(err)
	}
	if err := s.ReplaceHash(ctx, alice, hash1, strings.Replace(hash1, "t=1", "t=2", 1)); err != nil {
		t.Fatal(err)
	}
	// Sign-ins: two successes and a later failure (which does not count).
	signIn := func(ok bool, at time.Time, id string, tok byte) {
		ev := audit.SignIn(audit.Actor{Kind: audit.ActorUser, UserID: alice}, ok, "password", "", at)
		if !ok {
			ev.Details["reason"] = "invalid_credentials"
			if err := al.Record(ctx, ev); err != nil {
				t.Fatal(err)
			}
			return
		}
		if err := s.CreateSession(ctx, session(id, alice, hexOf(tok), at), ev); err != nil {
			t.Fatal(err)
		}
	}
	signIn(true, t0.Add(2*time.Hour), "01JD3Y4C8V9M2Q7W5R6T0XZBA1", '1')
	signIn(true, t0.Add(3*time.Hour), "01JD3Y4C8V9M2Q7W5R6T0XZBA2", '2')
	signIn(false, t0.Add(4*time.Hour), "", 0)
	// Ending the sessions does not erase the last sign-in.
	if _, err := s.DeleteOtherSessions(ctx, alice, "", func(auth.Session) bool { return true }, nil); err != nil {
		t.Fatal(err)
	}
	// Two-factor: bob only started an enrolment; alice confirmed one.
	sealed := "v1." + strings.Repeat("A", 48)
	for _, u := range []string{alice, bob} {
		if err := s.SetPendingTOTP(ctx, u, sealed, t0); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.ConfirmTOTP(ctx, alice, sealed, 1, nil, "", t0, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateOIDCLink(ctx, auth.OIDCLink{ID: "01JD3Y4C8V9M2Q7W5R6T0XZBC1", UserID: alice, Issuer: "https://idp.example.com", Subject: "s1", CreatedAt: t0}); err != nil {
		t.Fatal(err)
	}

	sec, err = us.Security(ctx, []string{alice, bob})
	if err != nil {
		t.Fatal(err)
	}
	a := sec[alice]
	if !a.TwoFactorEnabled || !a.SSOLinked {
		t.Errorf("alice: %+v, want two-factor and SSO", a)
	}
	if a.LastSignInAt == nil || !a.LastSignInAt.Equal(t0.Add(3*time.Hour)) || a.LastSignInAt.Location() != time.UTC {
		t.Errorf("alice last sign-in %v, want %v UTC (the latest success)", a.LastSignInAt, t0.Add(3*time.Hour))
	}
	if a.PasswordChangedAt == nil || !a.PasswordChangedAt.Equal(t0.Add(time.Hour)) {
		t.Errorf("alice password changed %v, want %v", a.PasswordChangedAt, t0.Add(time.Hour))
	}
	if b := sec[bob]; b.TwoFactorEnabled || b.SSOLinked || b.LastSignInAt != nil || b.PasswordChangedAt != nil {
		t.Errorf("bob: %+v, want nothing (a pending enrolment is not two-factor)", b)
	}
}
