package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	"github.com/aurimasniekis/go-ledger/internal/enrichment"
	"github.com/aurimasniekis/go-ledger/internal/redact"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// rootHdr is the root token of the root account: the caller of every
// sensitive write (ADR-0066 point 19).
func (f *apiFixture) rootHdr() map[string]string {
	return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Root-Token": "1"}
}

// bindRatesFixture makes the rates group live in the fixture as ledger serve
// does, starting from the configuration the fixture's settings service holds
// (rates off).
func bindRatesFixture(t *testing.T, f *apiFixture) *ratesLive {
	t.Helper()
	rl, err := newRatesLive(f.settings.Snapshot().Config().Rates, func(c config.Rates) (*fx.Service, *fx.RefreshJob, error) {
		return buildRates(c, f.reporting.Currency, f.db, time.Now, nil)
	}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	rl.Start(ctx)
	t.Cleanup(func() { cancel(); rl.Wait() })
	f.rateDeps.Policy, f.rateDeps.RefresherFunc, f.rateDeps.IntervalFunc = rl, rl.Refresher, rl.Interval
	f.rateDeps.Refresher, f.rateDeps.Interval = nil, 0
	f.rateDeps.Target = f.reporting.Currency
	t.Cleanup(bindRates(f.settings, rl, discardLog()))
	return rl
}

// The rates group is live (ADR-0066 point 16): turning the provider on,
// changing its source and refresh interval, and turning it off again reach the
// rates routes, the conversion service and the refresh job without a restart.
func TestRatesGroupChangesLive(t *testing.T) {
	f := newAPIFixture(t)
	rl := bindRatesFixture(t, f)
	status := func() map[string]any {
		_, s, _ := f.settingsCall("GET", "/api/v1/rates/status", "", "", f.admin())
		return s
	}
	if s := status(); s["enabled"] != false || rl.Job() != nil {
		t.Fatalf("before: %v job %v", s, rl.Job())
	}
	// base_url is sensitive: an ordinary administrator session is refused
	// the root-token gate only for tokens; the root token writes it.
	body := `{"enabled":true,"base_url":"` + f.ratesDouble.URL + `"}`
	code, g, raw := f.settingsCall("PATCH", "/api/v1/settings/rates", body, "1", f.rootHdr())
	as, _ := g["apply_state"].(map[string]any)
	if code != 200 || as["state"] != "applied" {
		t.Fatalf("enable: %d %s", code, raw)
	}
	if s := status(); s["enabled"] != true || s["provider"] != "frankfurter" || s["source"] != "ECB" || s["refresh_interval_seconds"] != float64(86400) {
		t.Errorf("status after enabling: %v", s)
	}
	if rl.Job() == nil || !rl.Service().HasProvider() {
		t.Fatal("the service and the job were not rebuilt")
	}
	first := rl.Service()
	// Ordinary members apply live too.
	code, _, raw = f.settingsCall("PATCH", "/api/v1/settings/rates", `{"source":"blended","refresh_interval":"48h","stale_after":"240h"}`, "2", f.admin())
	if code != 200 {
		t.Fatalf("tune: %d %s", code, raw)
	}
	if s := status(); s["source"] != "blended" || s["refresh_interval_seconds"] != float64(172800) || s["stale_after_days"] != float64(10) {
		t.Errorf("status after tuning: %v", s)
	}
	if rl.Service() == first || rl.Service().Source() != "blended" {
		t.Error("the service in force is still the old one")
	}
	// A reporting currency makes the job's manual refresh available.
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"currency":"EUR"}`, "1", f.admin()); code != 200 {
		t.Fatalf("currency: %d %s", code, raw)
	}
	if s := status(); s["refresh_available"] != true {
		t.Errorf("refresh not available with a currency: %v", s)
	}
	// Off again: nothing runs, the cache stays served, refresh is 409.
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/rates", `{"enabled":false}`, "3", f.admin()); code != 200 {
		t.Fatalf("disable: %d %s", code, raw)
	}
	s := status()
	if s["enabled"] != false || s["refresh_available"] != false || rl.Job() != nil {
		t.Errorf("status after disabling: %v", s)
	}
	if rec := f.do("POST", "/api/v1/rates/refreshes", "", f.admin()); rec.Code != 409 || !strings.Contains(rec.Body.String(), "rates_refresh_unavailable") {
		t.Errorf("refresh while off: %d %s", rec.Code, rec.Body.String())
	}
	// Audit names fields, never values.
	recs, err := store.NewAuditLog(f.db).List(context.Background(), audit.Filter{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(recs)
	if strings.Contains(string(b), f.ratesDouble.URL) {
		t.Error("the rates base URL is in the audit log")
	}
}

// A build that fails keeps the service in force and shows the group failed;
// nothing is rolled back (ADR-0066 point 17).
//
// There is no API-level twin of this test: the only inputs buildRates rejects
// (an unusable base URL, a bad source, a non-positive limit) are refused by the
// settings validation before the write, so a PATCH never reaches a failing
// apply. The failure path is reachable only by calling Apply directly.
func TestRatesApplyFailureKeepsTheServiceInForce(t *testing.T) {
	f := newAPIFixture(t)
	rl := bindRatesFixture(t, f)
	before := rl.Service()
	if err := rl.Apply(config.Rates{Enabled: true, BaseURL: "ftp://nowhere.example.com", Source: "ECB", RefreshInterval: 24 * time.Hour, StaleAfter: 120 * time.Hour, Timeout: time.Second}); err == nil {
		t.Fatal("an invalid base URL must fail the build")
	}
	if rl.Service() != before {
		t.Error("a failed build replaced the service")
	}
}

// Grants: rates is a settings group (not the rates resource), its base_url is
// sensitive, merchant_enrichment is an integrations group, all of it sensitive.
func TestRatesAndEnrichmentGrants(t *testing.T) {
	f := newAPIFixture(t)
	tok := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}
	call := func(group, body, version string, h map[string]string) (int, map[string]any) {
		code, got, _ := f.settingsCall("PATCH", "/api/v1/settings/"+group, body, version, h)
		return code, got
	}
	// rates:write (the resource) is not settings:write.
	if code, got := call("rates", `{"timeout":"5s"}`, "1", tok("rates:write")); code != 403 || got["code"] != "forbidden" {
		t.Errorf("rates:write on the group: %d %v", code, got)
	}
	// integrations:write does not reach rates.
	if code, got := call("rates", `{"timeout":"5s"}`, "1", tok("integrations:write")); code != 403 || got["code"] != "forbidden" {
		t.Errorf("integrations:write on rates: %d %v", code, got)
	}
	// settings:write changes an ordinary member, but not base_url (root token).
	if code, got := call("rates", `{"base_url":"https://rates.example.com"}`, "1", tok("settings:write")); code != 403 || got["code"] != "root_token_required" {
		t.Errorf("base_url by an ordinary token: %d %v", code, got)
	}
	if code, got := call("rates", `{"timeout":"5s"}`, "1", tok("settings:write")); code != 200 {
		t.Errorf("ordinary member: %d %v", code, got)
	}
	// merchant_enrichment: settings:write cannot reach it; integrations:write
	// reaches the gate, which wants the root token for every member.
	if code, got := call("merchant_enrichment", `{"country":"LT"}`, "1", tok("settings:write")); code != 403 || got["code"] != "forbidden" {
		t.Errorf("settings:write on merchant_enrichment: %d %v", code, got)
	}
	// A non-secret member is just as sensitive: every member of the group needs the root token.
	if code, got := call("merchant_enrichment", `{"country":"LT"}`, "1", tok("integrations:write")); code != 403 || got["code"] != "root_token_required" {
		t.Errorf("country by an ordinary token: %d %v", code, got)
	}
	secret := `{"api_key":"` + settingsSecret + `"}`
	if code, got := call("merchant_enrichment", secret, "1", tok("integrations:write")); code != 403 || got["code"] != "root_token_required" {
		t.Errorf("api_key by an ordinary token: %d %v", code, got)
	}
	if code, _, raw := f.settingsCall("GET", "/api/v1/settings/merchant_enrichment", "", "", tok("settings:read")); code != 403 || strings.Contains(raw, settingsSecret) {
		t.Errorf("settings:read on merchant_enrichment: %d", code)
	}
	if code, _, raw := f.settingsCall("GET", "/api/v1/settings/merchant_enrichment", "", "", tok("integrations:read")); code != 200 || strings.Contains(raw, "api_key\":") && !strings.Contains(raw, "api_key_set") {
		t.Errorf("integrations:read: %d %s", code, raw)
	}
	if code, got := call("merchant_enrichment", secret, "1", f.rootHdr()); code != 200 || got["api_key_set"] != true || got["api_key_source"] != "api" {
		t.Errorf("root token: %d %v", code, got)
	}
}

// remoteDouble is a merchant service test double: it records the bearer key of
// every request and answers that nothing is known.
type remoteDouble struct {
	*httptest.Server
	mu   sync.Mutex
	auth []string
}

func newRemoteDouble(t *testing.T) *remoteDouble {
	t.Helper()
	d := &remoteDouble{}
	d.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d.mu.Lock()
		d.auth = append(d.auth, r.Header.Get("Authorization"))
		d.mu.Unlock()
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(d.Close)
	return d
}

func (d *remoteDouble) last() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.auth) == 0 {
		return "<no request>"
	}
	return d.auth[len(d.auth)-1]
}

func bindEnrichmentFixture(t *testing.T, f *apiFixture) *enrichLive {
	t.Helper()
	cfg, err := enrichmentConfig(f.settings.Snapshot())
	if err != nil {
		t.Fatal(err)
	}
	svc, infos, _, err := buildEnrichment(cfg, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	e := newEnrichLive(svc, infos, nil, nil)
	t.Cleanup(bindEnrichment(f.settings, e, discardLog()))
	return e
}

// The merchant_enrichment group is live and its api_key is a write-only secret
// that reaches the remote source's requests (and nothing else): the request
// carries the bearer key, the sources route reflects the group, and the secret
// is in no response, log line, audit entry, error or database row.
func TestMerchantEnrichmentChangesLiveAndKeyNeverLeaks(t *testing.T) {
	f := newAPIFixture(t)
	e := bindEnrichmentFixture(t, f)
	remote := newRemoteDouble(t)
	const key = "SENTINEL-merchant-api-key-written-through-the-api-4711"
	var all strings.Builder
	call := func(method, path, body, version string, h map[string]string) (int, map[string]any) {
		code, got, raw := f.settingsCall(method, path, body, version, h)
		all.WriteString(raw)
		return code, got
	}
	sources := func() map[string]any {
		for _, it := range e.Sources() {
			if it.Name == "remote" {
				return map[string]any{"enabled": it.Enabled}
			}
		}
		t.Fatal("no remote source")
		return nil
	}
	if sources()["enabled"] != false || e.Service().Remote != nil {
		t.Fatal("the remote source starts off")
	}
	// Refused first: a wrong type, an invalid URL next to the key.
	call("PATCH", "/api/v1/settings/merchant_enrichment", `{"api_key":["`+key+`"]}`, "1", f.rootHdr())
	if code, _ := call("PATCH", "/api/v1/settings/merchant_enrichment", `{"api_key":"`+key+`","enabled":true,"url":"ftp://`+key+`"}`, "1", f.rootHdr()); code != 400 {
		t.Errorf("invalid url: %d", code)
	}
	// Then the write that lands.
	code, g := call("PATCH", "/api/v1/settings/merchant_enrichment", `{"enabled":true,"url":"`+remote.URL+`","api_key":"`+key+`"}`, "1", f.rootHdr())
	as, _ := g["apply_state"].(map[string]any)
	if code != 200 || as["state"] != "applied" || g["api_key_set"] != true || g["api_key_source"] != "api" || g["api_key_state"] != "ok" || g["api_key_set_at"] == nil {
		t.Fatalf("write: %d %v", code, g)
	}
	if _, ok := g["api_key"]; ok {
		t.Fatal("the secret is a member of the representation")
	}
	if sources()["enabled"] != true || e.Service().Remote == nil {
		t.Fatal("the remote source was not switched on live")
	}
	_, _ = e.Service().Remote.Lookup(context.Background(), enrichment.Subject{Counterparty: "Acme UAB"})
	if remote.last() != "Bearer "+key {
		t.Errorf("the remote request did not carry the stored key: %q", remote.last())
	}
	// Replacing the key reaches the next request.
	call("PATCH", "/api/v1/settings/merchant_enrichment", `{"api_key":"`+key+`-2"}`, "2", f.rootHdr())
	_, _ = e.Service().Remote.Lookup(context.Background(), enrichment.Subject{Counterparty: "Acme UAB"})
	if remote.last() != "Bearer "+key+"-2" {
		t.Errorf("the replaced key was not used: %q", remote.last())
	}
	call("GET", "/api/v1/settings/merchant_enrichment", "", "", f.admin())
	call("GET", "/api/v1/settings", "", "", f.admin())
	call("GET", "/api/v1/settings/deployment", "", "", f.admin())
	// Clearing it and switching the source off.
	if code, g := call("PATCH", "/api/v1/settings/merchant_enrichment", `{"api_key":null,"enabled":false}`, "3", f.rootHdr()); code != 200 || g["api_key_set"] != false {
		t.Errorf("clear: %d %v", code, g)
	}
	if sources()["enabled"] != false || e.Service().Remote != nil {
		t.Error("the remote source was not switched off live")
	}
	if f.redactor.Text("x "+key+" y") != "x "+redact.Mask+" y" {
		t.Error("the stored key is not registered with the redactor")
	}
	// Audit: field names only.
	recs, err := store.NewAuditLog(f.db).List(context.Background(), audit.Filter{Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(recs)
	all.Write(b)
	if !strings.Contains(string(b), "integration_secret.set") || !strings.Contains(string(b), "api_key") {
		t.Errorf("the secret change was not audited by name: %s", b)
	}
	all.WriteString(f.log.String())
	all.WriteString(dumpDatabase(t, f.db))
	if i := strings.Index(all.String(), key); i >= 0 {
		t.Fatalf("the secret leaked: ...%s...", all.String()[max(0, i-80):min(all.Len(), i+80)])
	}
}

// A stored key that does not open (the key-encryption key changed) fails the
// group's apply, keeps the source in force, and never falls back.
func TestMerchantEnrichmentUnreadableKey(t *testing.T) {
	f := newAPIFixture(t)
	e := bindEnrichmentFixture(t, f)
	remote := newRemoteDouble(t)
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/merchant_enrichment", `{"enabled":true,"url":"`+remote.URL+`","api_key":"`+settingsSecret+`"}`, "1", f.rootHdr()); code != 200 {
		t.Fatalf("setup: %d %s", code, raw)
	}
	other, _ := newSettingsRig(t, f.db, store.NewAuditLog(f.db), map[string]string{"LEDGER_KEK_VALUE": "another-" + settingsSecret})
	cfg, err := enrichmentConfig(other.Snapshot())
	if err == nil || strings.Contains(err.Error(), settingsSecret) {
		t.Fatalf("enrichmentConfig with the wrong KEK: %v (%+v)", err, cfg.Enabled)
	}
	if got := other.Snapshot().SecretInfo(enrichmentKey); !got.Unreadable {
		t.Errorf("the secret is not shown as unreadable: %+v", got)
	}
}

// The same at the API: the settings service that serves the routes cannot open
// the stored key (the key-encryption key changed), so a write to another member
// of the group (country) fails its apply as secret_unreadable and the remote
// source in force is neither dropped nor replaced.
func TestMerchantEnrichmentUnreadableKeyOverTheAPI(t *testing.T) {
	ctx := context.Background()
	remote := newRemoteDouble(t)
	var live *enrichLive
	var before *enrichment.Service
	e := newSignInEnvWith(t, nil, func(e *signInEnv, _ config.Auth) {
		first, _ := newSettingsRig(t, e.db, e.al, map[string]string{"LEDGER_KEK_VALUE": "first-" + settingsSecret})
		if _, err := first.Update(ctx, audit.System, "merchant_enrichment", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "url": json.RawMessage(`"` + remote.URL + `"`), "api_key": json.RawMessage(`"` + settingsSecret + `"`)}); err != nil {
			t.Fatal(err)
		}
		cfg, err := enrichmentConfig(first.Snapshot())
		if err != nil {
			t.Fatal(err)
		}
		svc, infos, _, err := buildEnrichment(cfg, nil, nil)
		if err != nil || svc.Remote == nil {
			t.Fatalf("setup: %v", err)
		}
		live, before = newEnrichLive(svc, infos, nil, nil), svc
		wrong, _ := newSettingsRig(t, e.db, e.al, map[string]string{"LEDGER_KEK_VALUE": "second-" + settingsSecret})
		e.parts.settings = wrong
		t.Cleanup(bindEnrichment(wrong, live, discardLog()))
	})
	alice, _ := e.signIn("alice")
	root := e.createToken(alice, `{"name":"terraform","root":true}`)
	hdr := bearer(root.Secret)
	hdr["If-Match"] = `"2"`
	w := e.req("PATCH", "/api/v1/settings/merchant_enrichment", `{"country":"LT"}`, nil, hdr)
	var g map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &g)
	as, _ := g["apply_state"].(map[string]any)
	if w.Code != 200 || as["state"] != "failed" || as["code"] != "secret_unreadable" || strings.Contains(w.Body.String(), settingsSecret) {
		t.Fatalf("PATCH country: %d %s", w.Code, w.Body.String())
	}
	if live.Service() != before || live.Service().Remote == nil {
		t.Error("the failed apply replaced or dropped the remote source in force")
	}
}

// The key file pins the secret: a configured key shows as set with its source
// and a write to it is 409 setting_pinned.
func TestMerchantEnrichmentKeyPinnedByEnvironment(t *testing.T) {
	f := newAPIFixtureEnv(t, calendarUTC(), map[string]string{"LEDGER_MERCHANTS_ENRICHMENT_REMOTE_API_KEY": settingsSecret})
	code, g, raw := f.settingsCall("GET", "/api/v1/settings/merchant_enrichment", "", "", f.admin())
	if code != 200 || g["api_key_set"] != true || g["api_key_source"] != "environment" || !strings.Contains(jsonString(g["pinned"]), "api_key") || strings.Contains(raw, settingsSecret) {
		t.Fatalf("GET: %d %s", code, raw)
	}
	code, g, raw = f.settingsCall("PATCH", "/api/v1/settings/merchant_enrichment", `{"api_key":"`+settingsSecret+`-api"}`, "1", f.rootHdr())
	if code != 409 || g["code"] != "setting_pinned" || strings.Contains(raw, settingsSecret) {
		t.Errorf("PATCH: %d %s", code, raw)
	}
}

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }
