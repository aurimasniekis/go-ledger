package main

import (
	"context"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
)

// Task S7c (C-S7c-shadow): a stored application whose name a configured slot
// holds can be disabled and deleted by its identifier while the slot exists,
// and when the name is free it takes connections only through the adoption
// check. Offline: the state a configuration change leaves behind is made by
// renaming the stored row in the database.

// configuredNames returns the names of the two configured slots by mode.
func (r *appsRig) configuredNames(t *testing.T) map[string]string {
	t.Helper()
	_, l, _ := r.settingsCall("GET", "/api/v1/bank-applications", "", "", r.admin())
	names := map[string]string{}
	for _, it := range l["items"].([]any) {
		m := it.(map[string]any)
		if m["source"] == "config" {
			names[m["mode"].(string)] = m["name"].(string)
		}
	}
	return names
}

// shadowed creates a stored application and renames its row onto a
// configured name, as a slot added to the configuration later would leave it.
func (r *appsRig) shadowed(t *testing.T, slot string) (id string) {
	t.Helper()
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	// The configured slot's adapter is built (the rig builds none), so the name is really taken.
	r.live.build = func(config.EnableBanking) ([]*enablebanking.Provider, error) {
		p, err := enablebanking.New(enablebanking.Config{Application: slot, AppID: appUUIDDev, Mode: banking.ModeApp, Environment: banking.EnvironmentProduction,
			PrivateKey: testEBKeys().key[1], BaseURL: r.eb.srv.URL})
		return []*enablebanking.Provider{p}, err
	}
	id = r.text(t, "SELECT id FROM bank_applications WHERE name = 'alpha'")
	r.exec(t, "UPDATE bank_applications SET name = ? WHERE id = ?", slot, id)
	if err := r.live.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestShadowedStoredApplicationIsDisabledByID(t *testing.T) {
	r := newAppsRig(t, nil)
	slot := r.configuredNames(t)["app"]
	id := r.shadowed(t, slot)

	// By name it is still the configured slot, read-only.
	if code, e, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/"+slot, `{"enabled":false}`, "1", r.root()); code != 409 || e["code"] != "setting_pinned" {
		t.Errorf("patch by name: %d %s", code, raw)
	}
	// The stored row is visible by id and reported as not in force.
	code, got, raw := r.settingsCall("GET", "/api/v1/bank-applications/"+id, "", "", r.admin())
	if code != 200 || got["source"] != "api" || got["name"] != slot || got["apply_state"].(map[string]any)["code"] != "name_conflict" {
		t.Fatalf("get by id: %d %s", code, raw)
	}
	// The slot itself does not show the stored row's failure.
	if code, g, raw := r.settingsCall("GET", "/api/v1/bank-applications/"+slot, "", "", r.admin()); code != 200 || g["apply_state"].(map[string]any)["state"] != "applied" {
		t.Errorf("slot apply state: %d %s", code, raw)
	}
	// Anything but disabling stays pinned, even by id.
	for _, body := range []string{`{"enabled":true}`, `{"mode":"developer"}`, `{"name":"beta"}`, `{"enabled":false,"base_url":null}`} {
		if code, e, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/"+id, body, "1", r.root()); code != 409 || e["code"] != "setting_pinned" {
			t.Errorf("patch by id %s: %d %s", body, code, raw)
		}
	}
	// The same sensitive-write gates as any bank application write.
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/"+id, `{"enabled":false}`, "1", r.token("integrations:write")); code == 200 {
		t.Errorf("disable without the root token: %d %s", code, raw)
	}
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/"+id, `{"enabled":false}`, "9", r.root()); code != 409 {
		t.Errorf("stale version: %d %s", code, raw)
	}
	code, got, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/"+id, `{"enabled":false}`, "1", r.root())
	if code != 200 || got["enabled"] != false || got["id"] != id {
		t.Fatalf("disable by id: %d %s", code, raw)
	}
	if n := r.text(t, "SELECT count(*) FROM audit_log WHERE action = 'bank_application.updated' AND target_id = ? AND details LIKE '%\"fields\":\"enabled\"%'", id); n != "1" {
		t.Errorf("update audit rows: %s", n)
	}
	// A disabled row is left out of the next rebuild: no status for it.
	if st := r.live.Status(slot); st.State != "applied" {
		t.Errorf("status after disable: %+v", st)
	}
	if strings.Contains(raw, "PRIVATE KEY") {
		t.Error("a response holds key material")
	}
}

