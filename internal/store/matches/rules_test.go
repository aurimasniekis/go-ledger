package matches_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
	rulestore "github.com/aurimasniekis/go-ledger/internal/store/rules"
)

func (f *fixture) ruleMatcher(rs *rulestore.Store) *automatch.Engine {
	return automatch.New(f.ms, automatch.Options{Now: f.clock.Now, Rules: rs, Today: func(context.Context) (calendar.Date, error) {
		return calendar.MustLoadZone("UTC").Today(f.clock.Now())
	}})
}

func (f *fixture) newRule(rs *rulestore.Store, name, expr string, confirming bool) rules.Rule {
	f.t.Helper()
	r, err := rs.Create(f.ctx, alice, rules.Fields{Name: name, Expression: expr, Purpose: rules.PurposeMatching, Priority: 10, Confirming: confirming, Enabled: true})
	if err != nil {
		f.t.Fatal(err)
	}
	return r
}

// links returns match id -> rule id (empty for a deleted rule) of
// payment_match_rules.
func (f *fixture) links() map[string]string {
	f.t.Helper()
	out := map[string]string{}
	err := f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT match_id, coalesce(rule_id, '') FROM payment_match_rules")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var m, r string
			if err := rows.Scan(&m, &r); err != nil {
				return err
			}
			out[m] = r
		}
		return rows.Err()
	})
	if err != nil {
		f.t.Fatal(err)
	}
	return out
}

// A rule suggests a payment far from the commitment's amount. The suggestion
// names the rule, never pays the occurrence, is written once, is unlinked and
// dropped when the rule is deleted, and is dropped when the rule is disabled.
func TestRuleSuggestionLifecycle(t *testing.T) {
	f := newFixture(t)
	rs := rulestore.New(f.db, f.rec, f.clock.Now, nil)
	utilities := f.occurrence(f.named("Utilities", "30.00", 5, "").ID, "2026-10")
	e := f.ruleMatcher(rs)
	if res := f.run(e); res.Suggested != 0 {
		t.Fatalf("no rule yet: %+v", res)
	}
	rule := f.newRule(rs, "Streaming is utilities", "lowercase(tx.description) contains 'streaming'", false)
	res := f.run(e)
	if res.Suggested != 1 || res.Confirmed != 0 {
		t.Fatalf("with a rule: %+v", res)
	}
	got := f.matchesOf(utilities)
	if states(got) != "auto_rule/suggested" || got[0].Reason == nil || !strings.HasPrefix(*got[0].Reason, `rule "Streaming is utilities" matched; automatic match not confirmed: `) ||
		strings.Contains(*got[0].Reason, "STREAMING") {
		t.Fatalf("suggestion: %s %+v", states(got), got)
	}
	if l := f.links(); len(l) != 1 || l[got[0].ID] != rule.ID {
		t.Fatalf("links %v", l)
	}
	if st := f.state(utilities); st.BankEvidenceCount != 0 {
		t.Errorf("a rule suggestion paid the occurrence: %+v", st)
	}
	before := f.countMatches()
	if res := f.run(e); res.Suggested+res.Confirmed+res.Dropped != 0 || f.countMatches() != before {
		t.Fatalf("second run wrote: %+v", res)
	}

	// Deleting the rule leaves the suggestion unlinked; the engine drops it.
	if err := rs.Delete(f.ctx, alice, rule.ID, rule.Version); err != nil {
		t.Fatal(err)
	}
	if l := f.links(); len(l) != 1 || l[got[0].ID] != "" {
		t.Fatalf("links after delete: %v", l)
	}
	if res := f.run(e); res.Dropped != 1 {
		t.Fatalf("after delete: %+v", res)
	}
	if got := f.matchesOf(utilities); states(got) != "auto_rule/rejected" {
		t.Fatalf("after drop: %s", states(got))
	}

	// A disabled rule behaves the same: the suggestion is dropped, and a
	// person-free pair the engine dropped may come back with the rule.
	rule = f.newRule(rs, "Again", "lowercase(tx.description) contains 'streaming'", false)
	if res := f.run(e); res.Suggested != 1 {
		t.Fatalf("again: %+v", res)
	}
	off := rule.Fields
	off.Enabled = false
	if _, err := rs.Update(f.ctx, alice, rule.ID, rule.Version, off); err != nil {
		t.Fatal(err)
	}
	if res := f.run(e); res.Dropped != 1 {
		t.Fatalf("after disabling: %+v", res)
	}
}

// A confirming rule's match that passes every safeguard is confirmed through
// the same checks, and the match records the rule. A rule that is not
// confirming leaves the built-in confirmation as it was, unattributed.
func TestConfirmingRuleStillNeedsTheSafeguards(t *testing.T) {
	f := newFixture(t)
	rs := rulestore.New(f.db, f.rec, f.clock.Now, nil)
	rent := f.occurrence(f.named("Rent", "800.00", 2, "").ID, "2026-10")
	books := f.occurrence(f.named("Books", "45.00", 29, "").ID, "2026-10") // the transaction is pending
	rule := f.newRule(rs, "Rent text", "lowercase(tx.description) contains 'rent' and occ.commitment == 'Rent'", true)
	f.newRule(rs, "Books text", "lowercase(tx.description) contains 'bookshop' and occ.commitment == 'Books'", true)
	res := f.run(f.ruleMatcher(rs))
	if res.Confirmed != 1 {
		t.Fatalf("run: %+v", res)
	}
	got := f.matchesOf(rent)
	if states(got) != "auto_rule/confirmed" || got[0].Reason == nil || !strings.HasPrefix(*got[0].Reason, `rule "Rent text" matched; automatic match confirmed: exact amount, booked`) {
		t.Fatalf("rent: %s %+v", states(got), got)
	}
	if l := f.links(); l[got[0].ID] != rule.ID {
		t.Errorf("links %v", l)
	}
	// Pending: a confirming rule does not make it confirmable.
	got = f.matchesOf(books)
	if states(got) != "auto_rule/suggested" || !strings.Contains(*got[0].Reason, "pending (only a booked transaction can be confirmed)") {
		t.Errorf("books: %s %+v", states(got), got)
	}
}

