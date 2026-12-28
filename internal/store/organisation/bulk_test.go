package organisation_test

import (
	"reflect"
	"slices"
	"testing"

	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// TestAllTransactionsMatchesGet: the bulk read spending uses says what Get
// says of every transaction, inherited rows included.
func TestAllTransactionsMatchesGet(t *testing.T) {
	f := newFixture(t)
	food, fun := f.def(org.KindCategory, "Food", nil), f.def(org.KindCategory, "Fun", nil)
	trip, shared := f.def(org.KindLabel, "Trip", nil), f.def(org.KindLabel, "Shared", nil)
	pending, booked, own := f.tx("CARD PURCHASE BOOKSHOP"), f.tx("STREAMING SERVICE"), f.tx("CARD PURCHASE LONDON")
	must := func(_ org.Assignments, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(f.os.SetCategory(f.ctx, alice, txRef(pending), &food.ID))
	must(f.os.AddLabel(f.ctx, alice, txRef(pending), trip.ID))
	must(f.os.AddLabel(f.ctx, alice, txRef(pending), shared.ID))
	must(f.os.RemoveLabel(f.ctx, alice, txRef(booked), shared.ID))
	if _, err := f.os.ApplyAutomatic(f.ctx, alice, txRef(booked), org.Automatic{Origin: org.OriginModel, Source: "x", CategoryID: &fun.ID}); err != nil {
		t.Fatal(err)
	}
	must(f.os.SetCategory(f.ctx, alice, txRef(own), nil))
	f.link(pending.ID, booked.ID)

	got, err := f.os.AllTransactions(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{string(pending.ID), string(booked.ID), string(own.ID)} {
		a := mustGet(t, f, org.ObjectRef{Type: org.ObjectTransaction, ID: id})
		var category string
		if a.Category != nil && a.Category.Category != nil {
			category = a.Category.Category.ID
		}
		var labels []string
		for _, l := range a.Labels {
			labels = append(labels, l.Label.ID)
		}
		g := got[id]
		slices.Sort(labels)
		slices.Sort(g.LabelIDs)
		if g.CategoryID != category || !reflect.DeepEqual(g.LabelIDs, labels) {
			t.Errorf("%s: bulk %q %v, Get %q %v", id, g.CategoryID, g.LabelIDs, category, labels)
		}
	}
	if got[string(booked.ID)].CategoryID != food.ID {
		t.Errorf("the person's inherited category must outrank the model's: %+v", got[string(booked.ID)])
	}
}