func TestShadowedStoredApplicationIsDeletedByIDDespiteSlotConnections(t *testing.T) {
	r := newAppsRig(t, nil)
	slot := r.configuredNames(t)["app"]
	id := r.shadowed(t, slot)
	// A connection of the slot records the name; it does not block the stored row.
	_, sv, _ := r.settingsCall("GET", "/api/v1/bank-applications/"+slot, "", "", r.admin())
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0A", slot, "app", sv["environment"].(string))

	if code, e, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+slot, "", "1", r.root()); code != 409 || e["code"] != "setting_pinned" {
		t.Errorf("delete by name: %d %s", code, raw)
	}
	if code, _, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+id, "", "1", r.token("integrations:write")); code == 204 {
		t.Errorf("delete without the root token: %d %s", code, raw)
	}
	if code, _, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+id, "", "7", r.root()); code != 409 {
		t.Errorf("stale version: %d %s", code, raw)
	}
	if code, _, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+id, "", "1", r.root()); code != 204 {
		t.Fatalf("delete by id: %d %s", code, raw)
	}
	if n := r.text(t, "SELECT count(*) FROM bank_applications"); n != "0" {
		t.Errorf("rows left: %s", n)
	}
	if n := r.text(t, "SELECT count(*) FROM integration_secrets WHERE owner_key = ?", id); n != "0" {
		t.Errorf("sealed key left: %s", n)
	}
	if n := r.text(t, "SELECT count(*) FROM bank_connections"); n != "1" {
		t.Errorf("the slot's connection changed: %s", n)
	}
	for _, a := range []string{"bank_application.deleted", "integration_secret.cleared"} {
		if n := r.text(t, "SELECT count(*) FROM audit_log WHERE action = ?", a); n != "1" {
			t.Errorf("%s audit rows: %s", a, n)
		}
	}
	// Deleting an unshadowed stored row by id still refuses while connections record it.
	if code, _, raw := r.create(t, r.createBody("beta", "developer", appUUIDDev, 1), r.root()); code != 201 {
		t.Fatalf("create beta: %d %s", code, raw)
	}
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0B", "beta", "developer", "production")
	betaID := r.text(t, "SELECT id FROM bank_applications WHERE name = 'beta'")
	if code, e, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+betaID, "", "1", r.root()); code != 409 || e["code"] != "conflict" {
		t.Errorf("delete in-use by id: %d %s", code, raw)
	}
}

// When the slot goes, the stored application is built only if the connections
// that record its name were made with its mode and environment.
func TestStoredApplicationNeedsTheAdoptionCheckOnceTheSlotIsGone(t *testing.T) {
	r := newAppsRig(t, nil)
	ctx := context.Background()
	// Not shadowed (the slot is gone): a row named like connections made with another mode.
	if code, _, raw := r.create(t, r.createBody("alpha", "developer", appUUIDDev, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0A", "orphan", "app", "production")
	r.exec(t, "UPDATE bank_applications SET name = 'orphan' WHERE name = 'alpha'")
	if err := r.live.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if st := r.live.Status("orphan"); st.State != "failed" || st.Code != "adoption_refused" {
		t.Fatalf("status: %+v", st)
	}
	if _, ok := r.live.Providers()["orphan"]; ok {
		t.Error("the refused application took the connections")
	}
	code, got, raw := r.settingsCall("GET", "/api/v1/bank-applications/orphan", "", "", r.admin())
	if code != 200 || got["apply_state"].(map[string]any)["code"] != "adoption_refused" {
		t.Errorf("api: %d %s", code, raw)
	}
	// It can still be disabled (and deleted) by the operator, which clears the failure.
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/orphan", `{"enabled":false}`, "1", r.root()); code != 200 {
		t.Fatalf("disable: %d %s", code, raw)
	}
	if st := r.live.Status("orphan"); st.State != "applied" {
		t.Errorf("status after disable: %+v", st)
	}

	// Matching mode and environment: built normally.
	r.exec(t, "UPDATE bank_applications SET name = 'orphan', mode = 'app', environment = 'production', enabled = 1")
	if err := r.live.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if st := r.live.Status("orphan"); st.State != "applied" || st.Code != "" {
		t.Errorf("matching application: %+v", st)
	}
	if _, ok := r.live.Providers()["orphan"]; !ok {
		t.Error("a matching application is not in force")
	}
}

// While the slot holds the name the application stays name_conflict, the
// registry keeps the slot's adapter and the stored row is never built.
func TestShadowedApplicationKeepsNameConflictBeforeAdoption(t *testing.T) {
	r := newAppsRig(t, nil)
	slot := r.configuredNames(t)["app"]
	r.shadowed(t, slot)
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0A", slot, "developer", "sandbox") // would differ from the stored row
	if err := r.live.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st := r.live.Status(slot); st.Code != "name_conflict" {
		t.Errorf("status: %+v", st)
	}
}

// C-S7d: PATCH and DELETE by id are sensitive writes like those by name:
// without the root token (an ordinary user, an integrations:write token) they
// are refused 403 and change nothing.
func TestShadowedByIDWritesNeedTheRootToken(t *testing.T) {
	r := newAppsRig(t, nil)
	slot := r.configuredNames(t)["app"]
	id := r.shadowed(t, slot)
	bob := map[string]string{"X-Test-User": r.ids["bob"]}
	for name, hdr := range map[string]map[string]string{"integrations:write token": r.token("integrations:write"), "read-only user": bob} {
		if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/"+id, `{"enabled":false}`, "1", hdr); code != 403 {
			t.Errorf("PATCH by id, %s: %d %s", name, code, raw)
		}
		if code, _, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+id, "", "1", hdr); code != 403 {
			t.Errorf("DELETE by id, %s: %d %s", name, code, raw)
		}
	}
	if n := r.text(t, "SELECT count(*) FROM bank_applications WHERE enabled = 1"); n != "1" {
		t.Errorf("a refused write changed the row: %s enabled", n)
	}
}

