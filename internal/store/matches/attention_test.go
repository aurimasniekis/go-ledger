package matches_test

import (
	"slices"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	alertstore "github.com/aurimasniekis/go-ledger/internal/store/alerts"
	"github.com/aurimasniekis/go-ledger/internal/store/attention"
	decstore "github.com/aurimasniekis/go-ledger/internal/store/decisions"
)

// reviewScenario seeds one match per branch of [matches.Match.NeedsReview]
// and returns the IDs it expects to need review, and all of them.
func (f *fixture) reviewScenario() (needs, all []string) {
	f.t.Helper()
	c := f.commitment("1000.00", "EUR", 2)
	o1, o2 := f.occurrence(c.ID, "2026-10"), f.occurrence(c.ID, "2026-09")
	txs, err := f.facts.Transactions(f.ctx, f.accountOf("STREAMING SERVICE"))
	if err != nil {
		f.t.Fatal(err)
	}
	var coffees []banking.StoredTransaction
	for _, x := range txs {
		if x.Description == "COFFEE KIOSK" {
			coffees = append(coffees, x)
		}
	}
	if len(coffees) != 2 {
		f.t.Fatalf("fixture has %d coffee transactions, want 2", len(coffees))
	}
	rent, streaming, london := f.tx("RENT 2026-10"), f.tx("STREAMING SERVICE"), f.tx("CARD PURCHASE LONDON")
	bookshop, hotel := f.tx("CARD PURCHASE BOOKSHOP"), f.tx("HOTEL HOLD")
	add := func(id string, review bool) string {
		all = append(all, id)
		if review {
			needs = append(needs, id)
		}
		return id
	}
	// Healthy: confirmed on a booked, reported transaction; suggested on a
	// booked one; suggested on a pending one (normal, a pending transaction
	// only yields suggestions).
	add(f.mustMatch(streaming, o1, "12.99").ID, false)
	add(f.mustSuggest(coffees[0], o1, "3.50").ID, false)
	add(f.mustSuggest(bookshop, o1, "45.00").ID, false)
	// The provider stopped reporting a confirmed and a suggested match's transaction.
	add(f.mustMatch(rent, o1, "800.00").ID, true)
	add(f.mustSuggest(rent, o2, "800.00").ID, true)
	// Superseded and confirmed; a rejected match on the same transaction is closed, so it does not.
	add(f.mustMatch(london, o1, "23.17").ID, true)
	rej := f.mustSuggest(london, o2, "23.17")
	if _, err := f.ms.Reject(f.ctx, alice, rej.ID, rej.Version, nil); err != nil {
		f.t.Fatal(err)
	}
	add(rej.ID, false)
	// A pending transaction that became cancelled.
	add(f.mustSuggest(hotel, o2, "70.00").ID, true)
	// A rejected match on the second coffee: no open match is left on it.
	rej2 := f.mustSuggest(coffees[1], o2, "3.50")
	if _, err := f.ms.Reject(f.ctx, alice, rej2.ID, rej2.Version, nil); err != nil {
		f.t.Fatal(err)
	}
	add(rej2.ID, false)

	f.markGone(rent)
	f.mustExec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", string(coffees[0].ID), string(london.ID))
	f.mustExec("UPDATE bank_transactions SET booking_status = 'cancelled' WHERE id = ?", string(hotel.ID))
	return needs, all
}

func (f *fixture) accountOf(description string) banking.AccountID { return f.tx(description).AccountID }

func (f *fixture) mustSuggest(t banking.StoredTransaction, o occurrences.Occurrence, amount string) matches.Match {
	f.t.Helper()
	ch, err := f.match(t, o, amount, matches.OriginModel, matches.StateSuggested)
	if err != nil {
		f.t.Fatalf("suggest %s: %v", amount, err)
	}
	return ch.Match
}

func ids(ms []matches.Match) []string {
	out := make([]string, len(ms))
	for i, m := range ms {
		out[i] = m.ID
	}
	slices.Sort(out)
	return out
}

