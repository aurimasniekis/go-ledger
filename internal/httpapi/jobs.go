package httpapi

// Background jobs and their history (task D, ADR-0125). A run holds counts,
// codes and Ledger ids only, never bank text, amounts or secrets.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
)

// Job paths.
const (
	JobsPath    = APIPrefix + "/jobs"
	JobRunsPath = APIPrefix + "/job-runs"
)

var (
	grantJobsRead  = authz.Grant{Resource: authz.ResourceJobs, Action: authz.ActionRead}
	grantJobsWrite = authz.Grant{Resource: authz.ResourceJobs, Action: authz.ActionWrite}
)

// JobRunner is what the job routes need (internal/jobs.Runner).
type JobRunner interface {
	Status(ctx context.Context, job domjobs.Name) (jobs.Status, error)
	Start(ctx context.Context, job domjobs.Name, subject string, count int, by audit.Actor) error
	Get(ctx context.Context, id string) (jobs.Record, error)
	List(ctx context.Context, f jobs.Filter) ([]jobs.Record, error)
	Lines(ctx context.Context, id string, after, limit int) ([]jobs.Line, error)
}

// JobsDeps wires the job routes; nil leaves them out.
type JobsDeps struct {
	Runner JobRunner
	// Audit records every start a person asks for.
	Audit audit.Recorder
}

type jobRunJSON struct {
	ID        string          `json:"id"`
	Job       domjobs.Name    `json:"job"`
	Subject   *string         `json:"subject"`
	Trigger   domjobs.Trigger `json:"trigger"`
	State     jobs.State      `json:"state"`
	Counts    map[string]int  `json:"counts"`
	ErrorCode *string         `json:"error_code"`
	StartedBy jobStarterJSON  `json:"started_by"`
	StartedAt time.Time       `json:"started_at"`
	EndedAt   *time.Time      `json:"ended_at"`
}

type jobStarterJSON struct {
	Kind   audit.ActorKind `json:"kind"`
	UserID *string         `json:"user_id"`
	Via    audit.Via       `json:"via"`
}

type jobJSON struct {
	Name         domjobs.Name `json:"name"`
	Title        string       `json:"title"`
	Description  string       `json:"description"`
	When         string       `json:"when"`
	Running      bool         `json:"running"`
	Startable    bool         `json:"startable"`
	CanStart     bool         `json:"can_start"`
	NeedsCount   bool         `json:"needs_count"`
	NeedsGrants  []string     `json:"needs_grants"`
	On           *bool        `json:"on"`
	LastRun      *jobRunJSON  `json:"last_run"`
	LastLookedAt *time.Time   `json:"last_looked_at"`
	NextRunAt    *time.Time   `json:"next_run_at"`
}

type jobLineJSON struct {
	Seq     int            `json:"seq"`
	Level   string         `json:"level"`
	Message string         `json:"message"`
	Attrs   map[string]any `json:"attrs"`
	At      time.Time      `json:"at"`
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func optionalTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	t = t.UTC()
	return &t
}

func toJobRunJSON(r jobs.Record) jobRunJSON {
	counts := r.Counts
	if counts == nil {
		counts = map[string]int{}
	}
	return jobRunJSON{ID: r.ID, Job: r.Job, Subject: optional(r.Subject), Trigger: r.Trigger, State: r.State, Counts: counts, ErrorCode: optional(r.ErrorCode),
		StartedBy: jobStarterJSON{Kind: r.By.Kind, UserID: optional(r.By.UserID), Via: r.By.Channel()}, StartedAt: r.StartedAt, EndedAt: r.EndedAt}
}

func toJobJSON(s jobs.Status) jobJSON {
	out := jobJSON{Name: s.Name, Title: s.Title, Description: s.Sentence, When: s.When, Running: s.Running, Startable: s.Startable, CanStart: s.CanStart,
		NeedsCount: s.NeedsCount, NeedsGrants: authz.Grants(s.Grants).Strings(), On: s.On, LastLookedAt: optionalTime(s.LastLooked), NextRunAt: optionalTime(s.NextRun)}
	if s.LastRun != nil {
		r := toJobRunJSON(*s.LastRun)
		out.LastRun = &r
	}
	return out
}

func jobError(err error) error {
	var cooldown *bankconnect.CooldownError
	var soon *fx.TooSoonError
	switch {
	case errors.As(err, &cooldown):
		return &Error{Status: http.StatusTooManyRequests, Code: CodeRefreshCooldown, Message: "this connection was refreshed a moment ago; a refresh on request is allowed again in " + waitText(cooldown.RetryAfter), Cause: err}
	case errors.As(err, &soon):
		return RateLimited("exchange rates were refreshed on request a moment ago; try again shortly")
	case errors.Is(err, bankconnect.ErrNotActive), errors.Is(err, fx.ErrRefreshIdle):
		return jobError(jobs.ErrUnavailable)
	case errors.Is(err, banking.ErrNotFound):
		return NotFound("no such bank connection")
	case errors.Is(err, jobs.ErrUnknownJob):
		return NotFound("no such job")
	case errors.Is(err, jobs.ErrNotFound):
		return NotFound("no such job run")
	case errors.Is(err, domjobs.ErrRunning):
		return &Error{Status: http.StatusConflict, Code: CodeJobRunning, Message: "the job is already running"}
	case errors.Is(err, jobs.ErrNeedsCount):
		return &Error{Status: http.StatusConflict, Code: CodeJobNeedsCount, Message: "say how many items to run for: send count", Field: "count"}
	case errors.Is(err, jobs.ErrNotStartable):
		return &Error{Status: http.StatusConflict, Code: CodeJobNotStartable, Message: "this job is not started by hand"}
	case errors.Is(err, jobs.ErrUnavailable):
		return &Error{Status: http.StatusConflict, Code: CodeJobUnavailable, Message: "this job cannot run now: what it needs is off or not set up"}
	}
	return err
}

