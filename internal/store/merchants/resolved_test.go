package merchants_test

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
)

// TestAllResolvedMatchesOneByOne: the bulk read names for every transaction
// the merchant that reading it alone does, an inherited correction included.
func TestAllResolvedMatchesOneByOne(t *testing.T) {
	f := newFixture(t)
	txs := f.allTransactions()
	books, stream := f.entity("Bookshop Ltd"), f.entity("Streamly")
	f.record(txs[0].ID, identified("Bookshop Ltd", 900))
	f.record(txs[1].ID, identified("Bookshop Ltd", 500))
	f.review(txs[5].ID, merchants.Request{Decision: merchants.DecisionCorrected, MerchantID: stream.ID})
	f.record(txs[6].ID, identified("Bookshop Ltd", 950))
	f.link(txs[5].ID, txs[6].ID)

	got, err := f.ms.AllResolved(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for m, ids := range f.resolvedOneByOne() {
		for _, id := range ids {
			n++
			if got[id] != m {
				t.Errorf("%s: %q, want %q", id, got[id], m)
			}
		}
	}
	if n != len(got) || got[txs[0].ID] != books.ID || got[txs[6].ID] != stream.ID {
		t.Errorf("bulk has %d, one by one %d: %v", len(got), n, got)
	}
}