// TestNeedsReviewFilterMirrorsTheGoMethod runs every branch of NeedsReview
// through the Go method and through the SQL filter and requires the same
// sets, so the two cannot drift apart. The attention counts use the same SQL.
func TestNeedsReviewFilterMirrorsTheGoMethod(t *testing.T) {
	f := newFixture(t)
	needs, all := f.reviewScenario()
	slices.Sort(needs)
	slices.Sort(all)
	if len(needs) < 4 {
		t.Fatalf("scenario too small: %d matches need review", len(needs))
	}

	listed, err := f.ms.List(f.ctx, matches.ListFilter{})
	if err != nil {
		t.Fatal(err)
	}
	var goSet []string
	for _, m := range listed {
		if m.NeedsReview() {
			goSet = append(goSet, m.ID)
		}
	}
	slices.Sort(goSet)
	if !slices.Equal(goSet, needs) {
		t.Fatalf("Go method says %v, the scenario expects %v", goSet, needs)
	}
	yes, no := true, false
	got, err := f.ms.List(f.ctx, matches.ListFilter{NeedsReview: &yes})
	if err != nil || !slices.Equal(ids(got), needs) {
		t.Errorf("needs_review=true: %v %v, want %v", ids(got), err, needs)
	}
	got, err = f.ms.List(f.ctx, matches.ListFilter{NeedsReview: &no})
	rest := slices.DeleteFunc(slices.Clone(all), func(id string) bool { return slices.Contains(needs, id) })
	if err != nil || !slices.Equal(ids(got), rest) {
		t.Errorf("needs_review=false: %v %v, want %v", ids(got), err, rest)
	}
	// With a state filter and keyset paging the pages stay full: the filter
	// is in the query, not applied to a page afterwards.
	var walked []string
	f2 := matches.ListFilter{NeedsReview: &yes, Limit: 2}
	for {
		page, err := f.ms.List(f.ctx, f2)
		if err != nil {
			t.Fatal(err)
		}
		walked = append(walked, ids(page)...)
		if len(walked) < len(needs) && len(page) != 2 {
			t.Fatalf("short page of %d with %d of %d walked", len(page), len(walked), len(needs))
		}
		if len(page) < 2 {
			break
		}
		f2.After = page[len(page)-1].ID
	}
	slices.Sort(walked)
	if !slices.Equal(walked, needs) {
		t.Errorf("paged walk: %v, want %v", walked, needs)
	}
}

// outgoingNotCountable adds three outgoing transactions dated inside the
// since windows of TestAttentionCounts: one pending, and two that the test
// makes no longer reported and superseded. None gets a payment match, so the
// NOT EXISTS term does not exclude them and each countable term must.
func outgoingNotCountable(ds *bankingtest.Dataset) {
	withRent("OUTGOING PENDING", banking.StatusPending, "2026-10-14")(ds)
	withRent("OUTGOING GONE", banking.StatusBooked, "2026-10-15")(ds)
	withRent("OUTGOING SUPERSEDED", banking.StatusBooked, "2026-10-16")(ds)
}

