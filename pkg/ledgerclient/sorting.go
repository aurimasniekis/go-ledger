package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// Sorting (ADR-0122, ADR-0123): the rules that give payments a category,
// labels, a title or a merchant, the runs over stored transactions, and the
// assistant that reads transactions. Rules and runs need sorting:read and
// sorting:write, the assistant's state and consent the integrations grants;
// routes that return transactions also need banking:read.

// SortingMatch says when a rule applies: a merchant or words, a direction
// ("in" or "out") and amounts from (included) and below (not included).
type SortingMatch struct {
	MerchantID  *string `json:"merchant_id"`
	Words       *string `json:"words"`
	Direction   *string `json:"direction"`
	AmountFrom  *Money  `json:"amount_from"`
	AmountBelow *Money  `json:"amount_below"`
}

// SortingSet says what a rule gives.
type SortingSet struct {
	CategoryID *string  `json:"category_id"`
	LabelIDs   []string `json:"label_ids,omitempty"`
	Title      *string  `json:"title"`
	MerchantID *string  `json:"merchant_id"`
}

// SortingRuleFields are the condition of a rule and what it gives.
type SortingRuleFields struct {
	Match SortingMatch `json:"match"`
	Set   SortingSet   `json:"set"`
}

// SortingRule is a saved rule. MadeBy is person or learned.
type SortingRule struct {
	ID string `json:"id"`
	SortingRuleFields
	Enabled         bool    `json:"enabled"`
	MerchantName    *string `json:"merchant_name"`
	SetMerchantName *string `json:"set_merchant_name"`
	MadeBy          string  `json:"made_by"`
	Used            int     `json:"used"`
	CreatedAt       string  `json:"created_at"`
	UpdatedAt       string  `json:"updated_at"`
	Version         int64   `json:"version"`
}

// SortingRuleRef names a rule that stands in the way of a write.
type SortingRuleRef struct {
	ID           string        `json:"id"`
	MerchantName string        `json:"merchant_name,omitempty"`
	Match        *SortingMatch `json:"match,omitempty"`
	Set          *SortingSet   `json:"set,omitempty"`
}

// NewSortingRule is the body of a create. Replaces names rules that are
// deleted in the same step.
type NewSortingRule struct {
	SortingRuleFields
	Enabled  *bool    `json:"enabled,omitempty"`
	Replaces []string `json:"replaces,omitempty"`
}

// SortingRuleChange is the merge patch of a rule: Match and Set replace the
// stored ones as a whole.
type SortingRuleChange struct {
	Match   *SortingMatch `json:"match,omitempty"`
	Set     *SortingSet   `json:"set,omitempty"`
	Enabled *bool         `json:"enabled,omitempty"`
}

// SortingRuleProposal is a rule that earlier choices add up to.
type SortingRuleProposal struct {
	SortingRuleFields
	MerchantName string `json:"merchant_name"`
	Choices      int    `json:"choices"`
}

// SortingLimit is an amount that tells two categories of a merchant apart.
type SortingLimit struct {
	At              Money                `json:"at"`
	BelowCategoryID string               `json:"below_category_id"`
	FromCategoryID  string               `json:"from_category_id"`
	Rounder         *SortingRounderLimit `json:"rounder"`
}

// SortingRounderLimit is a rounder limit with the payments it gets wrong.
type SortingRounderLimit struct {
	At            Money `json:"at"`
	Wrong         int   `json:"wrong"`
	ExampleAmount Money `json:"example_amount"`
}

// SortedTransaction is a transaction with what it holds now; Text is the
// bank's.
type SortedTransaction struct {
	ID             string   `json:"id"`
	Date           string   `json:"date"`
	Text           string   `json:"text"`
	Amount         Money    `json:"amount"`
	Title          *string  `json:"title"`
	Branch         *string  `json:"branch"`
	Kind           *string  `json:"kind"`
	MerchantID     *string  `json:"merchant_id"`
	MerchantName   *string  `json:"merchant_name"`
	CategoryID     *string  `json:"category_id"`
	CategoryOrigin *string  `json:"category_origin"`
	LabelIDs       []string `json:"label_ids"`
}

