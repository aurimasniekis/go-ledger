package organisation_test

import (
	"testing"

	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// Categories reports each object's effective category as Get does: its own,
// else the one it inherits; nothing for "none" or no assignment.
func TestCategoriesMatchGet(t *testing.T) {
	f := newFixture(t)
	pending, booked := f.tx("CARD PURCHASE BOOKSHOP"), f.tx("CARD PURCHASE LONDON")
	rent, salary, streaming := f.tx("RENT 2026-10"), f.tx("SALARY OCTOBER"), f.tx("STREAMING SERVICE")
	food := f.def(org.KindCategory, "Food", nil)
	housing := f.def(org.KindCategory, "Housing", nil)
	for _, c := range []struct {
		id  string
		cat *string
	}{{string(pending.ID), &food.ID}, {string(rent.ID), &housing.ID}, {string(salary.ID), nil}} {
		if _, err := f.os.SetCategory(f.ctx, alice, org.ObjectRef{Type: org.ObjectTransaction, ID: c.id}, c.cat); err != nil {
			t.Fatal(err)
		}
	}
	f.link(pending.ID, booked.ID)
	ids := []string{string(pending.ID), string(booked.ID), string(rent.ID), string(salary.ID), string(streaming.ID), "01JZ0000000000000000000999"}
	got, err := f.os.Categories(f.ctx, org.ObjectTransaction, ids)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{string(pending.ID): food.ID, string(booked.ID): food.ID, string(rent.ID): housing.ID}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for id, cat := range want {
		if got[id].ID != cat || got[id].Name == "" {
			t.Errorf("%s: %+v, want %s", id, got[id], cat)
		}
	}
	for _, id := range ids[:5] {
		a, err := f.os.Get(f.ctx, org.ObjectRef{Type: org.ObjectTransaction, ID: id})
		if err != nil {
			t.Fatal(err)
		}
		d, ok := got[id]
		if has := a.Category != nil && a.Category.Category != nil; has != ok || (ok && a.Category.Category.ID != d.ID) {
			t.Errorf("%s: Categories %+v (%v), Get %+v", id, d, ok, a.Category)
		}
	}
	if _, err := f.os.Categories(f.ctx, "nonsense", ids); err == nil {
		t.Error("an unknown object type was accepted")
	}
}