func TestAttentionCounts(t *testing.T) {
	f := newFixtureWith(t, outgoingNotCountable)
	needs, _ := f.reviewScenario()
	f.markGone(f.tx("OUTGOING GONE"))
	f.mustExec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", string(f.tx("STREAMING SERVICE").ID), string(f.tx("OUTGOING SUPERSEDED").ID))
	outPending, outGone, outSuperseded := f.tx("OUTGOING PENDING"), f.tx("OUTGOING GONE"), f.tx("OUTGOING SUPERSEDED")
	at := attention.New(f.db)

	c, err := at.Matches(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	suggested, review := c.Suggested, c.NeedsReview
	listed, err := f.ms.List(f.ctx, matches.ListFilter{States: []matches.State{matches.StateSuggested}})
	if err != nil {
		t.Fatal(err)
	}
	if suggested != len(listed) || suggested == 0 || review != len(needs) {
		t.Errorf("matches: suggested %d (list %d), needs review %d (want %d)", suggested, len(listed), review, len(needs))
	}

	// Unmatched outgoing: booked, reported, not superseded, outgoing and with
	// no open match. Computed here from the whole list as a cross-check.
	all, err := f.facts.ListTransactions(f.ctx, banking.TransactionListQuery{})
	if err != nil {
		t.Fatal(err)
	}
	open, err := f.ms.List(f.ctx, matches.ListFilter{States: []matches.State{matches.StateSuggested, matches.StateConfirmed}})
	if err != nil {
		t.Fatal(err)
	}
	hasOpen := map[string]bool{}
	for _, m := range open {
		hasOpen[string(m.Transaction.ID)] = true
	}
	// The three outgoing rows are in the windows and have no open match, so
	// only the countable rule keeps them out of the count.
	for name, tx := range map[string]banking.StoredTransaction{"pending": outPending, "no longer reported": outGone, "superseded": outSuperseded} {
		if tx.Countable() || hasOpen[string(tx.ID)] || tx.Amount.Sign() >= 0 || tx.Date().Before(d("2026-10-14")) {
			t.Fatalf("%s row is not an uncountable outgoing row with no open match: %+v", name, tx)
		}
	}
	for _, since := range []string{"2026-10-01", "2026-10-07", "2026-10-08", "2026-12-01"} {
		from := d(since)
		want := 0
		for _, r := range all {
			if r.Status == banking.StatusBooked && r.Amount.Sign() < 0 && r.Countable() && !r.Date().Before(from) && !hasOpen[string(r.ID)] {
				want++
			}
		}
		got, err := at.UnmatchedOutgoing(f.ctx, from)
		if err != nil || got != want {
			t.Errorf("unmatched outgoing since %s: %d %v, want %d", since, got, err, want)
		}
		if since == "2026-10-07" && want == 0 {
			t.Error("the second coffee (only a rejected match) should count")
		}
	}

	// Pending suggestions: a newer suggestion supersedes the pending one for
	// the same object, so only pending ones count.
	ds := decstore.New(f.db, f.rec, f.clock.Now, nil)
	if _, err := ds.Grant(f.ctx, alice, "openai", decisions.TaskAlerts, "v1", decisions.Permitted()); err != nil {
		t.Fatal(err)
	}
	for _, obj := range []string{"o1", "o2", "o1"} {
		if _, err := ds.Record(f.ctx, decisions.NewSuggestion{Task: decisions.TaskAlerts, Provider: "openai", Model: "m",
			Object: decisions.ObjectRef{Type: "occurrence", ID: obj}, Decision: decisions.Decision{Text: "x"}, CreatedAt: f.clock.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	if n, err := at.PendingSuggestions(f.ctx); err != nil || n != 2 {
		t.Errorf("pending suggestions: %d %v, want 2", n, err)
	}

	// Open alerts per kind; a dismissed one is not open.
	as := alertstore.New(f.db, f.rec, f.clock.Now, nil)
	raise := func(c alerts.Condition, ok bool) alerts.Alert {
		t.Helper()
		if !ok {
			t.Fatal("condition not raised")
		}
		a, _, err := as.Raise(f.ctx, alice, c)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	today := d("2026-11-01")
	c1, ok1 := alerts.UnmatchedOverdue("o1", d("2026-10-02"), today, money.MustParse("10.00", "EUR"))
	c2, ok2 := alerts.UnmatchedOverdue("o2", d("2026-10-03"), today, money.MustParse("10.00", "EUR"))
	c3, ok3 := alerts.ConsentExpiring("c1", d("2026-11-05"), today, 14)
	raise(c1, ok1)
	gone := raise(c2, ok2)
	raise(c3, ok3)
	if _, err := as.Close(f.ctx, alice, gone.ID, alerts.StateDismissed); err != nil {
		t.Fatal(err)
	}
	got, err := at.OpenAlerts(f.ctx)
	if err != nil || len(got) != 2 || got["unmatched_overdue"] != 1 || got["consent_expiring"] != 1 {
		t.Errorf("open alerts: %v %v", got, err)
	}
}

// TestMatchCounts checks GET /payment-matches/counts' store query against the
// Go methods over every state: to_review is the union of suggested and needs
// review with each match once (a suggested match on a lost transaction is in
// both), confirmed every confirmed match, closed rejected plus reversed. The
// attention counts read the same query.
func TestMatchCounts(t *testing.T) {
	f := newFixture(t)
	if c, err := f.ms.Counts(f.ctx); err != nil || c != (matches.Counts{}) {
		t.Fatalf("empty: %+v %v", c, err)
	}
	f.reviewScenario()
	// Reverse a healthy confirmed match, so closed holds both final states.
	listed, err := f.ms.List(f.ctx, matches.ListFilter{States: []matches.State{matches.StateConfirmed}})
	if err != nil {
		t.Fatal(err)
	}
	var healthy *matches.Match
	for i := range listed {
		if !listed[i].NeedsReview() {
			healthy = &listed[i]
			break
		}
	}
	if healthy == nil {
		t.Fatal("scenario has no healthy confirmed match")
	}
	if _, err := f.ms.Reverse(f.ctx, alice, healthy.ID, healthy.Version, nil); err != nil {
		t.Fatal(err)
	}

	all, err := f.ms.List(f.ctx, matches.ListFilter{})
	if err != nil {
		t.Fatal(err)
	}
	var want matches.Counts
	both := 0
	for _, m := range all {
		review := m.NeedsReview()
		switch m.State {
		case matches.StateSuggested:
			want.Suggested++
		case matches.StateConfirmed:
			want.Confirmed++
		case matches.StateRejected, matches.StateReversed:
			want.Closed++
		}
		if review {
			want.NeedsReview++
		}
		if m.State == matches.StateSuggested || review {
			want.ToReview++
		}
		if m.State == matches.StateSuggested && review {
			both++
		}
	}
	// The scenario: 4 suggested (2 on lost transactions), 2 confirmed (both
	// on lost transactions), 2 rejected and 1 reversed.
	if want != (matches.Counts{Suggested: 4, NeedsReview: 4, ToReview: 6, Confirmed: 2, Closed: 3}) || both != 2 {
		t.Fatalf("scenario changed: %+v, %d suggested and needing review", want, both)
	}
	got, err := f.ms.Counts(f.ctx)
	if err != nil || got != want {
		t.Errorf("Counts = %+v %v, want %+v", got, err, want)
	}
	if got.ToReview != got.Suggested+got.NeedsReview-both {
		t.Errorf("to_review %d counts a suggested match needing review twice", got.ToReview)
	}
	if at, err := attention.New(f.db).Matches(f.ctx); err != nil || at != want {
		t.Errorf("attention matches = %+v %v, want %+v", at, err, want)
	}
}