// SortingTried is a transaction that a tried rule matches. Verdict is changes,
// fits, kept or other_rule.
type SortingTried struct {
	Transaction SortedTransaction `json:"transaction"`
	Verdict     string            `json:"verdict"`
	Rule        int               `json:"rule"`
	CategoryID  *string           `json:"category_id"`
	Differs     bool              `json:"differs"`
}

// SortingPreview is what tried rules would do; nothing was changed.
type SortingPreview struct {
	Changes   int            `json:"changes"`
	Fits      int            `json:"fits"`
	Kept      int            `json:"kept"`
	OtherRule int            `json:"other_rule"`
	Limit     *SortingLimit  `json:"limit"`
	Items     []SortingTried `json:"items"`
	Truncated bool           `json:"truncated"`
}

// Kinds of a [SortingRun].
const (
	SortingRunRules     = "rules"
	SortingRunAssistant = "assistant"
)

// SortingRun is one pass over transactions.
type SortingRun struct {
	ID        string     `json:"id"`
	Kind      string     `json:"kind"`
	Trigger   string     `json:"trigger"`
	State     string     `json:"state"`
	Reason    *string    `json:"reason"`
	Planned   int        `json:"planned"`
	Done      int        `json:"done"`
	Changed   int        `json:"changed"`
	StartedBy MatchActor `json:"started_by"`
	StartedAt string     `json:"started_at"`
	EndedAt   *string    `json:"ended_at"`
	UndoneAt  *string    `json:"undone_at"`
}

// SortingScope is what a run looks at: rules (all enabled ones when empty; a
// run of rules only) and the date to start from (all when empty).
type SortingScope struct {
	Kind    string   `json:"kind"`
	RuleIDs []string `json:"rule_ids,omitempty"`
	From    string   `json:"from,omitempty"`
}

// SortingRunCount is what a run would handle, and how many of them today.
type SortingRunCount struct {
	Transactions int `json:"transactions"`
	Today        int `json:"today"`
}

// SortingChangeValue is a value with its name when it is an identifier.
type SortingChangeValue struct {
	Value string  `json:"value"`
	Name  *string `json:"name"`
}

// SortingChange is a value a run wrote.
type SortingChange struct {
	TransactionID string               `json:"transaction_id"`
	Field         string               `json:"field"`
	Before        []SortingChangeValue `json:"before"`
	After         []SortingChangeValue `json:"after"`
	Source        string               `json:"source"`
	Undone        bool                 `json:"undone"`
	Stands        bool                 `json:"stands"`
}

// SortingUndo is what an undo did: values restored, left because they were
// changed since, and things of the run removed or kept because they are used.
type SortingUndo struct {
	Restored int `json:"restored"`
	Left     int `json:"left"`
	Removed  int `json:"removed"`
	Kept     int `json:"kept"`
}

// SortingResult is a sorted transaction. By is rule, assistant or person.
type SortingResult struct {
	SortedTransaction
	By             string   `json:"by"`
	RuleID         *string  `json:"rule_id"`
	RunID          *string  `json:"run_id"`
	SaidCategoryID *string  `json:"said_category_id"`
	SaidBy         *string  `json:"said_by"`
	NewMerchant    bool     `json:"new_merchant"`
	NewLabelIDs    []string `json:"new_label_ids"`
}

// SortingCounts counts a whole month.
type SortingCounts struct {
	Transactions int `json:"transactions"`
	Rules        int `json:"rules"`
	Assistant    int `json:"assistant"`
	Person       int `json:"person"`
	Asked        int `json:"asked"`
}

// SortingResults is a page of a month's sorted transactions.
type SortingResults struct {
	Month  string        `json:"month"`
	Counts SortingCounts `json:"counts"`
	Page[SortingResult]
}

