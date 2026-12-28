// Package decisiontasks runs the model-assisted organisation tasks (task L6,
// ADR-0065, decision D13): categorisation and label suggestions, and the
// wording of in-app alerts.
//
// It sits between the decision layer (internal/domain/decisions: consent,
// allowlist, cap, validation, suggestion storage) and the organisation model
// (internal/domain/organisation: categories and labels with origins). The
// rules it keeps:
//
//   - model output is a pending suggestion, kept apart from assignments, until
//     a person accepts, corrects or rejects it;
//   - the only automatic application is a categorisation the operator opted
//     in to auto-apply: it is written as a model-origin assignment (which a
//     rule or a person always outranks), audited, and reversible;
//   - accepting or correcting writes the person's own (user-origin)
//     assignment: the suggestion keeps the provider and model that said it;
//   - nothing here reads bank text beyond the permitted fields, and nothing
//     is sent for an object that already has a person's or a rule's decision.
package decisiontasks

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// Runner is the decision service ([decisions.Service]).
type Runner interface {
	Run(ctx context.Context, name decisions.TaskName, in decisions.Input) (decisions.Result, error)
}

// Suggestions is the suggestion store (internal/store/decisions).
type Suggestions interface {
	Suggestion(ctx context.Context, id string) (decisions.Suggestion, error)
	Decide(ctx context.Context, actor audit.Actor, id string, to decisions.SuggestionState, action audit.Action) (decisions.Suggestion, error)
	// DecideSettingCategory sets the object's category as the person's and
	// decides the suggestion in one transaction: a suggestion no longer pending
	// ([decisions.ErrNotPending]) rolls the assignment back.
	DecideSettingCategory(ctx context.Context, actor audit.Actor, id string, to decisions.SuggestionState, action audit.Action, obj organisation.ObjectRef, categoryID *string) (decisions.Suggestion, error)
	// DecideAddingLabels is DecideSettingCategory for adding labels.
	DecideAddingLabels(ctx context.Context, actor audit.Actor, id string, to decisions.SuggestionState, action audit.Action, obj organisation.ObjectRef, labelIDs []string) (decisions.Suggestion, error)
	// RevertAutomatic resets the object's category (only while it is still the
	// model's) and records the reversal in one transaction.
	RevertAutomatic(ctx context.Context, actor audit.Actor, id string, obj organisation.ObjectRef, source, categoryID string) error
	QuestionHistory(ctx context.Context, task decisions.TaskName, objectType string, ids []string) (map[string]decisions.QuestionHistory, error)
}

// Organisation is the part of the organisation store the tasks use.
type Organisation interface {
	Get(ctx context.Context, obj organisation.ObjectRef) (organisation.Assignments, error)
	ListDefinitions(ctx context.Context, k organisation.Kind, f organisation.ListFilter) ([]organisation.Definition, error)
	ApplyAutomatic(ctx context.Context, actor audit.Actor, obj organisation.ObjectRef, a organisation.Automatic) (organisation.AutomaticResult, error)
	SetCategory(ctx context.Context, actor audit.Actor, obj organisation.ObjectRef, categoryID *string) (organisation.Assignments, error)
	AddLabels(ctx context.Context, actor audit.Actor, obj organisation.ObjectRef, labelIDs []string) (organisation.Assignments, error)
}

// Errors (beyond those of the decisions and organisation packages).
var (
	// ErrNothingToApply means the suggestion holds no choice.
	ErrNothingToApply = errors.New("the suggestion holds nothing to apply")
	// ErrWrongTask means the operation does not fit the suggestion's task.
	ErrWrongTask = errors.New("the operation does not fit the suggestion's task")
)

// SystemActor is who applies a suggestion automatically.
var SystemActor = audit.Actor{Kind: audit.ActorSystem, Via: audit.ViaSystem}

// Facts are what the caller knows about the object to organise. There is no
// field for an IBAN, an account number, the counterparty's name or a balance:
// they cannot be passed (decision D13), and the decision layer filters the
// rest by the provider's allowlist.
type Facts struct {
	Object      organisation.ObjectRef
	Description string
	// MerchantName is the merchant record's display name; leave empty when
	// the merchant is unknown. It is not sent when MerchantIsTransfer: a
	// transfer's merchant name may be a person's name (ADR-0060 review N4).
	MerchantName       string
	MerchantIsTransfer bool
	Amount             money.Money
	BookingDate        calendar.Date
}

