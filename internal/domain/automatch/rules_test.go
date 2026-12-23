package automatch

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
)

func rule(t *testing.T, id, src string, confirming bool, priority int) rules.Compiled {
	t.Helper()
	p, err := rules.Compile(src)
	if err != nil {
		t.Fatalf("compile %q: %v", src, err)
	}
	return rules.Compiled{ID: id, Name: "Rule " + id, Confirming: confirming, Priority: priority, Program: p}
}

func described(tx Transaction, description, counterparty string) Transaction {
	tx.Description, tx.Counterparty = description, counterparty
	tx.Text = description + " " + counterparty
	return tx
}

const netflixRule = "lowercase(tx.description) contains 'netflix' and tx.currency == occ.currency"

// A rule suggests a pair the built-in rule would not consider (a bill that
// varies by far more than 10%, paid 20 days late). It never confirms it: the
// safeguards fail, whatever the rule says.
func TestRuleSuggestsOutsideTheBuiltInBand(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX.COM 4412", "Netflix")
	snap := func(rs ...rules.Compiled) Snapshot {
		return Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}, Rules: rs}
	}
	if plan := Plan(snap()); len(plan) != 0 {
		t.Fatalf("without a rule the pair is no candidate: %q", kinds(plan))
	}
	for _, confirming := range []bool{false, true} {
		a := only(t, Plan(snap(rule(t, "r1", netflixRule, confirming, 10))))
		if a.Kind != ActionSuggest || a.RuleID != "r1" || a.MatchID != "" {
			t.Fatalf("confirming=%v: %+v", confirming, a)
		}
		if !strings.HasPrefix(a.Reason, "rule \"Rule r1\" matched; automatic match not confirmed: ") || !strings.Contains(a.Reason, "amount_above_expected") ||
			!strings.Contains(a.Reason, "date_outside_window") {
			t.Errorf("reason %q", a.Reason)
		}
		if strings.Contains(a.Reason, "NETFLIX") || strings.Contains(strings.ToLower(a.Reason), "lowercase") {
			t.Errorf("the expression or bank text is in the reason: %q", a.Reason)
		}
	}
	// A rule that does not match adds nothing.
	if plan := Plan(snap(rule(t, "r2", "lowercase(tx.description) contains 'spotify'", true, 10))); len(plan) != 0 {
		t.Errorf("non-matching rule: %q", kinds(plan))
	}
}

// A description rule is never proof: a matching description with a wrong
// amount is only a suggestion, and one with the right amount follows the
// built-in safeguards alone.
func TestRuleNeverRelaxesASafeguard(t *testing.T) {
	r := rule(t, "r1", "tx.counterparty startsWith 'Net'", true, 1)
	cases := []struct {
		name string
		tx   Transaction
		want ActionKind
	}{
		{"pending", described(pending("t1", "-12.99", "2026-10-01", ""), "x", "Netflix"), ActionSuggest},
		{"four days", described(booked("t1", "-12.99", "2026-10-05", ""), "x", "Netflix"), ActionSuggest},
		{"short, no tolerance", described(booked("t1", "-12.50", "2026-10-01", ""), "x", "Netflix"), ActionSuggest},
		{"above", described(booked("t1", "-13.00", "2026-10-01", ""), "x", "Netflix"), ActionSuggest},
		{"all pass", described(booked("t1", "-12.99", "2026-10-02", ""), "x", "Netflix"), ActionConfirm},
	}
	for _, c := range cases {
		a := only(t, Plan(Snapshot{Transactions: []Transaction{c.tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}, Rules: []rules.Compiled{r}}))
		if a.Kind != c.want {
			t.Errorf("%s: %s, want %s (%s)", c.name, a.Kind, c.want, a.Reason)
		}
	}
}

