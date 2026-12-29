package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/store"
	presentationstore "github.com/aurimasniekis/go-ledger/internal/store/presentation"
)

func (f *apiFixture) jobCall(t *testing.T, method, path, body string, want int) map[string]any {
	t.Helper()
	rec := f.do(method, "/api/v1"+path, body, f.admin())
	if rec.Code != want {
		t.Fatalf("%s %s: %d %s, want %d", method, path, rec.Code, rec.Body.String(), want)
	}
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func errorCode(body map[string]any) any {
	if e, ok := body["error"].(map[string]any); ok {
		return e["code"]
	}
	return body["code"]
}

func TestJobsAPI(t *testing.T) {
	f := newAPIFixture(t)
	list := f.jobCall(t, "GET", "/jobs", "", 200)["items"].([]any)
	if len(list) != len(jobs.Definitions()) {
		t.Fatalf("%d jobs", len(list))
	}
	page := f.jobCall(t, "GET", "/jobs?limit=2", "", 200)
	next := f.jobCall(t, "GET", "/jobs?limit=2&cursor="+page["next_cursor"].(string), "", 200)
	if got := next["items"].([]any)[0].(map[string]any)["name"]; got != "sorting_rules" {
		t.Errorf("second page starts at %v", got)
	}

	// Nothing registered: it says why it cannot run.
	for job, code := range map[string]string{"alerts": "job_unavailable", "event_publishing": "job_not_startable"} {
		if got := errorCode(f.jobCall(t, "POST", "/jobs/"+job+"/runs", "", http.StatusConflict)); got != code {
			t.Errorf("%s: %v, want %s", job, got, code)
		}
	}
	f.jobCall(t, "POST", "/jobs/nothing/runs", "", 404)

	release, entered := make(chan struct{}), make(chan struct{})
	f.runner.Register(domjobs.Assistant, jobs.Control{Start: func(ctx context.Context, by audit.Actor, subject string, count int) {
		_ = f.runner.Run(ctx, domjobs.Assistant, subject, domjobs.TriggerPerson, by, func(ctx context.Context, run *domjobs.Run) error {
			run.Count("items", count)
			run.Log().InfoContext(ctx, "one line", "items", count)
			close(entered)
			<-release
			return nil
		})
	}})
	if got := errorCode(f.jobCall(t, "POST", "/jobs/assistant/runs", "", 409)); got != "job_needs_count" {
		t.Errorf("without a count: %v", got)
	}
	f.jobCall(t, "POST", "/jobs/assistant/runs", `{"count":0}`, 400)
	f.jobCall(t, "POST", "/jobs/assistant/runs", `{"other":1}`, 400)
	f.jobCall(t, "POST", "/jobs/assistant/runs", `{"count":3}`, 202)
	<-entered
	if got := errorCode(f.jobCall(t, "POST", "/jobs/assistant/runs", `{"count":3}`, 409)); got != "job_running" {
		t.Errorf("a second start: %v", got)
	}
	if j := f.jobCall(t, "GET", "/jobs/assistant", "", 200); j["running"] != true || j["can_start"] != true || j["needs_count"] != true {
		t.Errorf("while running: %v", j)
	}
	close(release)
	f.runner.Wait()

	runs := f.jobCall(t, "GET", "/jobs/assistant/runs", "", 200)["items"].([]any)
	if len(runs) != 1 {
		t.Fatalf("%v", runs)
	}
	run := runs[0].(map[string]any)
	by := run["started_by"].(map[string]any)
	if run["state"] != "succeeded" || run["trigger"] != "person" || by["user_id"] != f.ids["alice"] || run["counts"].(map[string]any)["items"] != float64(3) {
		t.Errorf("run %v", run)
	}
	one := f.jobCall(t, "GET", "/job-runs/"+run["id"].(string), "", 200)
	if one["id"] != run["id"] {
		t.Errorf("run %v", one)
	}
	lines := f.jobCall(t, "GET", "/job-runs/"+run["id"].(string)+"/lines", "", 200)["items"].([]any)
	if len(lines) != 1 || lines[0].(map[string]any)["message"] != "one line" {
		t.Errorf("lines %v", lines)
	}
	f.jobCall(t, "GET", "/job-runs/01JD3Y4C8V9M2Q7W5R6T0XZA01", "", 404)
	f.jobCall(t, "GET", "/job-runs/01JD3Y4C8V9M2Q7W5R6T0XZA01/lines", "", 404)
	f.jobCall(t, "GET", "/jobs/nothing/runs", "", 404)

	var audited int
	for _, line := range auditLines(t, f.log.String()) {
		if line["action"] == "job.run_requested" {
			audited++
		}
	}
	if audited != 1 || !strings.Contains(f.log.String(), `"job.run_requested"`) {
		t.Errorf("%d starts audited, want the one that started", audited)
	}
}

// Starting a job needs jobs:write and the grants of the route that does the same
// work: with jobs:write alone, or without any one of them, nothing starts.
func TestRunNowNeedsTheGrantsOfTheWork(t *testing.T) {
	want := map[domjobs.Name][]string{
		domjobs.BankRefresh:     {"connections:write"},
		domjobs.SortingRules:    {"sorting:write"},
		domjobs.Assistant:       {"sorting:write", "integrations:write"},
		domjobs.PaymentMatching: {"commitments:write"},
		domjobs.MerchantLookup:  {"merchants:write"},
		domjobs.Logos:           {"merchants:write"},
		domjobs.ExchangeRates:   {"rates:write"},
		domjobs.Alerts:          {},
	}
	f := newAPIFixture(t)
	for _, d := range jobs.Definitions() {
		if !d.Startable {
			continue
		}
		grants, ok := want[d.Name]
		if !ok {
			t.Errorf("%s has no grants in this table", d.Name)
			continue
		}
		started := make(chan bool, 5)
		f.runner.Register(d.Name, jobs.Control{Start: func(context.Context, audit.Actor, string, int) { started <- true }})
		start := func(gs ...string) int {
			body := ""
			if d.NeedsCount {
				body = `{"count":1}`
			}
			return f.do("POST", "/api/v1/jobs/"+string(d.Name)+"/runs", body,
				map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": strings.Join(append(gs, "jobs:write"), ",")}).Code
		}
		for i := range grants {
			if code := start(slices.Delete(slices.Clone(grants), i, i+1)...); code != 403 {
				t.Errorf("%s without %s: %d", d.Name, grants[i], code)
			}
		}
		if code := start(slices.Clone(grants)...); code != 202 {
			t.Errorf("%s with its grants: %d", d.Name, code)
			continue
		}
		<-started
		if got := f.jobCall(t, "GET", "/jobs/"+string(d.Name), "", 200)["needs_grants"]; fmt.Sprint(got) != fmt.Sprint(grants) {
			t.Errorf("%s says it needs %v, want %v", d.Name, got, grants)
		}
	}
}

// A bank that was not asked is a failed run with its reason when a person asked
// for it, and no run on the schedule.
func TestABankThatWasNotAsked(t *testing.T) {
	f := newAPIFixture(t)
	b := importFakeBank(t, f)
	at := b.now
	engine := recordedEngine{Engine: bankimport.New(b.facts, bankimport.Options{Now: func() time.Time { return at }, RunLease: time.Hour}), runner: f.runner}
	if _, err := b.facts.StartRefresh(t.Context(), b.conn.ID, at, 0); err != nil {
		t.Fatal(err)
	}
	last := func() map[string]any {
		runs := f.jobCall(t, "GET", "/jobs/bank_refresh/runs", "", 200)["items"].([]any)
		if len(runs) == 0 {
			return nil
		}
		return runs[0].(map[string]any)
	}
	if _, err := engine.Refresh(t.Context(), b.conn.ID, b.p); !errors.Is(err, bankimport.ErrRefreshInProgress) {
		t.Fatal(err)
	}
	if r := last(); r != nil {
		t.Errorf("on the schedule: %v", r)
	}
	by := startedBy(t.Context(), audit.Actor{Kind: audit.ActorUser, UserID: f.ids["alice"]})
	if _, err := engine.Refresh(by, b.conn.ID, b.p); !errors.Is(err, bankimport.ErrRefreshInProgress) {
		t.Fatal(err)
	}
	if r := last(); r["state"] != "failed" || r["error_code"] != "refresh_in_progress" {
		t.Errorf("already refreshing: %v", r)
	}
	disconnectFake(t, b)
	if _, err := engine.Refresh(by, b.conn.ID, b.p); !errors.Is(err, bankimport.ErrNotRefreshable) {
		t.Fatal(err)
	}
	if r := last(); r["state"] != "failed" || r["error_code"] != "not_refreshable" {
		t.Errorf("not connected: %v", r)
	}
}

// A job that is switched off says so and plans nothing. Rates and logos cannot
// be started then; a bank refresh can.
func TestJobsThatAreSwitchedOff(t *testing.T) {
	r := newBankingRig(t, map[string]string{"LEDGER_BANKING_REFRESH_ENABLED": "false"}, nil)
	importFakeBank(t, r.apiFixture)
	jobControls{runner: r.runner, banks: r.connections, sched: r.sched, rates: bindRatesFixture(t, r.apiFixture),
		logos: newLogosLive(presentationstore.New(r.db, store.NewAuditLog(r.db), nil), slog.New(slog.DiscardHandler), nil),
		log:   slog.New(slog.DiscardHandler), pulseOn: func() bool { return false }}.register()
	for job, canStart := range map[string]bool{"bank_refresh": true, "exchange_rates": false, "logos": false, "event_publishing": false} {
		j := r.jobCall(t, "GET", "/jobs/"+job, "", 200)
		if j["on"] != false || j["can_start"] != canStart || j["next_run_at"] != nil {
			t.Errorf("%s: on %v, can_start %v, next %v", job, j["on"], j["can_start"], j["next_run_at"])
		}
	}
	for _, job := range []string{"exchange_rates", "logos"} {
		if got := errorCode(r.jobCall(t, "POST", "/jobs/"+job+"/runs", "", 409)); got != "job_unavailable" {
			t.Errorf("starting %s: %v", job, got)
		}
	}
	r.sched.SetEnabled(true)
	if j := r.jobCall(t, "GET", "/jobs/bank_refresh", "", 200); j["on"] != true {
		t.Errorf("switched on: %v", j)
	}
}