func (f Facts) values() map[decisions.Field]string {
	v := map[decisions.Field]string{}
	if f.Description != "" {
		v[decisions.FieldDescription] = f.Description
	}
	if f.MerchantName != "" && !f.MerchantIsTransfer {
		v[decisions.FieldMerchantName] = f.MerchantName
	}
	if f.Amount.IsValid() {
		v[decisions.FieldAmount] = f.Amount.Amount().String()
		v[decisions.FieldCurrency] = f.Amount.Currency().String()
	}
	if !f.BookingDate.IsZero() {
		v[decisions.FieldBookingDate] = f.BookingDate.String()
	}
	return v
}

// Skip says why no question was asked.
type Skip string

// Skips. A skipped object costs no request.
const (
	SkipAssigned     Skip = "assigned"      // a person or a rule already decided
	SkipDeclined     Skip = "declined"      // a person turned a suggestion down before
	SkipPending      Skip = "pending"       // a suggestion for the object still awaits review
	SkipNoCandidates Skip = "no_candidates" // nothing to choose from
	SkipTooMany      Skip = "too_many"      // more candidates than the task offers
	// SkipAnswered: a model already answered and nothing new can be chosen
	// since.
	SkipAnswered Skip = "answered"
	// Only a run over stored transactions meets these: the bank row was
	// replaced by the booked one, is no longer reported, or is gone.
	SkipSuperseded Skip = "superseded"
	SkipWithdrawn  Skip = "withdrawn"
	SkipGone       Skip = "gone"
)

// Outcome is what a suggestion run did.
type Outcome struct {
	// Skipped is set when nothing was asked.
	Skipped Skip
	// Result is the decision layer's result: a suggestion, or a reason.
	Result decisions.Result
	// Applied is true when the suggestion was auto-applied.
	Applied bool
	// Kept lists proposals auto-apply left unapplied (the suggestion then
	// stays pending for review).
	Kept []organisation.Kept
	// NoChoice is true when the model chose nothing (nothing to review).
	NoChoice bool
}

// Service runs the tasks.
type Service struct {
	runner Runner
	sugg   Suggestions
	org    Organisation
}

// New returns a Service.
func New(r Runner, s Suggestions, o Organisation) *Service {
	return &Service{runner: r, sugg: s, org: o}
}

// SourceOf names a suggestion as an assignment's source: "provider:model".
func SourceOf(sg decisions.Suggestion) string {
	s := sg.Provider + ":" + sg.Model
	if len(s) > organisation.MaxSource {
		s = s[:organisation.MaxSource]
	}
	return strings.ToValidUTF8(s, "")
}

// definitions returns every active definition of a kind.
func definitions(ctx context.Context, org Organisation, k organisation.Kind) ([]organisation.Definition, error) {
	active := false
	var all []organisation.Definition
	after := ""
	for {
		page, err := org.ListDefinitions(ctx, k, organisation.ListFilter{After: after, Limit: 200, Archived: &active})
		if err != nil {
			return nil, err
		}
		n := min(len(page), 200)
		all = append(all, page[:n]...)
		if len(page) <= 200 {
			return all, nil
		}
		after = page[n-1].ID
	}
}

func kindOfTask(name decisions.TaskName) organisation.Kind {
	if name == decisions.TaskLabelSuggestion {
		return organisation.KindLabel
	}
	return organisation.KindCategory
}

func objectOf(o organisation.ObjectRef) decisions.ObjectRef {
	return decisions.ObjectRef{Type: string(o.Type), ID: o.ID}
}

// eligible is the one rule for whether a task asks about an object, used when
// asking and when counting what a run would ask. It returns the choices to
// offer, or why nothing is asked. all is every active definition of the task's
// kind, cur what the object has and h what was asked before.
func eligible(name decisions.TaskName, all []organisation.Definition, cur organisation.Assignments, h decisions.QuestionHistory) ([]decisions.Candidate, Skip) {
	task, _ := decisions.LookupTask(name)
	if name == decisions.TaskCategorisation {
		if c := cur.Category; c != nil && c.Origin != organisation.OriginModel {
			return nil, SkipAssigned
		}
	}
	names := map[string]string{}
	for _, d := range all {
		names[d.ID] = d.Name
	}
	have := map[string]bool{}
	if name == decisions.TaskLabelSuggestion {
		for _, l := range cur.Labels {
			have[l.Label.ID] = true
		}
		for _, l := range cur.Removed {
			have[l.Label.ID] = true
		}
	}
	offered := make([]organisation.Definition, 0, len(all))
	for _, d := range all {
		if !have[d.ID] {
			offered = append(offered, d)
		}
	}
	switch {
	case len(offered) > task.MaxCandidates:
		return nil, SkipTooMany
	case len(offered) == 0:
		return nil, SkipNoCandidates
	case h.Declined:
		return nil, SkipDeclined
	case h.Pending:
		return nil, SkipPending
	case answered(name, offered, cur, h):
		return nil, SkipAnswered
	}
	out := make([]decisions.Candidate, 0, len(offered))
	for _, d := range offered {
		label := d.Name
		if d.ParentID != nil {
			if p, ok := names[*d.ParentID]; ok {
				label = p + " / " + d.Name
			}
		}
		out = append(out, decisions.Candidate{ID: d.ID, Name: label})
	}
	return out, ""
}

