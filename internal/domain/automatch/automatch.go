// Package automatch is the automatic payment-matching engine (task X2,
// ADR-0039). It pairs outgoing bank transactions with open commitment
// occurrences, confirms a pair only when every safeguard of decision D9
// passes, and otherwise leaves a suggestion for a person to review.
//
// The engine is deterministic and offline: [Plan] is a pure function of a
// [Snapshot] (the same data always gives the same actions, in the same order),
// and nothing here calls a bank, a model or the network. Writes go through
// the payment-match store as [audit.System], which applies its own guards
// whatever the engine decided (ADR-0035 point 11): automatic confirmation is
// 1:1 only, never on a pending or uncountable transaction, never an
// overpayment, and automation never undoes a person's decision (decision D33).
//
// Candidate generation uses the same currency (amounts are never converted,
// decision D5), an amount band and a date window around the due date (and
// around the planned date of an active deferral plan, decision D-DF 7). The
// transaction description is only a hint: its similarity score orders and
// explains suggestions and never confirms anything.
//
// A pair is confirmed automatically only when all of these hold (decision
// D9): the same currency; the transaction's whole amount equals the
// occurrence's amount, or falls short of it by no more than the commitment's
// tolerance; the transaction is booked (pending ones only produce suggestions,
// decision D8); it is dated within [ConfirmDays] of the due date, or of the
// planned date of the occurrence's active deferral plan (decision D-DF 7; an
// undone plan never counts); the
// occurrence has exactly one candidate transaction and the transaction exactly
// one candidate occurrence; and neither is already assigned (the occurrence
// has no payment evidence or confirmed match, the transaction no confirmed or
// other open match).
package automatch

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
)

// Policy values. ConfirmDays is decision D9; the candidate window and band
// are proposed in ADR-0039 (not operator decisions).
const (
	// ConfirmDays is how many days before or after the due date a
	// transaction may be dated and still be confirmed automatically (D9).
	ConfirmDays = matches.AutoConfirmDays
	// CandidateDays is how many days before or after the due date a
	// transaction may be dated and still be suggested.
	CandidateDays = 7
	// NearPercent is the amount band for suggestions: a transaction whose
	// amount differs from the occurrence's by at most this percentage (or by
	// at most the commitment's tolerance, if larger) is a candidate.
	NearPercent = 10
	// RuleWindowDays is how many days before or after the due date (or an
	// active plan's planned date) a transaction may be dated for a matching
	// rule to be asked about it (ADR-0072): strictly fewer days than this, so
	// the farthest date asked about is 13 days away. It bounds the pairs a rule
	// evaluates and is half of the shortest month, so that a monthly
	// commitment's neighbouring occurrences (28 days or more apart) do not both
	// become candidates for the same payment; the amount is the rule's to judge.
	RuleWindowDays = 14
	// RuleBudget is the most rule evaluations one run makes. A run that
	// reaches it stops evaluating, so rules see a prefix of the pairs.
	RuleBudget = 100000
	// RuleRunDeadline is the longest a run spends evaluating rules. The
	// budget alone is not a time bound: the compile-time limits on patterns
	// keep one evaluation to milliseconds (an expression of many capped
	// patterns still costs tens of them), not to nothing. The run's deadline
	// is the bound, so the run also stops when this time passes or its context
	// ends.
	RuleRunDeadline = 10 * time.Second
)

// Transaction is a bank transaction the engine may match: outgoing (a
// negative amount), still reported, not superseded, booked or pending. The
// snapshot leaves every other transaction out.
type Transaction struct {
	ID     banking.TransactionID
	Amount money.Money // signed source amount; negative
	Status banking.BookingStatus
	// Date is the booking date, else the value date, else the transaction
	// date.
	Date calendar.Date
	// Text is the description and counterparty, used only for the hint
	// score. It is never logged, stored in a reason or sent anywhere.
	Text string
	// Description and Counterparty are the same texts apart, shown to
	// matching rules only (ADR-0072). Like Text they never leave the run.
	Description  string
	Counterparty string
}

// Magnitude is the transaction amount without its sign.
func (t Transaction) Magnitude() money.Money { return t.Amount.Abs() }

