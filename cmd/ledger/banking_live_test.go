package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
)

// bankingRig is the fixture with the banking group bound as ledger serve binds
// it: the connection service, the scheduler and the staleness threshold read
// the live values.
type bankingRig struct {
	*apiFixture
	live  *bankingLive
	sched *bankimport.Scheduler
}

func newBankingRig(t *testing.T, env map[string]string, providers map[string]banking.Provider) *bankingRig {
	t.Helper()
	f := newAPIFixtureEnv(t, calendarUTC(), env)
	cfg := f.settings.Snapshot().Config()
	if providers == nil {
		providers = map[string]banking.Provider{f.bank.Capabilities().Application: f.bank, f.devBank.Capabilities().Application: f.devBank}
	}
	live := newBankingLive(cfg.Banking, providers)
	f.connections.Live, f.connections.LiveProviders = live.Connect, live.Providers
	facts := bankfacts.New(f.db, nil)
	sched := bankimport.NewScheduler(facts, bankimport.New(facts, bankimport.Options{}), live.Providers(), bankimport.SchedulerOptions{
		Interval: cfg.Banking.Refresh.Interval, MaxBackoff: cfg.Banking.Refresh.MaxBackoff, StaleAfter: cfg.Banking.StaleAfter,
	})
	sched.SetEnabled(cfg.Banking.Refresh.Enabled)
	t.Cleanup(bindBanking(f.settings, live, sched, slog.New(slog.NewJSONHandler(f.log, nil))))
	return &bankingRig{apiFixture: f, live: live, sched: sched}
}

func (r *bankingRig) root() map[string]string {
	return map[string]string{"X-Test-User": r.ids["alice"], "X-Test-Root-Token": "1"}
}

func (r *bankingRig) token(grants string) map[string]string {
	return map[string]string{"X-Test-User": r.ids["alice"], "X-Test-Token-Grants": grants}
}

const (
	liveRedirect = "https://ledger.example.com/connections/callback"
	startBody    = `{"application":"fake-app","institution_id":"Fake Bank","country":"FI"}`
)

// The banking group is live (ADR-0066 point 16): the redirect address, the
// consent time to live, staleness, cooldown, intervals, backoff and the refresh
// switch apply without a restart, through the same validation as startup.
func TestBankingGroupAppliesLive(t *testing.T) {
	r := newBankingRig(t, nil, nil)
	// The default has no redirect address: connecting a bank is switched off.
	code, _, raw := r.settingsCall("POST", "/api/v1/bank-connections", startBody, "", r.admin())
	if code != 409 || !strings.Contains(raw, "connect_unavailable") {
		t.Fatalf("start without a redirect address: %d %s", code, raw)
	}
	code, g, raw := r.settingsCall("PATCH", "/api/v1/settings/banking",
		`{"redirect_url":"`+liveRedirect+`","consent_ttl":"2h","stale_after":"48h","refresh.enabled":false,"refresh.interval":"3h","refresh.request_cooldown":"1m","refresh.max_backoff":"2h"}`,
		"1", r.root())
	if code != 200 {
		t.Fatalf("patch: %d %s", code, raw)
	}
	if st, _ := g["apply_state"].(map[string]any); st["state"] != "applied" {
		t.Errorf("apply_state: %v", g["apply_state"])
	}
	c := r.live.Connect()
	if c.RedirectURL != liveRedirect || c.ConsentTTL != 2*time.Hour || c.StaleAfter != 48*time.Hour || c.RefreshCooldown != time.Minute || r.live.StaleAfter() != 48*time.Hour {
		t.Errorf("connection settings: %+v", c)
	}
	if l := r.sched.Live(); l.Interval != 3*time.Hour || l.MaxBackoff != 2*time.Hour || l.StaleAfter != 48*time.Hour || r.sched.Enabled() {
		t.Errorf("scheduler: %+v enabled=%v", l, r.sched.Enabled())
	}
	code, _, raw = r.settingsCall("POST", "/api/v1/bank-connections", startBody, "", r.admin())
	if code != 201 {
		t.Fatalf("start after the redirect address was set: %d %s", code, raw)
	}
	// Reset: back to the defaults, live again (redirect empty, refresh on).
	if code, _, raw = r.settingsCall("DELETE", "/api/v1/settings/banking", "", "2", r.root()); code != 200 && code != 204 {
		t.Fatalf("reset: %d %s", code, raw)
	}
	if c := r.live.Connect(); c.RedirectURL != "" || c.ConsentTTL != time.Hour || !r.sched.Enabled() || r.sched.Live().Interval != 6*time.Hour {
		t.Errorf("after the reset: %+v enabled=%v %+v", c, r.sched.Enabled(), r.sched.Live())
	}
	if code, _, raw = r.settingsCall("POST", "/api/v1/bank-connections", startBody, "", r.admin()); code != 409 {
		t.Errorf("start after the reset: %d %s", code, raw)
	}
}

