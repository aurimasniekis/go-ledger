package main

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/store"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
)

// TestMatcherStoreUsesTheReportingZone pins the wiring in ledger serve: the
// matching engine is built before registerAPI applies the reporting zone, so
// newMatcher must hand the engine a zoned store itself. A zoned store derives
// facts in the zone; the one passed in must stay unzoned (WithZone copies).
func TestMatcherStoreUsesTheReportingZone(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	zone := calendar.MustLoadZone("Europe/Vilnius")
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	al := store.NewAuditLog(db)
	ms := matchstore.New(db, al, func() time.Time { return now }, nil)

	eng := newMatcher(db, al, ms, nil, calendar.FixedZone(zone), func() time.Time { return now }, nil, nil, nil)
	got, ok := eng.Store().(*matchstore.Store)
	if !ok {
		t.Fatalf("engine store is %T, want *matches.Store", eng.Store())
	}
	if name := got.Zone().Name(); name != "Europe/Vilnius" {
		t.Errorf("engine store zone = %q, want Europe/Vilnius", name)
	}
	if !ms.Zone().IsZero() {
		t.Errorf("newMatcher changed the caller's store: zone %q", ms.Zone().Name())
	}
}

// The matcher's today follows the zone pinned in the run's context, not the
// live zone, which may change meanwhile (ADR-0066 point 6a).
func TestMatcherTodayUsesThePinnedZone(t *testing.T) {
	east := calendar.MustLoadZone("Pacific/Kiritimati") // UTC+14
	west := calendar.MustLoadZone("Pacific/Pago_Pago")  // UTC-11
	now := func() time.Time { return time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC) }
	calls := 0
	live := func() calendar.Zone { // the live zone changes on every call
		calls++
		if calls%2 == 1 {
			return west
		}
		return east
	}
	today := matcherToday(live, now)

	ctx := calendar.WithZone(t.Context(), east)
	want, _ := east.Today(now())
	for i := range 2 {
		got, err := today(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("pinned call %d: today %s, want %s", i, got, want)
		}
	}
	// Unpinned, the live zone answers, and it differs between calls.
	a, _ := today(t.Context())
	b, _ := today(t.Context())
	if a == b {
		t.Errorf("unpinned calls agreed (%s): the live zone does not change", a)
	}
}
