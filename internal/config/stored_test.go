package config

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func raw(s string) json.RawMessage { return json.RawMessage(s) }

func TestSourceLayers(t *testing.T) {
	for src, want := range map[string]string{
		"default": LayerDefault, "api": LayerAPI, "yaml": LayerYAML, "env LEDGER_X": LayerEnvironment,
		"dotenv LEDGER_X": LayerDotenv, "flag --x": LayerFlag, "file /run/secret": LayerFile, "": LayerDefault,
	} {
		if got := Layer(src); got != want {
			t.Errorf("Layer(%q) = %q, want %q", src, got, want)
		}
		pinned := want != LayerDefault && want != LayerAPI
		if Pinned(src) != pinned {
			t.Errorf("Pinned(%q) = %v, want %v", src, !pinned, pinned)
		}
	}
}

// A value from the .env file is labelled dotenv, one from the real
// environment env, so a pin names its layer (ADR-0066 point 5).
func TestDotenvSourceIsSplitFromEnvironment(t *testing.T) {
	res, err := load(t, okEnv(env{"LEDGER_MCP_BURST": "5"}), files{".env": "LEDGER_HTTP_LISTEN=:4444\nLEDGER_MCP_BURST=6\n"}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Sources["http.listen"]; got != "dotenv LEDGER_HTTP_LISTEN" {
		t.Errorf("http.listen source = %q, want dotenv LEDGER_HTTP_LISTEN", got)
	}
	if got := res.Sources["mcp.burst"]; got != "env LEDGER_MCP_BURST" || res.Config.MCP.Burst != 5 {
		t.Errorf("mcp.burst = %d from %q, want 5 from the real environment", res.Config.MCP.Burst, got)
	}
	if strings.Join(res.EnvLoaded, ",") != "LEDGER_HTTP_LISTEN" {
		t.Errorf("EnvLoaded = %v, want only LEDGER_HTTP_LISTEN", res.EnvLoaded)
	}
}

func TestStoredLayerPrecedence(t *testing.T) {
	stored := map[string]json.RawMessage{"mcp.burst": raw("7"), "log.level": raw(`"debug"`), "banking.refresh.interval": raw(`"90m"`)}
	cases := []struct {
		name   string
		e      env
		f      files
		flags  map[string]string
		burst  int
		source string
	}{
		{"stored over default", okEnv(nil), nil, nil, 7, "api"},
		{"yaml over stored", okEnv(nil), files{"c.yaml": "mcp:\n  burst: 8\n"}, nil, 8, "yaml"},
		{"dotenv over stored", okEnv(nil), files{".env": "LEDGER_MCP_BURST=9\n"}, nil, 9, "dotenv LEDGER_MCP_BURST"},
		{"env over stored", okEnv(env{"LEDGER_MCP_BURST": "10"}), nil, nil, 10, "env LEDGER_MCP_BURST"},
		{"flag over stored", okEnv(nil), nil, map[string]string{"mcp.burst": "11"}, 11, "flag --mcp.burst"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := ""
			if _, ok := tc.f["c.yaml"]; ok {
				path = "c.yaml"
			}
			res, err := Load(Options{ConfigPath: path, Flags: tc.flags, LookupEnv: tc.e.lookup, ReadFile: tc.f.read, Stored: stored})
			if err != nil {
				t.Fatal(err)
			}
			if res.Config.MCP.Burst != tc.burst || res.Sources["mcp.burst"] != tc.source {
				t.Errorf("mcp.burst = %d from %q, want %d from %q", res.Config.MCP.Burst, res.Sources["mcp.burst"], tc.burst, tc.source)
			}
			if res.Config.Log.Level != "debug" || res.Sources["log.level"] != "api" {
				t.Errorf("log.level = %q from %q, want debug from api", res.Config.Log.Level, res.Sources["log.level"])
			}
			if res.Config.Banking.Refresh.Interval != 90*time.Minute {
				t.Errorf("banking.refresh.interval = %v, want 1h30m", res.Config.Banking.Refresh.Interval)
			}
		})
	}
}

