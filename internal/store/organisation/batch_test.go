package organisation_test

import (
	"slices"
	"testing"

	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// The batch reads say the same as the reads of one object, inherited values
// included.
func TestAssignedIsTheSameAsOneByOne(t *testing.T) {
	f := newFixture(t)
	food := f.def(org.KindCategory, "Food", nil)
	groceries, other := f.def(org.KindCategory, "Groceries", &food.ID), f.def(org.KindCategory, "Other", nil)
	home, trip := f.def(org.KindLabel, "Home", nil), f.def(org.KindLabel, "Trip", nil)
	pending, booked, rent, plain := f.tx("CARD PURCHASE BOOKSHOP"), f.tx("CARD PURCHASE LONDON"), f.tx("RENT 2026-10"), f.tx("SALARY OCTOBER")
	must := func(_ org.Assignments, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(f.os.SetCategory(f.ctx, alice, txRef(pending), &groceries.ID))
	must(f.os.AddLabel(f.ctx, alice, txRef(pending), home.ID))
	must(f.os.AddLabel(f.ctx, alice, txRef(booked), trip.ID))
	must(f.os.SetCategory(f.ctx, alice, txRef(rent), &other.ID))
	must(f.os.SetCategory(f.ctx, alice, txRef(plain), nil)) // the person said: none
	f.link(pending.ID, booked.ID)

	ids := []string{string(booked.ID), string(rent.ID), string(plain.ID)}
	got, err := f.os.Assigned(f.ctx, org.ObjectTransaction, ids)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		one := mustGet(t, f, org.ObjectRef{Type: org.ObjectTransaction, ID: id})
		b := got[id]
		if !slices.Equal(labelNames(b), labelNames(one)) {
			t.Errorf("%s: labels %v, one by one %v", id, labelNames(b), labelNames(one))
		}
		name := func(a org.Assignments) string {
			if a.Category == nil || a.Category.Category == nil {
				return ""
			}
			return a.Category.Category.Name
		}
		if name(b) != name(one) {
			t.Errorf("%s: category %q, one by one %q", id, name(b), name(one))
		}
	}
	if c := got[string(booked.ID)].Category; c == nil || !c.Inherited || c.Category.ParentName != "Food" {
		t.Errorf("inherited category: %+v", c)
	}
	with, err := f.os.WithCategory(f.ctx, org.ObjectTransaction)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(with, string(booked.ID)) || !slices.Contains(with, string(rent.ID)) || slices.Contains(with, string(plain.ID)) {
		t.Errorf("with a category: %v", with)
	}
}
