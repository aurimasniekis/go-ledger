package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/reporting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
)

// hostOps is the environment of a host command on the database at dbPath.
func hostOps(dbPath string, extra map[string]string) opsEnv {
	env := map[string]string{"LEDGER_KEK_VALUE": cmdSentinel, "LEDGER_DATABASE_PATH": dbPath}
	for k, v := range extra {
		env[k] = v
	}
	return opsEnv{Options: testOpts(env, nil), Now: func() time.Time { return time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC) }}
}

// runHost runs "ledger settings <args>" as ledger's entry point routes it
// (host commands never need a token).
func runHost(t *testing.T, env opsEnv, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := runSettings(args, &out, &errb, env, mgmtEnv{Getenv: func(string) string { return "" }})
	for _, s := range []string{out.String(), errb.String()} {
		if strings.Contains(s, cmdSentinel) {
			t.Fatalf("the key-encryption key was printed: %q", s)
		}
	}
	return code, out.String(), errb.String()
}

// storeGroup writes a stored settings row as it would be found after an
// upgrade, whatever its values (the store does not validate them).
func storeGroup(t *testing.T, dbPath, group string, version int64, values map[string]string) {
	t.Helper()
	withDB(t, dbPath, func(db *store.DB) {
		st := settingsstore.New(db, store.NewAuditLog(db), nil, nil)
		doc := map[string]json.RawMessage{}
		for k, v := range values {
			doc[k] = json.RawMessage(v)
		}
		_, err := st.Write(context.Background(), group, version, func(domsettings.Stored) (domsettings.Change, error) {
			return domsettings.Change{Values: doc, Events: []audit.Event{{Action: audit.SettingsUpdated, Actor: audit.System,
				Details: map[string]string{"group": group, "fields": "test"}}}}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
	})
}

// auditDetails returns the actor kind and details of every audit entry of an action.
func auditDetails(t *testing.T, dbPath, action string) []string {
	t.Helper()
	var out []string
	withDB(t, dbPath, func(db *store.DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, "SELECT actor_kind, target_type, target_id, details FROM audit_log WHERE action = ? ORDER BY id", action)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var a, tt, ti, d string
				if err := rows.Scan(&a, &tt, &ti, &d); err != nil {
					return err
				}
				out = append(out, a+" "+tt+" "+ti+" "+d)
			}
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
	})
	return out
}

func newHostDB(t *testing.T) string {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	startServe(t, dbPath, nil, hostIs("UTC")).stop(t)
	return dbPath
}

func TestHostSettingsShow(t *testing.T) {
	// Without a database nothing is created.
	missing := filepath.Join(t.TempDir(), "none", "ledger.db")
	if code, _, errb := runHost(t, hostOps(missing, nil), "show"); code != 1 || !strings.Contains(errb, "no database") {
		t.Errorf("missing database: %d %s", code, errb)
	}

	dbPath := newHostDB(t)
	code, out, errb := runHost(t, hostOps(dbPath, nil), "show")
	if code != 0 || !strings.Contains(out, "nothing is stored") {
		t.Fatalf("empty: %d %s %s", code, out, errb)
	}

	storeGroup(t, dbPath, "mcp", 1, map[string]string{"burst": "7", "requests_per_minute": "60"})
	storeGroup(t, dbPath, "logging", 1, map[string]string{"level": `"warn"`})
	code, out, errb = runHost(t, hostOps(dbPath, nil), "show")
	if code != 0 || !strings.Contains(out, "mcp  (version 2") || !strings.Contains(out, "burst = 7") || !strings.Contains(out, "level = \"warn\"") {
		t.Fatalf("show all: %d %s %s", code, out, errb)
	}
	// One group, and a pin noted: the environment wins over the stored value.
	code, out, _ = runHost(t, hostOps(dbPath, map[string]string{"LEDGER_MCP_BURST": "9"}), "show", "mcp")
	if code != 0 || strings.Contains(out, "level =") || !strings.Contains(out, "burst = 7  [pinned by environment: the stored value is not used]") {
		t.Fatalf("show mcp: %d %s", code, out)
	}
	if code, out, _ = runHost(t, hostOps(dbPath, nil), "show", "rates"); code != 0 || !strings.Contains(out, "nothing stored for group rates") {
		t.Errorf("show rates: %d %s", code, out)
	}

	// Every show is audited with actor system, naming the group, not a value.
	got := auditDetails(t, dbPath, "settings.shown")
	want := []string{"system setting_group * {\"group\":\"*\"}", "system setting_group * {\"group\":\"*\"}", "system setting_group mcp {\"group\":\"mcp\"}", "system setting_group rates {\"group\":\"rates\"}"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("audit: %q, want %q", got, want)
	}
}

