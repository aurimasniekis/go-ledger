package sorting

import (
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
	presentationstore "github.com/aurimasniekis/go-ledger/internal/store/presentation"
)

// Taking a person's decision back gives what the sorting runs gave, and agrees
// with their undo.
func TestTakingBackADecisionAgreesWithTheRuns(t *testing.T) {
	f := open(t)
	// What a decision replaced is read from the audit log, so it is the real one.
	org := orgstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	titles := presentationstore.New(f.db, f.rec, func() time.Time { return f.now })
	food, fun := f.category("Food"), f.category("Fun")
	id := f.pay("VOLTRA 7", "-12.00", "2026-11-20")
	obj := organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: id}
	f.rule(sorting.Match{Words: "voltra"}, sorting.Set{CategoryID: food, Title: "Fuel"})
	run, _ := f.run(sorting.Scope{})

	mine := func() {
		t.Helper()
		_, err := org.SetCategory(f.ctx, alice, obj, &fun)
		f.ok(err)
		_, err = titles.Set(f.ctx, alice, id, presentation.FieldTitle, "Mine")
		f.ok(err)
	}
	mine()
	a, err := org.ResetCategory(f.ctx, alice, obj)
	f.ok(err)
	if c := a.Category; c == nil || c.Category.ID != food || c.Origin != organisation.OriginRule {
		t.Fatalf("category: %+v", c)
	}
	d, err := titles.Reset(f.ctx, alice, id, presentation.FieldTitle)
	f.ok(err)
	if d.Title == nil || d.Title.Value != "Fuel" || d.Title.Origin != organisation.OriginRule {
		t.Fatalf("title: %+v", d.Title)
	}

	// The run is undone while the person's choices stand over its values.
	mine()
	f.now = f.now.Add(time.Minute)
	if _, err := f.s.Undo(f.ctx, alice, run.ID, "", ""); err != nil {
		t.Fatal(err)
	}
	a, err = org.ResetCategory(f.ctx, alice, obj)
	f.ok(err)
	if a.Category != nil {
		t.Errorf("category after the run was undone: %+v", a.Category)
	}
	d, err = titles.Reset(f.ctx, alice, id, presentation.FieldTitle)
	f.ok(err)
	if d.Title != nil {
		t.Errorf("title after the run was undone: %+v", d.Title)
	}
}
