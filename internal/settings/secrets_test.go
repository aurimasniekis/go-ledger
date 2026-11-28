package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// oidcOn is a patch that enables OIDC through the API with every member it
// needs besides the client secret, plus the extra members given.
func oidcOn(kv ...string) map[string]json.RawMessage {
	return patch(append([]string{"enabled", "true", "issuer", `"https://id.example.com"`, "client_id", `"ledger"`,
		"redirect_url", `"https://ledger.example.com/api/v1/auth/oidc/callback"`}, kv...)...)
}

// A secret written through the service is sealed (never stored plain), bound
// to its row, in force with source api, bumps the group's version, is
// audited by name only and is cleared with null.
func TestSecretIsSealedAppliedAndCleared(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	var redacted []string
	s, err := Open(ctx, baseConfig(t, env{}, ""), st, Options{Now: func() time.Time { return t0 }, KEK: "k-" + sentinel,
		Redact: func(v ...string) { redacted = append(redacted, v...) }})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := s.Update(ctx, admin, "oidc", 1, patch("client_secret", `"`+sentinel+`"`))
	if err != nil {
		t.Fatal(err)
	}
	if v, err := snap.Secret("auth.oidc.client_secret"); err != nil || v != sentinel || snap.Config().Auth.OIDC.ClientSecret != sentinel {
		t.Errorf("effective secret: %q %v", v, err)
	}
	info := snap.SecretInfo("auth.oidc.client_secret")
	if !info.Set || info.Source != "api" || !info.SetAt.Equal(t0) || info.Unreadable || snap.Group("oidc").Version != 2 {
		t.Errorf("info = %+v, version %d", info, snap.Group("oidc").Version)
	}
	if len(redacted) != 1 || redacted[0] != sentinel {
		t.Errorf("the secret was not registered with the redactor: %d values", len(redacted))
	}
	row := st.rows["oidc"]
	sealed := row.Secrets["client_secret"].Sealed
	if !strings.HasPrefix(sealed, "v1.") || strings.Contains(sealed, sentinel) || len(row.Values) != 0 {
		t.Fatalf("stored row: values %v, sealed prefix %q", row.Values, sealed[:min(3, len(sealed))])
	}
	// The sealed value opens only with the integration key of its owner
	// type and its own row: not with another purpose, not as another row.
	own, _ := auth.NewKEKSealer("k-"+sentinel, reg.SecretPurpose(reg.OwnerSettingGroup))
	if pt, err := own.Open(sealed, []byte("setting_group|oidc|client_secret")); err != nil || string(pt) != sentinel {
		t.Errorf("own row: %v", err)
	}
	if _, err := own.Open(sealed, []byte("setting_group|pulse|client_secret")); !errors.Is(err, auth.ErrUnsealable) {
		t.Errorf("another owner opened it: %v", err)
	}
	for _, purpose := range []string{auth.TOTPPurpose, reg.SecretPurpose(reg.OwnerDecisionProvider), reg.SecretPurpose(reg.OwnerBankApplication)} {
		other, _ := auth.NewKEKSealer("k-"+sentinel, purpose)
		if _, err := other.Open(sealed, []byte("setting_group|oidc|client_secret")); !errors.Is(err, auth.ErrUnsealable) {
			t.Errorf("purpose %q opened it: %v", purpose, err)
		}
	}
	if len(st.events) != 1 || st.events[0].Action != audit.IntegrationSecretSet ||
		fmt.Sprint(st.events[0].Details) != "map[owner:oidc owner_type:setting_group secret:client_secret]" {
		t.Errorf("audit = %+v", st.events)
	}
	// Writing it again is a change (a secret is never compared).
	if snap, err = s.Update(ctx, admin, "oidc", 2, patch("client_secret", `"`+sentinel+`"`)); err != nil || snap.Group("oidc").Version != 3 || len(st.events) != 2 {
		t.Errorf("rewrite: %v version %d events %d", err, snap.Group("oidc").Version, len(st.events))
	}
	// null clears it; clearing nothing changes nothing.
	snap, err = s.Update(ctx, admin, "oidc", 3, patch("client_secret", "null"))
	if err != nil || snap.SecretInfo("auth.oidc.client_secret").Set || snap.Config().Auth.OIDC.ClientSecret != "" || len(st.rows["oidc"].Secrets) != 0 {
		t.Fatalf("clear: %v %+v", err, snap.SecretInfo("auth.oidc.client_secret"))
	}
	if last := st.events[len(st.events)-1]; last.Action != audit.IntegrationSecretCleared || last.Details["secret"] != "client_secret" {
		t.Errorf("clear audit = %+v", last)
	}
	if snap, err = s.Update(ctx, admin, "oidc", 4, patch("client_secret", "null")); err != nil || snap.Group("oidc").Version != 4 || len(st.events) != 3 {
		t.Errorf("clearing nothing: %v version %d", err, snap.Group("oidc").Version)
	}
	for _, e := range st.events {
		if strings.Contains(fmt.Sprint(e), sentinel) {
			t.Errorf("an audit event carries the secret: %v", e)
		}
	}
}