// Occurrence is an open occurrence: not cancelled, with no payment evidence
// (manual payment or countable confirmed match) and no confirmed match, except
// one confirmed while pending that the bank dropped since (ADR-0128). The
// snapshot leaves every other occurrence out.
type Occurrence struct {
	ID           string
	CommitmentID string
	// Name is the commitment's name, used only for the hint score.
	Name    string
	DueDate calendar.Date
	Amount  money.Money
	// Tolerance is the commitment's match tolerance; nil when none.
	Tolerance *money.Money
	// PlannedDate is the planned date of the occurrence's active deferral
	// plan; nil when there is none. An undone plan is never set here.
	PlannedDate *calendar.Date
}

// Existing is a stored payment match, in any state.
type Existing struct {
	ID            string
	TransactionID banking.TransactionID
	OccurrenceID  string
	State         matches.State
	Origin        matches.Origin
	Version       int64
	// ByPerson is true when a user or token made, decided or corrected the
	// match at any point of its history: automation never changes it.
	ByPerson bool
	// BySystem is true when the system created it (the engine's own match).
	BySystem bool
	// ViaRule is true when a matching rule created it (ADR-0072). RuleID is
	// that rule, empty once the rule was deleted.
	ViaRule bool
	RuleID  string
}

// own reports whether the engine may act on the match: its own auto_rule
// suggestion that no person has touched (decision D33).
func (e Existing) own() bool {
	return e.State == matches.StateSuggested && e.Origin == matches.OriginAutoRule && e.BySystem && !e.ByPerson
}

// ownModel reports whether the match is a model suggestion the engine's own
// background assist stored (created by the system) that no person has touched.
// The engine may drop it, like its own rule suggestion, once the pair is no
// longer a candidate; it never confirms it (decision D33, ADR-0078).
func (e Existing) ownModel() bool {
	return e.State == matches.StateSuggested && e.Origin == matches.OriginModel && e.BySystem && !e.ByPerson
}

// blocks reports whether the match closes its pair to the engine for good: a
// person rejected, unmatched or reversed it. A rejection by the engine itself
// (it dropped a suggestion that went stale) does not block: the pair may be
// suggested again when it becomes a candidate again.
func (e Existing) blocks() bool {
	return e.State == matches.StateReversed || (e.State == matches.StateRejected && e.ByPerson)
}

// Snapshot is what one run reads.
type Snapshot struct {
	Transactions []Transaction
	Occurrences  []Occurrence
	Matches      []Existing
	// Rules are the active matching rules (ADR-0072). RulesIncomplete is
	// true when some active rule could not be loaded: the run then confirms
	// nothing for pairs such a rule could have judged, and keeps the
	// suggestions of rules that are not loaded.
	Rules           []rules.Compiled
	RulesIncomplete bool
}

// ActionKind is what an action does.
type ActionKind string

// Action kinds, in the order a run applies them.
const (
	// ActionDrop rejects one of the engine's own suggestions that is no longer
	// a candidate (decision D33 allows automation to drop its own suggestions
	// and nothing else).
	ActionDrop ActionKind = "drop"
	// ActionConfirm creates a confirmed match (MatchID empty) or confirms the
	// engine's own suggestion (MatchID set), as origin auto_rule.
	ActionConfirm ActionKind = "confirm"
	// ActionSuggest creates a suggestion for review.
	ActionSuggest ActionKind = "suggest"
)

// Action is one write the run makes.
type Action struct {
	Kind ActionKind
	// MatchID and Version name an existing match (drop, or confirm of a
	// suggestion).
	MatchID string
	Version int64

	TransactionID banking.TransactionID
	OccurrenceID  string
	// RuleID is the matching rule that made this suggestion or confirmation
	// (ADR-0072); empty for the built-in candidate rules.
	RuleID string
	// Amount is the allocation: the transaction's whole magnitude (automatic
	// matching is 1:1 only, decision D8).
	Amount money.Money
	// Tolerance is the commitment's tolerance, passed to the store's own
	// check of an automatic confirmation; the zero value means none.
	Tolerance money.Money
	// Checks are the safeguards as evaluated (not set for a drop).
	Checks Checks
	// Reason is kept on the match and in its history. It never holds bank
	// text.
	Reason string
	// Origin is set only by the optional assist (X3): a suggestion with
	// origin model_suggestion. Empty means auto_rule.
	Origin matches.Origin
}

