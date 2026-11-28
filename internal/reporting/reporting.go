// Package reporting owns the reporting time zone (decision D5): the one IANA
// zone that decides which calendar date an instant belongs to.
//
// The effective zone is, highest first (ADR-0066 point 6a): the zone a
// configuration layer sets (the pin), the zone set through the Management API
// (settings group reporting, member timezone), the captured zone. The zone is
// captured once, on the first start against a database, and kept in the
// settings table; it is never an API value. The zone can change while the
// server runs, through the API with an explicit reclassification, so the rest
// of the application reads it per operation through [Service.Zone] (or
// [Service.ZoneFunc]) instead of keeping a copy.
package reporting

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// SettingKey is the settings row that holds the captured zone name. It is
// also the configuration key of the zone.
const SettingKey = "reporting.timezone"

// The API value of the zone: member timezone of settings group reporting, in
// the setting_groups table (ADR-0066, task S1a).
const (
	settingsGroup  = "reporting"
	settingsMember = "timezone"
	// settingsTarget is the audit target type of a settings group write.
	settingsTarget = "setting_group"
)

// ErrNoZone means no zone was configured, none is stored and the host has no
// IANA zone name. Startup is refused; there is no silent UTC fallback.
var ErrNoZone = errors.New("reporting: no reporting time zone can be determined; set reporting.timezone (LEDGER_REPORTING_TIMEZONE) to an IANA name such as Europe/Vilnius or UTC")

// Source says where the zone in force came from.
type Source string

const (
	// SourceStored: no configured zone and no API zone, so the captured zone
	// is used.
	SourceStored Source = "stored"
	// SourceConfig: first start, captured from reporting.timezone.
	SourceConfig Source = "config"
	// SourceHost: first start, captured from the host's IANA zone.
	SourceHost Source = "host"
	// SourceConfigChanged: a configured zone that differs from the previous
	// effective zone replaced it.
	SourceConfigChanged Source = "config-changed"
	// SourceConfigSame: a configured zone equal to the previous effective
	// zone.
	SourceConfigSame Source = "config-same"
	// SourceAPI: the zone set through the Management API is in force.
	SourceAPI Source = "api"
)

// state is the zone in force and where it comes from.
type state struct {
	zone   calendar.Zone
	source Source
}

// Service gives the reporting zone to the rest of the application. The
// captured zone is fixed after [Resolve]; the zone in force follows the
// reporting settings group through [Service.Apply]. It is safe for
// concurrent use.
type Service struct {
	captured calendar.Zone
	cur      atomic.Pointer[state]
}

// Zone returns the reporting zone in force now. Callers ask once per
// operation and keep the answer until the operation ends.
func (s *Service) Zone() calendar.Zone { return s.cur.Load().zone }

// ZoneFunc returns [Service.Zone] as a [calendar.ZoneFunc].
func (s *Service) ZoneFunc() calendar.ZoneFunc { return s.Zone }

// Name returns the IANA name of the reporting zone in force.
func (s *Service) Name() string { return s.Zone().Name() }

// Source reports where the zone in force comes from.
func (s *Service) Source() Source { return s.cur.Load().source }

// Captured returns the captured zone: the one in force when neither the
// configuration nor the API sets one.
func (s *Service) Captured() calendar.Zone { return s.captured }

// New wraps an already-known zone, for tests of code that needs a Service.
// It is both the captured zone and the zone in force.
func New(zone calendar.Zone) *Service {
	s := &Service{captured: zone}
	s.cur.Store(&state{zone: zone, source: SourceConfig})
	return s
}

// Apply makes the zone named by configured the zone in force, or the captured
// zone when configured is empty. configured is the effective
// reporting.timezone of the settings snapshot (the pin, else the API value).
// The settings service has validated it and, for a change through the API,
// required the explicit reclassification (ADR-0066 point 6a). It returns
// whether the zone in force changed.
func (s *Service) Apply(configured string) (bool, error) {
	next := state{zone: s.captured, source: SourceStored}
	if configured != "" {
		z, err := calendar.LoadZone(configured)
		if err != nil {
			return false, err
		}
		next = state{zone: z, source: SourceAPI}
		if cur := s.cur.Load(); cur.zone.Name() == z.Name() {
			next.source = cur.source // the same zone keeps its origin
		}
	}
	prev := s.cur.Swap(&next)
	return prev.zone.Name() != next.zone.Name(), nil
}