// The store refuses a rule id on anything but an automatic match.
func TestRuleIDBelongsToAutoRuleMatches(t *testing.T) {
	f := newFixture(t)
	rs := rulestore.New(f.db, f.rec, f.clock.Now, nil)
	o := f.occurrence(f.named("Streaming", "12.99", 5, "").ID, "2026-10")
	rule := f.newRule(rs, "r", "true", false)
	n := matches.New{TransactionID: f.tx("STREAMING SERVICE").ID, OccurrenceID: o.ID, Amount: money.MustParse("12.99", "EUR"), Origin: matches.OriginUser, State: matches.StateConfirmed, RuleID: rule.ID}
	if _, err := f.ms.Create(f.ctx, alice, n); err == nil {
		t.Fatal("a user match with a rule id was accepted")
	}
}

// The rule's confirming flag and state are read again in the write
// transaction of an automatic confirmation, not taken from the run's
// snapshot: a rule switched to non-confirming (or disabled, archived or
// deleted) after the snapshot cannot confirm a match.
func TestAutomaticConfirmationRechecksTheRule(t *testing.T) {
	f := newFixture(t)
	rs := rulestore.New(f.db, f.rec, f.clock.Now, nil)
	o := f.occurrence(f.named("Streaming", "12.99", 5, "").ID, "2026-10")
	txn := f.tx("STREAMING SERVICE")
	rule := f.newRule(rs, "Streaming", "true", true)
	amount := money.MustParse("12.99", "EUR")
	suggest := func() matches.Change {
		t.Helper()
		ch, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: txn.ID, OccurrenceID: o.ID, Amount: amount, Origin: matches.OriginAutoRule, State: matches.StateSuggested, RuleID: rule.ID})
		if err != nil {
			t.Fatal(err)
		}
		return ch
	}

	// Confirming a suggestion: the rule stops being confirming first.
	ch := suggest()
	notConfirming := rule.Fields
	notConfirming.Confirming = false
	updated, err := rs.Update(f.ctx, alice, rule.ID, rule.Version, notConfirming)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.ConfirmAuto(f.ctx, ch.Match.ID, ch.Match.Version, nil); !errors.Is(err, matches.ErrAutoRule) {
		t.Fatalf("non-confirming rule: %v", err)
	}
	// A disabled rule too, and an archived one.
	on := updated.Fields
	on.Confirming, on.Enabled = true, false
	updated, err = rs.Update(f.ctx, alice, rule.ID, updated.Version, on)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.ConfirmAuto(f.ctx, ch.Match.ID, ch.Match.Version, nil); !errors.Is(err, matches.ErrAutoRule) {
		t.Fatalf("disabled rule: %v", err)
	}
	on.Enabled = true
	if updated, err = rs.Update(f.ctx, alice, rule.ID, updated.Version, on); err != nil {
		t.Fatal(err)
	}
	if updated, err = rs.SetArchived(f.ctx, alice, rule.ID, updated.Version, true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.ConfirmAuto(f.ctx, ch.Match.ID, ch.Match.Version, nil); !errors.Is(err, matches.ErrAutoRule) {
		t.Fatalf("archived rule: %v", err)
	}
	if st := f.state(o); st.BankEvidenceCount != 0 {
		t.Fatalf("a refused confirmation paid the occurrence: %+v", st)
	}

	// Active and confirming again: the same confirmation goes through.
	if updated, err = rs.SetArchived(f.ctx, alice, rule.ID, updated.Version, false); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.ConfirmAuto(f.ctx, ch.Match.ID, ch.Match.Version, nil); err != nil {
		t.Fatalf("confirming rule: %v", err)
	}
	if st := f.state(o); st.BankEvidenceCount != 1 {
		t.Fatalf("after confirmation: %+v", st)
	}
}

// Creating a confirmed match for a rule that is not confirming (or gone) is
// refused by the store, whatever the plan said.
func TestCreateConfirmedNeedsAConfirmingRule(t *testing.T) {
	f := newFixture(t)
	rs := rulestore.New(f.db, f.rec, f.clock.Now, nil)
	o := f.occurrence(f.named("Streaming", "12.99", 5, "").ID, "2026-10")
	txn := f.tx("STREAMING SERVICE")
	plain := f.newRule(rs, "Plain", "true", false)
	n := matches.New{TransactionID: txn.ID, OccurrenceID: o.ID, Amount: money.MustParse("12.99", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateConfirmed, RuleID: plain.ID}
	if _, err := f.ms.Create(f.ctx, audit.System, n); !errors.Is(err, matches.ErrAutoRule) {
		t.Fatalf("non-confirming rule: %v", err)
	}
	if err := rs.Delete(f.ctx, alice, plain.ID, plain.Version); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.Create(f.ctx, audit.System, n); !errors.Is(err, matches.ErrAutoRule) {
		t.Fatalf("deleted rule: %v", err)
	}
	sure := f.newRule(rs, "Sure", "true", true)
	n.RuleID = sure.ID
	if _, err := f.ms.Create(f.ctx, audit.System, n); err != nil {
		t.Fatalf("confirming rule: %v", err)
	}
}
