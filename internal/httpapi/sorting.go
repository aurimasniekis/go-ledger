package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/logging"
)

// Paths of the sorting routes (ADR-0122, ADR-0123).
const (
	SortingRulesPath   = APIPrefix + "/sorting-rules"
	SortingRunsPath    = APIPrefix + "/sorting-runs"
	SortingResultsPath = APIPrefix + "/sorting-results"
)

// Error codes of the sorting routes (all 409).
const (
	// CodeSortingRuleConflict: another rule sets something else for the same
	// payments; sorting_rules names it.
	CodeSortingRuleConflict Code = "sorting_rule_conflict"
	// CodeSortingRuleInUse: sorting rules use the merchant; sorting_rules names
	// them.
	CodeSortingRuleInUse Code = "sorting_rule_in_use"
	// CodeSortingRunActive: a run of this kind is going on, or the run to undo
	// has not ended.
	CodeSortingRunActive Code = "sorting_run_active"
	// CodeSortingRunEnded: the run to stop has ended.
	CodeSortingRunEnded Code = "sorting_run_ended"
	// CodeNothingToSort: a run would have nothing to do.
	CodeNothingToSort Code = "nothing_to_sort"
	// CodeAlreadyUndone: the run or the value was undone before.
	CodeAlreadyUndone Code = "already_undone"
	// CodeChangedSince: the value cannot be undone, because it was changed
	// after the run.
	CodeChangedSince Code = "changed_since"
)

var (
	grantSortingRead  = authz.G(authz.ResourceSorting, authz.ActionRead)
	grantSortingWrite = authz.G(authz.ResourceSorting, authz.ActionWrite)
)

// SortingStore keeps the rules and what the runs did.
type SortingStore interface {
	Rules(ctx context.Context) ([]sorting.Rule, error)
	Rule(ctx context.Context, id string) (sorting.Rule, error)
	Uses(ctx context.Context) (map[string]int, error)
	SaveRules(ctx context.Context, actor audit.Actor, fields []sorting.Fields, by sorting.MadeBy, replaces []string) ([]sorting.Rule, error)
	UpdateRule(ctx context.Context, actor audit.Actor, id string, expected int64, change func(sorting.Fields) sorting.Fields) (sorting.Rule, error)
	DeleteRule(ctx context.Context, actor audit.Actor, id string, expected int64) error
	Try(ctx context.Context, tried []sorting.Rule, replaced []string) (sorting.Preview, error)
	Limit(ctx context.Context, merchantID string) (*sorting.Limit, error)
	Proposals(ctx context.Context) ([]sorting.Proposal, error)
	Run(ctx context.Context, id string) (sorting.Run, error)
	Runs(ctx context.Context, kind sorting.RunKind, before string, limit int) ([]sorting.Run, error)
	Changes(ctx context.Context, runID, afterID, afterField string, limit int) ([]sorting.Change, error)
	Undo(ctx context.Context, actor audit.Actor, runID, transactionID string, f sorting.Field) (sorting.Undo, error)
	Results(ctx context.Context, from, to string, by sorting.By) ([]sorting.Sorted, sorting.Month, error)
	Questions(ctx context.Context, ids ...string) ([]sorting.Question, error)
	Answer(ctx context.Context, actor audit.Actor, transactionID string, option int) (sorting.Option, error)
	Settled(ctx context.Context, transactionID string, f sorting.Field) error
}

// Sorter runs the rules and the assistant.
type Sorter interface {
	// Sort handles what is new, in the background.
	Sort()
	Count(ctx context.Context, kind sorting.RunKind, scope sorting.Scope) (sorting.Count, error)
	Start(ctx context.Context, actor audit.Actor, kind sorting.RunKind, scope sorting.Scope, confirmed int) (sorting.Run, error)
	Stop(ctx context.Context, actor audit.Actor, id string) (sorting.Run, error)
	Remember(ctx context.Context, actor audit.Actor, transactionID string) (*sorting.Remembered, error)
	State(ctx context.Context) (sorting.AssistantState, error)
	Grant(ctx context.Context, actor audit.Actor, fields []string, textVersion int) (*sorting.Consent, error)
	Revoke(ctx context.Context, actor audit.Actor) error
}

// sortedMatches lets the rules run after a person confirmed a payment: its
// commitment's category is given to it then (ADR-0123).
type sortedMatches struct {
	matches.Store
	sort func()
}

func sortAfterMatch(st matches.Store, run Sorter) matches.Store {
	if st == nil || run == nil {
		return st
	}
	return sortedMatches{Store: st, sort: run.Sort}
}

func (m sortedMatches) after(c matches.Change, err error) (matches.Change, error) {
	if err == nil && c.Match.State == matches.StateConfirmed {
		m.sort()
	}
	return c, err
}

func (m sortedMatches) Create(ctx context.Context, actor audit.Actor, n matches.New) (matches.Change, error) {
	return m.after(m.Store.Create(ctx, actor, n))
}

