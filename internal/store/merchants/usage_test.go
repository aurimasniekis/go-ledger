package merchants_test

import (
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

// allTransactions returns every stored transaction, in ID order.
func (f *fixture) allTransactions() []banking.StoredTransaction {
	f.t.Helper()
	accs, err := f.facts.Accounts(f.ctx, f.conn.ID)
	if err != nil {
		f.t.Fatal(err)
	}
	var out []banking.StoredTransaction
	for _, a := range accs {
		txs, err := f.facts.Transactions(f.ctx, a.ID)
		if err != nil {
			f.t.Fatal(err)
		}
		out = append(out, txs...)
	}
	slices.SortFunc(out, func(a, b banking.StoredTransaction) int {
		switch {
		case a.ID < b.ID:
			return -1
		case a.ID > b.ID:
			return 1
		}
		return 0
	})
	return out
}

// resolvedOneByOne is what the transaction merchant read (Get) says for every
// transaction: the reference the batch read must agree with.
func (f *fixture) resolvedOneByOne() map[string][]banking.TransactionID {
	f.t.Helper()
	out := map[string][]banking.TransactionID{}
	for _, tx := range f.allTransactions() {
		m, err := f.ms.Get(f.ctx, tx.ID)
		if err != nil {
			f.t.Fatal(err)
		}
		if m.MerchantID != "" {
			out[m.MerchantID] = append(out[m.MerchantID], tx.ID)
		}
	}
	return out
}

func (f *fixture) entity(name string) merchants.Entity {
	f.t.Helper()
	e, err := f.ms.CreateEntity(f.ctx, alice, name, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	return e
}

// TestUsageMatchesTheTransactionMerchant checks the batch resolution of
// merchant usage (ADR-0105) against the per-transaction merchant read over
// every case the read distinguishes: a reliable and an uncertain enrichment,
// a correction to another merchant, a rejection, a confirmation, and a
// decision inherited along a chain of superseded pending rows.
func TestUsageMatchesTheTransactionMerchant(t *testing.T) {
	f := newFixture(t)
	txs := f.allTransactions()
	if len(txs) < 8 {
		t.Fatalf("the fixture has %d transactions, want at least 8", len(txs))
	}
	books, stream, idle := f.entity("Bookshop Ltd"), f.entity("Streamly"), f.entity("Never Used")

	f.record(txs[0].ID, identified("Bookshop Ltd", 900)) // reliable: books
	f.record(txs[1].ID, identified("Bookshop Ltd", 500)) // uncertain: nobody
	f.record(txs[2].ID, identified("Streamly", 900))     // corrected to books
	f.review(txs[2].ID, merchants.Request{Decision: merchants.DecisionCorrected, MerchantID: books.ID})
	f.record(txs[3].ID, identified("Streamly", 900)) // rejected: nobody
	f.review(txs[3].ID, merchants.Request{Decision: merchants.DecisionRejected})
	f.record(txs[4].ID, identified("Streamly", 900)) // confirmed: stream
	f.review(txs[4].ID, merchants.Request{Decision: merchants.DecisionConfirmed})
	// A pending row corrected to stream, superseded by a booking the source
	// names Bookshop, itself superseded by another: both inherit stream.
	f.review(txs[5].ID, merchants.Request{Decision: merchants.DecisionCorrected, MerchantID: stream.ID})
	f.record(txs[6].ID, identified("Bookshop Ltd", 950))
	f.link(txs[5].ID, txs[6].ID)
	f.link(txs[6].ID, txs[7].ID)

	want := f.resolvedOneByOne()
	if !slices.Equal(want[books.ID], []banking.TransactionID{txs[0].ID, txs[2].ID}) {
		t.Fatalf("the reference itself: books %v", want[books.ID])
	}
	if !slices.Equal(want[stream.ID], []banking.TransactionID{txs[4].ID, txs[5].ID, txs[6].ID, txs[7].ID}) {
		t.Fatalf("the reference itself: stream %v", want[stream.ID])
	}

	ids := []string{books.ID, stream.ID, idle.ID, "01JZ0000000000000000009999"}
	usage, err := f.ms.Usage(f.ctx, ids)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		if got := usage[id].Transactions; got != f.countable(want[id]) {
			t.Errorf("%s: %d countable transactions, the merchant read resolves %d", id, got, f.countable(want[id]))
		}
	}
	got, err := f.ms.TransactionIDs(f.ctx, []string{books.ID, stream.ID})
	if err != nil {
		t.Fatal(err)
	}
	all := append(slices.Clone(want[books.ID]), want[stream.ID]...)
	slices.Sort(all)
	if !slices.Equal(got, all) {
		t.Errorf("TransactionIDs: %v, want %v", got, all)
	}
	if got, err := f.ms.TransactionIDs(f.ctx, []string{idle.ID}); err != nil || len(got) != 0 {
		t.Errorf("an unused merchant selects %v %v", got, err)
	}

	// The decisions: books has the correction, stream the confirmation and
	// the pending row's correction. Nothing else refers to them yet.
	if u := usage[books.ID]; u.Decisions != 1 || u.Assignments != 0 || u.MergedMerchants != 0 {
		t.Errorf("books: %+v", u)
	}
	if u := usage[stream.ID]; u.Decisions != 2 {
		t.Errorf("stream: %+v", u)
	}
	if u := usage[idle.ID]; u != (merchants.Usage{}) {
		t.Errorf("an unused merchant: %+v", u)
	}

	// A decision the booking makes itself wins over the inherited one, and
	// clearing it brings the inherited one back: the batch follows.
	f.review(txs[6].ID, merchants.Request{Decision: merchants.DecisionRejected})
	if u, _ := f.ms.Usage(f.ctx, []string{stream.ID}); u[stream.ID].Transactions != f.countable(f.resolvedOneByOne()[stream.ID]) {
		t.Errorf("after the booking's own rejection: %+v", u[stream.ID])
	}
	if _, err := f.ms.ClearReview(f.ctx, alice, txs[6].ID); err != nil {
		t.Fatal(err)
	}
	if u, _ := f.ms.Usage(f.ctx, []string{stream.ID}); u[stream.ID].Transactions != f.countable(f.resolvedOneByOne()[stream.ID]) {
		t.Errorf("after clearing it: %+v", u[stream.ID])
	}
}

// TestUsageCountsWhatBlocksADelete: assignments (an explicit no-category
// included, a stored label removal not) and merged merchants are counted as
// DeleteEntity counts them, and a merge moves the transactions along.
func TestUsageCountsWhatBlocksADelete(t *testing.T) {
	f := newFixture(t)
	txs := f.allTransactions()
	org := orgstore.New(f.db, f.rec, func() time.Time { return f.now }, nil)
	books, dup, bare := f.entity("Bookshop Ltd"), f.entity("Bookshop Duplicate"), f.entity("Bare Shop")
	f.record(txs[0].ID, identified("Bookshop Duplicate", 900))

	cat, err := org.CreateDefinition(f.ctx, alice, organisation.KindCategory, organisation.Fields{Name: "Books"})
	if err != nil {
		t.Fatal(err)
	}
	daily, err := org.CreateDefinition(f.ctx, alice, organisation.KindLabel, organisation.Fields{Name: "Daily"})
	if err != nil {
		t.Fatal(err)
	}
	gone, err := org.CreateDefinition(f.ctx, alice, organisation.KindLabel, organisation.Fields{Name: "Gone"})
	if err != nil {
		t.Fatal(err)
	}
	ref := func(id string) organisation.ObjectRef {
		return organisation.ObjectRef{Type: organisation.ObjectMerchant, ID: id}
	}
	if _, err := org.SetCategory(f.ctx, alice, ref(books.ID), &cat.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := org.AddLabel(f.ctx, alice, ref(books.ID), daily.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := org.SetCategory(f.ctx, alice, ref(bare.ID), nil); err != nil { // explicit "no category"
		t.Fatal(err)
	}
	if _, err := org.AddLabel(f.ctx, alice, ref(bare.ID), gone.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := org.RemoveLabel(f.ctx, alice, ref(bare.ID), gone.ID); err != nil { // a stored removal
		t.Fatal(err)
	}

	before, err := f.ms.Usage(f.ctx, []string{books.ID, dup.ID, bare.ID})
	if err != nil {
		t.Fatal(err)
	}
	if u := before[books.ID]; u.Assignments != 2 || u.Transactions != 0 {
		t.Errorf("books: %+v", u)
	}
	if u := before[dup.ID]; u.Transactions != 1 || u.Assignments != 0 {
		t.Errorf("dup: %+v", u)
	}
	if u := before[bare.ID]; u.Assignments != 1 {
		t.Errorf("bare: %+v (the explicit no-category counts, the removal does not)", u)
	}
	if _, err := f.ms.Merge(f.ctx, alice, books.ID, books.Version, dup.ID, 0); err != nil {
		t.Fatal(err)
	}
	after, err := f.ms.Usage(f.ctx, []string{books.ID, dup.ID})
	if err != nil {
		t.Fatal(err)
	}
	if u := after[books.ID]; u.MergedMerchants != 1 || u.Transactions != 1 || u.Assignments != 2 {
		t.Errorf("books after the merge: %+v", u)
	}
	if u := after[dup.ID]; u != (merchants.Usage{}) {
		t.Errorf("the merged merchant keeps nothing: %+v", u)
	}
	if empty, err := f.ms.Usage(f.ctx, nil); err != nil || len(empty) != 0 {
		t.Errorf("no ids: %v %v", empty, err)
	}
}

// countable is how many of ids the countable rule (ADR-0105) keeps: booked, still reported and not
// superseded. usage.transactions counts those; the rest are listed but never counted.
func (f *fixture) countable(ids []banking.TransactionID) int {
	n := 0
	for _, tx := range f.allTransactions() {
		if slices.Contains(ids, tx.ID) && tx.Countable() {
			n++
		}
	}
	return n
}