// Options carries what tests replace.
type Options struct {
	// HostZoneName returns the host's IANA zone name. Nil means
	// [calendar.HostZoneName].
	HostZoneName func() (string, bool)
	// Now is the clock for the settings rows. Nil means time.Now.
	Now func() time.Time
	// Audit records a configuration-driven zone change
	// (reporting_timezone_changed) and the removal of an API zone
	// (settings.reset) in the same transaction as the change. Nil records
	// nothing.
	Audit store.AuditWriter
}

// apiZone is the API value of the zone as Resolve reads it.
type apiZone struct {
	id      string
	version int64
	name    string // "" when the group has no timezone member
}

func readAPIZone(ctx context.Context, tx *sql.Tx) (apiZone, error) {
	var (
		z   apiZone
		raw sql.NullString
	)
	err := tx.QueryRowContext(ctx, "SELECT id, version, json_extract(stored, '$."+settingsMember+"') FROM setting_groups WHERE name = ?", settingsGroup).
		Scan(&z.id, &z.version, &raw)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return apiZone{}, nil
	case err != nil:
		return apiZone{}, fmt.Errorf("reporting: read the API zone: %w", err)
	}
	z.name = raw.String
	return z, nil
}

// removeAPIZone removes the timezone member of the reporting group, bumping
// its version, audited as a reset by the system (ADR-0066 point 6a).
func removeAPIZone(ctx context.Context, tx *sql.Tx, z apiZone, opts Options) error {
	now := opts.Now()
	if _, err := store.UpdateVersioned(ctx, tx, "setting_groups", "stored = json_remove(stored, '$."+settingsMember+"'), updated_at = ?", z.id, z.version,
		store.Timestamp{Time: now}); err != nil {
		return fmt.Errorf("reporting: remove the API zone: %w", err)
	}
	if opts.Audit == nil {
		return nil
	}
	return opts.Audit.WriteAudit(ctx, tx, audit.Event{Action: audit.SettingsReset, Actor: audit.System, TargetType: settingsTarget, TargetID: settingsGroup,
		At: now.UTC(), Details: map[string]string{"group": settingsGroup, "fields": settingsMember}})
}

// ReadCaptured returns the captured zone name ("" when nothing is captured),
// for host commands that judge whether removing an API zone reclassifies.
func ReadCaptured(ctx context.Context, db *store.DB) (string, error) {
	var name string
	err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = ?", SettingKey).Scan(&name)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("reporting: read stored zone: %w", err)
	}
	return name, nil
}

func writeCaptured(ctx context.Context, tx *sql.Tx, name string, now time.Time) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)"+
		" ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
		SettingKey, name, store.Timestamp{Time: now})
	if err != nil {
		return fmt.Errorf("reporting: store zone: %w", err)
	}
	return nil
}