// For a pair the built-in rule already considers, only a confirming rule
// changes anything, and only the attribution.
func TestRuleAttributionOnBuiltInCandidates(t *testing.T) {
	tx := described(booked("t1", "-12.99", "2026-10-01", ""), "NETFLIX", "Netflix")
	base := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}}
	a := only(t, Plan(base))
	if a.Kind != ActionConfirm || a.RuleID != "" {
		t.Fatalf("no rules: %+v", a)
	}
	base.Rules = []rules.Compiled{rule(t, "plain", netflixRule, false, 1)}
	if a := only(t, Plan(base)); a.Kind != ActionConfirm || a.RuleID != "" || strings.HasPrefix(a.Reason, "rule ") {
		t.Fatalf("a rule that is not confirming is ignored here: %+v", a)
	}
	base.Rules = []rules.Compiled{rule(t, "plain", netflixRule, false, 1), rule(t, "sure", netflixRule, true, 2)}
	a = only(t, Plan(base))
	if a.Kind != ActionConfirm || a.RuleID != "sure" || !strings.HasPrefix(a.Reason, "rule \"Rule sure\" matched; automatic match confirmed: ") {
		t.Fatalf("a confirming rule is named: %+v", a)
	}
}

// A suggestion a rule made is confirmed later (a pending transaction booked
// in place) only when its rule is still active and confirming.
func TestRuleSuggestionsConfirmOnlyThroughAConfirmingRule(t *testing.T) {
	tx := described(booked("t1", "-12.99", "2026-10-01", ""), "NETFLIX", "Netflix")
	existing := func(ruleID string) []Existing {
		return []Existing{{ID: "m1", TransactionID: "t1", OccurrenceID: "o1", State: matches.StateSuggested, Origin: matches.OriginAutoRule, Version: 1, BySystem: true, ViaRule: true, RuleID: ruleID}}
	}
	snap := func(ruleID string, rs ...rules.Compiled) Snapshot {
		return Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}, Matches: existing(ruleID), Rules: rs}
	}
	if plan := Plan(snap("plain", rule(t, "plain", netflixRule, false, 1))); len(plan) != 0 {
		t.Errorf("non-confirming rule: %q", kinds(plan))
	}
	// A deleted rule leaves no rule id: the suggestion is unattributed and
	// the built-in rule applies to it (see TestSuggestionOfADeletedRuleIsUnattributed).
	if a := only(t, Plan(snap("", rule(t, "other", netflixRule, true, 1)))); a.Kind != ActionConfirm {
		t.Errorf("unattributed suggestion: %+v", a)
	}
	if plan := Plan(snap("sure")); len(plan) != 0 {
		t.Errorf("its rule is no longer active: %q", kinds(plan))
	}
	a := only(t, Plan(snap("sure", rule(t, "sure", netflixRule, true, 1))))
	if a.Kind != ActionConfirm || a.MatchID != "m1" || a.Version != 1 {
		t.Fatalf("confirming rule: %+v", a)
	}
}

// A suggestion a rule made is dropped like any stale one when the rule stops
// matching (disabled, archived, deleted), and kept when the rules could not
// all be evaluated.
func TestRuleSuggestionsDropWhenStale(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	m := []Existing{{ID: "m1", TransactionID: "t1", OccurrenceID: "o1", State: matches.StateSuggested, Origin: matches.OriginAutoRule, Version: 3, BySystem: true, ViaRule: true, RuleID: "r1"}}
	snap := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}, Matches: m}

	snap.Rules = []rules.Compiled{rule(t, "r1", netflixRule, false, 1)}
	if plan := Plan(snap); len(plan) != 0 {
		t.Fatalf("the rule still matches: %q", kinds(plan))
	}
	snap.Rules = nil
	if a := only(t, Plan(snap)); a.Kind != ActionDrop || a.MatchID != "m1" {
		t.Fatalf("rule gone: %+v", a)
	}
	snap.RulesIncomplete = true
	if plan := Plan(snap); len(plan) != 0 {
		t.Fatalf("incomplete rules keep rule suggestions: %q", kinds(plan))
	}
	snap.RulesIncomplete = false

	// An evaluation error also keeps them.
	snap.Rules = []rules.Compiled{rule(t, "r1", "decimal_cmp(tx.description, '1') == 0", false, 1)}
	r := planFull(context.Background(), snap)
	if r.ruleErrors == 0 || len(r.actions) != 0 {
		t.Fatalf("evaluation error: %+v", r)
	}
}