// AmountResult is how the amounts compare.
type AmountResult string

// Amount results. Only exact and within_tolerance pass.
const (
	AmountExact     AmountResult = "exact"
	AmountTolerance AmountResult = "within_tolerance"
	// AmountAbove is a payment larger than the occurrence's amount: confirming
	// it would overpay, which only a person may allow.
	AmountAbove AmountResult = "above_expected"
	// AmountDiffers is a payment smaller than the amount by more than the
	// tolerance (or any difference without a tolerance).
	AmountDiffers AmountResult = "differs"
)

// Checks are the D9 safeguards for one candidate pair.
type Checks struct {
	Amount AmountResult
	// Difference is the absolute difference between the amounts.
	Difference money.Money
	Booked     bool
	// Days is how many days the transaction is dated from the due date
	// (absolute).
	Days int
	// PlannedDays is how many days it is dated from the active plan's
	// planned date (absolute); nil when the occurrence has no active plan.
	PlannedDays *int
	// Transactions counts the occurrence's candidate transactions;
	// Occurrences the transaction's candidate occurrences.
	Transactions int
	Occurrences  int
	// RulesIncomplete is true when a matching rule could not be evaluated for
	// this transaction or occurrence (an evaluation error, a rule that was
	// skipped, or a run stopped early): a rule might have made the pair
	// ambiguous, so it is only suggested.
	RulesIncomplete bool
	// OtherOpen counts the transaction's open matches with other
	// occurrences that this run does not drop.
	OtherOpen int
	// Score is the description similarity, 0 to 100. It is a hint only and
	// is not one of the safeguards.
	Score int
}

// Failed lists the safeguards that did not pass, as stable codes, in a fixed
// order. The score never appears: it is not a safeguard.
func (c Checks) Failed() []string {
	var out []string
	if c.Amount != AmountExact && c.Amount != AmountTolerance {
		out = append(out, "amount_"+string(c.Amount))
	}
	if !c.Booked {
		out = append(out, "pending")
	}
	if !c.dateOK() {
		out = append(out, "date_outside_window")
	}
	if c.Transactions != 1 {
		out = append(out, "several_transactions")
	}
	if c.Occurrences != 1 {
		out = append(out, "several_occurrences")
	}
	if c.OtherOpen != 0 {
		out = append(out, "transaction_has_open_match")
	}
	if c.RulesIncomplete {
		out = append(out, "rules_incomplete")
	}
	return out
}

// dateOK reports whether the date safeguard passes: within [ConfirmDays] of
// the due date or, with an active deferral plan, of its planned date
// (decision D-DF 7).
func (c Checks) dateOK() bool {
	return c.Days <= ConfirmDays || (c.PlannedDays != nil && *c.PlannedDays <= ConfirmDays)
}

// Pass reports whether every safeguard passed.
func (c Checks) Pass() bool { return len(c.Failed()) == 0 }