// answered reports whether an earlier answer still stands: no offered
// definition was created since it. An answer about a superseded pending row
// counts only when what it chose is on this row too, so that a booked
// transaction is never left with neither a choice nor a question.
func answered(name decisions.TaskName, offered []organisation.Definition, cur organisation.Assignments, h decisions.QuestionHistory) bool {
	var last time.Time
	for _, a := range h.Answers {
		if a.Inherited && !carried(name, a, cur) {
			continue
		}
		if a.At.After(last) {
			last = a.At
		}
	}
	if last.IsZero() {
		return false
	}
	return !slices.ContainsFunc(offered, func(d organisation.Definition) bool { return d.CreatedAt.After(last) })
}

func carried(name decisions.TaskName, a decisions.Answer, cur organisation.Assignments) bool {
	if name == decisions.TaskCategorisation {
		return a.Category != "" && cur.Category != nil && cur.Category.Category != nil && cur.Category.Category.ID == a.Category
	}
	has := func(id string) bool {
		same := func(l organisation.LabelAssignment) bool { return l.Label.ID == id }
		return slices.ContainsFunc(cur.Labels, same) || slices.ContainsFunc(cur.Removed, same)
	}
	return slices.ContainsFunc(a.Labels, has)
}

// SuggestCategory asks the categorisation task about one object. It is
// skipped, without a request, when a person or a rule has categorised the
// object (a model never replaces either), when a person turned a suggestion
// down before, when one awaits review, when a model already answered and no
// category was created since, or when there is no active category. With
// auto-apply on for the task the choice is written as a model-origin category
// and audited; otherwise it waits as a pending suggestion.
func (s *Service) SuggestCategory(ctx context.Context, f Facts) (Outcome, error) {
	return s.suggest(ctx, decisions.TaskCategorisation, f)
}

// SuggestLabels asks the label task about one object. Labels the object has,
// or the person removed, are not offered; it is skipped as
// [Service.SuggestCategory] is. The answer is always a pending suggestion:
// labels are never auto-applied (decision D13).
func (s *Service) SuggestLabels(ctx context.Context, f Facts) (Outcome, error) {
	return s.suggest(ctx, decisions.TaskLabelSuggestion, f)
}

func (s *Service) suggest(ctx context.Context, name decisions.TaskName, f Facts) (Outcome, error) {
	cur, err := s.org.Get(ctx, f.Object)
	if err != nil {
		return Outcome{}, err
	}
	all, err := definitions(ctx, s.org, kindOfTask(name))
	if err != nil {
		return Outcome{}, err
	}
	history, err := s.sugg.QuestionHistory(ctx, name, string(f.Object.Type), []string{f.Object.ID})
	if err != nil {
		return Outcome{}, err
	}
	cands, skip := eligible(name, all, cur, history[f.Object.ID])
	if skip != "" {
		return Outcome{Skipped: skip}, nil
	}
	return s.ask(ctx, name, f, cands)
}

func (s *Service) ask(ctx context.Context, name decisions.TaskName, f Facts, cands []decisions.Candidate) (Outcome, error) {
	ref := objectOf(f.Object)
	res, err := s.runner.Run(ctx, name, decisions.Input{Object: ref, Values: f.values(), Candidates: cands})
	if err != nil {
		return Outcome{}, err
	}
	out := Outcome{Result: res}
	sg := res.Suggestion
	if sg == nil {
		return out, nil
	}
	choice := sg.Decision.Choice != nil
	if name == decisions.TaskLabelSuggestion {
		choice = len(sg.Decision.Choices) > 0
	}
	if !choice {
		// The model chose none: nothing to review. The row stays as a record
		// of the question and leaves the pending queue.
		out.NoChoice = true
		_, err := s.sugg.Decide(ctx, SystemActor, sg.ID, decisions.StateSuperseded, audit.DecisionSuggestionDismissed)
		return out, err
	}
	if name != decisions.TaskCategorisation || !sg.AutoApply {
		return out, nil
	}
	r, err := s.org.ApplyAutomatic(ctx, SystemActor, f.Object, organisation.Automatic{Origin: organisation.OriginModel, Source: SourceOf(*sg), CategoryID: sg.Decision.Choice})
	if err != nil {
		return out, fmt.Errorf("decisiontasks: auto-applying the category: %w", err)
	}
	out.Kept = r.Kept
	if r.CategoryApplied {
		updated, err := s.sugg.Decide(ctx, SystemActor, sg.ID, decisions.StateAccepted, audit.DecisionSuggestionAutoApplied)
		if err != nil {
			return out, err
		}
		out.Applied, out.Result.Suggestion = true, &updated
	}
	return out, nil
}