func TestSecretWritesAreValidated(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := open(t, baseConfig(t, env{"LEDGER_AUTH_OIDC_CLIENT_SECRET": "configured-" + sentinel}, ""), st)
	for _, c := range []struct{ body, want string }{
		{`""`, "must not be empty"},
		{"42", "expected a string"},
		{`"` + strings.Repeat("x", maxSecretBytes+1) + `"`, "longer than 64 KiB"},
	} {
		_, err := s.Update(ctx, admin, "oidc", 1, patch("client_secret", c.body))
		var ve *reg.ValidationError
		if !errors.As(err, &ve) || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%.20s: %v", c.body, err)
		}
	}
	// The environment pins it: 409 naming the key and the layer, never the value.
	_, err := s.Update(ctx, admin, "oidc", 1, patch("client_secret", `"`+sentinel+`"`))
	var pe *reg.PinnedError
	if !errors.As(err, &pe) || pe.Keys[0].Key != "auth.oidc.client_secret" || pe.Keys[0].Layer != "environment" || strings.Contains(err.Error(), sentinel) {
		t.Errorf("pinned: %v", err)
	}
	if _, err := s.Update(ctx, admin, "oidc", 1, patch("client_secret", "null")); !errors.As(err, &pe) {
		t.Errorf("clearing a pinned secret: %v", err)
	}
	// The view names the pin; the value stays out of it.
	v, err := s.View("oidc", nil)
	if err != nil || v.Sources["client_secret"] != "environment" || !strings.Contains(fmt.Sprint(v.Pinned), "client_secret") || strings.Contains(fmt.Sprint(v), sentinel) {
		t.Errorf("view: %+v %v", v, err)
	}
	if len(st.rows) != 0 || len(st.events) != 0 {
		t.Errorf("a refused write was stored: %v %v", st.rows, st.events)
	}
}

// A stored secret that does not open (the KEK changed) is reported, never
// skipped: startup goes on, the group's apply state is failed, an operation
// that needs it gets *SecretUnreadableError, and nothing falls back silently.
func TestUnreadableSecretIsReported(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	first, err := Open(ctx, baseConfig(t, env{}, ""), st, Options{Now: func() time.Time { return t0 }, KEK: "first-" + sentinel})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.Update(ctx, admin, "oidc", 1, oidcOn("client_secret", `"`+sentinel+`"`)); err != nil {
		t.Fatal(err)
	}
	// Enabled OIDC with the stored secret opens with the first key ...
	if _, err := Open(ctx, baseConfig(t, env{}, ""), st, Options{KEK: "first-" + sentinel}); err != nil {
		t.Fatalf("with the first key: %v", err)
	}
	// ... and still starts with another one.
	s, err := Open(ctx, baseConfig(t, env{}, ""), st, Options{Now: func() time.Time { return t0 }, KEK: "second-" + sentinel})
	if err != nil {
		t.Fatalf("an unreadable secret stopped startup: %v", err)
	}
	snap := s.Snapshot()
	info := snap.SecretInfo("auth.oidc.client_secret")
	if !info.Set || !info.Unreadable || info.Source != "api" {
		t.Errorf("info = %+v", info)
	}
	var ue *reg.SecretUnreadableError
	if _, err := snap.Secret("auth.oidc.client_secret"); !errors.As(err, &ue) || ue.Key != "auth.oidc.client_secret" {
		t.Errorf("Secret: %v", err)
	}
	if snap.Config().Auth.OIDC.ClientSecret != "" {
		t.Error("an unreadable secret has a value")
	}
	if as := s.ApplyState("oidc"); as.State != Failed || as.Code != CodeSecretUnreadable {
		t.Errorf("apply state = %+v", as)
	}
	// A write to the group that needs the secret is refused with nothing changed.
	_, err = s.Update(ctx, admin, "oidc", 2, patch("name", `"Other"`))
	if !errors.As(err, &ue) || strings.Contains(err.Error(), sentinel) || st.rows["oidc"].Version != 2 {
		t.Errorf("write needing the secret: %v", err)
	}
	// Other groups are not affected, and replacing the secret repairs it.
	if _, err := s.Update(ctx, admin, "mcp", 1, patch("burst", "3")); err != nil {
		t.Errorf("another group: %v", err)
	}
	snap, err = s.Update(ctx, admin, "oidc", 2, patch("client_secret", `"new-`+sentinel+`"`))
	if err != nil {
		t.Fatalf("replace: %v", err)
	}
	if info := snap.SecretInfo("auth.oidc.client_secret"); info.Unreadable || snap.Config().Auth.OIDC.ClientSecret != "new-"+sentinel {
		t.Errorf("after replacing: %+v", info)
	}
	// Clearing the unreadable secret makes it a plain missing value again.
	s3, err := Open(ctx, baseConfig(t, env{}, ""), st, Options{KEK: "third-" + sentinel})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s3.Update(ctx, admin, "oidc", 3, patch("client_secret", "null"))
	var ve *reg.ValidationError
	if !errors.As(err, &ve) || ve.Fields[0].Field != "auth.oidc.client_secret" {
		t.Errorf("clearing the needed secret: %v", err)
	}
	// Once OIDC is off nothing needs it: a write to the group goes through.
	if _, err := s3.Update(ctx, admin, "oidc", 3, patch("enabled", "false")); err != nil {
		t.Errorf("turning OIDC off: %v", err)
	}
	if _, err := s3.Update(ctx, admin, "oidc", 4, patch("clock_skew", `"30s"`)); err != nil {
		t.Errorf("write not needing the secret: %v", err)
	}
}