// A value that fails the startup validation is refused with field errors and
// changes nothing.
func TestBankingGroupValidatesLikeStartup(t *testing.T) {
	r := newBankingRig(t, nil, nil)
	for _, body := range []string{
		`{"consent_ttl":"10s"}`, `{"stale_after":"1s"}`, `{"redirect_url":"http://ledger.example.com/connections/callback"}`,
		`{"redirect_url":"https://ledger.example.com/elsewhere"}`, `{"refresh.interval":"nope"}`,
		`{"enable_banking.base_url":"ftp://api.example.com"}`, `{"enable_banking.base_url":"https://user:pw@api.example.com"}`,
		`{"enable_banking.base_url":"https://api.example.com/?k=1"}`, `{"enable_banking.base_url":"::garbage::"}`,
	} {
		code, g, raw := r.settingsCall("PATCH", "/api/v1/settings/banking", body, "1", r.root())
		if code != 400 || g["code"] != "validation_failed" {
			t.Errorf("%s: %d %s", body, code, raw)
		}
	}
	if c := r.live.Connect(); c.RedirectURL != "" || c.ConsentTTL != time.Hour {
		t.Errorf("a refused write changed the live values: %+v", c)
	}
}

// Grants (ADR-0066 points 18 and 19): the group needs settings:write; the two
// egress members need the root token; a read-only user sees none of it.
func TestBankingGroupGrants(t *testing.T) {
	r := newBankingRig(t, nil, nil)
	bob := map[string]string{"X-Test-User": r.ids["bob"]}
	for _, c := range []struct {
		name, method, body string
		hdr                map[string]string
		want               int
	}{
		{"read-only user reads", "GET", "", bob, 403},
		{"read-only user writes", "PATCH", `{"stale_after":"36h"}`, bob, 403},
		{"token without the grant", "PATCH", `{"stale_after":"36h"}`, r.token("settings:read"), 403},
		{"ordinary token, ordinary member", "PATCH", `{"stale_after":"36h"}`, r.token("settings:write"), 200},
		{"ordinary token, redirect_url", "PATCH", `{"redirect_url":"` + liveRedirect + `"}`, r.token("settings:write"), 403},
		{"ordinary token, base_url", "PATCH", `{"enable_banking.base_url":"https://api.example.com"}`, r.token("settings:write"), 403},
		{"root token, base_url", "PATCH", `{"enable_banking.base_url":"https://api.example.com"}`, r.root(), 200},
	} {
		version := ""
		if c.method == "PATCH" {
			_, g, _ := r.settingsCall("GET", "/api/v1/settings/banking", "", "", r.root())
			version = jsonString(g["version"])
		}
		code, g, raw := r.settingsCall(c.method, "/api/v1/settings/banking", c.body, version, c.hdr)
		if code != c.want {
			t.Errorf("%s: %d, want %d: %s", c.name, code, c.want, raw)
		}
		if c.want == 403 && c.name == "ordinary token, redirect_url" && g["code"] != "root_token_required" {
			t.Errorf("%s: code %v", c.name, g["code"])
		}
	}
	if r.live.StaleAfter() != 36*time.Hour {
		t.Errorf("stale_after: %v", r.live.StaleAfter())
	}
}