// Resolve determines the reporting zone at startup and persists it (ADR-0066
// point 6a). configured is the zone a configuration layer sets (the pin), or
// empty; the API value is read from the database.
//
//   - With a configured zone: it is compared with the previous effective zone
//     (the API zone if one is set, else the captured zone). When they differ,
//     the captured row is overwritten with the configured zone, with a
//     warning and a settings.reporting_timezone_changed audit entry (actor
//     system), because it reclassifies dates. The captured row always ends up
//     holding the configured zone, and an API zone is removed (audited
//     settings.reset, actor system), so that taking the pin away later leaves
//     the last configured zone in force and an old API zone never becomes
//     effective again unseen.
//   - Without one: the API zone if set, else the captured zone.
//   - On a database with neither, the configured zone is captured, else the
//     host's IANA name; if neither exists it returns [ErrNoZone].
//
// The reads and the writes happen in one write transaction, so two processes
// starting together agree on the result.
func Resolve(ctx context.Context, db *store.DB, configured string, log *slog.Logger, opts Options) (*Service, error) {
	if opts.HostZoneName == nil {
		opts.HostZoneName = calendar.HostZoneName
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	var (
		captured, zone calendar.Zone
		source         Source
		prev           string
		apiRemoved     bool
	)
	err := db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var stored string
		err := tx.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = ?", SettingKey).Scan(&stored)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			stored = ""
		case err != nil:
			return fmt.Errorf("reporting: read stored zone: %w", err)
		}
		api, err := readAPIZone(ctx, tx)
		if err != nil {
			return err
		}

		if configured != "" {
			z, err := calendar.LoadZone(configured)
			if err != nil {
				return err
			}
			// The previous effective zone: the API zone if set, else the
			// captured one.
			prev = stored
			if api.name != "" {
				prev = api.name
			}
			switch prev {
			case "":
				source = SourceConfig
			case configured:
				source = SourceConfigSame
			default:
				source = SourceConfigChanged
			}
			zone, captured = z, z
			if stored != configured {
				if err := writeCaptured(ctx, tx, configured, opts.Now()); err != nil {
					return err
				}
			}
			if api.name != "" {
				if err := removeAPIZone(ctx, tx, api, opts); err != nil {
					return err
				}
				apiRemoved = true
			}
			if source == SourceConfigChanged && opts.Audit != nil {
				// The change reclassifies dates, so it is audited with the new
				// zone in one transaction (decision F9). The actor is the
				// system: the change came from configuration, not a signed-in
				// user.
				return opts.Audit.WriteAudit(ctx, tx, audit.Event{Action: audit.ReportingTimezoneChanged, Actor: audit.System,
					TargetType: "setting", TargetID: SettingKey, At: opts.Now().UTC(), Details: map[string]string{"from": prev, "to": configured}})
			}
			return nil
		}

		// A stored value that no longer loads (hand-edited database, or a
		// build without the zone) must not be silently replaced.
		if stored != "" {
			if captured, err = calendar.LoadZone(stored); err != nil {
				return fmt.Errorf("reporting: stored zone %q cannot be loaded; set reporting.timezone to replace it: %w", stored, err)
			}
		}
		if api.name != "" {
			z, err := calendar.LoadZone(api.name)
			if err != nil {
				return fmt.Errorf("reporting: the zone set through the API cannot be loaded; set reporting.timezone, or with the server stopped run \"ledger settings reset reporting --host --reclassify\": %w", err)
			}
			zone, source = z, SourceAPI
			if stored == "" {
				// An API zone with nothing captured (a database edited by
				// hand, for example): capture it, so removing it later has a
				// zone to fall back to instead of capturing the host's.
				captured = z
				return writeCaptured(ctx, tx, api.name, opts.Now())
			}
			return nil
		}
		if stored != "" {
			zone, source = captured, SourceStored
			return nil
		}
		name, ok := opts.HostZoneName()
		if !ok {
			return ErrNoZone
		}
		z, err := calendar.LoadZone(name)
		if err != nil {
			return err
		}
		zone, captured, source = z, z, SourceHost
		return writeCaptured(ctx, tx, name, opts.Now())
	})
	if err != nil {
		return nil, err
	}
	switch source {
	case SourceConfig, SourceHost:
		log.Info("reporting time zone captured and stored", "zone", zone.Name(), "source", string(source))
	case SourceConfigChanged:
		log.Warn("reporting time zone changed by configuration; due dates and monthly views are reclassified",
			"event", "reporting_timezone_changed", "from", prev, "to", zone.Name())
	default:
		log.Info("reporting time zone", "zone", zone.Name(), "source", string(source))
	}
	if apiRemoved {
		log.Warn("the reporting time zone set through the API was removed because the configuration sets the zone",
			"event", "settings.reset", "group", settingsGroup, "fields", settingsMember)
	}
	s := &Service{captured: captured}
	s.cur.Store(&state{zone: zone, source: source})
	return s, nil
}