func (s *Service) pending(ctx context.Context, id string) (decisions.Suggestion, organisation.ObjectRef, error) {
	sg, err := s.sugg.Suggestion(ctx, id)
	if err != nil {
		return sg, organisation.ObjectRef{}, err
	}
	if sg.State != decisions.StatePending {
		return sg, organisation.ObjectRef{}, decisions.ErrNotPending
	}
	obj := organisation.ObjectRef{Type: organisation.ObjectType(sg.Object.Type), ID: sg.Object.ID}
	if sg.Task != decisions.TaskCategorisation && sg.Task != decisions.TaskLabelSuggestion {
		return sg, obj, ErrWrongTask
	}
	if !obj.Type.Valid() {
		return sg, obj, ErrWrongTask
	}
	return sg, obj, nil
}

// Accept applies a pending suggestion as the person's own decision (a
// user-origin assignment, which nothing automatic replaces) and marks it
// accepted. The object and the definitions are checked again by the
// organisation store: a vanished object or an archived definition is refused,
// and the suggestion stays pending.
func (s *Service) Accept(ctx context.Context, actor audit.Actor, id string) (decisions.Suggestion, error) {
	sg, obj, err := s.pending(ctx, id)
	if err != nil {
		return sg, err
	}
	switch sg.Task {
	case decisions.TaskCategorisation:
		if sg.Decision.Choice == nil {
			return sg, ErrNothingToApply
		}
		return s.sugg.DecideSettingCategory(ctx, actor, id, decisions.StateAccepted, audit.DecisionSuggestionAccepted, obj, sg.Decision.Choice)
	default:
		if len(sg.Decision.Choices) == 0 {
			return sg, ErrNothingToApply
		}
		return s.sugg.DecideAddingLabels(ctx, actor, id, decisions.StateAccepted, audit.DecisionSuggestionAccepted, obj, sg.Decision.Choices)
	}
}

// Correction is the person's own answer in place of the model's.
type Correction struct {
	// CategoryID is the category the person chooses; nil records "no
	// category" (categorisation only).
	CategoryID *string
	// LabelIDs are the labels the person adds (label suggestions only).
	LabelIDs []string
}

// Correct applies the person's own answer instead of the suggestion's and marks
// the suggestion rejected (the person disagreed); the model is not asked about
// the object again.
func (s *Service) Correct(ctx context.Context, actor audit.Actor, id string, c Correction) (decisions.Suggestion, error) {
	sg, obj, err := s.pending(ctx, id)
	if err != nil {
		return sg, err
	}
	switch sg.Task {
	case decisions.TaskCategorisation:
		return s.sugg.DecideSettingCategory(ctx, actor, id, decisions.StateRejected, audit.DecisionSuggestionCorrected, obj, c.CategoryID)
	default:
		return s.sugg.DecideAddingLabels(ctx, actor, id, decisions.StateRejected, audit.DecisionSuggestionCorrected, obj, c.LabelIDs)
	}
}

// Reject turns a pending suggestion down; nothing is assigned, and the model
// is not asked about the object again.
func (s *Service) Reject(ctx context.Context, actor audit.Actor, id string) (decisions.Suggestion, error) {
	if _, _, err := s.pending(ctx, id); err != nil {
		return decisions.Suggestion{}, err
	}
	return s.sugg.Decide(ctx, actor, id, decisions.StateRejected, audit.DecisionSuggestionRejected)
}

// Revert takes back an auto-applied category: the model-origin assignment is
// removed (the object has no category again), and the model is not asked
// about the object again. It is refused ([decisions.ErrNotReversible]) when the
// suggestion was not auto-applied, or when the object's category is no longer
// the one it applied (the person or a rule has changed it since: that decision
// stands and is theirs to change).
func (s *Service) Revert(ctx context.Context, actor audit.Actor, id string) error {
	sg, err := s.sugg.Suggestion(ctx, id)
	if err != nil {
		return err
	}
	if sg.Task != decisions.TaskCategorisation || sg.State != decisions.StateAccepted || !sg.AutoApply || sg.Decision.Choice == nil {
		return decisions.ErrNotReversible
	}
	obj := organisation.ObjectRef{Type: organisation.ObjectType(sg.Object.Type), ID: sg.Object.ID}
	// The check, the reset and the reversal record are one transaction: a
	// decision made in between is never undone, and a failed record leaves
	// the category as it was, so the revert can be tried again.
	return s.sugg.RevertAutomatic(ctx, actor, id, obj, SourceOf(sg), *sg.Decision.Choice)
}