// reason explains the checks in words a person can read, with the codes of
// [Checks.Failed]. It never holds bank text.
func (c Checks) reason() string {
	var parts []string
	for _, code := range c.Failed() {
		switch code {
		case "amount_above_expected":
			parts = append(parts, code+" (by "+c.Difference.String()+"; confirming would overpay)")
		case "amount_differs":
			parts = append(parts, code+" (by "+c.Difference.String()+")")
		case "pending":
			parts = append(parts, code+" (only a booked transaction can be confirmed)")
		case "date_outside_window":
			s := code + " (" + strconv.Itoa(c.Days) + " days from the due date"
			if c.PlannedDays != nil {
				s += ", " + strconv.Itoa(*c.PlannedDays) + " from the planned date"
			}
			parts = append(parts, s+"; at most "+strconv.Itoa(ConfirmDays)+")")
		case "several_transactions":
			parts = append(parts, code+" ("+strconv.Itoa(c.Transactions)+" candidate transactions for this occurrence)")
		case "several_occurrences":
			parts = append(parts, code+" ("+strconv.Itoa(c.Occurrences)+" candidate occurrences for this transaction)")
		case "transaction_has_open_match":
			parts = append(parts, code+" ("+strconv.Itoa(c.OtherOpen)+" other open match)")
		case "rules_incomplete":
			parts = append(parts, code+" (a matching rule could not be evaluated for this transaction or occurrence)")
		default:
			parts = append(parts, code)
		}
	}
	hint := "description similarity " + strconv.Itoa(c.Score) + "/100 (a hint only)"
	if len(parts) == 0 {
		amount := "exact amount"
		if c.Amount == AmountTolerance {
			amount = "within the commitment's tolerance (short by " + c.Difference.String() + ")"
		}
		when := strconv.Itoa(c.Days) + " days from the due date"
		if c.Days > ConfirmDays && c.PlannedDays != nil {
			when = strconv.Itoa(*c.PlannedDays) + " days from the planned date of its deferral plan"
		}
		return "automatic match confirmed: " + amount + ", booked, " + when + ", the only candidate on both sides; " + hint
	}
	return "automatic match not confirmed: " + strings.Join(parts, "; ") + "; " + hint
}

type pair struct {
	tx  banking.TransactionID
	occ string
}

// Plan decides the actions for s, evaluating rules without a deadline. It is deterministic: drops first (by match
// ID), then confirmations, then suggestions, each by due date, occurrence ID
// and transaction ID.
func Plan(s Snapshot) []Action {
	actions, _ := plan(context.Background(), s)
	return actions
}

// planResult is what [planFull] decides.
type planResult struct {
	actions    []Action
	candidates int
	// ruleErrors counts rule evaluations that failed; ruleBudget is true
	// when the run stopped evaluating at [RuleBudget], at [RuleRunDeadline]
	// or because its context ended.
	ruleErrors int
	ruleBudget bool
	// ruleStop says why evaluation stopped early: [ReasonEvaluationBudget],
	// [ReasonTimeLimit] or [ReasonCancelled]; empty when it did not.
	ruleStop string
	// perRule is what each of the snapshot's rules saw, by rule ID
	// (ADR-0106).
	perRule map[string]*ruleTally
}

// ruleTally is one rule's evaluations in a run.
type ruleTally struct {
	evaluated, matched, errors int
	// notReached is true when the run stopped before evaluating the rule on
	// a pair it was eligible for.
	notReached bool
}

// plan is [Plan] that also counts the candidate pairs, including those
// already in the review queue.
func plan(ctx context.Context, s Snapshot) ([]Action, int) {
	r := planFull(ctx, s)
	return r.actions, r.candidates
}

func inputOf(t Transaction, o Occurrence) rules.Input {
	in := rules.Input{
		Tx: rules.TransactionInput{Amount: t.Magnitude().Amount().String(), Currency: t.Amount.Currency().String(), Date: t.Date.String(), Status: string(t.Status),
			Description: t.Description, Counterparty: t.Counterparty},
		Occ: rules.OccurrenceInput{Commitment: o.Name, Amount: o.Amount.Amount().String(), Currency: o.Amount.Currency().String(), DueDate: o.DueDate.String()},
	}
	if o.PlannedDate != nil {
		in.Occ.PlannedDate = o.PlannedDate.String()
	}
	return in
}

// ruleEligible reports whether a rule may be asked about the pair: an
// outgoing booked or pending transaction in the occurrence's currency, dated
// fewer than [RuleWindowDays] days from the due date or the active plan's planned date.
func ruleEligible(t Transaction, o Occurrence) bool {
	if t.Amount.Sign() >= 0 || t.Amount.Currency() != o.Amount.Currency() {
		return false
	}
	if t.Status != banking.StatusBooked && t.Status != banking.StatusPending {
		return false
	}
	return days(t.Date, o.DueDate) < RuleWindowDays || (o.PlannedDate != nil && days(t.Date, *o.PlannedDate) < RuleWindowDays)
}

