package main

import (
	"context"
	"fmt"
	"log/slog"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
)

// A refused token is raised by the alert and shows as a failed run of the job,
// which a person can also start from the jobs; the next finished run ends both
// (ADR-0122, ADR-0125).
func TestAssistantStoppedAlertAndJob(t *testing.T) {
	r := newSortingRig(t)
	ctx := context.Background()
	jobControls{runner: r.f.runner, sorter: r.f.sorter, log: slog.New(slog.DiscardHandler)}.register()
	source := alertAssistant{state: r.f.sorter, runs: r.f.sortingStore}
	patch := func(in obj) {
		t.Helper()
		g := r.want(200, "GET", "/settings/assistant", nil)
		r.want(200, "PATCH", "/settings/assistant", in, "If-Match", fmt.Sprintf("%q", fmt.Sprint(g["version"])))
	}
	lastRun := func(state string) obj {
		t.Helper()
		for range 500 {
			runs := r.items("/api/v1/jobs/assistant/runs")
			if len(runs) > 0 && runs[0]["state"] == state {
				return runs[0]
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("no %s run: %v", state, r.items("/api/v1/jobs/assistant/runs"))
		return nil
	}

	patch(obj{"enabled": true, "api_key": "not-a-real-api-key"})
	terms := r.want(200, "GET", "/assistant/consent", nil)
	var fields []any
	for _, x := range asList(t, terms["sends"]) {
		fields = append(fields, asMap(t, x)["id"])
	}
	r.want(200, "POST", "/assistant/consent", obj{"fields": fields, "text_version": terms["text_version"]})

	r.f.assistant.stop = assistant.CodeCredentialRefused
	r.want(202, "POST", "/jobs/assistant/runs", obj{"count": 3})
	if run := lastRun("failed"); run["error_code"] != "credential_refused" {
		t.Errorf("the run: %v", run)
	}
	got, err := source.Stop(ctx)
	if err != nil || !got.Stopped || got.Reason != "credential_refused" {
		t.Fatalf("after a refusal: %+v %v", got, err)
	}
	// Nothing to start while the credential is refused.
	r.want(409, "POST", "/jobs/assistant/runs", obj{"count": 3})

	r.f.assistant.stop = assistant.CodeOK
	r.f.assistant.answer = func(x assistant.Transaction) assistant.Answer {
		return assistant.Answer{TransactionID: x.ID, Title: "Read"}
	}
	patch(obj{"model": "another-model"})
	r.want(202, "POST", "/jobs/assistant/runs", obj{"count": 3})
	lastRun("succeeded")
	runs, err := r.f.sortingStore.Runs(ctx, sorting.RunAssistant, "", 1)
	if err != nil || len(runs) == 0 {
		t.Fatal(err)
	}
	if got, err = source.Stop(ctx); err != nil || got.Stopped || got.Since != runs[0].ID {
		t.Errorf("after a finished run: %+v %v", got, err)
	}
}