// A second candidate that only a rule found makes the pair ambiguous: the
// built-in candidate is not confirmed, and both are suggested for review.
func TestRuleCandidatesCountAsAmbiguity(t *testing.T) {
	tx := described(booked("t1", "-12.99", "2026-10-01", ""), "NETFLIX", "Netflix")
	snap := Snapshot{
		Transactions: []Transaction{tx},
		Occurrences:  []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01"), occ("o2", "Streaming extra", "30.00", "2026-10-13")},
	}
	if a := only(t, Plan(snap)); a.Kind != ActionConfirm || a.OccurrenceID != "o1" {
		t.Fatalf("without the rule: %+v", a)
	}
	snap.Rules = []rules.Compiled{rule(t, "r1", "occ.commitment contains 'extra' and tx.currency == occ.currency", false, 1)}
	plan := Plan(snap)
	if len(plan) != 2 || plan[0].Kind != ActionSuggest || plan[1].Kind != ActionSuggest {
		t.Fatalf("plan %q", kinds(plan))
	}
	if !strings.Contains(plan[0].Reason, "several_occurrences (2 candidate occurrences") || plan[0].RuleID != "" || plan[1].RuleID != "r1" {
		t.Errorf("reasons %q / %q, rules %q / %q", plan[0].Reason, plan[1].Reason, plan[0].RuleID, plan[1].RuleID)
	}
}

// Pairs a person closed and assigned transactions are never suggested by a
// rule either.
func TestRulesRespectClosedPairsAndAssignedTransactions(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	r := []rules.Compiled{rule(t, "r1", netflixRule, true, 1)}
	base := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}, Rules: r}
	rejected := Existing{ID: "m1", TransactionID: "t1", OccurrenceID: "o1", State: matches.StateRejected, Origin: matches.OriginUser, ByPerson: true, Version: 2}
	base.Matches = []Existing{rejected}
	if plan := Plan(base); len(plan) != 0 {
		t.Errorf("rejected by a person: %q", kinds(plan))
	}
	confirmed := Existing{ID: "m2", TransactionID: "t1", OccurrenceID: "o9", State: matches.StateConfirmed, Origin: matches.OriginUser, ByPerson: true, Version: 2}
	base.Matches = []Existing{confirmed}
	if plan := Plan(base); len(plan) != 0 {
		t.Errorf("assigned elsewhere: %q", kinds(plan))
	}
}

// Rules are evaluated in priority order whatever the snapshot's order, and the
// first match is named. The plan is deterministic.
func TestRulePriorityAndDeterminism(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	a, b := rule(t, "a", netflixRule, false, 50), rule(t, "b", netflixRule, false, 5)
	base := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}}
	base.Rules = []rules.Compiled{a, b}
	first := Plan(base)
	base.Rules = []rules.Compiled{b, a}
	second := Plan(base)
	if !reflect.DeepEqual(first, second) {
		t.Fatalf("the order of the rules changes the plan:\n%+v\n%+v", first, second)
	}
	if got := only(t, first).RuleID; got != "b" {
		t.Errorf("first match by priority is b, got %q", got)
	}
}