// ruleReason puts the rule that made a match in front of the checks' reason.
// The rule's name is the person's own label; the expression and the
// transaction's text never appear.
func ruleReason(r *rules.Compiled, reason string) string {
	out := "rule " + strconv.Quote(r.Name) + " matched; " + reason
	if len([]rune(out)) > matches.MaxReason {
		out = string([]rune(out)[:matches.MaxReason])
	}
	return out
}

func planFull(ctx context.Context, s Snapshot) planResult {
	return planWithDeadline(ctx, s, RuleRunDeadline)
}

// planWithDeadline is [planFull] with the run's deadline given, so a test can
// reach it without waiting.
func planWithDeadline(ctx context.Context, s Snapshot, deadline time.Duration) planResult {
	// parent is the caller's context: when it has ended the run was cancelled
	// (or the caller's own deadline passed), whatever the engine's own
	// deadline says. Only the engine's deadline is ReasonTimeLimit.
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, deadline)
	defer cancel()
	txs := slices.Clone(s.Transactions)
	slices.SortFunc(txs, func(a, b Transaction) int { return strings.Compare(string(a.ID), string(b.ID)) })
	occs := slices.Clone(s.Occurrences)
	slices.SortFunc(occs, func(a, b Occurrence) int {
		if c := a.DueDate.Compare(b.DueDate); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	ms := slices.Clone(s.Matches)
	for i := range ms {
		// A suggestion whose rule was deleted has no rule (the link's rule_id
		// is NULL): it is unattributed and the built-in rule applies to it.
		if ms[i].RuleID == "" {
			ms[i].ViaRule = false
		}
	}
	slices.SortFunc(ms, func(a, b Existing) int { return strings.Compare(a.ID, b.ID) })
	rs := slices.Clone(s.Rules)
	slices.SortFunc(rs, func(a, b rules.Compiled) int {
		if c := a.Priority - b.Priority; c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	ruleByID := map[string]*rules.Compiled{}
	for i := range rs {
		ruleByID[rs[i].ID] = &rs[i]
	}

	// Transactions already assigned (any confirmed match) are not candidates;
	// pairs a person closed never come back; open matches are remembered per
	// pair and per transaction.
	assigned := map[banking.TransactionID]bool{}
	blocked := map[pair]bool{}
	open := map[pair]Existing{}
	for _, m := range ms {
		p := pair{m.TransactionID, m.OccurrenceID}
		switch {
		case m.State == matches.StateConfirmed:
			assigned[m.TransactionID] = true
			open[p] = m
		case m.State == matches.StateSuggested:
			open[p] = m
		case m.blocks():
			blocked[p] = true
		}
	}

	// Candidate pairs: the built-in rule (same currency, window, band), and
	// the pairs a matching rule says could be a payment (ADR-0072). A rule
	// widens what is suggested and what counts as ambiguous. It relaxes no
	// safeguard: the checks below are the same for both kinds.
	type cand struct {
		t Transaction
		o Occurrence
		// by is the rule behind the pair, if any: for a built-in
		// candidate the first confirming rule that matched (a rule that
		// is not confirming changes nothing there), for a pair only a
		// rule found the first rule that matched.
		by *rules.Compiled
	}
	var cands []cand
	isCand := map[pair]bool{}
	perTx := map[banking.TransactionID]int{}
	perOcc := map[string]int{}
	res := planResult{perRule: map[string]*ruleTally{}}
	for i := range rs {
		res.perRule[rs[i].ID] = &ruleTally{}
	}
	evals := 0
	stopped := false
	// A pair a rule could not judge (an evaluation error, a rule skipped or
	// a run stopped before reaching it) may be ambiguous: the transaction and
	// the occurrence are marked, and a marked pair is only suggested.
	// notFull names the rules that failed, were skipped or were not reached,
	// whose suggestions are therefore kept.
	incTx := map[banking.TransactionID]bool{}
	incOcc := map[string]bool{}
	notFull := map[string]bool{}
	incomplete := func(t Transaction, o Occurrence) {
		incTx[t.ID], incOcc[o.ID] = true, true
	}
	for _, o := range occs {
		for _, t := range txs {
			p := pair{t.ID, o.ID}
			if assigned[t.ID] || blocked[p] {
				continue
			}
			builtin := candidate(t, o)
			var matched []*rules.Compiled
			if (len(rs) > 0 || s.RulesIncomplete) && ruleEligible(t, o) {
				if s.RulesIncomplete {
					incomplete(t, o)
				}
				for i := range rs {
					if !stopped && (evals >= RuleBudget || ctx.Err() != nil) {
						stopped, res.ruleBudget = true, true
						switch {
						case evals >= RuleBudget:
							res.ruleStop = ReasonEvaluationBudget
						case parent.Err() == nil && errors.Is(ctx.Err(), context.DeadlineExceeded):
							res.ruleStop = ReasonTimeLimit
						default:
							res.ruleStop = ReasonCancelled
						}
					}
					tally := res.perRule[rs[i].ID]
					if stopped {
						incomplete(t, o)
						notFull[rs[i].ID] = true
						tally.notReached = true
						continue
					}
					evals++
					tally.evaluated++
					ok, err := rs[i].Program.Match(inputOf(t, o))
					if err != nil {
						res.ruleErrors++
						tally.errors++
						incomplete(t, o)
						notFull[rs[i].ID] = true
						continue
					}
					if ok {
						tally.matched++
						matched = append(matched, &rs[i])
					}
				}
			}
			if !builtin && len(matched) == 0 {
				continue
			}
			var by *rules.Compiled
			if builtin {
				for _, r := range matched {
					if r.Confirming {
						by = r
						break
					}
				}
			} else {
				by = matched[0]
			}
			cands = append(cands, cand{t, o, by})
			isCand[p] = true
			perTx[t.ID]++
			perOcc[o.ID]++
		}
	}

	// The engine's own suggestions that are no longer candidates are dropped.
	// A suggestion a rule created is kept when that rule failed, was skipped
	// or was not reached: it may still match. Other rules' suggestions are
	// dropped as usual, so one failing rule does not keep every stale one.
	var drops []Action
	dropped := map[string]bool{}
	for _, m := range ms {
		if (!m.own() && !m.ownModel()) || isCand[pair{m.TransactionID, m.OccurrenceID}] || (m.ViaRule && (notFull[m.RuleID] || (s.RulesIncomplete && ruleByID[m.RuleID] == nil))) {
			continue
		}
		dropped[m.ID] = true
		drops = append(drops, Action{Kind: ActionDrop, MatchID: m.ID, Version: m.Version, TransactionID: m.TransactionID, OccurrenceID: m.OccurrenceID,
			Reason: "automatic suggestion dropped: no longer a candidate (the transaction was assigned or changed, or the occurrence was paid or changed)"})
	}
	otherOpen := map[banking.TransactionID][]Existing{}
	for _, m := range ms {
		if m.State.Open() && !dropped[m.ID] {
			otherOpen[m.TransactionID] = append(otherOpen[m.TransactionID], m)
		}
	}

	var confirms, suggests []Action
	for _, c := range cands {
		p := pair{c.t.ID, c.o.ID}
		ch := evaluate(c.t, c.o)
		ch.Transactions, ch.Occurrences = perOcc[c.o.ID], perTx[c.t.ID]
		ch.RulesIncomplete = incTx[c.t.ID] || incOcc[c.o.ID]
		for _, m := range otherOpen[c.t.ID] {
			if m.OccurrenceID != c.o.ID {
				ch.OtherOpen++
			}
		}
		var tol money.Money
		if c.o.Tolerance != nil {
			tol = *c.o.Tolerance
		}
		a := Action{TransactionID: c.t.ID, OccurrenceID: c.o.ID, Amount: c.t.Magnitude(), Tolerance: tol, Checks: ch, Reason: ch.reason()}
		if c.by != nil {
			a.RuleID, a.Reason = c.by.ID, ruleReason(c.by, a.Reason)
		}
		existing, has := open[p]
		// Only a confirming rule's suggestions are confirmed automatically
		// (decision D9); a pair no rule is behind follows the built-in
		// rule alone.
		confirmable := c.by == nil || c.by.Confirming
		if has && existing.ViaRule {
			r := ruleByID[existing.RuleID]
			confirmable = r != nil && r.Confirming
		}
		switch {
		case has && !existing.own():
			// A person's match, a model suggestion or a confirmation: never
			// touched.
			continue
		case has && ch.Pass() && confirmable:
			a.Kind, a.MatchID, a.Version = ActionConfirm, existing.ID, existing.Version
			confirms = append(confirms, a)
		case has:
			// Still only a suggestion: already in the review queue.
			continue
		case ch.Pass() && confirmable:
			a.Kind = ActionConfirm
			confirms = append(confirms, a)
		default:
			a.Kind = ActionSuggest
			suggests = append(suggests, a)
		}
	}
	res.actions, res.candidates = append(append(drops, confirms...), suggests...), len(cands)
	return res
}

// candidate reports whether t could pay o: the same currency, dated within
// [CandidateDays] of the due date, and an amount within the band.
func candidate(t Transaction, o Occurrence) bool {
	if t.Amount.Sign() >= 0 || t.Amount.Currency() != o.Amount.Currency() {
		return false
	}
	if t.Status != banking.StatusBooked && t.Status != banking.StatusPending {
		return false
	}
	if days(t.Date, o.DueDate) > CandidateDays && (o.PlannedDate == nil || days(t.Date, *o.PlannedDate) > CandidateDays) {
		return false
	}
	diff, err := t.Magnitude().Sub(o.Amount)
	if err != nil {
		return false
	}
	diff = diff.Abs()
	if o.Tolerance != nil {
		if c, err := diff.Cmp(*o.Tolerance); err == nil && c <= 0 {
			return true
		}
	}
	// |diff| * 100 <= amount * NearPercent, in exact decimals.
	lhs := diff.Amount().Mul(money.NewDecimal(100, 0))
	rhs := o.Amount.Amount().Mul(money.NewDecimal(NearPercent, 0))
	return lhs.Cmp(rhs) <= 0
}

// evaluate fills in the checks that depend on the pair alone.
func evaluate(t Transaction, o Occurrence) Checks {
	ch := Checks{Booked: t.Status == banking.StatusBooked, Days: days(t.Date, o.DueDate), Score: Score(o.Name, t.Text)}
	if o.PlannedDate != nil {
		n := days(t.Date, *o.PlannedDate)
		ch.PlannedDays = &n
	}
	mag := t.Magnitude()
	diff, _ := mag.Sub(o.Amount) // same currency: checked by candidate
	ch.Difference = diff.Abs()
	switch c, _ := mag.Cmp(o.Amount); {
	case c == 0:
		ch.Amount = AmountExact
	case c > 0:
		ch.Amount = AmountAbove
	case o.Tolerance != nil:
		if d, err := ch.Difference.Cmp(*o.Tolerance); err == nil && d <= 0 {
			ch.Amount = AmountTolerance
		} else {
			ch.Amount = AmountDiffers
		}
	default:
		ch.Amount = AmountDiffers
	}
	return ch
}

// days is the absolute number of days between a and b.
func days(a, b calendar.Date) int {
	n := a.DaysUntil(b)
	if n < 0 {
		return -n
	}
	return n
}

// Score is the description similarity of a commitment name and a
// transaction's text: the percentage (0 to 100) of the name's words of three
// or more letters or digits that appear in the text, ignoring case. It is a
// hint for people reading suggestions; the engine never confirms on it.
func Score(name, text string) int {
	want := words(name)
	if len(want) == 0 {
		return 0
	}
	have := map[string]bool{}
	for _, w := range words(text) {
		have[w] = true
	}
	n := 0
	for _, w := range want {
		if have[w] {
			n++
		}
	}
	return n * 100 / len(want)
}

// words splits s into distinct lower-case words of at least three letters or
// digits, in first-seen order.
func words(s string) []string {
	var out []string
	seen := map[string]bool{}
	for _, f := range strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len([]rune(f)) >= 3 && !seen[f] {
			seen[f] = true
			out = append(out, f)
		}
	}
	return out
}
