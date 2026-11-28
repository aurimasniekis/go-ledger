package main

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

// The settings CLI works through the API with a token: list, get, set, reset
// and deployment (ADR-0066 point 24).
func TestSettingsCLIJourney(t *testing.T) {
	c := newCLIFixture(t)

	rc, out, errb := c.run(adminToken, "settings", "list")
	if rc != 0 || !strings.Contains(out, "mcp") || !strings.Contains(out, "logging") || !strings.Contains(out, "applied") {
		t.Fatalf("list: %d %s %s", rc, out, errb)
	}
	var view struct {
		Group      string            `json:"group"`
		Version    int64             `json:"version"`
		Sources    map[string]string `json:"sources"`
		Values     map[string]any    `json:"values"`
		ApplyState struct {
			State string `json:"state"`
		} `json:"apply_state"`
	}
	c.json(adminToken, &view, "settings", "get", "mcp")
	if view.Group != "mcp" || view.Version != 1 || view.Values["burst"] != float64(30) || view.Sources["burst"] != "default" {
		t.Fatalf("get: %+v", view)
	}
	if rc, out, _ = c.run(adminToken, "settings", "get", "mcp"); rc != 0 || !strings.Contains(out, "requests_per_minute") || !strings.Contains(out, "120") {
		t.Errorf("get text: %d %s", rc, out)
	}

	// set: the version is read for the caller; flags and assignments mix freely.
	rc, out, errb = c.run(adminToken, "settings", "set", "mcp", "burst=7", "--version", "1", "requests_per_minute=60", "enabled=true")
	if rc != 0 || !strings.Contains(out, "burst") {
		t.Fatalf("set: %d %s %s", rc, out, errb)
	}
	c.json(adminToken, &view, "settings", "get", "mcp")
	if view.Version != 2 || view.Values["burst"] != float64(7) || view.Values["requests_per_minute"] != float64(60) || view.Sources["burst"] != "api" {
		t.Fatalf("after set: %+v", view)
	}
	// Refusals happen before anything is sent, or are the API's own answer.
	c.fail(adminToken, 1, "no such setting", "settings", "set", "mcp", "nope=1")
	c.fail(adminToken, 1, "expected a whole number", "settings", "set", "mcp", "burst=lots")
	c.fail(adminToken, 1, "expected true or false", "settings", "set", "mcp", "enabled=maybe")
	c.fail(adminToken, 1, "mcp.burst", "settings", "set", "mcp", "burst=0")
	c.fail(adminToken, 1, "version_conflict", "settings", "set", "mcp", "burst=9", "--version", "1")
	c.fail(adminToken, 2, "give at least one", "settings", "set", "mcp")
	c.fail(adminToken, 2, "a settings group is required", "settings", "set")
	c.fail(adminToken, 1, "not_found", "settings", "get", "nosuchgroup")
	// --unset removes the stored value, so the default applies again.
	if rc, _, errb = c.run(adminToken, "settings", "set", "mcp", "--unset", "burst"); rc != 0 {
		t.Fatalf("unset: %d %s", rc, errb)
	}
	c.json(adminToken, &view, "settings", "get", "mcp")
	if view.Values["burst"] != float64(30) || view.Sources["burst"] != "default" || view.Values["requests_per_minute"] != float64(60) {
		t.Errorf("after unset: %+v", view)
	}
	// A sensitive member goes through the gate (S2) and the server's own
	// validation, which names the configuration key.
	c.fail(adminToken, 1, "unknown channel", "settings", "set", "alerts", "channels=log")

	// reset removes every stored member; no version needed.
	if rc, _, errb = c.run(adminToken, "settings", "reset", "mcp"); rc != 0 {
		t.Fatalf("reset: %d %s", rc, errb)
	}
	c.json(adminToken, &view, "settings", "get", "mcp")
	if view.Values["requests_per_minute"] != float64(120) || view.Sources["requests_per_minute"] != "default" {
		t.Errorf("after reset: %+v", view)
	}

	// The deployment view is read-only and never shows a secret.
	rc, out, _ = c.run(adminToken, "settings", "deployment")
	if rc != 0 || !strings.Contains(out, "kek.value") || !strings.Contains(out, "<set>") || strings.Contains(out, settingsSecret) {
		t.Errorf("deployment: %d %s", rc, out)
	}
	var dep []json.RawMessage
	c.json(adminToken, &dep, "settings", "deployment")
	if len(dep) == 0 {
		t.Error("deployment JSON is empty")
	}

	// A read-only user holds no settings grant.
	c.fail(roToken, 1, "forbidden", "settings", "list")
	c.fail(roToken, 1, "forbidden", "settings", "set", "mcp", "burst=5")
}

func TestSettingsHelpNamesTheHostCommands(t *testing.T) {
	var out, errb strings.Builder
	if code := runSettings([]string{"help"}, &out, &errb, opsEnv{}, mgmtEnv{}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	for _, want := range []string{"settings set <group>", "settings show", "reset --host"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("help lacks %q:\n%s", want, out.String())
		}
	}
}

// "ledger config check" shows the stored settings layer and the source of every
// key, and refuses an invalid one naming the host command.
func TestConfigCheckShowsTheStoredLayer(t *testing.T) {
	check := func(dbPath string) (int, string, string) {
		var out, errb strings.Builder
		env := map[string]string{"LEDGER_KEK_VALUE": cmdSentinel, "LEDGER_DATABASE_PATH": dbPath, "LEDGER_MCP_BURST": "11"}
		code := runConfig([]string{"check"}, &out, &errb, testOpts(env, nil))
		if strings.Contains(out.String()+errb.String(), cmdSentinel) {
			t.Fatal("config check printed the key-encryption key")
		}
		return code, out.String(), errb.String()
	}
	// No database yet: a note, not an error, and the file is not created.
	missing := filepath.Join(t.TempDir(), "ledger.db")
	if code, out, errb := check(missing); code != 0 || !strings.Contains(out, "nothing is stored") {
		t.Errorf("no database: %d %s %s", code, out, errb)
	}

	dbPath := newHostDB(t)
	storeGroup(t, dbPath, "mcp", 1, map[string]string{"burst": "7", "requests_per_minute": "60"})
	code, out, errb := check(dbPath)
	if code != 0 ||
		!strings.Contains(out, "mcp.requests_per_minute = 60  [api]") || // the stored layer is in force
		!strings.Contains(out, "mcp.burst = 11  [env LEDGER_MCP_BURST]") || // a pin wins over the stored value
		!strings.Contains(out, "stored settings") || !strings.Contains(out, "burst = 7  [pinned by environment: the stored value is not used]") ||
		!strings.Contains(out, "requests_per_minute = 60") {
		t.Fatalf("check: %d\n%s\n%s", code, out, errb)
	}

	storeGroup(t, dbPath, "rates", 1, map[string]string{"timeout": `"0s"`})
	code, _, errb = check(dbPath)
	if code != 1 || !strings.Contains(errb, "the stored settings are invalid") || !strings.Contains(errb, "rates.timeout") ||
		!strings.Contains(errb, "ledger settings reset rates --host") {
		t.Fatalf("invalid: %d %s", code, errb)
	}
}