// A new shared base_url rebuilds the Enable Banking adapters: the next call
// goes to the new address. The address is never logged or audited, and the
// application key and id do not appear in any response, log or audit entry.
func TestBankingBaseURLRebuildsTheAdapters(t *testing.T) {
	const sentinel = "SENTINEL-bank-base-url-path-0123456789"
	var mu sync.Mutex
	hits := map[string][]string{}
	serve := func(name string) *httptest.Server {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			mu.Lock()
			hits[name] = append(hits[name], req.URL.Path)
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"aspsps":[]}`))
		}))
		t.Cleanup(ts.Close)
		return ts
	}
	one, two := serve("one"), serve("two")
	pem := testPEM(t)
	env := map[string]string{
		"LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED":     "true",
		"LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID":      testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY": pem,
	}
	probe := newAPIFixtureEnv(t, calendarUTC(), env)
	ebCfg := probe.settings.Snapshot().Config().Banking.EnableBanking
	ps, err := bankingProviders(ebCfg)
	if err != nil || len(ps) != 1 {
		t.Fatalf("providers: %v %v", ps, err)
	}
	r := newBankingRig(t, env, providerMap(ps))
	app := ps[0].Capabilities().Application

	set := func(url, version string) {
		t.Helper()
		code, g, raw := r.settingsCall("PATCH", "/api/v1/settings/banking", `{"enable_banking.base_url":"`+url+`"}`, version, r.root())
		if st, _ := g["apply_state"].(map[string]any); code != 200 || st["state"] != "applied" {
			t.Fatalf("set base_url: %d %s", code, raw)
		}
	}
	institutions := func() {
		t.Helper()
		code, _, raw := r.settingsCall("GET", "/api/v1/bank-applications/"+app+"/institutions?country=FI", "", "", r.admin())
		if code != 200 {
			t.Fatalf("institutions: %d %s", code, raw)
		}
	}
	set(one.URL, "1")
	institutions()
	set(two.URL+"/"+sentinel, "2")
	institutions()
	mu.Lock()
	h1, h2 := len(hits["one"]), len(hits["two"])
	mu.Unlock()
	if h1 != 1 || h2 != 1 {
		t.Fatalf("calls to the first and second address: %d, %d (want 1 and 1)", h1, h2)
	}
	if got := r.sched.Enabled(); !got {
		t.Error("the scheduler was switched off by an address change")
	}

	// Nothing sensitive in the log or the audit trail.
	recs, err := store.NewAuditLog(r.db).List(context.Background(), audit.Filter{Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(recs)
	all := r.log.String() + string(b)
	for _, s := range []string{sentinel, one.URL, two.URL, pem, testEBAppID} {
		if strings.Contains(all, s) {
			i := strings.Index(all, s)
			t.Fatalf("%q leaked into the log or audit: ...%s...", s[:min(len(s), 12)], all[max(0, i-60):min(len(all), i+60)])
		}
	}
	if !strings.Contains(all, "enable_banking.base_url") {
		t.Error("the audit trail does not name the changed field")
	}
}

// A failed rebuild is sticky (ADR-0066 point 17): apply_state failed with a
// stable code, no providers, the address nowhere in the response or the log,
// and a later unrelated write retries the rebuild until it works.
func TestBankingFailedRebuildIsSticky(t *testing.T) {
	const sentinel = "SENTINEL-bad-address-9876543210"
	pem := testPEM(t)
	r := newBankingRig(t, map[string]string{
		"LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED":     "true",
		"LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID":      testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY": pem,
	}, nil)
	if len(r.live.Providers()) == 0 {
		t.Fatal("fixture has no providers")
	}
	good, err := bankingProviders(r.settings.Snapshot().Config().Banking.EnableBanking)
	if err != nil || len(good) != 1 {
		t.Fatalf("providers: %v %v", good, err)
	}
	origURL := r.live.builtURL
	fail := true
	r.live.build = func(c config.EnableBanking) ([]*enablebanking.Provider, error) {
		if fail {
			return nil, errors.New("dial " + c.BaseURL + ": refused")
		}
		return good, nil
	}
	states := ""
	patch := func(body, version string) (map[string]any, string) {
		t.Helper()
		code, g, raw := r.settingsCall("PATCH", "/api/v1/settings/banking", body, version, r.root())
		if code != 200 {
			t.Fatalf("%s: %d %s", body, code, raw)
		}
		st, _ := g["apply_state"].(map[string]any)
		b, _ := json.Marshal(st)
		states += string(b)
		return st, raw
	}
	st, _ := patch(`{"enable_banking.base_url":"https://`+sentinel+`.example.com"}`, "1")
	if st["state"] != "failed" || st["code"] != "adapter_rebuild_failed" {
		t.Fatalf("apply_state: %v", st)
	}
	if len(r.live.Providers()) != 0 {
		t.Error("providers kept after a failed rebuild")
	}
	// An unrelated write retries, and still fails while the builder fails.
	st, _ = patch(`{"stale_after":"36h"}`, "2")
	if st["state"] != "failed" || len(r.live.Providers()) != 0 {
		t.Fatalf("unrelated write after a failure: %v", st)
	}
	// Reverting to the address the adapters were last built for still retries (the
	// failed flag, not the URL, decides) and fails while the builder fails.
	st, _ = patch(`{"enable_banking.base_url":"`+origURL+`"}`, "3")
	if st["state"] != "failed" || st["code"] != "adapter_rebuild_failed" || len(r.live.Providers()) != 0 {
		t.Fatalf("revert to the built address while the builder fails: %v", st)
	}
	// Once the builder works, the next write that changes a banking member recovers.
	fail = false
	st, _ = patch(`{"consent_ttl":"2h"}`, "4")
	if st["state"] != "applied" {
		t.Fatalf("no recovery on the next good write: %v", st)
	}
	if got := r.live.Providers(); len(got) != 1 || got[good[0].Capabilities().Application] == nil {
		t.Errorf("providers not restored: %d", len(got))
	}
	all := r.log.String() + states
	if strings.Contains(all, sentinel) {
		i := strings.Index(all, sentinel)
		t.Fatalf("the address leaked: ...%s...", all[max(0, i-60):min(len(all), i+60)])
	}
}
