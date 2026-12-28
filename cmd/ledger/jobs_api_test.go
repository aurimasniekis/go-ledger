package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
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