// Rules only ask about outgoing transactions in the occurrence's currency,
// within the rule window.
func TestRuleEligibility(t *testing.T) {
	r := []rules.Compiled{rule(t, "r1", "true", true, 1)}
	o := occ("o1", "Streaming", "12.99", "2026-10-01")
	usd := booked("t2", "-12.99", "2026-10-01", "")
	usd.Amount = money.MustParse("-12.99", "USD")
	cases := map[string]Transaction{
		"credit":    booked("t1", "12.99", "2026-10-01", ""),
		"other ccy": usd,
		"too far":   booked("t3", "-12.99", "2026-11-05", ""),
	}
	for name, tx := range cases {
		if plan := Plan(Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{o}, Rules: r}); len(plan) != 0 {
			t.Errorf("%s: %q", name, kinds(plan))
		}
	}
	// The window is strict: 13 days is asked about, 14 days is not.
	edge := booked("t4", "-14.00", "2026-10-14", "") // 13 days
	if a := only(t, Plan(Snapshot{Transactions: []Transaction{edge}, Occurrences: []Occurrence{o}, Rules: r})); a.Kind != ActionSuggest {
		t.Errorf("13 days from the due date: %+v", a)
	}
	past := booked("t5", "-14.00", "2026-10-15", "") // 14 days
	if plan := Plan(Snapshot{Transactions: []Transaction{past}, Occurrences: []Occurrence{o}, Rules: r}); len(plan) != 0 {
		t.Errorf("14 days from the due date is outside RuleWindowDays: %q", kinds(plan))
	}
	early := booked("t6", "-14.00", "2026-09-18", "") // 13 days before
	if a := only(t, Plan(Snapshot{Transactions: []Transaction{early}, Occurrences: []Occurrence{o}, Rules: r})); a.Kind != ActionSuggest {
		t.Errorf("13 days before the due date: %+v", a)
	}
}

// The budget is a real bound: with more pairs than RuleBudget the run stops
// evaluating, so exactly RuleBudget evaluations decide candidates, and the
// rest are left alone.
func TestRuleBudgetStopsTheRun(t *testing.T) {
	const side = 320 // 320 * 320 pairs is more than RuleBudget
	snap := Snapshot{Rules: []rules.Compiled{rule(t, "r1", "true", false, 1)}}
	for i := range side {
		snap.Transactions = append(snap.Transactions, booked(fmt.Sprintf("t%04d", i), "-50.00", "2026-10-01", ""))
		snap.Occurrences = append(snap.Occurrences, occ(fmt.Sprintf("o%04d", i), "Streaming", "12.99", "2026-10-01"))
	}
	// The deadline is out of reach, so the budget alone stops the run.
	r := planWithDeadline(context.Background(), snap, time.Hour)
	if !r.ruleBudget || r.candidates != RuleBudget {
		t.Fatalf("budget reached %v, candidates %d, want %d", r.ruleBudget, r.candidates, RuleBudget)
	}
	if r.ruleStop != ReasonEvaluationBudget {
		t.Errorf("stop reason %q, want %q", r.ruleStop, ReasonEvaluationBudget)
	}
}

// A run whose context ended stops evaluating rules between evaluations and
// treats it like the budget.
func TestRuleRunStopsWhenTheContextEnds(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	snap := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")},
		Rules: []rules.Compiled{rule(t, "r1", netflixRule, false, 1)}}
	if r := planFull(context.Background(), snap); r.ruleBudget || r.candidates != 1 {
		t.Fatalf("live context: %+v", r)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := planFull(ctx, snap)
	if !r.ruleBudget || r.candidates != 0 || len(r.actions) != 0 {
		t.Fatalf("cancelled context: %+v", r)
	}
}

// A pair a rule could not judge is only suggested, never confirmed, with the
// code rules_incomplete: the rule might have made it ambiguous.
func TestIncompleteRulesOnlySuggest(t *testing.T) {
	tx := booked("t1", "-12.99", "2026-10-01", "")
	snap := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}}
	if a := only(t, Plan(snap)); a.Kind != ActionConfirm {
		t.Fatalf("without rules: %+v", a)
	}
	failing := rule(t, "r1", "decimal_cmp(tx.description, '1') == 0", false, 1)
	cases := map[string]Snapshot{
		"evaluation error": {Rules: []rules.Compiled{failing}},
		"skipped rule":     {RulesIncomplete: true},
	}
	for name, extra := range cases {
		s := snap
		s.Rules, s.RulesIncomplete = extra.Rules, extra.RulesIncomplete
		a := only(t, Plan(s))
		if a.Kind != ActionSuggest || !strings.Contains(a.Reason, "rules_incomplete") {
			t.Errorf("%s: %+v", name, a)
		}
	}
	// A stopped run does the same for the pairs it did not reach.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s := snap
	s.Rules = []rules.Compiled{rule(t, "r2", "true", false, 1)}
	if a := only(t, planFull(ctx, s).actions); a.Kind != ActionSuggest || !strings.Contains(a.Reason, "rules_incomplete") {
		t.Errorf("stopped run: %+v", a)
	}
	// A pair outside the rule window is unaffected by a failing rule: the
	// failing rule still makes this eligible pair only a suggestion.
	far := booked("t2", "-12.99", "2026-10-01", "")
	s = Snapshot{Transactions: []Transaction{far}, Occurrences: []Occurrence{occ("o2", "Gym", "12.99", "2026-10-01")}, Rules: []rules.Compiled{failing}}
	s.Transactions[0].Date = tx.Date
	if a := only(t, Plan(s)); a.Kind != ActionSuggest {
		t.Errorf("failing rule on an eligible pair: %+v", a)
	}
}

