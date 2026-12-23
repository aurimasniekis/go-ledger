package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// MatchingRule is an optional user-defined matching rule (decision D9,
// ADR-0072). It only creates suggestions; a confirming rule can also take part
// in an automatic confirmation, which still needs every safeguard of the
// matching engine.
type MatchingRule struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Expression string  `json:"expression"`
	Purpose    string  `json:"purpose"`
	Confirming bool    `json:"confirming"`
	Priority   int     `json:"priority"`
	Enabled    bool    `json:"enabled"`
	Archived   bool    `json:"archived"`
	ArchivedAt *string `json:"archived_at"`
	Version    int64   `json:"version"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
	// LastRun is the rule's outcome in the latest matching run that
	// evaluated it; nil when none has.
	LastRun *MatchingRuleLastRun `json:"last_run"`
}

// Outcomes of [MatchingRuleLastRun].
const (
	RuleRunComplete   = "complete"
	RuleRunIncomplete = "incomplete"
	RuleRunFailed     = "failed"
)

// MatchingRuleLastRun is one rule's outcome in a matching run (ADR-0106).
// The counts are of candidate pairs the rule was asked about and are nil
// exactly when Outcome is failed. Reasons are stable codes, empty exactly when
// the outcome is complete: evaluation_budget, time_limit, cancelled and
// evaluation_errors for an incomplete run, not_compiled and run_failed for a
// failed one. RuleVersion is the rule's version the run evaluated.
type MatchingRuleLastRun struct {
	At          string   `json:"at"`
	RuleVersion int64    `json:"rule_version"`
	Outcome     string   `json:"outcome"`
	Evaluated   *int     `json:"evaluated"`
	Matched     *int     `json:"matched"`
	Errors      *int     `json:"errors"`
	Reasons     []string `json:"reasons"`
}

// NewMatchingRule is the body of a create. The pointers are optional members:
// the server defaults purpose to matching, confirming to false, priority to 100
// and enabled to true. Creating a confirming rule is a sensitive write that
// needs the root token or a recently authenticated session.
type NewMatchingRule struct {
	Name       string `json:"name"`
	Expression string `json:"expression"`
	Purpose    string `json:"purpose,omitempty"`
	Confirming *bool  `json:"confirming,omitempty"`
	Priority   *int   `json:"priority,omitempty"`
	Enabled    *bool  `json:"enabled,omitempty"`
}

// RuleFilter filters the list of rules. Archived, Enabled and Confirming are
// "true", "false" or "" (both).
type RuleFilter struct {
	ListOptions
	Archived   string
	Enabled    string
	Confirming string
	Purpose    string
	NamePrefix string
}

func (f RuleFilter) query() url.Values {
	q := url.Values{}
	f.apply(q)
	setIf(q, "archived", f.Archived)
	setIf(q, "enabled", f.Enabled)
	setIf(q, "confirming", f.Confirming)
	setIf(q, "purpose", f.Purpose)
	setIf(q, "name[prefix]", f.NamePrefix)
	return q
}

// RuleSample is a sample for a dry run: the transaction and occurrence an
// expression sees as tx and occ. Amounts are exact decimal strings.
type RuleSample struct {
	Expression  string                `json:"expression"`
	Transaction RuleSampleTransaction `json:"transaction"`
	Occurrence  RuleSampleOccurrence  `json:"occurrence"`
}

// RuleSampleTransaction is the tx of a dry run.
type RuleSampleTransaction struct {
	Amount       string `json:"amount,omitempty"`
	Currency     string `json:"currency,omitempty"`
	Date         string `json:"date,omitempty"`
	Status       string `json:"status,omitempty"`
	Description  string `json:"description,omitempty"`
	Counterparty string `json:"counterparty,omitempty"`
}

// RuleSampleOccurrence is the occ of a dry run.
type RuleSampleOccurrence struct {
	Commitment  string `json:"commitment,omitempty"`
	Amount      string `json:"amount,omitempty"`
	Currency    string `json:"currency,omitempty"`
	DueDate     string `json:"due_date,omitempty"`
	PlannedDate string `json:"planned_date,omitempty"`
}

// RuleEvaluation is the outcome of a dry run. Error is set when the
// evaluation failed (the rule then does not match).
type RuleEvaluation struct {
	Matched bool    `json:"matched"`
	Error   *string `json:"error"`
}

// ListRules returns one page of rules (needs rules:read).
func (c *Client) ListRules(ctx context.Context, f RuleFilter) (Page[MatchingRule], error) {
	var p Page[MatchingRule]
	err := c.do(ctx, request{op: opListRules, query: f.query()}, &p)
	return p, err
}

// AllRules walks every rule matching f.
func (c *Client) AllRules(ctx context.Context, f RuleFilter) iter.Seq2[MatchingRule, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[MatchingRule], error) {
		f.Cursor = cur
		return c.ListRules(ctx, f)
	})
}

// CreateRule creates a rule (needs rules:write; a confirming one is a
// sensitive write).
func (c *Client) CreateRule(ctx context.Context, in NewMatchingRule) (*MatchingRule, error) {
	var r MatchingRule
	if err := c.do(ctx, request{op: opCreateRule, body: in}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// GetRule returns one rule.
func (c *Client) GetRule(ctx context.Context, id string) (*MatchingRule, error) {
	var r MatchingRule
	if err := c.do(ctx, request{op: opGetRule, pathID: id}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// UpdateRule applies a merge patch (name, expression, purpose, confirming,
// priority, enabled) to the rule whose current version is version.
func (c *Client) UpdateRule(ctx context.Context, id string, version int64, patch MergePatch) (*MatchingRule, error) {
	var r MatchingRule
	if err := c.do(ctx, request{op: opUpdateRule, pathID: id, version: version, body: patch}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// ArchiveRule archives a rule: it is kept and no longer evaluated.
func (c *Client) ArchiveRule(ctx context.Context, id string, version int64) (*MatchingRule, error) {
	var r MatchingRule
	if err := c.do(ctx, request{op: opArchiveRule, pathID: id, version: version, body: struct{}{}}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// UnarchiveRule makes an archived rule usable again.
func (c *Client) UnarchiveRule(ctx context.Context, id string, version int64) (*MatchingRule, error) {
	var r MatchingRule
	if err := c.do(ctx, request{op: opUnarchiveRule, pathID: id, version: version, body: struct{}{}}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// DeleteRule deletes a rule.
func (c *Client) DeleteRule(ctx context.Context, id string, version int64) error {
	return c.do(ctx, request{op: opDeleteRule, pathID: id, version: version}, nil)
}

// EvaluateRule dry-runs an expression on a sample; nothing is stored.
func (c *Client) EvaluateRule(ctx context.Context, in RuleSample) (*RuleEvaluation, error) {
	var out RuleEvaluation
	if err := c.do(ctx, request{op: opEvaluateRule, body: in}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