func registerJobs(s *Server, d *JobsDeps) {
	// The routes exist without the dependencies, answering unavailable.
	handle := func(pattern string, a Access, h http.HandlerFunc) {
		s.HandleAPI(pattern, a, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if d == nil || d.Runner == nil {
				WriteError(w, r, Unavailable("background jobs are not available", nil))
				return
			}
			h(w, r)
		}))
	}
	item := JobsPath + "/{job}"
	status := func(w http.ResponseWriter, r *http.Request, code int) {
		st, err := d.Runner.Status(r.Context(), domjobs.Name(r.PathValue("job")))
		if err != nil {
			WriteError(w, r, jobError(err))
			return
		}
		WriteJSON(w, code, toJobJSON(st))
	}
	handle("GET "+JobsPath, Requires(grantJobsRead), func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, ListSpec{CursorKey: jobNameKey})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		defs := jobs.Definitions()
		if q.After != "" {
			defs = defs[slices.IndexFunc(defs, func(d jobs.Definition) bool { return string(d.Name) == q.After })+1:]
		}
		out := []jobJSON{}
		for _, def := range defs[:min(len(defs), q.Limit+1)] {
			st, err := d.Runner.Status(r.Context(), def.Name)
			if err != nil {
				WriteError(w, r, jobError(err))
				return
			}
			out = append(out, toJobJSON(st))
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(j jobJSON) string { return string(j.Name) }))
	})
	handle("GET "+item, Requires(grantJobsRead), func(w http.ResponseWriter, r *http.Request) {
		status(w, r, http.StatusOK)
	})
	handle("GET "+item+"/runs", Requires(grantJobsRead), func(w http.ResponseWriter, r *http.Request) {
		job := domjobs.Name(r.PathValue("job"))
		if _, ok := jobs.Lookup(job); !ok {
			WriteError(w, r, jobError(jobs.ErrUnknownJob))
			return
		}
		q, err := ParseList(r, ListSpec{Scope: string(job), Filters: map[string]FilterSpec{"subject": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !resource.ValidID(v) {
				return errors.New("subject must be an identifier")
			}
			return nil
		}}}})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		subject, err := single(q, "subject")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		items, err := d.Runner.List(r.Context(), jobs.Filter{Job: job, Subject: subject, Before: q.After, Limit: q.Limit + 1})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		out := make([]jobRunJSON, len(items))
		for i, run := range items {
			out[i] = toJobRunJSON(run)
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(r jobRunJSON) string { return r.ID }))
	})
	handle("POST "+item+"/runs", Requires(grantJobsWrite), func(w http.ResponseWriter, r *http.Request) {
		job := domjobs.Name(r.PathValue("job"))
		def, _ := jobs.Lookup(job)
		if err := needs(r, "starting this job", def.Grants...); err != nil {
			WriteError(w, r, err)
			return
		}
		subject, count, err := decodeJobStart(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if err := d.Runner.Start(r.Context(), job, subject, count, matchActor(r)); err != nil {
			WriteError(w, r, jobError(err))
			return
		}
		if d.Audit != nil {
			details := map[string]string{}
			if subject != "" {
				details["subject"] = subject
			}
			ev := audit.Event{Action: audit.JobRunRequested, Actor: matchActor(r), TargetType: "job", TargetID: string(job), At: time.Now().UTC(), Details: details}
			// The job has started: the entry is written even if the client went
			// away, and a failure to write it is reported.
			if err := d.Audit.Record(context.WithoutCancel(r.Context()), ev); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		status(w, r, http.StatusAccepted)
	})

	run := JobRunsPath + "/{id}"
	handle("GET "+run, Requires(grantJobsRead), func(w http.ResponseWriter, r *http.Request) {
		rec, err := d.Runner.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, jobError(err))
			return
		}
		WriteJSON(w, http.StatusOK, toJobRunJSON(rec))
	})
	handle("GET "+run+"/lines", Requires(grantJobsRead), func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		q, err := ParseList(r, ListSpec{Scope: id, CursorKey: lineKey})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		after, _ := strconv.Atoi(q.After)
		lines, err := d.Runner.Lines(r.Context(), id, after, q.Limit+1)
		if err != nil {
			WriteError(w, r, jobError(err))
			return
		}
		out := make([]jobLineJSON, len(lines))
		for i, l := range lines {
			attrs := l.Attrs
			if attrs == nil {
				attrs = map[string]any{}
			}
			out[i] = jobLineJSON{Seq: l.Seq, Level: l.Level, Message: l.Message, Attrs: attrs, At: l.At}
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(l jobLineJSON) string { return strconv.Itoa(l.Seq) }))
	})
}

func jobNameKey(key string) bool {
	_, ok := jobs.Lookup(domjobs.Name(key))
	return ok
}

func lineKey(key string) bool {
	n, err := strconv.Atoi(key)
	return err == nil && n > 0
}

// decodeJobStart reads the optional body of a start.
func decodeJobStart(r *http.Request) (subject string, count int, err error) {
	doc, err := decodeBankBody(r, "subject", "count")
	if err != nil {
		return "", 0, err
	}
	if raw, ok := doc["subject"]; ok {
		if json.Unmarshal(raw, &subject) != nil || !resource.ValidID(subject) {
			return "", 0, Validation("subject", "subject must be an identifier")
		}
	}
	if raw, ok := doc["count"]; ok {
		if json.Unmarshal(raw, &count) != nil || count < 1 {
			return "", 0, Validation("count", "count must be a whole number of at least 1")
		}
	}
	return subject, count, nil
}
