package main

import (
	"errors"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
)

// The API disconnects a bank whose application is switched off, failed to
// rebuild or is gone without asking the provider, and says so in the answer and
// in the audit entry (C-BANK-NOAPP-1).
func TestDisconnectWithoutApplicationSaysAccessWasNotEnded(t *testing.T) {
	const id = "01JD3Y4C8V9M2Q7W5R6T0XZC0D"
	for _, c := range []struct {
		name, application string
		off               func(*testing.T, *appsRig)
	}{
		{"switched off", "alpha", func(t *testing.T, r *appsRig) {
			if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, "1", r.root()); code != 200 {
				t.Fatalf("disable: %d %s", code, raw)
			}
		}},
		{"rebuild failed", "alpha", func(t *testing.T, r *appsRig) {
			r.live.build = func(config.EnableBanking) ([]*enablebanking.Provider, error) { return nil, errors.New("boom") }
			code, app, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":true,"base_url":null}`, "1", r.root())
			if st, _ := app["apply_state"].(map[string]any); code != 200 || st["state"] != "failed" {
				t.Fatalf("break the rebuild: %d %s", code, raw)
			}
		}},
		{"removed", "gone", func(*testing.T, *appsRig) {}},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newAppsRig(t, nil)
			if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
				t.Fatalf("create: %d %s", code, raw)
			}
			r.exec(t, `INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, session_reference, consent_expires_at, consent_granted_at, created_at, updated_at)
VALUES (?, 'enablebanking', ?, 'app', 'production', 'all', 'Example Bank', 'Example Bank', 'FI', 'active', 'synthetic-session', '2099-01-01T00:00:00.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, id, c.application)
			c.off(t, r)
			asked := len(r.eb.kids())
			code, body, raw := r.settingsCall("POST", "/api/v1/bank-connections/"+id+"/disconnect", "", "1", r.admin())
			if code != 200 || body["status"] != "disconnected" || body["session_not_ended"] != true {
				t.Fatalf("disconnect: %d %s", code, raw)
			}
			if n := len(r.eb.kids()); n != asked {
				t.Errorf("the provider was asked %d times", n-asked)
			}
			if d := r.text(t, "SELECT details FROM audit_log WHERE action = 'bank_connection.disconnected'"); !strings.Contains(d, `"session_not_ended":"true"`) {
				t.Errorf("audit details: %s", d)
			}
			// Only the disconnect's own answer says it.
			if _, got, raw := r.settingsCall("GET", "/api/v1/bank-connections/"+id, "", "", r.admin()); got["session_not_ended"] != nil {
				t.Errorf("a read carries session_not_ended: %s", raw)
			}
		})
	}
}

// Reconnect needed does not prove that the session is closed, so it is still
// said; an end date that has passed does (C-BANK-NOAPP-3).
func TestDisconnectWithoutApplicationByAccessState(t *testing.T) {
	const id = "01JD3Y4C8V9M2Q7W5R6T0XZC0D"
	for _, c := range []struct {
		name, status, until string
		want                bool
	}{
		{"reconnect needed", "reconnect_required", "2099-01-01T00:00:00.000000000Z", true},
		{"end date passed", "active", "2026-02-05T03:04:05.000000000Z", false},
		{"reconnect needed and end date passed", "reconnect_required", "2026-02-05T03:04:05.000000000Z", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newAppsRig(t, nil)
			r.exec(t, `INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, session_reference, consent_expires_at, consent_granted_at, created_at, updated_at)
VALUES (?, 'enablebanking', 'gone', 'app', 'production', 'all', 'Example Bank', 'Example Bank', 'FI', ?, 'synthetic-session', ?, '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, id, c.status, c.until)
			code, body, raw := r.settingsCall("POST", "/api/v1/bank-connections/"+id+"/disconnect", "", "1", r.admin())
			if code != 200 || body["status"] != "disconnected" || (body["session_not_ended"] == true) != c.want {
				t.Fatalf("disconnect: %d %s", code, raw)
			}
			if d := r.text(t, "SELECT details FROM audit_log WHERE action = 'bank_connection.disconnected'"); strings.Contains(d, "session_not_ended") != c.want {
				t.Errorf("audit details: %s", d)
			}
		})
	}
}
