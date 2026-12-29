package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// Model suggestions and in-app alerts (task L6c, ADR-0065). Everything here
// needs the administrator grant decisions:read (reads) or decisions:write;
// accepting, correcting and reverting a suggestion also need organisation:write
// (and merchants:write for a merchant).

// Suggestion states. Reverted is an accepted, auto-applied suggestion whose
// effect a person took back.
const (
	SuggestionPending    = "pending"
	SuggestionAccepted   = "accepted"
	SuggestionRejected   = "rejected"
	SuggestionSuperseded = "superseded"
	SuggestionReverted   = "reverted"
)

// ModelRef is the provider and model that said something; Label is
// "provider/model".
type ModelRef struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Label    string `json:"label"`
}

// SuggestionDecision is what the model chose: a category (Choice, nil when it
// chose none) or labels (Choices). Confidence is the model's own, a decimal
// string, and proves nothing.
type SuggestionDecision struct {
	Choice     *string  `json:"choice"`
	Choices    []string `json:"choices"`
	Confidence *string  `json:"confidence"`
}

// SuggestionReversal says who took back an auto-applied suggestion and when.
type SuggestionReversal struct {
	By OrganisationActor `json:"by"`
	At string            `json:"at"`
}

// Suggestion is a model suggestion. It is never an assignment: nothing is
// assigned until a person accepts or corrects it (or it was auto-applied).
type Suggestion struct {
	ID         string `json:"id"`
	Task       string `json:"task"`
	ObjectType string `json:"object_type"`
	ObjectID   string `json:"object_id"`
	// Transaction is the bank fact of a suggestion about a transaction; nil
	// without connections:read or when there is none.
	Transaction *MatchedBankTransaction `json:"transaction"`
	State       string                  `json:"state"`
	SuggestedBy ModelRef                `json:"suggested_by"`
	Provenance  string                  `json:"provenance"`
	ResponseID  *string                 `json:"response_id"`
	Decision    SuggestionDecision      `json:"decision"`
	AutoApply   bool                    `json:"auto_apply"`
	// AutoApplyFloor is the task's auto-apply minimum confidence when the
	// suggestion was made (an exact decimal text); nil when auto-apply was off.
	AutoApplyFloor *string `json:"auto_apply_floor"`
	// AutoApplyBlocked is true when the model's choice was below the floor and
	// the suggestion therefore stayed a pending one.
	AutoApplyBlocked bool                `json:"auto_apply_blocked"`
	Reversal         *SuggestionReversal `json:"reversal"`
	CreatedAt        string              `json:"created_at"`
	DecidedAt        *string             `json:"decided_at"`
	Version          int64               `json:"version"`
}

// SuggestionFilter filters ListSuggestions; empty fields match everything.
type SuggestionFilter struct {
	ListOptions
	// States and Tasks match any of their values.
	States     []string
	Tasks      []string
	ObjectType string
	ObjectID   string
}

func (f SuggestionFilter) query() url.Values {
	q := url.Values{}
	f.apply(q)
	for _, s := range f.States {
		q.Add("state", s)
	}
	for _, t := range f.Tasks {
		q.Add("task", t)
	}
	setIf(q, "object_type", f.ObjectType)
	setIf(q, "object_id", f.ObjectID)
	return q
}

// SuggestionCorrection is the person's own answer in place of the model's.
// For a categorisation set CategoryID (nil with SetCategory true records "no
// category"); for a label suggestion set LabelIDs.
type SuggestionCorrection struct {
	CategoryID  *string
	SetCategory bool
	LabelIDs    []string
}

// ListSuggestions returns one page of suggestions, oldest first.
func (c *Client) ListSuggestions(ctx context.Context, f SuggestionFilter) (Page[Suggestion], error) {
	var p Page[Suggestion]
	err := c.do(ctx, request{op: opListSuggestions, query: f.query()}, &p)
	return p, err
}

