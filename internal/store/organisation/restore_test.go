package organisation_test

import (
	"testing"
	"time"

	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/store"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

// Taking a person's decision back brings back the automatic assignment it
// overwrote, with its origin and source. It is read from the audit log, so
// this test uses the real one.
func TestTakingBackADecisionRestoresTheAutomaticAssignment(t *testing.T) {
	f := newFixture(t)
	f.os = orgstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	food, fun := f.def(org.KindCategory, "Food", nil), f.def(org.KindCategory, "Fun", nil)
	trip := f.def(org.KindLabel, "Trip", nil)
	obj := txRef(f.tx("COFFEE KIOSK"))
	auto := org.Automatic{Origin: org.OriginModel, Source: "anthropic:m1", CategoryID: &food.ID, LabelIDs: []string{trip.ID}}
	if _, err := f.os.ApplyAutomatic(f.ctx, system, obj, auto); err != nil {
		t.Fatal(err)
	}
	restored := func(what string, a org.Assignments, err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		if c := a.Category; c == nil || c.Category == nil || c.Category.ID != food.ID || c.Origin != org.OriginModel || c.Source != "anthropic:m1" {
			t.Fatalf("%s: category = %+v", what, c)
		}
	}
	// One choice after another, and "none": the automatic one is still there.
	for _, id := range []*string{&fun.ID, &food.ID, nil} {
		if _, err := f.os.SetCategory(f.ctx, alice, obj, id); err != nil {
			t.Fatal(err)
		}
	}
	a, err := f.os.ResetCategory(f.ctx, alice, obj)
	restored("category", a, err)
	// Resetting the automatic one itself brings nothing back.
	if a, err = f.os.ResetCategory(f.ctx, alice, obj); err != nil || a.Category != nil {
		t.Fatalf("reset of an automatic category: %+v %v", a.Category, err)
	}
	// Nor does taking back a choice made where nothing was.
	if _, err := f.os.SetCategory(f.ctx, alice, obj, &fun.ID); err != nil {
		t.Fatal(err)
	}
	if a, err = f.os.ResetCategory(f.ctx, alice, obj); err != nil || a.Category != nil {
		t.Fatalf("reset over nothing: %+v %v", a.Category, err)
	}

	if _, err := f.os.RemoveLabel(f.ctx, alice, obj, trip.ID); err != nil {
		t.Fatal(err)
	}
	a, err = f.os.RestoreLabel(f.ctx, alice, obj, trip.ID)
	if err != nil || len(a.Labels) != 1 || a.Labels[0].Origin != org.OriginModel || a.Labels[0].Source != "anthropic:m1" || len(a.Removed) != 0 {
		t.Fatalf("restore: %+v %+v %v", a.Labels, a.Removed, err)
	}
	// The person's own label comes back as theirs.
	if _, err := f.os.AddLabel(f.ctx, alice, obj, trip.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.os.RemoveLabel(f.ctx, alice, obj, trip.ID); err != nil {
		t.Fatal(err)
	}
	a, err = f.os.RestoreLabel(f.ctx, alice, obj, trip.ID)
	if err != nil || len(a.Labels) != 1 || a.Labels[0].Origin != org.OriginUser {
		t.Fatalf("restore of the person's own: %+v %v", a.Labels, err)
	}
}
