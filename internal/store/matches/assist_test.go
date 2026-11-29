package matches_test

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
)

// choosing is an assist that answers with a pick (or an outcome) and runs a
// hook while the question is open, as a person acting meanwhile would.
type choosing struct {
	mu    sync.Mutex
	asked int
	pick  func() string
	out   automatch.Outcome
	hook  func()
}

func (c *choosing) Choose(context.Context, automatch.Question) (automatch.Pick, automatch.Outcome) {
	c.mu.Lock()
	c.asked++
	c.mu.Unlock()
	if c.hook != nil {
		c.hook()
	}
	if c.out != "" {
		return automatch.Pick{}, c.out
	}
	return automatch.Pick{OccurrenceID: c.pick(), Provider: "p", Model: "m"}, automatch.OutcomePicked
}

func (c *choosing) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.asked
}

// failModelCreate refuses the creation of a model suggestion, as a store
// failure would; everything else is the real store.
type failModelCreate struct{ *matchstore.Store }

func (s failModelCreate) Create(ctx context.Context, a audit.Actor, n matches.New) (matches.Change, error) {
	if n.Origin == matches.OriginModel {
		return matches.Change{}, errors.New("disk full")
	}
	return s.Store.Create(ctx, a, n)
}

// twoRents: two commitments of 800.00 due on the 2nd, one 800.00 payment: an
// ambiguous transaction the rules suggest for both, with real versions.
func twoRents(t *testing.T) (f *fixture, a, b occurrences.Occurrence) {
	t.Helper()
	f = newFixture(t)
	a = f.occurrence(f.named("Rent A", "800.00", 2, "").ID, "2026-10")
	b = f.occurrence(f.named("Rent B", "800.00", 2, "").ID, "2026-10")
	return f, a, b
}

func (f *fixture) assisted(st automatch.Store, as automatch.Assist) *automatch.Engine {
	return automatch.New(st, automatch.Options{Assist: as, Now: f.clock.Now, Today: func(context.Context) (calendar.Date, error) {
		return calendar.MustLoadZone("UTC").Today(f.clock.Now())
	}})
}

func (f *fixture) onlyMatch(o occurrences.Occurrence) matches.Match {
	f.t.Helper()
	ms := f.matchesOf(o)
	if len(ms) != 1 {
		f.t.Fatalf("%d matches: %s", len(ms), states(ms))
	}
	return ms[0]
}

func (f *fixture) confirmAsPerson(m matches.Match) {
	f.t.Helper()
	if _, err := f.ms.Confirm(f.ctx, alice, m.ID, m.Version, false, nil); err != nil {
		f.t.Fatal(err)
	}
}

// The pick re-origins the pair: the rule suggestion is rejected by the system
// and the same pair is a model suggestion with the engine's reason kept. The
// sibling stays the rule's suggestion; nothing is confirmed.
func TestAssistReoriginsThroughTheRealStore(t *testing.T) {
	f, a, b := twoRents(t)
	as := &choosing{pick: func() string { return a.ID }}
	e := f.assisted(f.ms, as)
	f.run(e)
	e.WaitAssist()
	ma := f.matchesOf(a)
	if states(ma) != "auto_rule/rejected model_suggestion/suggested" || ma[0].DecidedBy.Kind != audit.ActorSystem {
		t.Fatalf("A: %s", states(ma))
	}
	if ma[1].Reason == nil || ma[0].Reason == nil || len(*ma[1].Reason) <= len(*ma[0].Reason) {
		t.Errorf("reasons: %v / %v", ma[0].Reason, ma[1].Reason)
	}
	if got := states(f.matchesOf(b)); got != "auto_rule/suggested" {
		t.Errorf("B: %s", got)
	}
	// A later run changes nothing, and a model suggestion is never confirmed.
	if res := f.run(e); res.Changed() {
		t.Errorf("second run: %+v", res)
	}
	e.WaitAssist()
	if as.count() != 1 {
		t.Errorf("asked %d", as.count())
	}
}

