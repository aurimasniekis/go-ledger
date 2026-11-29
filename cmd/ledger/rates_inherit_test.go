package main

import (
	"net/http"
	"testing"
	"time"
)

// A rates write that keeps the provider, source and base URL keeps the refresh
// job's run history (ADR-0066 S4): GET /rates/status still shows the last run
// and the last success, the manual-refresh gap is not reset by a settings
// write, and a write that only tunes the timeout does not make the provider
// be fetched from at once. A different source starts a new history.
func TestRatesWriteKeepsRunStateWhileTheEndpointIsUnchanged(t *testing.T) {
	f := newAPIFixture(t)
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	for _, b := range []string{usdBody, gbpBody} {
		if code, body, _ := admin.do("POST", "/api/v1/commitments", b); code != 201 {
			t.Fatalf("create commitment: %d %v", code, body)
		}
	}
	rl := bindRatesFixture(t, f)
	status := func() map[string]any {
		_, s, _ := f.settingsCall("GET", "/api/v1/rates/status", "", "", f.admin())
		return s
	}
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"currency":"EUR"}`, "1", f.admin()); code != 200 {
		t.Fatalf("currency: %d %s", code, raw)
	}
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/rates", `{"enabled":true,"base_url":"`+f.ratesDouble.URL+`"}`, "1", f.rootHdr()); code != 200 {
		t.Fatalf("enable: %d %s", code, raw)
	}
	// The new job's first (scheduled) run succeeds, then a manual one.
	deadline := time.Now().Add(10 * time.Second)
	for status()["last_success_at"] == nil {
		if time.Now().After(deadline) {
			t.Fatalf("no scheduled run: %v", status())
		}
		time.Sleep(20 * time.Millisecond)
	}
	if rec := f.do("POST", "/api/v1/rates/refreshes", "", f.admin()); rec.Code != http.StatusOK {
		t.Fatalf("manual refresh: %d %s", rec.Code, rec.Body)
	}
	before := status()
	calls := f.ratesDouble.count()
	if before["last_run"] == nil || before["last_success_at"] == nil {
		t.Fatalf("status before: %v", before)
	}

	// Only the timeout changes.
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/rates", `{"timeout":"5s"}`, "2", f.admin()); code != 200 {
		t.Fatalf("tune: %d %s", code, raw)
	}
	after := status()
	if jsonString(after["last_run"]) != jsonString(before["last_run"]) || after["last_success_at"] != before["last_success_at"] {
		t.Errorf("run state lost: before %v %v, after %v %v", before["last_run"], before["last_success_at"], after["last_run"], after["last_success_at"])
	}
	if rec := f.do("POST", "/api/v1/rates/refreshes", "", f.admin()); rec.Code != http.StatusTooManyRequests {
		t.Errorf("manual gap bypassed by a settings write: %d %s", rec.Code, rec.Body)
	}
	time.Sleep(300 * time.Millisecond)
	if n := f.ratesDouble.count(); n != calls {
		t.Errorf("a timeout-only write fetched from the provider: %d calls, want %d", n, calls)
	}

	// A different source is a different history: nothing is carried over.
	old := rl.Job()
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/rates", `{"source":"blended"}`, "3", f.admin()); code != 200 {
		t.Fatalf("source: %d %s", code, raw)
	}
	if rl.Job() == old {
		t.Fatal("the job was not rebuilt")
	}
	if rec := f.do("POST", "/api/v1/rates/refreshes", "", f.admin()); rec.Code == http.StatusTooManyRequests {
		t.Errorf("the old manual gap was carried over to another source: %s", rec.Body)
	}
}