// A stopped server is needed: the instance lock refuses a host command while
// ledger serve holds the database.
func TestHostSettingsNeedTheServerStopped(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	s := startServe(t, dbPath, nil, hostIs("UTC"))
	defer s.stop(t)
	for _, args := range [][]string{{"show"}, {"reset", "--host", "mcp"}} {
		if code, _, errb := runHost(t, hostOps(dbPath, nil), args...); code != 1 || !strings.Contains(errb, "stop it first") {
			t.Errorf("%v: %d %s", args, code, errb)
		}
	}
}

// The recovery path of ADR-0066 point 11: an invalid stored layer stops
// ledger serve with a message that names the host command, the command exists
// and works, and the server then starts.
func TestInvalidStoredSettingsRecoverWithTheHostCommand(t *testing.T) {
	dbPath := newHostDB(t)
	storeGroup(t, dbPath, "mcp", 1, map[string]string{"burst": "0", "requests_per_minute": "60"})
	storeGroup(t, dbPath, "logging", 1, map[string]string{"level": `"warn"`})

	serveOnce := func() (int, string) {
		logs := &syncBuffer{}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		started := make(chan struct{}, 1)
		done := make(chan int, 1)
		go func() {
			env := map[string]string{"LEDGER_KEK_VALUE": cmdSentinel, "LEDGER_DATABASE_PATH": dbPath}
			done <- runServe(ctx, []string{"--http.listen=127.0.0.1:0", "--http.management_listen="}, logs, serveEnv{
				Options: testOpts(env, nil), Reporting: reporting.Options{HostZoneName: hostIs("UTC")},
				Listening: func(net.Addr) { started <- struct{}{} },
			})
		}()
		select {
		case code := <-done:
			return code, logs.String()
		case <-started:
			cancel()
			return <-done, logs.String()
		case <-time.After(10 * time.Second):
			t.Fatal("serve neither started nor stopped")
			return 0, ""
		}
	}
	code, logs := serveOnce()
	if code != 1 || !strings.Contains(logs, "invalid stored settings") || !strings.Contains(logs, "mcp.burst") ||
		!strings.Contains(logs, "ledger settings reset mcp --host") || !strings.Contains(logs, "ledger settings show") {
		t.Fatalf("serve: exit %d, logs:\n%s", code, logs)
	}
	if strings.Contains(logs, "ledger settings reset logging") {
		t.Errorf("the message names a group that is fine:\n%s", logs)
	}

	// show says the same, with exit 1.
	code, out, errb := runHost(t, hostOps(dbPath, nil), "show")
	if code != 1 || !strings.Contains(out, "burst = 0  [invalid:") || !strings.Contains(errb, "ledger settings reset mcp --host") {
		t.Fatalf("show: %d\n%s\n%s", code, out, errb)
	}

	// Naming a key that holds nothing changes nothing.
	if code, _, errb = runHost(t, hostOps(dbPath, nil), "reset", "--host", "--key", "nope", "mcp"); code != 1 || !strings.Contains(errb, "nothing changed") {
		t.Errorf("reset --key nope: %d %s", code, errb)
	}
	// Reset only the bad key (by configuration key): the rest stays.
	code, out, errb = runHost(t, hostOps(dbPath, nil), "reset", "mcp", "--host", "--key", "mcp.burst")
	if code != 0 || !strings.Contains(out, "removed the stored value of burst") || !strings.Contains(out, "the stored settings are valid") {
		t.Fatalf("reset: %d\n%s\n%s", code, out, errb)
	}
	if _, out, _ = runHost(t, hostOps(dbPath, nil), "show", "mcp"); strings.Contains(out, "burst") || !strings.Contains(out, "requests_per_minute = 60") {
		t.Errorf("after the reset:\n%s", out)
	}
	// Audited with actor system, with member names only.
	got := auditDetails(t, dbPath, "settings.reset")
	if len(got) != 1 || got[0] != "system setting_group mcp {\"fields\":\"burst\",\"group\":\"mcp\"}" {
		t.Errorf("audit: %q", got)
	}
	if code, logs = serveOnce(); code != 0 {
		t.Errorf("serve after the reset: exit %d\n%s", code, logs)
	}

	// A whole group, then a group with nothing stored.
	if code, out, _ = runHost(t, hostOps(dbPath, nil), "reset", "--host", "mcp"); code != 0 || !strings.Contains(out, "removed the stored value of requests_per_minute") {
		t.Errorf("reset group: %d %s", code, out)
	}
	if code, out, _ = runHost(t, hostOps(dbPath, nil), "reset", "--host", "mcp"); code != 0 || !strings.Contains(out, "nothing is stored for group mcp; nothing changed") {
		t.Errorf("reset again: %d %s", code, out)
	}
	if code, _, errb = runHost(t, hostOps(dbPath, nil), "reset", "--host", "nosuchgroup"); code != 1 || !strings.Contains(errb, "no such settings group") {
		t.Errorf("unknown group: %d %s", code, errb)
	}
	if code, _, _ = runHost(t, hostOps(dbPath, nil), "reset", "--host"); code != 2 {
		t.Errorf("reset --host without a group: %d, want 2", code)
	}
	// logging was never touched.
	if _, out, _ = runHost(t, hostOps(dbPath, nil), "show", "logging"); !strings.Contains(out, "level = \"warn\"") {
		t.Errorf("logging changed:\n%s", out)
	}
}

