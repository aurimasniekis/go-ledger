package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisiontasks"
)

// SuggestionRunsPath starts a run of the category and label tasks over stored
// transactions (ADR-0120).
const SuggestionRunsPath = APIPrefix + "/suggestion-runs"

// Error codes of suggestion runs.
const (
	// CodeSuggestionRunActive: a run is already going; wait or stop it.
	CodeSuggestionRunActive Code = "suggestion_run_active"
)

// SuggestionRunner previews and runs the tasks over stored transactions
// ([decisiontasks.Backfill]).
type SuggestionRunner interface {
	Preview(ctx context.Context, req decisiontasks.Request) (decisiontasks.Preview, error)
	Start(ctx context.Context, actor audit.Actor, req decisiontasks.Request) (decisiontasks.Run, error)
	Latest() (decisiontasks.Run, bool)
	Stop(id string) (decisiontasks.Run, error)
}

type suggestionRouteJSON struct {
	modelJSON
	Fields []decisions.Field `json:"fields"`
}

type suggestionTaskPreviewJSON struct {
	Task          decisions.TaskName         `json:"task"`
	State         decisiontasks.TaskState    `json:"state"`
	Eligible      int                        `json:"eligible"`
	WillAsk       int                        `json:"will_ask"`
	Skipped       map[decisiontasks.Skip]int `json:"skipped"`
	RequestsUsed  int                        `json:"requests_used"`
	RequestsLimit int                        `json:"requests_limit"`
	RequestsLeft  int                        `json:"requests_left"`
	AutoApply     bool                       `json:"auto_apply"`
	Routes        []suggestionRouteJSON      `json:"routes"`
}

type suggestionPreviewJSON struct {
	From         *string                     `json:"from"`
	Transactions int                         `json:"transactions"`
	Tasks        []suggestionTaskPreviewJSON `json:"tasks"`
}

type suggestionTaskRunJSON struct {
	Task      decisions.TaskName         `json:"task"`
	Planned   int                        `json:"planned"`
	Confirmed *int                       `json:"confirmed"`
	Total     int                        `json:"total"`
	Done      int                        `json:"done"`
	Asked     int                        `json:"asked"`
	Suggested int                        `json:"suggested"`
	Applied   int                        `json:"applied"`
	Failed    int                        `json:"failed"`
	Skipped   map[decisiontasks.Skip]int `json:"skipped"`
	Stopped   *string                    `json:"stopped"`
	Refusal   *suggestionRefusalJSON     `json:"refusal"`
}

type suggestionRefusalJSON struct {
	Reason     decisions.Refusal `json:"reason"`
	HTTPStatus *int              `json:"http_status"`
	Provider   string            `json:"provider"`
	Model      string            `json:"model"`
	Message    string            `json:"message"`
}

type suggestionRunJSON struct {
	ID         string                  `json:"id"`
	State      string                  `json:"state"`
	From       *string                 `json:"from"`
	StartedAt  time.Time               `json:"started_at"`
	FinishedAt *time.Time              `json:"finished_at"`
	Tasks      []suggestionTaskRunJSON `json:"tasks"`
}

// latestSuggestionRun is the body of GET /suggestion-runs/latest: Ran is false
// when there was none since the server started.
type latestSuggestionRun struct {
	Ran bool               `json:"ran"`
	Run *suggestionRunJSON `json:"run"`
}

func dateString(d calendar.Date) *string {
	if d.IsZero() {
		return nil
	}
	s := d.String()
	return &s
}

func toSuggestionRunJSON(r decisiontasks.Run) suggestionRunJSON {
	out := suggestionRunJSON{ID: r.ID, State: r.State, From: dateString(r.From), StartedAt: r.StartedAt, Tasks: []suggestionTaskRunJSON{}}
	if !r.FinishedAt.IsZero() {
		out.FinishedAt = &r.FinishedAt
	}
	for _, t := range r.Tasks {
		j := suggestionTaskRunJSON{Task: t.Task, Planned: t.Planned, Confirmed: t.Confirmed, Total: t.Total, Done: t.Done, Asked: t.Asked, Suggested: t.Suggested,
			Applied: t.Applied, Failed: t.Failed, Skipped: t.Skipped, Stopped: optString(string(t.Stopped))}
		if f := t.Refused; f != nil {
			j.Refusal = &suggestionRefusalJSON{Reason: f.Reason, Provider: f.Provider, Model: f.Model, Message: f.Message(f.Provider)}
			if f.Status != 0 {
				status := f.Status
				j.Refusal.HTTPStatus = &status
			}
		}
		out.Tasks = append(out.Tasks, j)
	}
	return out
}

func toSuggestionPreviewJSON(from calendar.Date, p decisiontasks.Preview) suggestionPreviewJSON {
	out := suggestionPreviewJSON{From: dateString(from), Transactions: p.Transactions, Tasks: []suggestionTaskPreviewJSON{}}
	for _, t := range p.Tasks {
		j := suggestionTaskPreviewJSON{Task: t.Task, State: t.State, Eligible: t.Eligible, WillAsk: t.WillAsk, Skipped: t.Skipped,
			RequestsUsed: t.RequestsUsed, RequestsLimit: t.RequestsLimit, RequestsLeft: t.RequestsLeft, AutoApply: t.AutoApply, Routes: []suggestionRouteJSON{}}
		for _, r := range t.Routes {
			j.Routes = append(j.Routes, suggestionRouteJSON{modelJSON: toModelJSON(r.Provider, r.Model), Fields: r.Fields})
		}
		out.Tasks = append(out.Tasks, j)
	}
	return out
}