// A pinned secret keeps its configured value: a stored one is kept but not
// used, and its source is the pinning layer (ADR-0066 point 13).
func TestPinnedSecretWinsOverStored(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := open(t, baseConfig(t, env{}, ""), st)
	if _, err := s.Update(ctx, admin, "oidc", 1, patch("client_secret", `"stored-`+sentinel+`"`)); err != nil {
		t.Fatal(err)
	}
	pinned := open(t, baseConfig(t, env{"LEDGER_AUTH_OIDC_CLIENT_SECRET": "env-" + sentinel}, ""), st)
	snap := pinned.Snapshot()
	if v, _ := snap.Secret("auth.oidc.client_secret"); v != "env-"+sentinel {
		t.Errorf("effective secret is not the pinned one")
	}
	if info := snap.SecretInfo("auth.oidc.client_secret"); info.Source != "environment" || !info.SetAt.IsZero() {
		t.Errorf("info = %+v", info)
	}
	// A reset keeps the stored secret of a pinned member.
	if _, err := pinned.Reset(ctx, admin, "oidc", 2); err != nil {
		t.Fatal(err)
	}
	if len(st.rows["oidc"].Secrets) != 1 {
		t.Error("a reset removed a pinned member's stored secret")
	}
	// Unpinned again, a reset clears it, through the check.
	free := open(t, baseConfig(t, env{}, ""), st)
	var seen []string
	_, err := free.ResetChecked(ctx, admin, "oidc", 2, func(removed []reg.Member) error {
		for _, m := range removed {
			seen = append(seen, m.Name)
		}
		return errors.New("gate refused")
	})
	if err == nil || fmt.Sprint(seen) != "[client_secret]" || len(st.rows["oidc"].Secrets) != 1 {
		t.Fatalf("checked reset: %v %v", err, seen)
	}
	if _, err := free.ResetChecked(ctx, admin, "oidc", 2, func([]reg.Member) error { return nil }); err != nil || len(st.rows["oidc"].Secrets) != 0 {
		t.Errorf("reset: %v %v", err, st.rows["oidc"].Secrets)
	}
	if last := st.events[len(st.events)-1]; last.Action != audit.IntegrationSecretCleared {
		t.Errorf("reset audit = %+v", last)
	}
}

// A secret change notifies the group's subscribers (no value is compared).
func TestSecretChangeNotifiesSubscribers(t *testing.T) {
	ctx := context.Background()
	s := open(t, baseConfig(t, env{}, ""), newMemStore())
	calls := 0
	defer s.Subscribe(func(context.Context, *Snapshot) error { calls++; return nil }, "oidc")()
	if _, err := s.Update(ctx, admin, "oidc", 1, patch("client_secret", `"a-`+sentinel+`"`)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Update(ctx, admin, "oidc", 2, patch("client_secret", `"b-`+sentinel+`"`)); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Errorf("subscriber ran %d times, want 2", calls)
	}
}