// A person confirms the sibling while the question is open: the pick is not
// stored, the engine's own suggestion for the settled pair is dropped by the
// next run, and nothing is left suggested next to the confirmation.
func TestAssistDoesNotLandOnATransactionSettledMeanwhile(t *testing.T) {
	f, a, b := twoRents(t)
	as := &choosing{pick: func() string { return a.ID }}
	as.hook = func() { f.confirmAsPerson(f.onlyMatch(b)) }
	e := f.assisted(f.ms, as)
	f.run(e)
	e.WaitAssist()
	if got := states(f.matchesOf(a)); got != "auto_rule/suggested" {
		t.Fatalf("A after the pass: %s (no model suggestion may land)", got)
	}
	f.run(e)
	e.WaitAssist()
	ma := f.matchesOf(a)
	if states(ma) != "auto_rule/rejected" || ma[0].DecidedBy.Kind != audit.ActorSystem {
		t.Errorf("A after the next run: %s", states(ma))
	}
	if got := states(f.matchesOf(b)); got != "auto_rule/confirmed" {
		t.Errorf("B: %s", got)
	}
}

// A model suggestion that was stored, then the person confirms the sibling:
// the engine drops its own untouched model suggestion, and never confirms it.
func TestEngineDropsItsOwnStaleModelSuggestion(t *testing.T) {
	f, a, b := twoRents(t)
	e := f.assisted(f.ms, &choosing{pick: func() string { return a.ID }})
	f.run(e)
	e.WaitAssist()
	f.confirmAsPerson(f.onlyMatch(b))
	res := f.run(e)
	e.WaitAssist()
	ma := f.matchesOf(a)
	if res.Dropped != 1 || states(ma) != "auto_rule/rejected model_suggestion/rejected" || ma[1].DecidedBy.Kind != audit.ActorSystem {
		t.Errorf("run %+v, A: %s", res, states(ma))
	}
	if res := f.run(e); res.Changed() {
		t.Errorf("third run: %+v", res)
	}
}

// A model suggestion a person touched is never dropped.
func TestEngineKeepsAModelSuggestionAPersonTouched(t *testing.T) {
	f, a, b := twoRents(t)
	e := f.assisted(f.ms, &choosing{pick: func() string { return a.ID }})
	f.run(e)
	e.WaitAssist()
	ma := f.matchesOf(a)
	mod := ma[len(ma)-1]
	// A person corrects the amount of the suggestion: it is theirs now.
	if _, err := f.ms.Correct(f.ctx, alice, mod.ID, mod.Version, mod.Amount, false, reason("checked")); err != nil {
		t.Fatal(err)
	}
	f.confirmAsPerson(f.onlyMatch(b))
	f.run(e)
	e.WaitAssist()
	if got := states(f.matchesOf(a)); got != "auto_rule/rejected model_suggestion/suggested" {
		t.Errorf("A: %s", got)
	}
}

// A person rejects the picked suggestion while the question is open: the
// refusal leaves their decision alone.
func TestAssistRefusalLeavesAPersonsRejection(t *testing.T) {
	f, a, _ := twoRents(t)
	as := &choosing{pick: func() string { return a.ID }}
	as.hook = func() {
		m := f.onlyMatch(a)
		if _, err := f.ms.Reject(f.ctx, alice, m.ID, m.Version, nil); err != nil {
			t.Error(err)
		}
	}
	e := f.assisted(f.ms, as)
	f.run(e)
	e.WaitAssist()
	ma := f.matchesOf(a)
	if states(ma) != "auto_rule/rejected" || ma[0].DecidedBy.Kind != audit.ActorUser {
		t.Errorf("A: %s %+v", states(ma), ma[0].DecidedBy)
	}
}

// If the model suggestion cannot be stored the rule suggestion is restored.
func TestAssistRestoresTheRuleSuggestion(t *testing.T) {
	f, a, _ := twoRents(t)
	e := f.assisted(failModelCreate{f.ms}, &choosing{pick: func() string { return a.ID }})
	f.run(e)
	e.WaitAssist()
	if got := states(f.matchesOf(a)); got != "auto_rule/rejected auto_rule/suggested" {
		t.Errorf("A: %s", got)
	}
}

// A transaction settled while its group waits in the queue is not asked about
// later: nothing about it is sent to the provider.
func TestAssistDoesNotAskAboutASettledTransaction(t *testing.T) {
	f, _, b := twoRents(t)
	as := &choosing{out: automatch.OutcomeTimeout}
	e := f.assisted(f.ms, as)
	f.run(e)
	e.WaitAssist()
	if as.count() != 1 {
		t.Fatalf("asked %d", as.count())
	}
	f.confirmAsPerson(f.onlyMatch(b))
	f.run(e)
	e.WaitAssist()
	if as.count() != 1 {
		t.Errorf("asked %d after the transaction was settled, want 1", as.count())
	}
}
