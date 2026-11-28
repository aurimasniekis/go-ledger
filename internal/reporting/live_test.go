package reporting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
)

// setAPIZone stores the reporting group's timezone member as the settings API
// does (the settings service checks the reclassification; this does not).
func setAPIZone(t *testing.T, db *store.DB, name string) {
	t.Helper()
	ctx := context.Background()
	st := settingsstore.New(db, store.NewAuditLog(db), nil, nil)
	rows, err := st.Groups(ctx)
	if err != nil {
		t.Fatal(err)
	}
	version := int64(1)
	for _, r := range rows {
		if r.Name == "reporting" {
			version = r.Version
		}
	}
	raw, _ := json.Marshal(name)
	_, err = st.Write(ctx, "reporting", version, func(cur domsettings.Stored) (domsettings.Change, error) {
		next := map[string]json.RawMessage{}
		for k, v := range cur.Values {
			next[k] = v
		}
		next["timezone"] = raw
		return domsettings.Change{Values: next, Events: []audit.Event{{Action: audit.SettingsUpdated, Actor: audit.System,
			Details: map[string]string{"group": "reporting", "fields": "timezone"}}}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// apiZoneStored returns the stored timezone member ("" when absent) and the
// reporting row's version (0 without a row).
func apiZoneStored(t *testing.T, db *store.DB) (string, int64) {
	t.Helper()
	var (
		name    sql.NullString
		version int64
	)
	err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT json_extract(stored, '$.timezone'), version FROM setting_groups WHERE name = 'reporting'").Scan(&name, &version)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return name.String, version
}

func auditOf(t *testing.T, al *store.AuditLog, actions ...audit.Action) []audit.Record {
	t.Helper()
	got, err := al.List(context.Background(), audit.Filter{Actions: actions})
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// Without a configured zone, a zone set through the API is in force; the
// captured zone stays as it was, underneath it (ADR-0066 point 6a).
func TestAPIZoneIsInForceWithoutAConfiguredZone(t *testing.T) {
	db := openDB(t)
	log, _ := logger()
	ctx := context.Background()
	if _, err := Resolve(ctx, db, "", log, host("Europe/Vilnius", true)); err != nil {
		t.Fatal(err)
	}
	setAPIZone(t, db, "UTC")
	s, err := Resolve(ctx, db, "", log, host("America/New_York", true))
	if err != nil {
		t.Fatal(err)
	}
	if s.Name() != "UTC" || s.Source() != SourceAPI || s.Captured().Name() != "Europe/Vilnius" || stored(t, db) != "Europe/Vilnius" {
		t.Fatalf("got %s %s captured %s stored %q", s.Name(), s.Source(), s.Captured().Name(), stored(t, db))
	}
	if name, _ := apiZoneStored(t, db); name != "UTC" {
		t.Errorf("the API zone was touched: %q", name)
	}
}

// Point 6a, first startup scenario: captured Vilnius, the API sets UTC (with
// reclassify), then the operator configures Vilnius. The previous effective
// zone is UTC, so the change is overwritten and audited (actor system), and
// the API member is removed in the same transaction (audited settings.reset).
// Second scenario: the configuration is removed afterwards, and no API zone
// resurfaces: Vilnius stays in force, from the captured row.
func TestConfiguredZoneOverridesAndRemovesTheAPIZone(t *testing.T) {
	db := openDB(t)
	log, buf := logger()
	al := store.NewAuditLog(db)
	opts := host("Europe/Vilnius", true)
	opts.Audit = al
	ctx := context.Background()
	if _, err := Resolve(ctx, db, "", log, opts); err != nil {
		t.Fatal(err)
	}
	setAPIZone(t, db, "UTC")
	_, before := apiZoneStored(t, db)

	buf.Reset()
	s, err := Resolve(ctx, db, "Europe/Vilnius", log, opts)
	if err != nil {
		t.Fatal(err)
	}
	if s.Name() != "Europe/Vilnius" || s.Source() != SourceConfigChanged || stored(t, db) != "Europe/Vilnius" {
		t.Fatalf("got %s %s stored %q", s.Name(), s.Source(), stored(t, db))
	}
	if name, version := apiZoneStored(t, db); name != "" || version != before+1 {
		t.Errorf("API member %q (version %d, was %d): want removed with a new version", name, version, before)
	}
	changed := auditOf(t, al, audit.ReportingTimezoneChanged)
	if len(changed) != 1 || changed[0].Actor != audit.System || changed[0].Details["from"] != "UTC" || changed[0].Details["to"] != "Europe/Vilnius" {
		t.Fatalf("zone change audit: %+v", changed)
	}
	resets := auditOf(t, al, audit.SettingsReset)
	if len(resets) != 1 || resets[0].Actor != audit.System || resets[0].TargetType != "setting_group" || resets[0].TargetID != "reporting" ||
		resets[0].Details["group"] != "reporting" || resets[0].Details["fields"] != "timezone" {
		t.Fatalf("API member removal audit: %+v", resets)
	}
	for _, want := range []string{"level=WARN", "reporting_timezone_changed", "from=UTC", "to=Europe/Vilnius", "settings.reset"} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("log lacks %q: %s", want, buf)
		}
	}

	// The configuration goes away: the last configured zone stays, captured.
	s, err = Resolve(ctx, db, "", log, opts)
	if err != nil {
		t.Fatal(err)
	}
	if s.Name() != "Europe/Vilnius" || s.Source() != SourceStored {
		t.Fatalf("after the pin went away: %s %s", s.Name(), s.Source())
	}
	if n := len(auditOf(t, al, audit.ReportingTimezoneChanged, audit.SettingsReset)); n != 2 {
		t.Errorf("%d audit entries, want no new ones", n)
	}
}

// A configured zone equal to the API zone is no change, but the captured row
// still takes it and the API member still goes, so removing the configuration
// later leaves that zone in force instead of an older captured one.
func TestConfiguredZoneEqualToTheAPIZone(t *testing.T) {
	db := openDB(t)
	log, buf := logger()
	al := store.NewAuditLog(db)
	opts := host("Europe/Vilnius", true)
	opts.Audit = al
	ctx := context.Background()
	if _, err := Resolve(ctx, db, "", log, opts); err != nil {
		t.Fatal(err)
	}
	setAPIZone(t, db, "UTC")
	buf.Reset()
	s, err := Resolve(ctx, db, "UTC", log, opts)
	if err != nil {
		t.Fatal(err)
	}
	if s.Name() != "UTC" || s.Source() != SourceConfigSame || stored(t, db) != "UTC" {
		t.Fatalf("got %s %s stored %q", s.Name(), s.Source(), stored(t, db))
	}
	if name, _ := apiZoneStored(t, db); name != "" {
		t.Errorf("API member kept: %q", name)
	}
	if n := len(auditOf(t, al, audit.ReportingTimezoneChanged)); n != 0 {
		t.Errorf("%d zone change entries, want none: the zone in force did not change", n)
	}
	if n := len(auditOf(t, al, audit.SettingsReset)); n != 1 {
		t.Errorf("%d reset entries, want 1", n)
	}
	if s, err = Resolve(ctx, db, "", log, opts); err != nil || s.Name() != "UTC" {
		t.Fatalf("after the pin went away: %v %v", s, err)
	}
}

// A configured zone with no API zone keeps today's behaviour exactly: the
// reporting group's row, if any, is not touched.
func TestConfiguredZoneLeavesOtherReportingMembers(t *testing.T) {
	db := openDB(t)
	log, _ := logger()
	ctx := context.Background()
	if _, err := Resolve(ctx, db, "", log, host("Europe/Vilnius", true)); err != nil {
		t.Fatal(err)
	}
	st := settingsstore.New(db, store.NewAuditLog(db), nil, nil)
	if _, err := st.Write(ctx, "reporting", 1, func(domsettings.Stored) (domsettings.Change, error) {
		return domsettings.Change{Values: map[string]json.RawMessage{"currency": json.RawMessage(`"EUR"`)},
			Events: []audit.Event{{Action: audit.SettingsUpdated, Actor: audit.System, Details: map[string]string{"group": "reporting", "fields": "currency"}}}}, nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := Resolve(ctx, db, "Europe/Vilnius", log, host("", false)); err != nil {
		t.Fatal(err)
	}
	if _, version := apiZoneStored(t, db); version != 2 {
		t.Errorf("the reporting row changed: version %d", version)
	}
}

// An API zone that no longer loads stops startup with the way out named; a
// configured zone replaces it.
func TestUnloadableAPIZone(t *testing.T) {
	db := openDB(t)
	log, _ := logger()
	ctx := context.Background()
	if _, err := Resolve(ctx, db, "", log, host("UTC", true)); err != nil {
		t.Fatal(err)
	}
	setAPIZone(t, db, "Bad/Zone")
	_, err := Resolve(ctx, db, "", log, host("UTC", true))
	if err == nil || !strings.Contains(err.Error(), "ledger settings reset reporting --host --reclassify") {
		t.Fatalf("got %v", err)
	}
	if s, err := Resolve(ctx, db, "UTC", log, host("", false)); err != nil || s.Name() != "UTC" {
		t.Fatalf("configured way out: %v %v", s, err)
	}
	if name, _ := apiZoneStored(t, db); name != "" {
		t.Errorf("API member kept: %q", name)
	}
}

// Apply follows the reporting group live: an API (or configured) zone, else
// the captured zone. It reports whether the zone in force changed.
func TestApplyFollowsTheSettings(t *testing.T) {
	s := New(calendar.MustLoadZone("Europe/Vilnius"))
	fn := s.ZoneFunc()
	if changed, err := s.Apply("Pacific/Kiritimati"); err != nil || !changed || s.Name() != "Pacific/Kiritimati" || fn().Name() != "Pacific/Kiritimati" || s.Source() != SourceAPI {
		t.Fatalf("apply API zone: %v %v %s %s", changed, err, s.Name(), s.Source())
	}
	if changed, err := s.Apply("Pacific/Kiritimati"); err != nil || changed {
		t.Errorf("same zone again: %v %v", changed, err)
	}
	if changed, err := s.Apply(""); err != nil || !changed || s.Name() != "Europe/Vilnius" || s.Source() != SourceStored {
		t.Errorf("back to captured: %v %v %s %s", changed, err, s.Name(), s.Source())
	}
	if _, err := s.Apply("Nowhere/Land"); err == nil || s.Name() != "Europe/Vilnius" {
		t.Errorf("invalid zone: %v, zone %s", err, s.Name())
	}
}

// A zone pinned in an operation's context wins over the zone in force, so
// work in flight keeps the zone it started with.
func TestPinnedZoneWins(t *testing.T) {
	s := New(calendar.MustLoadZone("UTC"))
	ctx := calendar.WithZone(context.Background(), s.Zone())
	if _, err := s.Apply("Asia/Tokyo"); err != nil {
		t.Fatal(err)
	}
	if got := s.ZoneFunc().In(ctx).Name(); got != "UTC" {
		t.Errorf("pinned zone %s, want UTC", got)
	}
	if got := s.ZoneFunc().In(context.Background()).Name(); got != "Asia/Tokyo" {
		t.Errorf("unpinned zone %s, want Asia/Tokyo", got)
	}
}
