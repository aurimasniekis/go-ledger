package main

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/reporting"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// Removing an API zone on the host that differs from the captured zone is a
// reclassification: refused without --reclassify, then audited (ADR-0066
// point 6a). A configured zone makes it no reclassification: the
// configuration decides the zone at the next start anyway.
func TestHostResetReportingNeedsReclassify(t *testing.T) {
	dbPath := newHostDB(t) // captured zone UTC
	storeGroup(t, dbPath, "reporting", 1, map[string]string{"timezone": `"Asia/Tokyo"`, "currency": `"EUR"`})

	code, _, errb := runHost(t, hostOps(dbPath, nil), "reset", "reporting", "--host")
	if code != 1 || !strings.Contains(errb, "from Asia/Tokyo to UTC") || !strings.Contains(errb, "--reclassify") {
		t.Fatalf("without --reclassify: %d %s", code, errb)
	}
	// Only the currency: no reclassification.
	if code, out, errb := runHost(t, hostOps(dbPath, nil), "reset", "reporting", "--host", "--key", "currency"); code != 0 {
		t.Fatalf("currency only: %d %s %s", code, out, errb)
	}
	if got := auditDetails(t, dbPath, "settings.reporting_timezone_changed"); len(got) != 0 {
		t.Fatalf("audited without a zone change: %q", got)
	}
	code, out, errb := runHost(t, hostOps(dbPath, nil), "reset", "reporting", "--host", "--reclassify")
	if code != 0 || !strings.Contains(out, "removed the stored value of timezone") {
		t.Fatalf("with --reclassify: %d %s %s", code, out, errb)
	}
	want := "system setting reporting.timezone " + `{"from":"Asia/Tokyo","to":"UTC"}`
	if got := auditDetails(t, dbPath, "settings.reporting_timezone_changed"); len(got) != 1 || got[0] != want {
		t.Fatalf("audit %q, want %q", got, want)
	}

	// Pinned by the configuration: removing the API zone changes nothing in
	// force, so no --reclassify is needed.
	storeGroup(t, dbPath, "reporting", 4, map[string]string{"timezone": `"Asia/Tokyo"`})
	if code, out, errb := runHost(t, hostOps(dbPath, map[string]string{"LEDGER_REPORTING_TIMEZONE": "UTC"}), "reset", "reporting", "--host"); code != 0 {
		t.Fatalf("pinned: %d %s %s", code, out, errb)
	}
}

// With no captured zone the zone at the next start is detected, not known: the
// host reset of an API zone then needs --reclassify too.
func TestHostResetReportingNothingCapturedNeedsReclassify(t *testing.T) {
	dbPath := newHostDB(t)
	withDB(t, dbPath, func(db *store.DB) {
		err := db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "DELETE FROM settings WHERE key = ?", reporting.SettingKey)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	})
	storeGroup(t, dbPath, "reporting", 1, map[string]string{"timezone": `"Asia/Tokyo"`})
	code, _, errb := runHost(t, hostOps(dbPath, nil), "reset", "reporting", "--host")
	if code != 1 || !strings.Contains(errb, "from Asia/Tokyo to the zone detected at the next start") || !strings.Contains(errb, "--reclassify") {
		t.Fatalf("without --reclassify: %d %s", code, errb)
	}
	if code, out, errb := runHost(t, hostOps(dbPath, nil), "reset", "reporting", "--host", "--reclassify"); code != 0 {
		t.Fatalf("with --reclassify: %d %s %s", code, out, errb)
	}
	// The audit "to" is the same explicit text, not an empty string or an IANA name.
	want := "system setting reporting.timezone " + `{"from":"Asia/Tokyo","to":"the zone detected at the next start"}`
	if got := auditDetails(t, dbPath, "settings.reporting_timezone_changed"); len(got) != 1 || got[0] != want {
		t.Fatalf("audit %q, want %q", got, want)
	}
}

// The two startup scenarios of ADR-0066 point 6a through ledger serve:
// captured Vilnius, an API zone UTC, then the operator configures Vilnius: the
// change from UTC is overwritten and audited and the API member removed; then
// the configuration is removed and no API zone resurfaces.
func TestServeConfiguredZoneRemovesTheAPIZone(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	startServe(t, dbPath, nil, hostIs("Europe/Vilnius")).stop(t)
	storeGroup(t, dbPath, "reporting", 1, map[string]string{"timezone": `"UTC"`})

	// The API zone is in force without a configured zone.
	s := startServe(t, dbPath, nil, hostIs("America/New_York"))
	s.stop(t)
	if logs := s.logs.String(); !strings.Contains(logs, `"zone":"UTC","source":"api"`) {
		t.Fatalf("API zone not in force: %s", logs)
	}

	s = startServe(t, dbPath, map[string]string{"LEDGER_REPORTING_TIMEZONE": "Europe/Vilnius"}, hostIs("America/New_York"))
	s.stop(t)
	logs := s.logs.String()
	for _, want := range []string{"reporting_timezone_changed", `"from":"UTC"`, `"to":"Europe/Vilnius"`, "the reporting time zone set through the API was removed"} {
		if !strings.Contains(logs, want) {
			t.Errorf("logs lack %q: %s", want, logs)
		}
	}
	if got := auditDetails(t, dbPath, "settings.reporting_timezone_changed"); len(got) != 1 || got[0] != "system setting reporting.timezone "+`{"from":"UTC","to":"Europe/Vilnius"}` {
		t.Errorf("zone change audit %q", got)
	}
	resets := auditDetails(t, dbPath, "settings.reset")
	if len(resets) != 1 || resets[0] != "system setting_group reporting "+`{"fields":"timezone","group":"reporting"}` {
		t.Errorf("API member removal audit %q", resets)
	}
	if code, out, _ := runHost(t, hostOps(dbPath, nil), "show", "reporting"); code != 0 || strings.Contains(out, "timezone =") {
		t.Errorf("the API member is still stored: %d %s", code, out)
	}

	// The configuration goes away: Vilnius stays, from the captured row.
	s = startServe(t, dbPath, nil, hostIs("America/New_York"))
	s.stop(t)
	if logs := s.logs.String(); !strings.Contains(logs, `"zone":"Europe/Vilnius","source":"stored"`) {
		t.Errorf("after the pin went away: %s", logs)
	}
}