// suggestionRequest checks the start date ("" for everything) and the tasks.
func suggestionRequest(from string, tasks []string, taskField string) (decisiontasks.Request, error) {
	var req decisiontasks.Request
	if from != "" {
		d, err := calendar.ParseDate(from)
		if err != nil {
			return req, Validation("from", "from must be a date, YYYY-MM-DD")
		}
		req.From = d
	}
	for _, t := range tasks {
		n := decisions.TaskName(t)
		if !slices.Contains(decisiontasks.BackfillTasks, n) {
			return req, Validation(taskField, taskField+" must be categorisation or label_suggestion")
		}
		if slices.Contains(req.Tasks, n) {
			return req, Validation(taskField, taskField+" names a task twice")
		}
		req.Tasks = append(req.Tasks, n)
	}
	if len(req.Tasks) == 0 {
		return req, Validation(taskField, "name at least one task")
	}
	return req, nil
}

func suggestionRunError(err error) error {
	switch {
	case errors.Is(err, decisiontasks.ErrRunActive):
		return &Error{Status: http.StatusConflict, Code: CodeSuggestionRunActive, Message: err.Error(), Cause: err}
	case errors.Is(err, decisiontasks.ErrNoRun):
		return NotFound(err.Error())
	case errors.Is(err, decisiontasks.ErrShuttingDown):
		return Unavailable("Ledger is shutting down; try again shortly", err)
	}
	return err
}

// registerSuggestionRuns registers the preview and the runs of the category
// and label tasks over stored transactions. A preview sends nothing; starting
// and stopping a run need decisions:write.
func registerSuggestionRuns(s *Server, run SuggestionRunner) {
	handle := func(pattern string, access Access, h func(w http.ResponseWriter, r *http.Request) error) {
		s.HandleAPI(pattern, access, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if run == nil {
				WriteError(w, r, Unavailable("suggestion runs are not available", nil))
				return
			}
			if err := h(w, r); err != nil {
				WriteError(w, r, suggestionRunError(err))
			}
		}))
	}
	handle("GET "+SuggestionRunsPath+"/preview", Requires(grantDecisionsRead), func(w http.ResponseWriter, r *http.Request) error {
		q := r.URL.Query()
		for k, v := range q {
			if k != "from" && k != "task" {
				return Validation(k, "unknown parameter "+k)
			}
			if k == "from" && (len(v) != 1 || v[0] == "") {
				return Validation(k, "from must be one date, YYYY-MM-DD")
			}
		}
		req, err := suggestionRequest(q.Get("from"), q["task"], "task")
		if err != nil {
			return err
		}
		p, err := run.Preview(r.Context(), req)
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, toSuggestionPreviewJSON(req.From, p))
		return nil
	})
	handle("POST "+SuggestionRunsPath, Requires(grantDecisionsWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var from string
		var tasks []string
		var confirmed map[decisions.TaskName]int
		for k, v := range doc {
			switch k {
			case "from":
				var s *string
				if json.Unmarshal(v, &s) != nil || (s != nil && *s == "") {
					return Validation(k, "from must be a date, YYYY-MM-DD, or null")
				}
				if s != nil {
					from = *s
				}
			case "tasks":
				if json.Unmarshal(v, &tasks) != nil {
					return Validation(k, "tasks must be a list of task names")
				}
			case "confirmed":
				if json.Unmarshal(v, &confirmed) != nil {
					return Validation(k, "confirmed must be an object of task names and numbers of transactions")
				}
			default:
				return Validation(k, "unknown field "+k)
			}
		}
		req, err := suggestionRequest(from, tasks, "tasks")
		if err != nil {
			return err
		}
		for name, n := range confirmed {
			if !slices.Contains(req.Tasks, name) || n < 0 {
				return Validation("confirmed", "confirmed takes a number of zero or more for tasks named in tasks")
			}
		}
		req.Confirmed = confirmed
		res, err := run.Start(r.Context(), matchActor(r), req)
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusAccepted, toSuggestionRunJSON(res))
		return nil
	})
	handle("GET "+SuggestionRunsPath+"/latest", Requires(grantDecisionsRead), func(w http.ResponseWriter, _ *http.Request) error {
		var out latestSuggestionRun
		if res, ok := run.Latest(); ok {
			j := toSuggestionRunJSON(res)
			out.Ran, out.Run = true, &j
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})
	handle("POST "+SuggestionRunsPath+"/{id}/stop", Requires(grantDecisionsWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		for k := range doc {
			return Validation(k, "unknown field "+k)
		}
		res, err := run.Stop(r.PathValue("id"))
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, toSuggestionRunJSON(res))
		return nil
	})
}