// C-S7d: a shadowed row whose mode differs from the slot's owns the
// connections that record its mode and environment; deleting it by id is
// refused with bank_application_name_in_use. The slot's own connections do
// not block it.
func TestShadowedDeleteByIDRefusedForTheRowsOwnConnections(t *testing.T) {
	r := newAppsRig(t, nil)
	slot := r.configuredNames(t)["app"]
	id := r.shadowed(t, slot)
	r.exec(t, "UPDATE bank_applications SET mode = 'developer' WHERE id = ?", id)
	_, sv, _ := r.settingsCall("GET", "/api/v1/bank-applications/"+slot, "", "", r.admin())
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0A", slot, "app", sv["environment"].(string)) // the slot's
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0B", slot, "developer", "production")         // the row's
	if code, e, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+id, "", "1", r.root()); code != 409 || e["code"] != "bank_application_name_in_use" {
		t.Fatalf("delete with the row's own connection: %d %s", code, raw)
	}
	if n := r.text(t, "SELECT count(*) FROM bank_applications"); n != "1" {
		t.Errorf("the row was removed: %s", n)
	}
	r.exec(t, "DELETE FROM bank_connections WHERE id = ?", "01JD3Y4C8V9M2Q7W5R6T0XZC0B")
	if code, _, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/"+id, "", "1", r.root()); code != 204 {
		t.Fatalf("delete with only the slot's connection: %d %s", code, raw)
	}
}

// C-S7d: a name in the identifier form is refused at create and rename, so a
// name never reaches the id branch.
func TestApplicationNameInTheIdentifierFormIsRefused(t *testing.T) {
	r := newAppsRig(t, nil)
	const idLike = "01234567890123456789012345"
	if code, e, raw := r.create(t, r.createBody(idLike, "app", appUUIDApp, 0), r.root()); code != 400 || e["code"] != "validation_failed" {
		t.Errorf("create: %d %s", code, raw)
	}
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create alpha: %d %s", code, raw)
	}
	if code, e, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"name":"`+idLike+`"}`, "1", r.root()); code != 400 || e["code"] != "validation_failed" {
		t.Errorf("rename: %d %s", code, raw)
	}
	// A 26-character name that is not an identifier is fine.
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"name":"abcdefghijklmnopqrstuvwxyz"}`, "1", r.root()); code != 200 {
		t.Errorf("rename to a 26-letter name: %d %s", code, raw)
	}
}

// C-S7d: the first registry build of the process logs one neutral info line per
// stored application that serves connections recording its name (name and
// count only); later rebuilds log none and the wording claims no takeover.
func TestRebuildLogsStoredApplicationConnectionsOnce(t *testing.T) {
	r := newAppsRig(t, nil)
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	r.live.build = func(config.EnableBanking) ([]*enablebanking.Provider, error) { return nil, nil }
	r.exec(t, "UPDATE bank_applications SET name = 'orphan' WHERE name = 'alpha'")
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0A", "orphan", "app", "production")
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0B", "orphan", "app", "production")
	r.log.Reset()
	r.live.mu.Lock()
	r.live.noted = false // as at process start
	r.live.mu.Unlock()
	if err := r.live.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	out := r.log.String()
	if strings.Contains(out, "took over") {
		t.Errorf("the log claims a takeover: %s", out)
	}
	if n := strings.Count(out, "serves connections recording its name"); n != 1 || !strings.Contains(out, `"application":"orphan"`) || !strings.Contains(out, `"connections":2`) {
		t.Errorf("log: %s", out)
	}
	for _, secret := range []string{appUUIDApp, "BEGIN", r.eb.srv.URL} {
		if strings.Contains(out, secret) {
			t.Errorf("the log carries %q", secret)
		}
	}
	r.log.Reset()
	if err := r.live.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	if out := r.log.String(); strings.Contains(out, "connections recording its name") || strings.Contains(out, "took over") {
		t.Errorf("a second rebuild logs the line again: %s", out)
	}
}
