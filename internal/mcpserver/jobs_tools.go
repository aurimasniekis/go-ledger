package mcpserver

import (
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
)

var grantJobsRead = authz.G(authz.ResourceJobs, authz.ActionRead)

// jobTools read the background jobs and their history (task D, ADR-0125).
// Starting a job is not offered through MCP: a run can cost money and change
// many records.
func jobTools() []Tool {
	var names []string
	for _, d := range jobs.Definitions() {
		names = append(names, string(d.Name))
	}
	job := map[string]any{"type": "string", "enum": names, "description": "The job."}
	return []Tool{
		{
			Name: "list_jobs", Title: "List the background jobs", Method: "GET", Path: "/jobs",
			Grant: grantJobsRead, Kind: KindRead,
			Description: "List the background jobs Ledger runs (bank refresh, assistant, sorting rules, payment matching, merchant lookup, logos, exchange rates, alerts, event publishing, clean-up): what each does, whether it runs now, how its last run ended and when it is next due. Jobs cannot be started through MCP.",
			Schema:      object(pagingArgs(map[string]any{})),
		},
		{
			Name: "get_job", Title: "Get a background job", Method: "GET", Path: "/jobs/{job}",
			Grant: grantJobsRead, Kind: KindRead,
			Description: "Get one background job with its last run.",
			Schema:      object(map[string]any{"job": job}, "job"),
		},
		{
			Name: "list_job_runs", Title: "List the runs of a job", Method: "GET", Path: "/jobs/{job}/runs",
			Grant: grantJobsRead, Kind: KindRead,
			Description: "List a job's runs, newest first: trigger, start and end, state (running, succeeded, partial, failed, stopped or interrupted), counts and error code.",
			Schema:      object(pagingArgs(map[string]any{"job": job, "subject": idArg("bank connection, for the bank refresh")}), "job"),
		},
		{
			Name: "get_job_run", Title: "Get a job run", Method: "GET", Path: "/job-runs/{id}",
			Grant: grantJobsRead, Kind: KindRead,
			Description: "Get one run of a job: trigger, start and end, state, counts and error code.",
			Schema:      object(map[string]any{"id": idArg("job run")}, "id"),
		},
		{
			Name: "list_job_run_lines", Title: "Get the log of a job run", Method: "GET", Path: "/job-runs/{id}/lines",
			Grant: grantJobsRead, Kind: KindRead,
			Description: "Get the log lines of one run, in order. They hold counts, codes and Ledger ids only, never bank text, amounts or secrets; they are stored when the run ends.",
			Schema:      object(pagingArgs(map[string]any{"id": idArg("job run")}), "id"),
		},
	}
}