// One rule that always fails keeps only its own suggestions: another rule's
// stale suggestion is still dropped.
func TestFailingRuleDoesNotKeepOtherRulesSuggestions(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	own := func(id, ruleID string) Existing {
		return Existing{ID: id, TransactionID: "t1", OccurrenceID: "o1", State: matches.StateSuggested, Origin: matches.OriginAutoRule, Version: 3, BySystem: true, ViaRule: true, RuleID: ruleID}
	}
	snap := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")},
		Rules: []rules.Compiled{rule(t, "r1", "tx.currency != occ.currency", false, 1), rule(t, "r2", "decimal_cmp(tx.description, '1') == 0", false, 2)}}
	snap.Matches = []Existing{own("m1", "r1")}
	if a := only(t, Plan(snap)); a.Kind != ActionDrop || a.MatchID != "m1" {
		t.Fatalf("r1 no longer matches and r1 evaluated fine: %+v", a)
	}
	snap.Matches = []Existing{own("m2", "r2")}
	if plan := Plan(snap); len(plan) != 0 {
		t.Fatalf("r2 failed: its suggestion is kept: %q", kinds(plan))
	}
}

// A suggestion whose rule was deleted (no rule id) is unattributed: the
// built-in rule applies, so it can be confirmed, or dropped when stale.
func TestSuggestionOfADeletedRuleIsUnattributed(t *testing.T) {
	gone := Existing{ID: "m1", TransactionID: "t1", OccurrenceID: "o1", State: matches.StateSuggested, Origin: matches.OriginAutoRule, Version: 2, BySystem: true, ViaRule: true}
	snap := Snapshot{Transactions: []Transaction{booked("t1", "-12.99", "2026-10-01", "")}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")},
		Matches: []Existing{gone}}
	if a := only(t, Plan(snap)); a.Kind != ActionConfirm || a.MatchID != "m1" {
		t.Fatalf("built-in rule passes: %+v", a)
	}
	snap.Transactions = []Transaction{booked("t1", "-12.99", "2026-11-20", "")}
	snap.RulesIncomplete = true // would keep a loaded rule's suggestion
	if a := only(t, Plan(snap)); a.Kind != ActionDrop || a.MatchID != "m1" {
		t.Fatalf("stale: %+v", a)
	}
}

// A stopped run keeps a rule's stale suggestion for a pair it did not reach:
// the rule may still match it. A live run drops it.
func TestStoppedRunKeepsAnUnreachedRulesSuggestion(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	m := []Existing{{ID: "m1", TransactionID: "t1", OccurrenceID: "o1", State: matches.StateSuggested, Origin: matches.OriginAutoRule, Version: 3, BySystem: true, ViaRule: true, RuleID: "r1"}}
	snap := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}, Matches: m,
		Rules: []rules.Compiled{rule(t, "r1", "tx.currency != occ.currency", false, 1)}}
	if a := only(t, planFull(context.Background(), snap).actions); a.Kind != ActionDrop || a.MatchID != "m1" {
		t.Fatalf("live run: %+v", a)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if r := planFull(ctx, snap); len(r.actions) != 0 || !r.ruleBudget {
		t.Fatalf("stopped run keeps it: %+v", r)
	}
}