// Assistant is the state of the assistant. Reason is ready, or why it does
// not read.
type Assistant struct {
	Enabled      bool             `json:"enabled"`
	Reason       string           `json:"reason"`
	Until        *string          `json:"until"`
	Model        string           `json:"model"`
	Credential   string           `json:"credential"`
	KeySet       bool             `json:"key_set"`
	TokenSet     bool             `json:"token_set"`
	AfterRefresh bool             `json:"after_refresh"`
	Program      AssistantProgram `json:"program"`
	Waiting      AssistantWaiting `json:"waiting"`
	Usage        AssistantUsage   `json:"usage"`
	Run          *SortingRun      `json:"run"`
}

// AssistantProgram is the program the assistant runs in.
type AssistantProgram struct {
	Version *string `json:"version"`
	State   string  `json:"state"`
}

// AssistantWaiting counts transactions nobody read: New came since the
// consent, Old ones wait for a run, Tried ones were read and not settled.
type AssistantWaiting struct {
	New   int `json:"new"`
	Old   int `json:"old"`
	Tried int `json:"tried"`
}

// AssistantUsage is what was read and what it cost, in US dollars as Claude
// Code reports it.
type AssistantUsage struct {
	Today            int    `json:"today"`
	DailyLimit       int    `json:"daily_limit"`
	Month            int    `json:"month"`
	MonthlyCost      string `json:"monthly_cost"`
	MonthlyCostLimit string `json:"monthly_cost_limit"`
}

// AssistantSent is one thing the assistant is sent; ByProgram marks what
// Claude Code adds by itself.
type AssistantSent struct {
	ID        string `json:"id"`
	ByProgram bool   `json:"by_program"`
}

// AssistantConsent is what a person agreed to.
type AssistantConsent struct {
	Fields      []string   `json:"fields"`
	TextVersion int        `json:"text_version"`
	GrantedBy   MatchActor `json:"granted_by"`
	GrantedAt   string     `json:"granted_at"`
}

// AssistantTerms are what is sent now and the consent, nil without one.
type AssistantTerms struct {
	Sends       []AssistantSent   `json:"sends"`
	TextVersion int               `json:"text_version"`
	Consent     *AssistantConsent `json:"consent"`
	Covers      bool              `json:"covers"`
}

// AssistantOption is an answer to a question. Type is category, label, kind or
// text.
type AssistantOption struct {
	Type string  `json:"type"`
	ID   *string `json:"id"`
	Name string  `json:"name"`
}

// OpenQuestion is an open question about a transaction.
type OpenQuestion struct {
	Transaction SortedTransaction `json:"transaction"`
	Question    string            `json:"question"`
	Options     []AssistantOption `json:"options"`
	AskedAt     string            `json:"asked_at"`
}

// Remembered is what Ledger made of a category a person set: a rule, or rules
// it proposes in place of the ones in Replaces.
type Remembered struct {
	Rule     *SortingRule        `json:"rule"`
	Proposed []SortingRuleFields `json:"proposed"`
	Limit    *SortingLimit       `json:"limit"`
	Replaces []string            `json:"replaces"`
}

// AssistantAnswer is the outcome of answering a question.
type AssistantAnswer struct {
	Option     AssistantOption `json:"option"`
	Remembered *Remembered     `json:"remembered"`
}

// SortingRuleFilter filters the list of rules.
type SortingRuleFilter struct {
	ListOptions
	MerchantIDs []string
	CategoryIDs []string
}

func (f SortingRuleFilter) query() url.Values {
	q := url.Values{}
	f.apply(q)
	for _, id := range f.MerchantIDs {
		q.Add("merchant_id", id)
	}
	for _, id := range f.CategoryIDs {
		q.Add("category_id", id)
	}
	return q
}