// The write path's WithStored gives exactly what loading with the stored
// layer gives.
func TestWithStoredMatchesLoad(t *testing.T) {
	e, f := okEnv(env{"LEDGER_MCP_BURST": "4"}), files{"c.yaml": "log:\n  level: warn\n"}
	stored := map[string]json.RawMessage{"mcp.burst": raw("7"), "log.level": raw(`"debug"`), "mcp.requests_per_minute": raw("60"),
		"auth.oidc.scopes": raw(`["openid","email"]`)}
	direct, err := Load(Options{ConfigPath: "c.yaml", LookupEnv: e.lookup, ReadFile: f.read, Stored: stored})
	if err != nil {
		t.Fatal(err)
	}
	base, err := Load(Options{ConfigPath: "c.yaml", LookupEnv: e.lookup, ReadFile: f.read})
	if err != nil {
		t.Fatal(err)
	}
	layered, err := base.WithStored(stored)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(direct.Config, layered.Config) {
		t.Errorf("configs differ:\nload:        %+v\nwith stored: %+v", direct.Config.MCP, layered.Config.MCP)
	}
	if !reflect.DeepEqual(direct.Sources, layered.Sources) {
		t.Errorf("sources differ")
	}
	if base.Config.MCP.RequestsPerMinute != 120 || base.Sources["mcp.requests_per_minute"] != "default" {
		t.Errorf("WithStored changed its receiver: %d from %q", base.Config.MCP.RequestsPerMinute, base.Sources["mcp.requests_per_minute"])
	}
	// Removing a stored value falls back to the default; the pins stay.
	again, err := layered.WithStored(map[string]json.RawMessage{"mcp.burst": raw("7")})
	if err != nil {
		t.Fatal(err)
	}
	if again.Config.MCP.RequestsPerMinute != 120 || again.Sources["mcp.requests_per_minute"] != "default" {
		t.Errorf("mcp.requests_per_minute = %d from %q, want the default", again.Config.MCP.RequestsPerMinute, again.Sources["mcp.requests_per_minute"])
	}
	if again.Config.MCP.Burst != 4 || again.Sources["mcp.burst"] != "env LEDGER_MCP_BURST" {
		t.Errorf("pinned mcp.burst = %d from %q, want 4 from the environment", again.Config.MCP.Burst, again.Sources["mcp.burst"])
	}
	if again.Config.Log.Level != "warn" || len(again.Config.Auth.OIDC.Scopes) != 3 {
		t.Errorf("log.level = %q, scopes = %v; want the YAML level and the default scopes", again.Config.Log.Level, again.Config.Auth.OIDC.Scopes)
	}
}

// The whole would-be configuration is validated, cross-field rules and pinned
// values included (ADR-0066 point 10).
func TestWithStoredValidatesTheWholeConfiguration(t *testing.T) {
	e, f := okEnv(nil), files{"c.yaml": "auth:\n  session:\n    absolute_timeout: 1h\n"}
	base, err := Load(Options{ConfigPath: "c.yaml", LookupEnv: e.lookup, ReadFile: f.read})
	if err != nil {
		t.Fatal(err)
	}
	_, err = base.WithStored(map[string]json.RawMessage{"auth.session.idle_timeout": raw(`"2h"`), "mcp.burst": raw("0")})
	got := problems(t, err)
	wantProblem(t, got, "api", "auth.session.idle_timeout", "must not exceed auth.session.absolute_timeout")
	wantProblem(t, got, "api", "mcp.burst")
	_, err = base.WithStored(map[string]json.RawMessage{"rates.stale_after": raw(`"24h"`), "rates.refresh_interval": raw(`"48h"`)})
	wantProblem(t, problems(t, err), "rates.refresh_interval")
}