// A named key that is not stored exits 1 also when the group has nothing stored at all.
func TestResetKeyNotStoredInEmptyGroupExitsOne(t *testing.T) {
	dbPath := newHostDB(t)
	code, out, errb := runHost(t, hostOps(dbPath, nil), "reset", "--host", "--key", "nope", "logging")
	if code != 1 || !strings.Contains(errb, "nothing is stored under") || !strings.Contains(errb, "nothing changed") {
		t.Errorf("reset --key on an empty group: %d\nout: %s\nerr: %s", code, out, errb)
	}
	if code, out, _ = runHost(t, hostOps(dbPath, nil), "reset", "--host", "logging"); code != 0 || !strings.Contains(out, "nothing is stored for group logging") {
		t.Errorf("reset of the empty group without a key: %d %s", code, out)
	}
}

// A stored row of a group (or member) this build does not know also stops
// startup, and the same command removes it.
func TestUnknownStoredGroupIsNamedAndReset(t *testing.T) {
	dbPath := newHostDB(t)
	withDB(t, dbPath, func(db *store.DB) {
		err := db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO setting_groups (id, name, stored, version, created_at, updated_at)
				VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZBNA', 'retired_group', '{"x":1}', 2, '2026-11-01T00:00:00.000000000Z', '2026-11-01T00:00:00.000000000Z')`)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	})
	code, out, errb := runHost(t, hostOps(dbPath, nil), "show")
	if code != 1 || !strings.Contains(out, "[unknown group]") || !strings.Contains(errb, "ledger settings reset retired_group --host") {
		t.Fatalf("show: %d\n%s\n%s", code, out, errb)
	}
	if code, _, errb = runHost(t, hostOps(dbPath, nil), "reset", "--host", "retired_group"); code != 0 {
		t.Fatalf("reset: %d %s", code, errb)
	}
	startServe(t, dbPath, nil, hostIs("UTC")).stop(t)
}
