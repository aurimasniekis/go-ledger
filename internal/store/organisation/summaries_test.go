package organisation_test

import (
	"errors"
	"reflect"
	"testing"
	"time"

	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
)

// summaryFromGet is what Get says, in the shape Summaries returns: the
// reference the batch read must agree with.
func summaryFromGet(t *testing.T, f *fixture, o org.ObjectRef) (org.Summary, bool) {
	t.Helper()
	a := mustGet(t, f, o)
	var s org.Summary
	if a.Category != nil && a.Category.Category != nil {
		d := *a.Category.Category
		s.Category = &d
	}
	for _, l := range a.Labels {
		s.Labels = append(s.Labels, l.Label)
	}
	return s, s.Category != nil || len(s.Labels) > 0
}

// TestSummariesMatchGet: the batched category and labels of list items
// (ADR-0105) are what Get reports, for merchants, commitments and
// transactions (with what a booking inherits from its pending row).
func TestSummariesMatchGet(t *testing.T) {
	f := newFixture(t)
	ms := merchantstore.New(f.db, f.rec, func() time.Time { return f.now })
	shopping, online, daily, weekly := f.def(org.KindCategory, "Shopping", nil), f.def(org.KindLabel, "Online", nil), f.def(org.KindLabel, "Daily", nil), f.def(org.KindLabel, "Weekly", nil)
	var merchantRefs []org.ObjectRef
	for _, name := range []string{"Acme", "Bare", "Plain"} {
		m, err := ms.CreateEntity(f.ctx, alice, name, nil)
		if err != nil {
			t.Fatal(err)
		}
		merchantRefs = append(merchantRefs, org.ObjectRef{Type: org.ObjectMerchant, ID: m.ID})
	}
	acme, bare := merchantRefs[0], merchantRefs[1]
	must := func(_ org.Assignments, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(f.os.SetCategory(f.ctx, alice, acme, &shopping.ID))
	must(f.os.AddLabel(f.ctx, alice, acme, online.ID))
	must(f.os.AddLabel(f.ctx, alice, acme, daily.ID))
	must(f.os.SetCategory(f.ctx, alice, bare, nil)) // the person chose none
	must(f.os.AddLabel(f.ctx, alice, bare, weekly.ID))
	must(f.os.RemoveLabel(f.ctx, alice, bare, weekly.ID)) // a stored removal, not a label
	must(f.os.AddLabel(f.ctx, alice, bare, daily.ID))
	_, rent := f.commitment("Rent")
	must(f.os.SetCategory(f.ctx, alice, rent, &shopping.ID))
	pending, booked := f.tx("CARD PURCHASE BOOKSHOP"), f.tx("STREAMING SERVICE")
	must(f.os.AddLabel(f.ctx, alice, txRef(pending), online.ID))
	f.link(pending.ID, booked.ID)

	for _, tc := range []struct {
		typ  org.ObjectType
		refs []org.ObjectRef
	}{
		{org.ObjectMerchant, merchantRefs},
		{org.ObjectCommitment, []org.ObjectRef{rent}},
		{org.ObjectTransaction, []org.ObjectRef{txRef(pending), txRef(booked), txRef(f.tx("CARD PURCHASE LONDON"))}},
	} {
		ids := make([]string, len(tc.refs))
		for i, r := range tc.refs {
			ids[i] = r.ID
		}
		got, err := f.os.Summaries(f.ctx, tc.typ, ids)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range tc.refs {
			want, has := summaryFromGet(t, f, r)
			g, ok := got[r.ID]
			if ok != has || !reflect.DeepEqual(g, want) {
				t.Errorf("%s %s: Summaries %+v (%v), Get %+v (%v)", tc.typ, r.ID, g, ok, want, has)
			}
		}
	}
	got, _ := f.os.Summaries(f.ctx, org.ObjectMerchant, []string{acme.ID, bare.ID})
	if a := got[acme.ID]; a.Category == nil || a.Category.ID != shopping.ID || len(a.Labels) != 2 || a.Labels[0].Name != "Daily" || a.Labels[1].Name != "Online" {
		t.Errorf("acme: %+v", a)
	}
	if b := got[bare.ID]; b.Category != nil || len(b.Labels) != 1 || b.Labels[0].ID != daily.ID {
		t.Errorf("bare (no category, a removal): %+v", b)
	}
	if got, _ := f.os.Summaries(f.ctx, org.ObjectTransaction, []string{string(booked.ID)}); len(got[string(booked.ID)].Labels) != 1 {
		t.Errorf("the booking inherits the pending row's label: %+v", got)
	}
	if _, err := f.os.Summaries(f.ctx, "widget", []string{acme.ID}); err == nil {
		t.Error("an unknown object type was accepted")
	}
}

// TestUsedByCountsAsDeleteDoes: used_by (ADR-0105) is the count a delete
// reports when it refuses with InUseError.
func TestUsedByCountsAsDeleteDoes(t *testing.T) {
	f := newFixture(t)
	ms := merchantstore.New(f.db, f.rec, func() time.Time { return f.now })
	home := f.def(org.KindCategory, "Home", nil)
	rentCat := f.def(org.KindCategory, "Rent", &home.ID)
	unused := f.def(org.KindCategory, "Unused", nil)
	online := f.def(org.KindLabel, "Online", nil)
	bucket := f.def(org.KindBucket, "Fixed costs", nil)
	m, err := ms.CreateEntity(f.ctx, alice, "Acme", nil)
	if err != nil {
		t.Fatal(err)
	}
	merchant := org.ObjectRef{Type: org.ObjectMerchant, ID: m.ID}
	_, rent := f.commitment("Rent")
	_, gym := f.commitment("Gym")
	acc := f.account()
	steps := []func() error{
		func() error { _, err := f.os.SetCategory(f.ctx, alice, rent, &home.ID); return err },
		func() error { _, err := f.os.SetCategory(f.ctx, alice, merchant, &home.ID); return err },
		func() error { _, err := f.os.SetCategory(f.ctx, alice, gym, &rentCat.ID); return err },
		func() error { _, err := f.os.AddLabel(f.ctx, alice, rent, online.ID); return err },
		func() error { _, err := f.os.AddLabel(f.ctx, alice, gym, online.ID); return err },
		func() error { _, err := f.os.AddLabel(f.ctx, alice, merchant, online.ID); return err },
		func() error { _, err := f.os.RemoveLabel(f.ctx, alice, merchant, online.ID); return err },
		func() error { return f.os.AddToBucket(f.ctx, alice, bucket.ID, rent) },
		func() error { return f.os.AddToBucket(f.ctx, alice, bucket.ID, acc) },
	}
	for _, s := range steps {
		if err := s(); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		k    org.Kind
		ids  []string
		want map[string]int
	}{
		// A parent's count is its own assignments, not its children's.
		{org.KindCategory, []string{home.ID, rentCat.ID, unused.ID}, map[string]int{home.ID: 2, rentCat.ID: 1}},
		{org.KindLabel, []string{online.ID}, map[string]int{online.ID: 2}},
		{org.KindBucket, []string{bucket.ID}, map[string]int{bucket.ID: 2}},
	} {
		got, err := f.os.UsedBy(f.ctx, tc.k, tc.ids)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %v, want %v", tc.k, got, tc.want)
		}
	}
	// The delete refuses with the same counts.
	for _, d := range []org.Definition{rentCat, online, bucket} {
		used, _ := f.os.UsedBy(f.ctx, d.Kind, []string{d.ID})
		var inUse *org.InUseError
		if _, err := f.os.DeleteDefinition(f.ctx, alice, d.Kind, d.ID, d.Version, ""); !errors.As(err, &inUse) || inUse.Assignments != used[d.ID] {
			t.Errorf("%s delete: %v, used_by %d", d.Kind, err, used[d.ID])
		}
	}
	if got, err := f.os.UsedBy(f.ctx, org.KindLabel, nil); err != nil || len(got) != 0 {
		t.Errorf("no ids: %v %v", got, err)
	}
	if _, err := f.os.UsedBy(f.ctx, "widget", []string{home.ID}); err == nil {
		t.Error("an unknown kind was accepted")
	}
}
