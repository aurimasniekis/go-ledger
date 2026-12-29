package merchants_test

import (
	"errors"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
)

func TestWebsite(t *testing.T) {
	f := newFixture(t)
	e := f.entity("Corner Books")
	set := func(v string) (merchants.Entity, error) {
		return f.ms.UpdateEntity(f.ctx, alice, e.ID, e.Version, merchants.EntityChange{Domain: &v})
	}
	got, err := set("HTTPS://www.Books.example/shop")
	if err != nil || got.Domain != "books.example" || got.DomainOrigin == "" || got.Version != e.Version+1 {
		t.Fatalf("%+v %v", got, err)
	}
	e = got
	if got, err = set("books.example"); err != nil || got.Version != e.Version {
		t.Errorf("the same website made version %d: %v", got.Version, err)
	}
	var ve *commitments.ValidationError
	if _, err := set("not a website"); !errors.As(err, &ve) {
		t.Errorf("accepted: %v", err)
	}
	if got, err = set(""); err != nil || got.Domain != "" {
		t.Errorf("taken away: %+v %v", got, err)
	}
	// Merging into a merchant without a website brings the other's along.
	e = got
	from := f.entity("Corner Bookshop")
	v := "shop.example"
	if from, err = f.ms.UpdateEntity(f.ctx, alice, from.ID, from.Version, merchants.EntityChange{Domain: &v}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.Merge(f.ctx, alice, e.ID, e.Version, from.ID, 0); err != nil {
		t.Fatal(err)
	}
	if got, err = f.ms.GetEntity(f.ctx, e.ID); err != nil || got.Domain != "shop.example" {
		t.Errorf("after the merge: %+v %v", got, err)
	}
}

func TestResolvedIsTheSameAsOneByOne(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.tx("STREAMING SERVICE"), f.tx("COFFEE KIOSK"), f.tx("RENT 2026-10")
	f.record(a.ID, identified("Streamly", 950))
	f.record(c.ID, identified("Landlord", 950))
	f.review(b.ID, merchants.Request{Decision: merchants.DecisionCorrected, Name: "Corner Café"})
	f.review(c.ID, merchants.Request{Decision: merchants.DecisionRejected})
	ids := []banking.TransactionID{a.ID, b.ID, c.ID}
	all, err := f.ms.Resolved(f.ctx, ids)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		one, err := f.ms.Get(f.ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if m := all[id]; m.Name != one.Name || m.MerchantID != one.MerchantID {
			t.Errorf("%s: %q %q, one by one %q %q", id, m.Name, m.MerchantID, one.Name, one.MerchantID)
		}
	}
	if named, err := f.ms.Named(f.ctx, "CORNER"); err != nil || len(named) != 1 {
		t.Errorf("named: %v %v", named, err)
	}
}