// answer performs req and returns its decoded answer.
func answer[T any](ctx context.Context, c *Client, req request) (*T, error) {
	var out T
	if err := c.do(ctx, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ListSortingRules returns one page of rules.
func (c *Client) ListSortingRules(ctx context.Context, f SortingRuleFilter) (Page[SortingRule], error) {
	var p Page[SortingRule]
	err := c.do(ctx, request{op: opListSortingRules, query: f.query()}, &p)
	return p, err
}

// AllSortingRules walks every rule matching f.
func (c *Client) AllSortingRules(ctx context.Context, f SortingRuleFilter) iter.Seq2[SortingRule, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[SortingRule], error) {
		f.Cursor = cur
		return c.ListSortingRules(ctx, f)
	})
}

// GetSortingRule returns one rule.
func (c *Client) GetSortingRule(ctx context.Context, id string) (*SortingRule, error) {
	return answer[SortingRule](ctx, c, request{op: opGetSortingRule, pathID: id})
}

// CreateSortingRule creates a rule (409 sorting_rule_conflict names another
// one that sets something else for the same payments).
func (c *Client) CreateSortingRule(ctx context.Context, in NewSortingRule) (*SortingRule, error) {
	return answer[SortingRule](ctx, c, request{op: opCreateSortingRule, body: in})
}

// CreateSortingRules creates several rules in place of others: all or none.
func (c *Client) CreateSortingRules(ctx context.Context, rules []SortingRuleFields, replaces []string) ([]SortingRule, error) {
	out, err := answer[struct {
		Items []SortingRule `json:"items"`
	}](ctx, c, request{op: opCreateSortingRule, body: sortingRules{rules, replaces}})
	if err != nil {
		return nil, err
	}
	return out.Items, nil
}

type sortingRules struct {
	Rules    []SortingRuleFields `json:"rules"`
	Replaces []string            `json:"replaces,omitempty"`
}

// PreviewSortingRules tries rules against the stored transactions, without
// the saved ones in without.
func (c *Client) PreviewSortingRules(ctx context.Context, rules []SortingRuleFields, without []string) (*SortingPreview, error) {
	return answer[SortingPreview](ctx, c, request{op: opPreviewSortingRules, body: sortingRules{rules, without}})
}

// ListSortingRuleProposals returns the rules that earlier choices add up to.
func (c *Client) ListSortingRuleProposals(ctx context.Context) ([]SortingRuleProposal, error) {
	out, err := answer[struct {
		Items []SortingRuleProposal `json:"items"`
	}](ctx, c, request{op: opListSortingRuleProposals})
	if err != nil {
		return nil, err
	}
	return out.Items, nil
}

// UpdateSortingRule changes the rule whose current version is version.
func (c *Client) UpdateSortingRule(ctx context.Context, id string, version int64, in SortingRuleChange) (*SortingRule, error) {
	return answer[SortingRule](ctx, c, request{op: opUpdateSortingRule, pathID: id, version: version, body: in})
}

// DeleteSortingRule deletes a rule; what it gave stays.
func (c *Client) DeleteSortingRule(ctx context.Context, id string, version int64) error {
	return c.do(ctx, request{op: opDeleteSortingRule, pathID: id, version: version}, nil)
}

// PreviewSortingRun counts what a run would handle.
func (c *Client) PreviewSortingRun(ctx context.Context, s SortingScope) (*SortingRunCount, error) {
	return answer[SortingRunCount](ctx, c, request{op: opPreviewSortingRun, body: s})
}

// StartSortingRun starts a run over at most confirmed transactions, the number
// the preview gave. A run of the assistant sends their details to Anthropic
// and may cost money.
func (c *Client) StartSortingRun(ctx context.Context, s SortingScope, confirmed int) (*SortingRun, error) {
	return answer[SortingRun](ctx, c, request{op: opStartSortingRun, body: struct {
		SortingScope
		Confirmed int `json:"confirmed"`
	}{s, confirmed}})
}

// ListSortingRuns returns one page of runs, newest first; kind may be empty.
func (c *Client) ListSortingRuns(ctx context.Context, kind string, o ListOptions) (Page[SortingRun], error) {
	q := url.Values{}
	o.apply(q)
	setIf(q, "kind", kind)
	var p Page[SortingRun]
	err := c.do(ctx, request{op: opListSortingRuns, query: q}, &p)
	return p, err
}