func TestStoredValuesAreTyped(t *testing.T) {
	cases := []struct{ key, value, want string }{
		{"mcp.burst", `"7"`, "expected an integer, got a string"},
		{"mcp.burst", "7.5", "not a whole number"},
		{"mcp.enabled", `"true"`, "expected a boolean"},
		{"banking.refresh.interval", "60", "expected a duration"},
		{"banking.refresh.interval", `"6"`, "invalid duration"},
		{"auth.oidc.scopes", `"openid"`, "expected a list of strings"},
		{"auth.oidc.scopes", `["openid", 1]`, "an item that is a number"},
		{"log.level", `"loud"`, "must be one of debug, info, warn, error"},
		{"log.level", `"info" "warn"`, "more than one JSON value"},
		{"log.level", "{", "invalid JSON"},
		{"log.level", "null", "got null"},
	}
	for _, tc := range cases {
		if _, err := NormalizeStored(tc.key, raw(tc.value)); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("NormalizeStored(%s, %s) = %v, want an error with %q", tc.key, tc.value, err, tc.want)
		}
	}
	for key, pair := range map[string][2]string{
		"banking.refresh.interval": {`"90m"`, `"1h30m0s"`},
		"mcp.burst":                {"7", "7"},
		"auth.oidc.scopes":         {"[]", "[]"},
		"log.level":                {`"warn"`, `"warn"`},
	} {
		got, err := NormalizeStored(key, raw(pair[0]))
		if err != nil || string(got) != pair[1] {
			t.Errorf("NormalizeStored(%s, %s) = %s, %v; want %s", key, pair[0], got, err, pair[1])
		}
	}
	if _, err := NormalizeStored("no.such.key", raw("1")); err == nil {
		t.Error("an unknown key was accepted")
	}
}

// A secret never enters the stored layer, and the refusal never repeats it.
func TestStoredLayerRefusesSecrets(t *testing.T) {
	value := raw(`"` + sentinel + `"`)
	if _, err := NormalizeStored("auth.oidc.client_secret", value); err == nil || strings.Contains(err.Error(), sentinel) {
		t.Errorf("NormalizeStored(secret) = %v, want a refusal without the value", err)
	}
	_, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	e := okEnv(nil)
	_, err = Load(Options{LookupEnv: e.lookup, ReadFile: files{}.read, Stored: map[string]json.RawMessage{
		"auth.oidc.client_secret": value, "no.such": raw("1"), "log.level": raw(`"loud"`)}})
	got := problems(t, err)
	wantProblem(t, got, "auth.oidc.client_secret", "secret is not kept")
	wantProblem(t, got, "no.such", "no such key")
	wantProblem(t, got, "log.level", "stored value")
	if strings.Contains(err.Error(), sentinel) {
		t.Error("the error repeats the secret")
	}
}

func TestCloneCopiesLists(t *testing.T) {
	var c Config
	c.Auth.OIDC.Scopes = []string{"openid"}
	d := c.Clone()
	d.Auth.OIDC.Scopes[0] = "changed"
	if c.Auth.OIDC.Scopes[0] != "openid" {
		t.Error("Clone shares a list with its original")
	}
}