func (m sortedMatches) Confirm(ctx context.Context, actor audit.Actor, id string, expected int64, allowOverpayment bool, reason *string) (matches.Change, error) {
	return m.after(m.Store.Confirm(ctx, actor, id, expected, allowOverpayment, reason))
}

func (m sortedMatches) ConfirmReplacing(ctx context.Context, actor audit.Actor, id string, expected int64, r matches.Replacement) (matches.Change, error) {
	return m.after(m.Store.ConfirmReplacing(ctx, actor, id, expected, r))
}

type sortingRuleRef struct {
	ID           string            `json:"id"`
	MerchantName string            `json:"merchant_name,omitempty"`
	Match        *sortingMatchJSON `json:"match,omitempty"`
	Set          *sortingSetJSON   `json:"set,omitempty"`
}

type sortingMatchJSON struct {
	MerchantID  *string      `json:"merchant_id"`
	Words       *string      `json:"words"`
	Direction   *string      `json:"direction"`
	AmountFrom  *money.Money `json:"amount_from"`
	AmountBelow *money.Money `json:"amount_below"`
}

type sortingSetJSON struct {
	CategoryID *string  `json:"category_id"`
	LabelIDs   []string `json:"label_ids"`
	Title      *string  `json:"title"`
	MerchantID *string  `json:"merchant_id"`
}

type sortingFieldsJSON struct {
	Match sortingMatchJSON `json:"match"`
	Set   sortingSetJSON   `json:"set"`
}