// GetSortingRun returns one run.
func (c *Client) GetSortingRun(ctx context.Context, id string) (*SortingRun, error) {
	return answer[SortingRun](ctx, c, request{op: opGetSortingRun, pathID: id})
}

// ListSortingRunChanges returns one page of what a run changed.
func (c *Client) ListSortingRunChanges(ctx context.Context, id string, o ListOptions) (Page[SortingChange], error) {
	q := url.Values{}
	o.apply(q)
	var p Page[SortingChange]
	err := c.do(ctx, request{op: opListSortingRunChanges, pathID: id, query: q}, &p)
	return p, err
}

// StopSortingRun ends a run; what it changed stays.
func (c *Client) StopSortingRun(ctx context.Context, id string) (*SortingRun, error) {
	return answer[SortingRun](ctx, c, request{op: opStopSortingRun, pathID: id, body: struct{}{}})
}

// UndoSortingRun undoes a run, or only one transaction of it, or only one
// field of that transaction.
func (c *Client) UndoSortingRun(ctx context.Context, id, transactionID, field string) (*SortingUndo, error) {
	return answer[SortingUndo](ctx, c, request{op: opUndoSortingRun, pathID: id, body: struct {
		TransactionID string `json:"transaction_id,omitempty"`
		Field         string `json:"field,omitempty"`
	}{transactionID, field}})
}

// GetSortingResults returns a page of a month's sorted transactions; month
// (YYYY-MM) and by may be empty.
func (c *Client) GetSortingResults(ctx context.Context, month, by string, o ListOptions) (*SortingResults, error) {
	q := url.Values{}
	o.apply(q)
	setIf(q, "month", month)
	setIf(q, "by", by)
	return answer[SortingResults](ctx, c, request{op: opListSortingResults, query: q})
}

// GetAssistant returns the state of the assistant.
func (c *Client) GetAssistant(ctx context.Context) (*Assistant, error) {
	return answer[Assistant](ctx, c, request{op: opGetAssistant})
}

// GetAssistantConsent returns what the assistant sends and the consent.
func (c *Client) GetAssistantConsent(ctx context.Context) (*AssistantTerms, error) {
	return answer[AssistantTerms](ctx, c, request{op: opGetAssistantConsent})
}

// GrantAssistantConsent agrees to exactly the fields and text version that
// GetAssistantConsent returned. A sensitive write.
func (c *Client) GrantAssistantConsent(ctx context.Context, fields []string, textVersion int) (*AssistantTerms, error) {
	return answer[AssistantTerms](ctx, c, request{op: opGrantAssistantConsent, body: struct {
		Fields      []string `json:"fields"`
		TextVersion int      `json:"text_version"`
	}{fields, textVersion}})
}

// RevokeAssistantConsent takes the consent back and stops the assistant. A
// sensitive write.
func (c *Client) RevokeAssistantConsent(ctx context.Context) (*AssistantTerms, error) {
	return answer[AssistantTerms](ctx, c, request{op: opRevokeAssistantConsent, body: struct{}{}})
}

// ListAssistantQuestions returns one page of open questions.
func (c *Client) ListAssistantQuestions(ctx context.Context, o ListOptions) (Page[OpenQuestion], error) {
	q := url.Values{}
	o.apply(q)
	var p Page[OpenQuestion]
	err := c.do(ctx, request{op: opListAssistantQuestions, query: q}, &p)
	return p, err
}

// AnswerAssistantQuestion answers the question about a transaction; option is
// the place of the answer, counted from 0.
func (c *Client) AnswerAssistantQuestion(ctx context.Context, transactionID string, option int) (*AssistantAnswer, error) {
	return answer[AssistantAnswer](ctx, c, request{op: opAnswerAssistantQuestion, pathID: transactionID, body: struct {
		Option int `json:"option"`
	}{option}})
}
