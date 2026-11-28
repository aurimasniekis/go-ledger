package settings

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// openCaptured opens the service with Europe/Vilnius as the captured
// reporting zone, as ledger serve does after reporting.Resolve.
func openCaptured(t *testing.T, e env, st reg.Store) *Service {
	t.Helper()
	s, err := Open(context.Background(), baseConfig(t, e, ""), st, Options{Now: func() time.Time { return t0 },
		Captured: map[string]json.RawMessage{"reporting.timezone": json.RawMessage(`"Europe/Vilnius"`)}})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func zoneView(t *testing.T, s *Service) (any, string) {
	t.Helper()
	v, err := s.View("reporting", nil)
	if err != nil {
		t.Fatal(err)
	}
	return v.Values["timezone"], v.Sources["timezone"]
}

// The captured zone shows as the effective value with source captured while
// neither the configuration nor the API sets the zone (ADR-0066 point 6a).
func TestCapturedZoneIsShown(t *testing.T) {
	s := openCaptured(t, env{}, newMemStore())
	if val, src := zoneView(t, s); val != "Europe/Vilnius" || src != SourceCaptured {
		t.Errorf("timezone %v from %s, want Europe/Vilnius from captured", val, src)
	}
	// A configured zone is pinned and shows its own layer.
	s = openCaptured(t, env{"LEDGER_REPORTING_TIMEZONE": "UTC"}, newMemStore())
	if val, src := zoneView(t, s); val != "UTC" || src != "environment" {
		t.Errorf("configured: %v from %s", val, src)
	}
}

// A write that changes the effective zone needs reclassify; refused, it names
// the zone in force and the resulting one and changes nothing. Accepted, it is
// audited with the actor's identity in the write's transaction.
func TestReclassificationOfAZoneWrite(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := openCaptured(t, env{}, st)
	_, err := s.Update(ctx, admin, "reporting", 1, patch("timezone", `"UTC"`))
	var re *reg.ReclassificationError
	if !errors.As(err, &re) || re.Key != "reporting.timezone" || re.Current != "Europe/Vilnius" || re.Resulting != "UTC" {
		t.Fatalf("err = %v, want a reclassification from Europe/Vilnius to UTC", err)
	}
	if len(st.rows) != 0 || len(st.events) != 0 {
		t.Fatalf("a refused write was stored or audited: %v %v", st.rows, st.events)
	}
	// reclassify false is the same as absent.
	if _, err := s.Update(ctx, admin, "reporting", 1, patch("timezone", `"UTC"`), WriteOptions{}); !errors.As(err, &re) {
		t.Fatalf("reclassify false: %v", err)
	}

	snap, err := s.Update(ctx, admin, "reporting", 1, patch("timezone", `"UTC"`), WriteOptions{Reclassify: true})
	if err != nil {
		t.Fatal(err)
	}
	if snap.Config().Reporting.Timezone != "UTC" {
		t.Errorf("effective zone %q", snap.Config().Reporting.Timezone)
	}
	if val, src := zoneView(t, s); val != "UTC" || src != "api" {
		t.Errorf("after the write: %v from %s", val, src)
	}
	if len(st.events) != 2 || st.events[0].Action != audit.SettingsUpdated || st.events[1].Action != audit.ReportingTimezoneChanged {
		t.Fatalf("events %+v", st.events)
	}
	ev := st.events[1]
	if ev.Actor != admin || ev.TargetType != "setting" || ev.TargetID != "reporting.timezone" || ev.Details["from"] != "Europe/Vilnius" || ev.Details["to"] != "UTC" {
		t.Errorf("zone change event %+v", ev)
	}

	// Writing the zone already in force, or only the currency, is no
	// reclassification.
	if _, err := s.Update(ctx, admin, "reporting", 2, patch("timezone", `"UTC"`, "currency", `"EUR"`)); err != nil {
		t.Errorf("same zone and a currency: %v", err)
	}
	// Removing the API zone (null) brings the captured zone back: that is a
	// reclassification too.
	if _, err := s.Update(ctx, admin, "reporting", 3, patch("timezone", "null")); !errors.As(err, &re) || re.Current != "UTC" || re.Resulting != "Europe/Vilnius" {
		t.Fatalf("null: %v", err)
	}
	// So is a DELETE of the group while the API zone differs from the
	// captured one.
	if _, err := s.Reset(ctx, admin, "reporting", 3); !errors.As(err, &re) || re.Resulting != "Europe/Vilnius" {
		t.Fatalf("reset: %v", err)
	}
	n := len(st.events)
	if _, err := s.Reset(ctx, admin, "reporting", 3, WriteOptions{Reclassify: true}); err != nil {
		t.Fatal(err)
	}
	if val, src := zoneView(t, s); val != "Europe/Vilnius" || src != SourceCaptured {
		t.Errorf("after the reset: %v from %s", val, src)
	}
	if got := st.events[n:]; len(got) != 2 || got[0].Action != audit.SettingsReset || got[1].Action != audit.ReportingTimezoneChanged || got[1].Details["to"] != "Europe/Vilnius" {
		t.Errorf("reset events %+v", got)
	}
}

// An API zone equal to the captured one changes nothing in force, so neither
// setting it nor removing it needs reclassify.
func TestZoneEqualToTheCapturedOneIsNoReclassification(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := openCaptured(t, env{}, st)
	if _, err := s.Update(ctx, admin, "reporting", 1, patch("timezone", `"Europe/Vilnius"`)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Reset(ctx, admin, "reporting", 2); err != nil {
		t.Fatal(err)
	}
	for _, e := range st.events {
		if e.Action == audit.ReportingTimezoneChanged {
			t.Errorf("unexpected zone change event %+v", e)
		}
	}
}

// A pinned zone is refused as pinned, whatever reclassify says: the
// configuration decides it.
func TestPinnedZoneIsNotWritable(t *testing.T) {
	s := openCaptured(t, env{"LEDGER_REPORTING_TIMEZONE": "UTC"}, newMemStore())
	_, err := s.Update(context.Background(), admin, "reporting", 1, patch("timezone", `"Asia/Tokyo"`), WriteOptions{Reclassify: true})
	var pe *reg.PinnedError
	if !errors.As(err, &pe) {
		t.Fatalf("err = %v, want setting_pinned", err)
	}
}

// The subscription of the reporting group runs after a reclassified write, so
// the zone consumer applies it live.
func TestReportingGroupIsNotifiedOfAZoneChange(t *testing.T) {
	ctx := context.Background()
	s := openCaptured(t, env{}, newMemStore())
	var got []string
	defer s.Subscribe(func(_ context.Context, snap *Snapshot) error {
		got = append(got, snap.Config().Reporting.Timezone)
		return nil
	}, "reporting")()
	if _, err := s.Update(ctx, admin, "reporting", 1, patch("timezone", `"Asia/Tokyo"`), WriteOptions{Reclassify: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Reset(ctx, admin, "reporting", 2, WriteOptions{Reclassify: true}); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "Asia/Tokyo" || got[1] != "" {
		t.Errorf("notified with %q", got)
	}
	if st := s.ApplyState("reporting"); st.State != Applied {
		t.Errorf("apply state %+v", st)
	}
}