// A rule that fails on a pair 12 days away leaves an exact pair only a
// suggestion, whether the failing pair shares its occurrence or its transaction.
func TestIncompleteOnOneSideOnly(t *testing.T) {
	check := func(t *testing.T, s Snapshot) {
		t.Helper()
		a := only(t, Plan(s))
		if a.Kind != ActionSuggest || a.TransactionID != "t1" || a.OccurrenceID != "o1" || !strings.Contains(a.Reason, "rules_incomplete") {
			t.Fatalf("%+v", a)
		}
	}
	t.Run("occurrence side", func(t *testing.T) {
		// t2 is 12 days from o1 and the rule fails on its description.
		t1 := described(booked("t1", "-12.99", "2026-10-01", ""), "1", "")
		t2 := described(booked("t2", "-30.00", "2026-10-13", ""), "x", "")
		s := Snapshot{Transactions: []Transaction{t1, t2}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")},
			Rules: []rules.Compiled{rule(t, "r1", "decimal_cmp(tx.description, '2') == 0", false, 1)}}
		check(t, s)
		s.Transactions = s.Transactions[:1]
		if a := only(t, Plan(s)); a.Kind != ActionConfirm {
			t.Fatalf("without the failing pair: %+v", a)
		}
	})
	t.Run("transaction side", func(t *testing.T) {
		// o2 is 12 days from t1 and the rule fails on its commitment name.
		s := Snapshot{Transactions: []Transaction{booked("t1", "-12.99", "2026-10-01", "")},
			Occurrences: []Occurrence{occ("o1", "1", "12.99", "2026-10-01"), occ("o2", "x", "30.00", "2026-10-13")},
			Rules:       []rules.Compiled{rule(t, "r1", "decimal_cmp(occ.commitment, '2') == 0", false, 1)}}
		check(t, s)
		s.Occurrences = s.Occurrences[:1]
		if a := only(t, Plan(s)); a.Kind != ActionConfirm {
			t.Fatalf("without the failing pair: %+v", a)
		}
	})
}

// The window also follows an active plan's planned date: 13 days from it is
// asked about, 14 is not, however far the due date is.
func TestRuleWindowFollowsThePlannedDate(t *testing.T) {
	o := occ("o1", "Streaming", "12.99", "2026-09-01")
	d := date("2026-10-01")
	o.PlannedDate = &d
	r := []rules.Compiled{rule(t, "r1", "true", false, 1)}
	if a := only(t, Plan(Snapshot{Transactions: []Transaction{booked("t1", "-50.00", "2026-10-14", "")}, Occurrences: []Occurrence{o}, Rules: r})); a.Kind != ActionSuggest {
		t.Errorf("13 days from the planned date: %+v", a)
	}
	if plan := Plan(Snapshot{Transactions: []Transaction{booked("t2", "-50.00", "2026-10-15", "")}, Occurrences: []Occurrence{o}, Rules: r}); len(plan) != 0 {
		t.Errorf("14 days from the planned date: %q", kinds(plan))
	}
}

// The run's deadline stops evaluation like the budget does.
func TestRuleRunDeadlineStopsTheRun(t *testing.T) {
	tx := described(booked("t1", "-19.90", "2026-10-13", ""), "NETFLIX", "Netflix")
	snap := Snapshot{Transactions: []Transaction{tx}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")},
		Rules: []rules.Compiled{rule(t, "r1", netflixRule, false, 1)}}
	if r := planWithDeadline(context.Background(), snap, time.Minute); r.ruleBudget || r.candidates != 1 {
		t.Fatalf("time left: %+v", r)
	}
	if r := planWithDeadline(context.Background(), snap, -time.Second); !r.ruleBudget || r.candidates != 0 {
		t.Fatalf("deadline passed: %+v", r)
	}
	if r := planWithDeadline(context.Background(), snap, -time.Second); r.ruleStop != ReasonTimeLimit {
		t.Errorf("stop reason %q, want %q", r.ruleStop, ReasonTimeLimit)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if r := planWithDeadline(ctx, snap, time.Minute); r.ruleStop != ReasonCancelled {
		t.Errorf("cancelled run: stop reason %q, want %q", r.ruleStop, ReasonCancelled)
	}
}