// Stored integration secrets (ADR-0066 points 12 and 13): applied with source
// api unless the environment, the .env file or a *_file key pins them; an
// unreadable one has no value and its validation problems are set aside
// instead of failing.
func TestStoredSecrets(t *testing.T) {
	const key = "auth.oidc.client_secret"
	res, err := load(t, okEnv(env{}), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	got, err := res.WithStoredLayer(nil, StoredSecrets{Values: map[string]string{key: "stored-secret"}})
	if err != nil || got.Config.Auth.OIDC.ClientSecret != "stored-secret" || got.Sources[key] != LayerAPI {
		t.Fatalf("stored secret: %v %q", err, got.Sources[key])
	}
	if res.Config.Auth.OIDC.ClientSecret != "" {
		t.Error("WithStoredLayer changed its receiver")
	}
	// Every configured source pins it.
	for name, c := range map[string]struct {
		e     env
		f     files
		layer string
	}{
		"environment": {env{"LEDGER_AUTH_OIDC_CLIENT_SECRET": "env-secret"}, nil, LayerEnvironment},
		"dotenv":      {env{}, files{".env": "LEDGER_AUTH_OIDC_CLIENT_SECRET=dotenv-secret\n"}, LayerDotenv},
		"file":        {env{"LEDGER_AUTH_OIDC_CLIENT_SECRET_FILE": "/run/s"}, files{"/run/s": "file-secret\n"}, LayerFile},
	} {
		base, err := load(t, okEnv(c.e), c.f, nil, "")
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		want := base.Config.Auth.OIDC.ClientSecret
		got, err := base.WithStoredLayer(nil, StoredSecrets{Values: map[string]string{key: "stored-secret"}})
		if err != nil || got.Config.Auth.OIDC.ClientSecret != want || want == "" || Layer(got.Sources[key]) != c.layer || !Pinned(got.Sources[key]) {
			t.Errorf("%s: %v value kept %v source %q", name, err, got != nil && got.Config.Auth.OIDC.ClientSecret == want, got.Sources[key])
		}
	}
	// Unreadable, with OIDC enabled by the stored layer: no value, source
	// api, the "required" problem set aside.
	stored := map[string]json.RawMessage{
		"auth.oidc.enabled": raw("true"), "auth.oidc.issuer": raw(`"https://id.example.com"`), "auth.oidc.client_id": raw(`"ledger"`),
		"auth.oidc.redirect_url": raw(`"https://ledger.example.com/api/v1/auth/oidc/callback"`),
	}
	if _, err := res.WithStoredLayer(stored, StoredSecrets{}); err == nil || !strings.Contains(err.Error(), key) {
		t.Fatalf("enabled OIDC without a secret: %v", err)
	}
	got, err = res.WithStoredLayer(stored, StoredSecrets{Unreadable: []string{key}})
	if err != nil || got.Config.Auth.OIDC.ClientSecret != "" || got.Sources[key] != LayerAPI || len(got.Unreadable) != 1 || got.Unreadable[0].Key != key {
		t.Fatalf("unreadable: %v %+v", err, got)
	}
	// Names that are not secrets are refused.
	if _, err := res.WithStoredLayer(nil, StoredSecrets{Values: map[string]string{"auth.oidc.issuer": "x"}, Unreadable: []string{"nope"}}); err == nil ||
		!strings.Contains(err.Error(), "auth.oidc.issuer") || !strings.Contains(err.Error(), "nope") {
		t.Errorf("non-secret names: %v", err)
	}
}

// Options.Defer keeps the validation problems of the named keys out of Load's
// error, for the stored layer to resolve: OIDC enabled in the environment
// with its client secret stored through the API (the S2 known limit, task
// S5). A value that does not parse, and a problem of a key Defer does not
// name, still fail Load; WithStoredLayer validates the whole again.
func TestDeferredValidation(t *testing.T) {
	const key = "auth.oidc.client_secret"
	e := okEnv(env{"LEDGER_AUTH_OIDC_ENABLED": "true", "LEDGER_AUTH_OIDC_ISSUER": "https://id.example.com", "LEDGER_AUTH_OIDC_CLIENT_ID": "ledger",
		"LEDGER_AUTH_OIDC_REDIRECT_URL": "https://ledger.example.com/api/v1/auth/oidc/callback"})
	if _, err := load(t, e, nil, nil, ""); err == nil || !strings.Contains(err.Error(), key) {
		t.Fatalf("without Defer: %v", err)
	}
	runtime := func(k string) bool { return strings.HasPrefix(k, "auth.") }
	res, err := Load(Options{LookupEnv: e.lookup, ReadFile: files{}.read, Defer: runtime})
	if err != nil {
		t.Fatalf("with Defer: %v", err)
	}
	if len(res.Deferred) != 1 || res.Deferred[0].Key != key {
		t.Fatalf("deferred %+v", res.Deferred)
	}
	got, err := res.WithStoredLayer(nil, StoredSecrets{Values: map[string]string{key: "stored-secret"}})
	if err != nil || got.Config.Auth.OIDC.ClientSecret != "stored-secret" || len(got.Deferred) != 0 {
		t.Fatalf("with the stored secret: %v", err)
	}
	if _, err := res.WithStoredLayer(nil, StoredSecrets{}); err == nil || !strings.Contains(err.Error(), key) {
		t.Fatalf("still missing after the stored layer: %v", err)
	}
	// Parse errors and keys Defer does not name still fail.
	bad := okEnv(env{"LEDGER_AUTH_OIDC_ENABLED": "maybe", "LEDGER_HTTP_LISTEN": "nonsense"})
	_, err = Load(Options{LookupEnv: bad.lookup, ReadFile: files{}.read, Defer: runtime})
	if err == nil || !strings.Contains(err.Error(), "auth.oidc.enabled") || !strings.Contains(err.Error(), "http.listen") {
		t.Fatalf("parse and deployment problems: %v", err)
	}
}
