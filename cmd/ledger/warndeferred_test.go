package main

import (
	"bytes"
	"flag"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/config"
)

// loadHost runs the load every host command starts with and returns what it
// warned.
func loadHost(t *testing.T, env opsEnv) (*config.Result, string) {
	t.Helper()
	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	fl := config.RegisterFlags(fs)
	var errb bytes.Buffer
	res, code := loadDBResult(fs, fl, nil, &errb, env)
	if res == nil {
		t.Fatalf("load failed: %d %s", code, errb.String())
	}
	return res, errb.String()
}

func TestWarnDeferredText(t *testing.T) {
	var b bytes.Buffer
	warnDeferred(&b, []config.Problem{{Key: "auth.oidc.issuer", Msg: "is required when auth.oidc.enabled is true"}})
	want := "ledger: warning: the configuration alone leaves these runtime settings invalid; the settings stored through the API must complete them:\n" +
		"  auth.oidc.issuer: is required when auth.oidc.enabled is true\n"
	if b.String() != want {
		t.Errorf("warning:\n%q\nwant\n%q", b.String(), want)
	}
	b.Reset()
	warnDeferred(&b, nil)
	if b.Len() != 0 {
		t.Errorf("no problems warned: %q", b.String())
	}
}

// A host command warns about runtime settings the configuration leaves
// invalid only while the stored layer does not complete them.
func TestHostCommandsWarnOnlyWhenTheStoredLayerDoesNotCompleteTheConfiguration(t *testing.T) {
	dbPath := newHostDB(t)
	env := hostOps(dbPath, map[string]string{"LEDGER_AUTH_OIDC_ENABLED": "true"})
	res, warned := loadHost(t, env)
	if len(res.Deferred) == 0 || !strings.Contains(warned, "warning: the configuration alone leaves") {
		t.Fatalf("nothing stored: deferred %v, warned %q", res.Deferred, warned)
	}
	for _, k := range []string{"auth.oidc.issuer", "auth.oidc.client_id", "auth.oidc.redirect_url"} {
		if !strings.Contains(warned, "  "+k+": ") {
			t.Errorf("the warning does not name %s: %q", k, warned)
		}
	}
	// The environment gives the secret, the stored layer the rest: complete,
	// so no warning (and the secret is never in the text).
	env = hostOps(dbPath, map[string]string{"LEDGER_AUTH_OIDC_ENABLED": "true", "LEDGER_AUTH_OIDC_CLIENT_SECRET": settingsSecret})
	if _, warned = loadHost(t, env); !strings.Contains(warned, "auth.oidc.issuer") || strings.Contains(warned, settingsSecret) {
		t.Fatalf("before the stored layer: %q", warned)
	}
	storeGroup(t, dbPath, "oidc", 1, map[string]string{"issuer": `"https://idp.example.com"`, "client_id": `"ledger"`,
		"redirect_url": `"https://ledger.example.com/api/v1/auth/oidc/callback"`})
	if _, warned = loadHost(t, env); warned != "" {
		t.Errorf("the stored layer completes the configuration, yet: %q", warned)
	}
	// A stored layer that still leaves something invalid keeps the warning.
	dbPath = newHostDB(t)
	storeGroup(t, dbPath, "oidc", 1, map[string]string{"issuer": `"https://idp.example.com"`})
	env = hostOps(dbPath, map[string]string{"LEDGER_AUTH_OIDC_ENABLED": "true", "LEDGER_AUTH_OIDC_CLIENT_SECRET": settingsSecret})
	if _, warned = loadHost(t, env); !strings.Contains(warned, "auth.oidc.client_id") || strings.Contains(warned, settingsSecret) {
		t.Errorf("an incomplete stored layer: %q", warned)
	}
}