// AllSuggestions walks every suggestion matching f (its Cursor is ignored).
func (c *Client) AllSuggestions(ctx context.Context, f SuggestionFilter) iter.Seq2[Suggestion, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[Suggestion], error) {
		f.Cursor = cur
		return c.ListSuggestions(ctx, f)
	})
}

// GetSuggestion returns one suggestion.
func (c *Client) GetSuggestion(ctx context.Context, id string) (*Suggestion, error) {
	var s Suggestion
	if err := c.do(ctx, request{op: opGetSuggestion, pathID: id}, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

func (c *Client) suggestionAction(ctx context.Context, op operation, id string, body any) (*Suggestion, error) {
	var s Suggestion
	if body == nil {
		body = struct{}{}
	}
	if err := c.do(ctx, request{op: op, pathID: id, body: body}, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// AcceptSuggestion applies a pending suggestion as the person's own decision.
func (c *Client) AcceptSuggestion(ctx context.Context, id string) (*Suggestion, error) {
	return c.suggestionAction(ctx, opAcceptSuggestion, id, nil)
}

// CorrectSuggestion applies the person's own answer instead and marks the
// suggestion rejected.
func (c *Client) CorrectSuggestion(ctx context.Context, id string, in SuggestionCorrection) (*Suggestion, error) {
	body := map[string]any{}
	if in.SetCategory || in.CategoryID != nil {
		body["category_id"] = in.CategoryID
	}
	if in.LabelIDs != nil {
		body["label_ids"] = in.LabelIDs
	}
	return c.suggestionAction(ctx, opCorrectSuggestion, id, body)
}

// RejectSuggestion turns a pending suggestion down; nothing is assigned.
func (c *Client) RejectSuggestion(ctx context.Context, id string) (*Suggestion, error) {
	return c.suggestionAction(ctx, opRejectSuggestion, id, nil)
}

// RevertSuggestion takes back an auto-applied categorisation (409
// not_reversible when the category has changed since).
func (c *Client) RevertSuggestion(ctx context.Context, id string) (*Suggestion, error) {
	return c.suggestionAction(ctx, opRevertSuggestion, id, nil)
}

// Alert states.
const (
	AlertOpen      = "open"
	AlertDismissed = "dismissed"
	AlertResolved  = "resolved"
)

// AlertModelText is optional wording a model wrote for an alert.
type AlertModelText struct {
	Text       string `json:"text"`
	Provider   string `json:"provider"`
	Model      string `json:"model"`
	Label      string `json:"label"`
	Provenance string `json:"provenance"`
}

// Alert is an in-app alert. Message is Ledger's own text; ModelText, when
// set, is labelled extra wording and never replaces it.
type Alert struct {
	ID         string            `json:"id"`
	Kind       string            `json:"kind"`
	ObjectType string            `json:"object_type"`
	ObjectID   string            `json:"object_id"`
	Facts      map[string]string `json:"facts"`
	Message    string            `json:"message"`
	// Subject names what the alert is about; nil when there is nothing to
	// name or the caller may not be told.
	Subject   *AlertSubject   `json:"subject"`
	ModelText *AlertModelText `json:"model_text"`
	State     string          `json:"state"`
	CreatedAt string          `json:"created_at"`
	ClosedAt  *string         `json:"closed_at"`
	Version   int64           `json:"version"`
}

// AlertSubject names what an alert is about.
type AlertSubject struct {
	Name         string  `json:"name"`
	CommitmentID string  `json:"commitment_id,omitempty"`
	EveryMonths  int     `json:"every_months,omitempty"`
	LogoURL      *string `json:"logo_url,omitempty"`
	Icon         string  `json:"icon,omitempty"`
	Color        string  `json:"color,omitempty"`
}

// AlertFilter filters ListAlerts; empty fields match everything.
type AlertFilter struct {
	ListOptions
	States     []string
	Kinds      []string
	ObjectType string
	ObjectID   string
}

func (f AlertFilter) query() url.Values {
	q := url.Values{}
	f.apply(q)
	for _, s := range f.States {
		q.Add("state", s)
	}
	for _, k := range f.Kinds {
		q.Add("kind", k)
	}
	setIf(q, "object_type", f.ObjectType)
	setIf(q, "object_id", f.ObjectID)
	return q
}

// AlertKind is one kind of alert as it stands. Value or Amount and Currency
// are its setting, by Unit; a kind without one has none of them.
type AlertKind struct {
	Kind          string  `json:"kind"`
	Group         string  `json:"group"`
	Title         string  `json:"title"`
	Raised        string  `json:"raised"`
	Template      string  `json:"template"`
	Cleared       string  `json:"cleared"`
	Unit          *string `json:"unit"`
	Value         *int    `json:"value"`
	Amount        *string `json:"amount"`
	Currency      *string `json:"currency"`
	Enabled       bool    `json:"enabled"`
	Pulse         bool    `json:"pulse"`
	Available     bool    `json:"available"`
	LastCheckedAt *string `json:"last_checked_at"`
	NextCheckAt   *string `json:"next_check_at"`
	Open          int     `json:"open"`
}

// ListAlertKinds returns every kind of alert; it is one page.
func (c *Client) ListAlertKinds(ctx context.Context) (Page[AlertKind], error) {
	var p Page[AlertKind]
	err := c.do(ctx, request{op: opListAlertKinds}, &p)
	return p, err
}

// ListAlerts returns one page of alerts, oldest first.
func (c *Client) ListAlerts(ctx context.Context, f AlertFilter) (Page[Alert], error) {
	var p Page[Alert]
	err := c.do(ctx, request{op: opListAlerts, query: f.query()}, &p)
	return p, err
}

// AllAlerts walks every alert matching f (its Cursor is ignored).
func (c *Client) AllAlerts(ctx context.Context, f AlertFilter) iter.Seq2[Alert, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[Alert], error) {
		f.Cursor = cur
		return c.ListAlerts(ctx, f)
	})
}

// GetAlert returns one alert.
func (c *Client) GetAlert(ctx context.Context, id string) (*Alert, error) {
	var a Alert
	if err := c.do(ctx, request{op: opGetAlert, pathID: id}, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// DismissAlert closes an open alert as dismissed; a dismissal sticks.
func (c *Client) DismissAlert(ctx context.Context, id string) (*Alert, error) {
	var a Alert
	if err := c.do(ctx, request{op: opDismissAlert, pathID: id, body: struct{}{}}, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// SuggestionRunInput selects what a suggestion run asks about: transactions
// placed on From (YYYY-MM-DD) or later, empty for all, for the named tasks
// (categorisation, label_suggestion).
type SuggestionRunInput struct {
	From  string
	Tasks []string
	// Confirmed is, per task, the number of transactions a person confirmed (a
	// preview's WillAsk): a run never asks about more. A preview ignores it.
	Confirmed map[string]int
}

// SuggestionRunRoute is a provider a task's questions go to and the fields
// each carries.
type SuggestionRunRoute struct {
	ModelRef
	Fields []string `json:"fields"`
}

// SuggestionTaskPreview is what a run would do for one task. State is "ready"
// or why the task cannot run; WillAsk is Eligible cut to the requests left
// this month, the newest first. Skipped counts transactions by the reason
// nothing is sent for them.
type SuggestionTaskPreview struct {
	Task          string               `json:"task"`
	State         string               `json:"state"`
	Eligible      int                  `json:"eligible"`
	WillAsk       int                  `json:"will_ask"`
	Skipped       map[string]int       `json:"skipped"`
	RequestsUsed  int                  `json:"requests_used"`
	RequestsLimit int                  `json:"requests_limit"`
	RequestsLeft  int                  `json:"requests_left"`
	AutoApply     bool                 `json:"auto_apply"`
	Routes        []SuggestionRunRoute `json:"routes"`
}

// SuggestionRunPreview is what a run would do. Transactions counts the
// distinct transactions some task would ask about.
type SuggestionRunPreview struct {
	From         *string                 `json:"from"`
	Transactions int                     `json:"transactions"`
	Tasks        []SuggestionTaskPreview `json:"tasks"`
}

// SuggestionTaskRun is the progress of one task of a run. Stopped is nil while
// it runs, then "completed" or why it ended early.
type SuggestionTaskRun struct {
	Task      string         `json:"task"`
	Planned   int            `json:"planned"`
	Confirmed *int           `json:"confirmed"`
	Total     int            `json:"total"`
	Done      int            `json:"done"`
	Asked     int            `json:"asked"`
	Suggested int            `json:"suggested"`
	Applied   int            `json:"applied"`
	Failed    int            `json:"failed"`
	Skipped   map[string]int `json:"skipped"`
	Stopped   *string        `json:"stopped"`
	// Refusal is the latest refused question of this task, nil when none was.
	Refusal *SuggestionRefusal `json:"refusal"`
}

// SuggestionRefusal says why a provider refused. Reason is model_not_found,
// key_refused, spend_limit, request_refused or refused; Message says it in
// plain words with what to do. HTTPStatus is nil when there was none.
type SuggestionRefusal struct {
	Reason     string `json:"reason"`
	HTTPStatus *int   `json:"http_status"`
	Provider   string `json:"provider"`
	Model      string `json:"model"`
	Message    string `json:"message"`
}

// SuggestionRun is a run; State is running, stopping or finished.
type SuggestionRun struct {
	ID         string              `json:"id"`
	State      string              `json:"state"`
	From       *string             `json:"from"`
	StartedAt  string              `json:"started_at"`
	FinishedAt *string             `json:"finished_at"`
	Tasks      []SuggestionTaskRun `json:"tasks"`
}

// SuggestionLatestRun is the latest run since the server started; Ran is false
// when there was none.
type SuggestionLatestRun struct {
	Ran bool           `json:"ran"`
	Run *SuggestionRun `json:"run"`
}

// PreviewSuggestionRun counts what a run would ask. It sends nothing to a
// provider (needs decisions:read).
func (c *Client) PreviewSuggestionRun(ctx context.Context, in SuggestionRunInput) (*SuggestionRunPreview, error) {
	q := url.Values{"task": in.Tasks}
	if in.From != "" {
		q.Set("from", in.From)
	}
	var out SuggestionRunPreview
	if err := c.do(ctx, request{op: opPreviewSuggestionRun, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// StartSuggestionRun starts asking about stored transactions in the background
// (needs decisions:write). It sends transaction details to the configured
// provider, which may charge for it.
func (c *Client) StartSuggestionRun(ctx context.Context, in SuggestionRunInput) (*SuggestionRun, error) {
	body := map[string]any{"tasks": in.Tasks}
	if in.From != "" {
		body["from"] = in.From
	}
	if len(in.Confirmed) > 0 {
		body["confirmed"] = in.Confirmed
	}
	var out SuggestionRun
	if err := c.do(ctx, request{op: opStartSuggestionRun, body: body}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// LatestSuggestionRun reads the progress or result of the latest run (needs
// decisions:read).
func (c *Client) LatestSuggestionRun(ctx context.Context) (*SuggestionLatestRun, error) {
	var out SuggestionLatestRun
	if err := c.do(ctx, request{op: opLatestSuggestionRun}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// StopSuggestionRun asks the run to stop after the question in hand (needs
// decisions:write).
func (c *Client) StopSuggestionRun(ctx context.Context, id string) (*SuggestionRun, error) {
	var out SuggestionRun
	if err := c.do(ctx, request{op: opStopSuggestionRun, pathID: id, body: struct{}{}}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