type sortingRuleJSON struct {
	ID string `json:"id"`
	sortingFieldsJSON
	Enabled bool `json:"enabled"`
	// MerchantName and SetMerchantName are the names of match.merchant_id and
	// set.merchant_id.
	MerchantName    *string        `json:"merchant_name"`
	SetMerchantName *string        `json:"set_merchant_name"`
	MadeBy          sorting.MadeBy `json:"made_by"`
	// Used is how many transactions hold a value of the rule now.
	Used      int       `json:"used"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	Version   int64     `json:"version"`
}

func toSortingFieldsJSON(f sorting.Fields) sortingFieldsJSON {
	labels := f.Set.LabelIDs
	if labels == nil {
		labels = []string{}
	}
	return sortingFieldsJSON{
		Match: sortingMatchJSON{MerchantID: strPtr(f.Match.MerchantID), Words: strPtr(f.Match.Words), Direction: strPtr(string(f.Match.Direction)), AmountFrom: f.Match.AmountFrom, AmountBelow: f.Match.AmountBelow},
		Set:   sortingSetJSON{CategoryID: strPtr(f.Set.CategoryID), LabelIDs: labels, Title: strPtr(f.Set.Title), MerchantID: strPtr(f.Set.MerchantID)},
	}
}

func toSortingRuleJSON(r sorting.Rule, used int) sortingRuleJSON {
	return sortingRuleJSON{ID: r.ID, sortingFieldsJSON: toSortingFieldsJSON(r.Fields), Enabled: r.Enabled, MerchantName: strPtr(r.MerchantName), SetMerchantName: strPtr(r.SetMerchantName),
		MadeBy: r.MadeBy, Used: used, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, Version: r.Version}
}

type sortingLimitJSON struct {
	At              money.Money         `json:"at"`
	BelowCategoryID string              `json:"below_category_id"`
	FromCategoryID  string              `json:"from_category_id"`
	Rounder         *sortingRounderJSON `json:"rounder"`
}

// sortingRounderJSON is a rounder limit and how many payments it would put on
// the wrong side.
type sortingRounderJSON struct {
	At            money.Money `json:"at"`
	Wrong         int         `json:"wrong"`
	ExampleAmount money.Money `json:"example_amount"`
}

func toSortingLimitJSON(l *sorting.Limit) *sortingLimitJSON {
	if l == nil {
		return nil
	}
	out := &sortingLimitJSON{At: l.At, BelowCategoryID: l.BelowCategory, FromCategoryID: l.FromCategory}
	if r := l.Rounder; r != nil {
		out.Rounder = &sortingRounderJSON{At: r.At, Wrong: r.Wrong, ExampleAmount: r.Example.Amount}
	}
	return out
}

// rememberedJSON says what Ledger made of the person's choice: a rule it made,
// or rules it offers in place of the ones in replaces.
type rememberedJSON struct {
	Rule     *sortingRuleJSON    `json:"rule"`
	Proposed []sortingFieldsJSON `json:"proposed"`
	Limit    *sortingLimitJSON   `json:"limit"`
	Replaces []string            `json:"replaces"`
}

// remember learns from a category that the person has just set and closes the
// question about it. It never fails the change: that is stored already.
func remember(r *http.Request, st SortingStore, run Sorter, transactionID string) *rememberedJSON {
	if st == nil || run == nil {
		return nil
	}
	failed := func(err error) {
		logging.FromContext(r.Context()).WarnContext(r.Context(), "learning from a chosen category failed", "error", err.Error())
	}
	if err := st.Settled(r.Context(), transactionID, sorting.FieldCategory); err != nil {
		failed(err)
	}
	if p, _ := authz.FromContext(r.Context()); !p.Allows(grantSortingWrite) {
		return nil
	}
	got, err := run.Remember(r.Context(), matchActor(r), transactionID)
	if err != nil {
		failed(err)
		return nil
	}
	if got == nil {
		return nil
	}
	out := &rememberedJSON{Proposed: []sortingFieldsJSON{}, Replaces: []string{}}
	if got.Rule != nil {
		j := toSortingRuleJSON(*got.Rule, 0)
		out.Rule = &j
	}
	if l := got.Lesson; l != nil {
		for _, f := range l.Propose {
			out.Proposed = append(out.Proposed, toSortingFieldsJSON(f))
		}
		out.Limit = toSortingLimitJSON(l.Limit)
		out.Replaces = append(out.Replaces, l.Replaces...)
	}
	return out
}

type sortingRunJSON struct {
	ID      string           `json:"id"`
	Kind    sorting.RunKind  `json:"kind"`
	Trigger sorting.Trigger  `json:"trigger"`
	State   sorting.RunState `json:"state"`
	// Reason is a code that says why the run stopped or failed.
	Reason    *string     `json:"reason"`
	Planned   int         `json:"planned"`
	Done      int         `json:"done"`
	Changed   int         `json:"changed"`
	StartedBy deciderJSON `json:"started_by"`
	StartedAt time.Time   `json:"started_at"`
	EndedAt   *time.Time  `json:"ended_at"`
	UndoneAt  *time.Time  `json:"undone_at"`
}

func toSortingRunJSON(r sorting.Run) sortingRunJSON {
	return sortingRunJSON{ID: r.ID, Kind: r.Kind, Trigger: r.Trigger, State: r.State, Reason: strPtr(r.Reason), Planned: r.Planned, Done: r.Done, Changed: r.Changed,
		StartedBy: toActorJSON(r.StartedBy), StartedAt: r.StartedAt, EndedAt: r.EndedAt, UndoneAt: r.UndoneAt}
}

type sortingValueJSON struct {
	Value string  `json:"value"`
	Name  *string `json:"name"`
}

type sortingChangeJSON struct {
	TransactionID string             `json:"transaction_id"`
	Field         sorting.Field      `json:"field"`
	Before        []sortingValueJSON `json:"before"`
	After         []sortingValueJSON `json:"after"`
	Source        string             `json:"source"`
	Undone        bool               `json:"undone"`
	// Stands is false when the value was replaced since.
	Stands bool `json:"stands"`
}

func toSortingValuesJSON(vs []sorting.Value) []sortingValueJSON {
	out := make([]sortingValueJSON, len(vs))
	for i, v := range vs {
		out[i] = sortingValueJSON{Value: v.Value, Name: strPtr(v.Name)}
	}
	return out
}

// sortedJSON is a transaction with what it holds now. text is the bank's own.
type sortedJSON struct {
	ID             string               `json:"id"`
	Date           calendar.Date        `json:"date"`
	Text           string               `json:"text"`
	Amount         money.Money          `json:"amount"`
	Title          *string              `json:"title"`
	Branch         *string              `json:"branch"`
	Kind           *string              `json:"kind"`
	MerchantID     *string              `json:"merchant_id"`
	MerchantName   *string              `json:"merchant_name"`
	CategoryID     *string              `json:"category_id"`
	CategoryOrigin *organisation.Origin `json:"category_origin"`
	LabelIDs       []string             `json:"label_ids"`
}

func toSortedJSON(s sorting.Stored) sortedJSON {
	out := sortedJSON{ID: s.ID, Date: s.Date, Text: s.Text, Amount: s.Amount, Title: strPtr(s.Title.Value), Branch: strPtr(s.Branch.Value), Kind: strPtr(s.Kind.Value),
		MerchantID: strPtr(s.MerchantID), MerchantName: strPtr(s.MerchantName), CategoryID: strPtr(s.Category.Value), LabelIDs: []string{}}
	if o := s.Category.Origin; o != "" {
		out.CategoryOrigin = &o
	}
	for _, l := range s.Labels {
		out.LabelIDs = append(out.LabelIDs, l.Value)
	}
	return out
}

type sortingResultJSON struct {
	sortedJSON
	By sorting.By `json:"by"`
	// RuleID is the rule that gave the category, RunID the last run that
	// changed the transaction and can be undone for it.
	RuleID *string `json:"rule_id"`
	RunID  *string `json:"run_id"`
	// SaidCategoryID is the automatic category that the person replaced, SaidBy
	// who gave it; null when a payment's commitment did.
	SaidCategoryID *string  `json:"said_category_id"`
	SaidBy         *string  `json:"said_by"`
	NewMerchant    bool     `json:"new_merchant"`
	NewLabelIDs    []string `json:"new_label_ids"`
}

type sortingCountsJSON struct {
	Transactions int `json:"transactions"`
	Rules        int `json:"rules"`
	Assistant    int `json:"assistant"`
	Person       int `json:"person"`
	Asked        int `json:"asked"`
}

type sortingResultsJSON struct {
	Month  string            `json:"month"`
	Counts sortingCountsJSON `json:"counts"`
	Page[sortingResultJSON]
}

type sortingTriedJSON struct {
	Transaction sortedJSON      `json:"transaction"`
	Verdict     sorting.Verdict `json:"verdict"`
	// Rule is the place of the tried rule that matched, counted from 0.
	Rule int `json:"rule"`
	// CategoryID is the category all rules together give; null when none does.
	CategoryID *string `json:"category_id"`
	Differs    bool    `json:"differs"`
}

type sortingPreviewJSON struct {
	Changes int `json:"changes"`
	Fits    int `json:"fits"`
	Kept    int `json:"kept"`
	Other   int `json:"other_rule"`
	// Limit is the amount that tells the merchant's categories apart.
	Limit *sortingLimitJSON `json:"limit"`
	// Items are at most 500 matching transactions by amount.
	Items     []sortingTriedJSON `json:"items"`
	Truncated bool               `json:"truncated"`
}

type sortingProposalJSON struct {
	sortingFieldsJSON
	MerchantName string `json:"merchant_name"`
	Choices      int    `json:"choices"`
}

// sortingError maps the errors of the sorting packages to API errors.
func sortingError(err error) error {
	conflict := func(c Code) error {
		return &Error{Status: http.StatusConflict, Code: c, Message: err.Error(), Cause: err}
	}
	var ve *commitments.ValidationError
	var ce *sorting.ConflictError
	var ue *sorting.InUseError
	var ne *sorting.NotReadyError
	switch {
	case errors.As(err, &ve) && len(ve.Errors) > 0:
		return fieldErrors(ve.Errors)
	case errors.As(err, &ce):
		return ruleConflict(ce)
	case errors.As(err, &ue):
		return &Error{Status: http.StatusConflict, Code: CodeSortingRuleInUse, Message: ue.Error(), Cause: ue, sortingRules: ruleRefs(ue.RuleIDs)}
	case errors.As(err, &ne):
		return &Error{Status: http.StatusConflict, Code: CodeAssistantNotReady, Message: err.Error(), Cause: err}
	case errors.Is(err, sorting.ErrRunning), errors.Is(err, sorting.ErrStillRunning):
		return conflict(CodeSortingRunActive)
	case errors.Is(err, sorting.ErrNotRunning):
		return conflict(CodeSortingRunEnded)
	case errors.Is(err, sorting.ErrNothing):
		return conflict(CodeNothingToSort)
	case errors.Is(err, sorting.ErrUndone):
		return conflict(CodeAlreadyUndone)
	case errors.Is(err, sorting.ErrChangedSince):
		return conflict(CodeChangedSince)
	case errors.Is(err, sorting.ErrListChanged), errors.Is(err, sorting.ErrNoConsent):
		return conflict(CodeAssistantConsentChanged)
	case errors.Is(err, sorting.ErrAnswered):
		return conflict(CodeQuestionAnswered)
	}
	return organisationError(err)
}

// ruleConflict names the rule that contradicts another one.
func ruleConflict(e *sorting.ConflictError) *Error {
	f := toSortingFieldsJSON(e.Rule.Fields)
	return &Error{Status: http.StatusConflict, Code: CodeSortingRuleConflict, Message: e.Error(), Cause: e,
		sortingRules: []sortingRuleRef{{ID: e.Rule.ID, MerchantName: e.Rule.MerchantName, Match: &f.Match, Set: &f.Set}}}
}

func ruleRefs(ids []string) []sortingRuleRef {
	var out []sortingRuleRef
	for _, id := range ids {
		out = append(out, sortingRuleRef{ID: id})
	}
	return out
}

type fail = func(field, message string)

// decodeSortingFields reads match and set. Both are replaced as a whole.
func decodeSortingFields(doc map[string]json.RawMessage, base sorting.Fields, prefix string, bad fail) sorting.Fields {
	f := base
	object := func(name string, members []string) map[string]json.RawMessage {
		raw, ok := doc[name]
		if !ok {
			return nil
		}
		m := map[string]json.RawMessage{}
		if isJSONNull(raw) || json.Unmarshal(raw, &m) != nil {
			bad(prefix+name, prefix+name+" must be an object")
			return nil
		}
		for _, k := range slices.Sorted(mapKeys(m)) {
			if !slices.Contains(members, k) {
				bad(prefix+name+"."+k, "unknown field "+prefix+name+"."+k)
			}
		}
		return m
	}
	str := func(m map[string]json.RawMessage, name, key string) string {
		var v *string
		if raw, ok := m[key]; ok && json.Unmarshal(raw, &v) != nil {
			bad(prefix+name+"."+key, prefix+name+"."+key+" must be a string or null")
		}
		if v == nil {
			return ""
		}
		return *v
	}
	if m := object("match", []string{"merchant_id", "words", "direction", "amount_from", "amount_below"}); m != nil {
		amount := func(key string) *money.Money {
			raw, ok := m[key]
			if !ok || isJSONNull(raw) {
				return nil
			}
			v := decodeMoney(prefix+"match."+key, raw, func(_, field, msg string) { bad(field, msg) })
			return &v
		}
		f.Match = sorting.Match{MerchantID: str(m, "match", "merchant_id"), Words: str(m, "match", "words"), Direction: sorting.Direction(str(m, "match", "direction")),
			AmountFrom: amount("amount_from"), AmountBelow: amount("amount_below")}
	}
	if m := object("set", []string{"category_id", "label_ids", "title", "merchant_id"}); m != nil {
		f.Set = sorting.Set{CategoryID: str(m, "set", "category_id"), Title: str(m, "set", "title"), MerchantID: str(m, "set", "merchant_id")}
		if raw, ok := m["label_ids"]; ok && json.Unmarshal(raw, &f.Set.LabelIDs) != nil {
			bad(prefix+"set.label_ids", prefix+"set.label_ids must be a list of identifiers")
		}
	}
	return f
}

// body collects the problems of a request body.
type bodyErrors struct{ errs []commitments.FieldError }

func (b *bodyErrors) add(field, message string) {
	b.errs = append(b.errs, commitments.FieldError{Field: field, Message: message})
}

func (b *bodyErrors) unknown(doc map[string]json.RawMessage, known ...string) {
	for _, k := range slices.Sorted(mapKeys(doc)) {
		if !slices.Contains(known, k) {
			b.add(k, "unknown field "+k)
		}
	}
}

func (b *bodyErrors) decode(doc map[string]json.RawMessage, key string, dst any, message string) {
	if raw, ok := doc[key]; ok && json.Unmarshal(raw, dst) != nil {
		b.add(key, message)
	}
}

func (b *bodyErrors) err() error {
	if len(b.errs) == 0 {
		return nil
	}
	return fieldErrors(b.errs)
}

// decodeRuleList reads the rules of a preview or a create that makes several.
func decodeRuleList(raw json.RawMessage, b *bodyErrors) []sorting.Fields {
	var docs []map[string]json.RawMessage
	if json.Unmarshal(raw, &docs) != nil || len(docs) == 0 || len(docs) > maxRulesAtOnce {
		b.add("rules", "rules must be a list of 1 to 100 rules")
		return nil
	}
	var out []sorting.Fields
	for _, d := range docs {
		for _, k := range slices.Sorted(mapKeys(d)) {
			if k != "match" && k != "set" {
				b.add("rules."+k, "unknown field rules."+k)
			}
		}
		out = append(out, decodeSortingFields(d, sorting.Fields{Enabled: true}, "rules.", b.add))
	}
	return out
}

const (
	maxRulesAtOnce  = 100
	maxPreviewItems = 500
)

// decodeSortingScope reads what a run looks at.
func decodeSortingScope(doc map[string]json.RawMessage, b *bodyErrors) (sorting.RunKind, sorting.Scope) {
	var kind sorting.RunKind
	var scope sorting.Scope
	b.decode(doc, "kind", &kind, "kind must be rules or assistant")
	if !kind.Valid() {
		b.add("kind", "kind must be rules or assistant")
	}
	b.decode(doc, "rule_ids", &scope.RuleIDs, "rule_ids must be a list of identifiers")
	if kind == sorting.RunAssistant && len(scope.RuleIDs) > 0 {
		b.add("rule_ids", "rule_ids belong to a run of rules")
	}
	b.decode(doc, "from", &scope.From, "from must be a date, YYYY-MM-DD, or null")
	return kind, scope
}

// pageAfter returns the part of a list after an item, one more than the page
// holds, as [NewPage] wants it.
func pageAfter[T any](items []T, q ListQuery, id func(T) string) []T {
	if q.After != "" {
		i := slices.IndexFunc(items, func(t T) bool { return id(t) == q.After })
		items = items[i+1:]
	}
	return items[:min(len(items), q.Limit+1)]
}

// needs refuses a caller that lacks a grant beside the route's own.
func needs(r *http.Request, what string, gs ...authz.Grant) error {
	p, _ := authz.FromContext(r.Context())
	for _, g := range gs {
		if !p.Allows(g) {
			return Forbidden(what + " also needs the " + g.String() + " grant")
		}
	}
	return nil
}

func isID(name string) func(string) error {
	return func(v string) error {
		if !resource.ValidID(v) {
			return errors.New(name + " must be an identifier")
		}
		return nil
	}
}

// sortingHandle registers a route of the sorting and assistant API; without
// the services (in tests that do not wire them) it answers 503.
func sortingHandle(s *Server, ok bool) func(pattern string, access Access, h func(w http.ResponseWriter, r *http.Request) error) {
	return func(pattern string, access Access, h func(w http.ResponseWriter, r *http.Request) error) {
		s.HandleAPI(pattern, access, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !ok {
				WriteError(w, r, Unavailable("sorting is not available", nil))
				return
			}
			if err := h(w, r); err != nil {
				WriteError(w, r, sortingError(err))
			}
		}))
	}
}

func registerSorting(s *Server, st SortingStore, run Sorter, today func(context.Context) (calendar.Date, error)) {
	handle := sortingHandle(s, st != nil && run != nil)
	registerSortingRules(handle, st)
	registerSortingRuns(handle, st, run)

	handle("GET "+SortingResultsPath, Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		if err := needs(r, "reading what was sorted", grantBankingRead); err != nil {
			return err
		}
		q, err := ParseList(r, ListSpec{Filters: map[string]FilterSpec{
			"month": {Ops: []FilterOp{OpEq}, Check: func(v string) error { _, err := calendar.ParseYearMonth(v); return err }},
			"by": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
				if !slices.Contains([]sorting.By{sorting.ByRule, sorting.ByAssistant, sorting.ByPerson}, sorting.By(v)) {
					return errors.New("by must be rule, assistant or person")
				}
				return nil
			}},
		}})
		if err != nil {
			return err
		}
		by, err := single(q, "by")
		if err != nil {
			return err
		}
		name, err := single(q, "month")
		if err != nil {
			return err
		}
		month, err := calendar.ParseYearMonth(name)
		if name == "" {
			var d calendar.Date
			d, err = today(r.Context())
			month = d.YearMonth()
		}
		if err != nil {
			return err
		}
		next, err := month.AddMonths(1)
		if err != nil {
			return Validation("month", "month is out of range")
		}
		items, m, err := st.Results(r.Context(), month.String()+"-01", next.String()+"-01", sorting.By(by))
		if err != nil {
			return err
		}
		out := make([]sortingResultJSON, 0, q.Limit)
		for _, x := range pageAfter(items, q, func(x sorting.Sorted) string { return x.ID }) {
			j := sortingResultJSON{sortedJSON: toSortedJSON(x.Stored), By: x.By, RuleID: strPtr(x.RuleID), RunID: strPtr(x.RunID), SaidCategoryID: strPtr(x.Said), SaidBy: strPtr(string(x.SaidBy)), NewMerchant: x.NewMerchant, NewLabelIDs: x.NewLabels}
			if j.NewLabelIDs == nil {
				j.NewLabelIDs = []string{}
			}
			out = append(out, j)
		}
		WriteJSON(w, http.StatusOK, sortingResultsJSON{Month: month.String(),
			Counts: sortingCountsJSON{Transactions: m.Total, Rules: m.Rules, Assistant: m.Assistant, Person: m.Person, Asked: m.Asked},
			Page:   NewPage(out, q, func(x sortingResultJSON) string { return x.ID })})
		return nil
	})
}

type handleFunc = func(pattern string, access Access, h func(w http.ResponseWriter, r *http.Request) error)

func registerSortingRules(handle handleFunc, st SortingStore) {
	item := SortingRulesPath + "/{id}"
	respond := func(w http.ResponseWriter, r *http.Request, status int, rule sorting.Rule) error {
		uses, err := st.Uses(r.Context())
		if err != nil {
			return err
		}
		SetVersion(w, rule.Version)
		WriteJSON(w, status, toSortingRuleJSON(rule, uses[rule.ID]))
		return nil
	}
	// stale answers a write to an older version with the rule as it is.
	stale := func(r *http.Request, id string, err error) error {
		var vc *resource.VersionConflictError
		if errors.As(err, &vc) {
			if cur, e := st.Rule(r.Context(), id); e == nil {
				return VersionConflict(cur.Version, toSortingRuleJSON(cur, 0))
			}
		}
		return err
	}

	handle("GET "+SortingRulesPath, Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		q, err := ParseList(r, ListSpec{Filters: map[string]FilterSpec{
			"merchant_id": {Ops: []FilterOp{OpEq}, Check: isID("merchant_id")},
			"category_id": {Ops: []FilterOp{OpEq}, Check: isID("category_id")},
		}})
		if err != nil {
			return err
		}
		rules, err := st.Rules(r.Context())
		if err != nil {
			return err
		}
		uses, err := st.Uses(r.Context())
		if err != nil {
			return err
		}
		merchants, categories := q.Filter("merchant_id", OpEq), q.Filter("category_id", OpEq)
		rules = slices.DeleteFunc(rules, func(x sorting.Rule) bool {
			return x.ID <= q.After || len(merchants) > 0 && !slices.Contains(merchants, x.Match.MerchantID) || len(categories) > 0 && !slices.Contains(categories, x.Set.CategoryID)
		})
		slices.SortFunc(rules, func(a, b sorting.Rule) int { return strings.Compare(a.ID, b.ID) })
		out := []sortingRuleJSON{}
		for _, x := range rules[:min(len(rules), q.Limit+1)] {
			out = append(out, toSortingRuleJSON(x, uses[x.ID]))
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(x sortingRuleJSON) string { return x.ID }))
		return nil
	})

	// A create makes one rule, or with rules several at once: all or none.
	// They can take the place of others in the same step.
	handle("POST "+SortingRulesPath, Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		var fields []sorting.Fields
		var replaces []string
		b.decode(doc, "replaces", &replaces, "replaces must be a list of identifiers")
		raw, several := doc["rules"]
		if several {
			b.unknown(doc, "rules", "replaces")
			fields = decodeRuleList(raw, &b)
		} else {
			b.unknown(doc, "match", "set", "enabled", "replaces")
			f := decodeSortingFields(doc, sorting.Fields{Enabled: true}, "", b.add)
			b.decode(doc, "enabled", &f.Enabled, "enabled must be true or false")
			fields = []sorting.Fields{f}
		}
		if err := b.err(); err != nil {
			return err
		}
		made, err := st.SaveRules(r.Context(), matchActor(r), fields, sorting.MadeByPerson, replaces)
		if err != nil {
			return err
		}
		if !several {
			w.Header().Set("Location", SortingRulesPath+"/"+made[0].ID)
			return respond(w, r, http.StatusCreated, made[0])
		}
		out := struct {
			Items []sortingRuleJSON `json:"items"`
		}{Items: []sortingRuleJSON{}}
		for _, x := range made {
			out.Items = append(out.Items, toSortingRuleJSON(x, 0))
		}
		WriteJSON(w, http.StatusCreated, out)
		return nil
	})

	// Like the dry run of a matching rule, it needs the grant to write: a
	// state-changing method never goes with a read grant.
	handle("POST "+SortingRulesPath+"/preview", Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		if err := needs(r, "trying a rule", grantBankingRead); err != nil {
			return err
		}
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		b.unknown(doc, "rules", "replaces")
		var replaces []string
		b.decode(doc, "replaces", &replaces, "replaces must be a list of identifiers")
		fields := decodeRuleList(doc["rules"], &b)
		if err := b.err(); err != nil {
			return err
		}
		tried, place := []sorting.Rule{}, map[string]int{}
		merchant := fields[0].Match.MerchantID
		for i, f := range fields {
			id := resource.NewID()
			place[id] = i
			tried = append(tried, sorting.Rule{ID: id, Fields: f, CreatedAt: time.Now()})
			if f.Match.MerchantID != merchant {
				merchant = ""
			}
		}
		p, err := st.Try(r.Context(), tried, replaces)
		if err != nil {
			return err
		}
		out := sortingPreviewJSON{Changes: p.Changes, Fits: p.Fits, Kept: p.Kept, Other: p.Other, Items: []sortingTriedJSON{}, Truncated: len(p.Items) > maxPreviewItems}
		for _, x := range p.Items[:min(len(p.Items), maxPreviewItems)] {
			j := sortingTriedJSON{Transaction: toSortedJSON(x.Stored), Verdict: x.Verdict, Rule: place[x.RuleID], Differs: x.Differs}
			if x.Result.Category != nil {
				j.CategoryID = &x.Result.Category.Value
			}
			out.Items = append(out.Items, j)
		}
		if merchant != "" {
			l, err := st.Limit(r.Context(), merchant)
			if err != nil {
				return err
			}
			out.Limit = toSortingLimitJSON(l)
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})

	handle("GET "+SortingRulesPath+"/proposals", Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		ps, err := st.Proposals(r.Context())
		if err != nil {
			return err
		}
		out := struct {
			Items []sortingProposalJSON `json:"items"`
		}{Items: []sortingProposalJSON{}}
		for _, p := range ps {
			out.Items = append(out.Items, sortingProposalJSON{sortingFieldsJSON: toSortingFieldsJSON(p.Fields), MerchantName: p.MerchantName, Choices: p.Choices})
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})

	handle("GET "+item, Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		x, err := st.Rule(r.Context(), r.PathValue("id"))
		if err != nil {
			return err
		}
		return respond(w, r, http.StatusOK, x)
	})

	handle("PATCH "+item, Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		patch, err := DecodeMergePatch(r, "version", "match", "set", "enabled")
		if err != nil {
			return err
		}
		var version *int64
		if patch.Has("version") {
			var v int64
			if patch.IsNull("version") || patch.Decode("version", &v) != nil {
				return Validation("version", "version must be a positive integer")
			}
			version = &v
		}
		expected, err := ExpectedVersion(r, version)
		if err != nil {
			return err
		}
		doc := map[string]json.RawMessage(patch)
		var b bodyErrors
		enabled := true
		b.decode(doc, "enabled", &enabled, "enabled must be true or false")
		if patch.IsNull("enabled") {
			b.add("enabled", "enabled must be true or false")
		}
		decodeSortingFields(doc, sorting.Fields{}, "", b.add) // for its problems
		if err := b.err(); err != nil {
			return err
		}
		id := r.PathValue("id")
		x, err := st.UpdateRule(r.Context(), matchActor(r), id, expected, func(f sorting.Fields) sorting.Fields {
			f = decodeSortingFields(doc, f, "", func(string, string) {})
			if patch.Has("enabled") {
				f.Enabled = enabled
			}
			return f
		})
		if err != nil {
			return stale(r, id, err)
		}
		return respond(w, r, http.StatusOK, x)
	})

	handle("DELETE "+item, Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			return err
		}
		id := r.PathValue("id")
		if err := st.DeleteRule(r.Context(), matchActor(r), id, expected); err != nil {
			return stale(r, id, err)
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
}

func registerSortingRuns(handle handleFunc, st SortingStore, run Sorter) {
	item := SortingRunsPath + "/{id}"
	// The assistant sends data out of Ledger, so starting it needs the grant
	// of the integrations as well.
	mayStart := func(r *http.Request, kind sorting.RunKind) error {
		if kind != sorting.RunAssistant {
			return nil
		}
		return needs(r, "starting the assistant", grantIntegrationsWrite)
	}

	handle("POST "+SortingRunsPath+"/preview", Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		b.unknown(doc, "kind", "rule_ids", "from")
		kind, scope := decodeSortingScope(doc, &b)
		if err := errors.Join(b.err(), mayStart(r, kind)); err != nil {
			return err
		}
		n, err := run.Count(r.Context(), kind, scope)
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, struct {
			Transactions int `json:"transactions"`
			Today        int `json:"today"`
		}{n.Transactions, n.Today})
		return nil
	})

	handle("POST "+SortingRunsPath, Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		b.unknown(doc, "kind", "rule_ids", "from", "confirmed")
		kind, scope := decodeSortingScope(doc, &b)
		var confirmed *int
		b.decode(doc, "confirmed", &confirmed, "confirmed must be a number")
		if confirmed == nil || *confirmed < 1 {
			b.add("confirmed", "confirmed is required: the number of transactions the preview gave")
		}
		if err := b.err(); err != nil {
			return err
		}
		if err := mayStart(r, kind); err != nil {
			return err
		}
		x, err := run.Start(r.Context(), matchActor(r), kind, scope, *confirmed)
		if err != nil {
			return err
		}
		w.Header().Set("Location", SortingRunsPath+"/"+x.ID)
		WriteJSON(w, http.StatusAccepted, toSortingRunJSON(x))
		return nil
	})

	handle("GET "+SortingRunsPath, Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		q, err := ParseList(r, ListSpec{Filters: map[string]FilterSpec{"kind": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !sorting.RunKind(v).Valid() {
				return errors.New("kind must be rules or assistant")
			}
			return nil
		}}}})
		if err != nil {
			return err
		}
		kind, err := single(q, "kind")
		if err != nil {
			return err
		}
		rs, err := st.Runs(r.Context(), sorting.RunKind(kind), q.After, q.Limit)
		if err != nil {
			return err
		}
		out := make([]sortingRunJSON, len(rs))
		for i, x := range rs {
			out[i] = toSortingRunJSON(x)
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(x sortingRunJSON) string { return x.ID }))
		return nil
	})

	handle("GET "+item, Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		x, err := st.Run(r.Context(), r.PathValue("id"))
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, toSortingRunJSON(x))
		return nil
	})

	handle("GET "+item+"/changes", Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		if err := needs(r, "reading what a run changed", grantBankingRead); err != nil {
			return err
		}
		id := r.PathValue("id")
		q, err := ParseList(r, ListSpec{Scope: id, CursorKey: func(k string) bool {
			t, f, ok := strings.Cut(k, "/")
			return ok && resource.ValidID(t) && sorting.Field(f).Valid()
		}})
		if err != nil {
			return err
		}
		if _, err := st.Run(r.Context(), id); err != nil {
			return err
		}
		after, field, _ := strings.Cut(q.After, "/")
		cs, err := st.Changes(r.Context(), id, after, field, q.Limit)
		if err != nil {
			return err
		}
		out := make([]sortingChangeJSON, len(cs))
		for i, c := range cs {
			out[i] = sortingChangeJSON{TransactionID: c.TransactionID, Field: c.Field, Before: toSortingValuesJSON(c.Before), After: toSortingValuesJSON(c.After), Source: c.Source, Undone: c.Undone, Stands: c.Stands}
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(c sortingChangeJSON) string { return c.TransactionID + "/" + string(c.Field) }))
		return nil
	})

	handle("POST "+item+"/stop", Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		if b.unknown(doc); b.err() != nil {
			return b.err()
		}
		x, err := run.Stop(r.Context(), matchActor(r), r.PathValue("id"))
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, toSortingRunJSON(x))
		return nil
	})

	// The whole run is undone, or with transaction_id one transaction, or
	// with field as well one value of it.
	handle("POST "+item+"/undo", Requires(grantSortingWrite), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		b.unknown(doc, "transaction_id", "field")
		var transaction string
		var field sorting.Field
		b.decode(doc, "transaction_id", &transaction, "transaction_id must be an identifier or null")
		b.decode(doc, "field", &field, "field must be a string or null")
		if field != "" && !field.Valid() {
			b.add("field", "field must be title, branch, kind, merchant, category, labels or fee_of")
		}
		if field != "" && transaction == "" {
			b.add("transaction_id", "transaction_id is required with field")
		}
		if err := b.err(); err != nil {
			return err
		}
		u, err := st.Undo(r.Context(), matchActor(r), r.PathValue("id"), transaction, field)
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, struct {
			Restored int `json:"restored"`
			Left     int `json:"left"`
			Removed  int `json:"removed"`
			Kept     int `json:"kept"`
		}{u.Restored, u.Left, u.Removed, u.Kept})
		return nil
	})
}
