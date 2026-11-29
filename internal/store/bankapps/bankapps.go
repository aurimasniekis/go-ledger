// Package bankapps persists the bank applications written through the
// Management API (bank_applications, migration 0037) and their sealed private
// keys (integration_secrets, owner type bank_application, owner key the
// application's ULID). It implements [bankapps.Store]. Keys arrive sealed:
// this package never sees a plain one.
package bankapps

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var _ bankapps.Store = (*Store)(nil)

// Store keeps bank applications on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
}

// New returns a Store. aw records every write and is required; now defaults
// to time.Now.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time) *Store {
	if aw == nil {
		panic("bankapps.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	return &Store{db: db, audit: aw, now: now}
}

const columns = "id, name, provider, mode, environment, app_id, base_url, enabled, public_key_sha256, version, created_at, updated_at"

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func scan(r interface{ Scan(...any) error }) (bankapps.Stored, error) {
	var (
		out              bankapps.Stored
		base             sql.NullString
		enabled          int
		mode, env        string
		created, updated store.Timestamp
	)
	if err := r.Scan(&out.ID, &out.Name, &out.Provider, &mode, &env, &out.AppID, &base, &enabled, &out.PublicKeySHA256, &out.Version, &created, &updated); err != nil {
		return bankapps.Stored{}, err
	}
	out.Mode, out.Environment = banking.Mode(mode), banking.Environment(env)
	out.BaseURL, out.Enabled = base.String, enabled == 1
	out.CreatedAt, out.UpdatedAt = created.Time, updated.Time
	return out, nil
}

// withKey adds the sealed key of the application, when there is one.
func withKey(ctx context.Context, q querier, s bankapps.Stored) (bankapps.Stored, error) {
	var at store.Timestamp
	err := q.QueryRowContext(ctx, "SELECT sealed, set_at FROM integration_secrets WHERE owner_type = ? AND owner_key = ? AND secret_name = ?",
		reg.OwnerBankApplication, s.ID, bankapps.SecretName).Scan(&s.SealedKey, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	s.KeySetAt = at.Time
	return s, err
}

// List implements [bankapps.Store].
func (s *Store) List(ctx context.Context) ([]bankapps.Stored, error) {
	var out []bankapps.Stored
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM bank_applications ORDER BY name")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			a, err := scan(rows)
			if err != nil {
				return err
			}
			out = append(out, a)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		_ = rows.Close()
		for i := range out {
			if out[i], err = withKey(ctx, tx, out[i]); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

// Get implements [bankapps.Store].
func (s *Store) Get(ctx context.Context, name string) (bankapps.Stored, error) {
	var out bankapps.Stored
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = get(ctx, tx, name)
		return err
	})
	return out, err
}

func get(ctx context.Context, q querier, name string) (bankapps.Stored, error) {
	a, err := scan(q.QueryRowContext(ctx, "SELECT "+columns+" FROM bank_applications WHERE name = ?", name))
	if errors.Is(err, sql.ErrNoRows) {
		return bankapps.Stored{}, resource.ErrNotFound
	}
	if err != nil {
		return bankapps.Stored{}, err
	}
	return withKey(ctx, q, a)
}

func getByID(ctx context.Context, q querier, id string) (bankapps.Stored, error) {
	a, err := scan(q.QueryRowContext(ctx, "SELECT "+columns+" FROM bank_applications WHERE id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return bankapps.Stored{}, resource.ErrNotFound
	}
	if err != nil {
		return bankapps.Stored{}, err
	}
	return withKey(ctx, q, a)
}

// connections counts the bank connections that record the application name.
func connections(ctx context.Context, tx *sql.Tx, name string) (int, error) {
	var n int
	err := tx.QueryRowContext(ctx, "SELECT count(*) FROM bank_connections WHERE application = ?", name).Scan(&n)
	return n, err
}

// nameStored reports whether a stored application holds the name.
func nameStored(ctx context.Context, tx *sql.Tx, name string) (bool, error) {
	var n int
	err := tx.QueryRowContext(ctx, "SELECT count(*) FROM bank_applications WHERE name = ?", name).Scan(&n)
	return n > 0, err
}

// differing counts the connections that record the application's name with
// another mode or environment.
func differing(ctx context.Context, q querier, app bankapps.Application) (int, error) {
	var n int
	err := q.QueryRowContext(ctx, "SELECT count(*) FROM bank_connections WHERE application = ? AND (mode <> ? OR environment <> ?)",
		app.Name, string(app.Mode), string(app.Environment)).Scan(&n)
	return n, err
}

// adopt decides whether app may take the name its connections already
// record (C-S7-name-adoption), in the caller's transaction. With none it
// returns nothing. Otherwise every connection must record the application's
// mode and environment (connections record no application id), and the
// returned event says so; else [bankapps.ErrNameInUse].
func adopt(ctx context.Context, tx *sql.Tx, app bankapps.Application, by audit.Actor) ([]audit.Event, error) {
	n, err := connections(ctx, tx, app.Name)
	if err != nil || n == 0 {
		return nil, err
	}
	differing, err := differing(ctx, tx, app)
	if err != nil {
		return nil, err
	}
	if differing > 0 {
		return nil, bankapps.ErrNameInUse
	}
	return []audit.Event{bankapps.AdoptedEvent(by, app, n)}, nil
}

func (s *Store) writeEvents(ctx context.Context, tx *sql.Tx, id string, now time.Time, events []audit.Event) error {
	for _, e := range events {
		if e.TargetType == "" {
			e.TargetType, e.TargetID = bankapps.TargetType, id
		}
		e.At = now
		if err := s.audit.WriteAudit(ctx, tx, e); err != nil {
			return err
		}
	}
	return nil
}

// setKey writes the sealed key of the application.
func setKey(ctx context.Context, tx *sql.Tx, id, sealed string, now time.Time, by audit.Actor) error {
	kind, user, token := actorColumns(by)
	_, err := tx.ExecContext(ctx, `INSERT INTO integration_secrets (owner_type, owner_key, secret_name, sealed, set_at, set_by_kind, set_by_user, set_by_token)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (owner_type, owner_key, secret_name) DO UPDATE SET sealed = excluded.sealed, set_at = excluded.set_at,
    set_by_kind = excluded.set_by_kind, set_by_user = excluded.set_by_user, set_by_token = excluded.set_by_token`,
		reg.OwnerBankApplication, id, bankapps.SecretName, sealed, store.Timestamp{Time: now}, kind, user, token)
	return err
}

// actorColumns is who set a secret, as the set_by columns keep it.
func actorColumns(a audit.Actor) (kind string, user, token any) {
	switch a.Kind {
	case audit.ActorUser:
		return "user", a.UserID, nil
	case audit.ActorToken:
		return "token", a.UserID, a.TokenID
	}
	return "system", nil, nil
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// Create implements [bankapps.Store].
func (s *Store) Create(ctx context.Context, app bankapps.Application, sealedKey string, events []audit.Event) (bankapps.Stored, error) {
	if len(events) == 0 {
		return bankapps.Stored{}, errors.New("bankapps: a create needs an audit event")
	}
	var out bankapps.Stored
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		now := s.now().UTC()
		app.Version, app.CreatedAt, app.UpdatedAt = 1, now, now
		if taken, err := nameStored(ctx, tx, app.Name); err != nil {
			return err
		} else if taken {
			return bankapps.ErrNameTaken
		}
		adopted, err := adopt(ctx, tx, app, events[0].Actor)
		if err != nil {
			return err
		}
		events = append(slices.Clone(events), adopted...)
		_, err = tx.ExecContext(ctx, "INSERT INTO bank_applications ("+columns+") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			app.ID, app.Name, app.Provider, string(app.Mode), string(app.Environment), app.AppID, nullable(app.BaseURL), boolInt(app.Enabled),
			app.PublicKeySHA256, app.Version, store.Timestamp{Time: now}, store.Timestamp{Time: now})
		if err != nil {
			if strings.Contains(err.Error(), "UNIQUE constraint failed: bank_applications.name") {
				return bankapps.ErrNameTaken
			}
			return err
		}
		if err := setKey(ctx, tx, app.ID, sealedKey, now, events[0].Actor); err != nil {
			return err
		}
		if err := s.writeEvents(ctx, tx, app.ID, now, events); err != nil {
			return err
		}
		out = bankapps.Stored{Application: app, SealedKey: sealedKey, KeySetAt: now}
		return nil
	})
	return out, err
}

// Update implements [bankapps.Store].
func (s *Store) Update(ctx context.Context, name string, expected int64, decide func(cur bankapps.Stored, connections int) (bankapps.Change, error)) (bankapps.Stored, error) {
	var out bankapps.Stored
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := get(ctx, tx, name)
		if err != nil {
			return err
		}
		if cur.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: cur.Version}
		}
		n, err := connections(ctx, tx, name)
		if err != nil {
			return err
		}
		ch, err := decide(cur, n)
		if err != nil {
			return err
		}
		if len(ch.Events) == 0 {
			out = cur
			return nil
		}
		now := s.now().UTC()
		next := ch.Application
		next.ID, next.CreatedAt, next.UpdatedAt = cur.ID, cur.CreatedAt, now
		if next.Name != cur.Name {
			if taken, err := nameStored(ctx, tx, next.Name); err != nil {
				return err
			} else if taken {
				return bankapps.ErrNameTaken
			}
			adopted, err := adopt(ctx, tx, next, ch.Events[0].Actor)
			if err != nil {
				return err
			}
			ch.Events = append(slices.Clone(ch.Events), adopted...)
		}
		next.Version, err = store.UpdateVersioned(ctx, tx, "bank_applications",
			"name = ?, mode = ?, environment = ?, app_id = ?, base_url = ?, enabled = ?, public_key_sha256 = ?, updated_at = ?", cur.ID, cur.Version,
			next.Name, string(next.Mode), string(next.Environment), next.AppID, nullable(next.BaseURL), boolInt(next.Enabled), next.PublicKeySHA256,
			store.Timestamp{Time: now})
		if err != nil {
			if strings.Contains(err.Error(), "UNIQUE constraint failed: bank_applications.name") {
				return bankapps.ErrNameTaken
			}
			return err
		}
		out = bankapps.Stored{Application: next, SealedKey: cur.SealedKey, KeySetAt: cur.KeySetAt}
		if ch.SealedKey != nil {
			if err := setKey(ctx, tx, cur.ID, *ch.SealedKey, now, ch.Events[0].Actor); err != nil {
				return err
			}
			out.SealedKey, out.KeySetAt = *ch.SealedKey, now
		}
		return s.writeEvents(ctx, tx, cur.ID, now, ch.Events)
	})
	return out, err
}

// GetByID implements [bankapps.Store].
func (s *Store) GetByID(ctx context.Context, id string) (bankapps.Stored, error) {
	var out bankapps.Stored
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = getByID(ctx, tx, id)
		return err
	})
	return out, err
}

// ConnectionsDiffering implements [bankapps.Store].
func (s *Store) ConnectionsDiffering(ctx context.Context, app bankapps.Application) (int, error) {
	var n int
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		n, err = differing(ctx, tx, app)
		return err
	})
	return n, err
}

// ConnectionsRecording implements [bankapps.Store].
func (s *Store) ConnectionsRecording(ctx context.Context, name string) (int, error) {
	var n int
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		n, err = connections(ctx, tx, name)
		return err
	})
	return n, err
}

// Delete implements [bankapps.Store].
func (s *Store) Delete(ctx context.Context, name string, expected int64, decide func(cur bankapps.Stored) ([]audit.Event, error)) error {
	return s.delete(ctx, func(ctx context.Context, tx *sql.Tx) (bankapps.Stored, error) { return get(ctx, tx, name) }, func(ctx context.Context, tx *sql.Tx, cur bankapps.Stored) (int, error) {
		return connections(ctx, tx, cur.Name)
	}, expected, decide)
}

// DeleteByID implements [bankapps.Store].
func (s *Store) DeleteByID(ctx context.Context, id string, expected int64, slotMode banking.Mode, slotEnv banking.Environment, decide func(cur bankapps.Stored) ([]audit.Event, error)) error {
	return s.delete(ctx, func(ctx context.Context, tx *sql.Tx) (bankapps.Stored, error) { return getByID(ctx, tx, id) },
		func(ctx context.Context, tx *sql.Tx, cur bankapps.Stored) (int, error) {
			var n int
			err := tx.QueryRowContext(ctx, "SELECT count(*) FROM bank_connections WHERE application = ? AND mode = ? AND environment = ? AND NOT (mode = ? AND environment = ?)",
				cur.Name, string(cur.Mode), string(cur.Environment), string(slotMode), string(slotEnv)).Scan(&n)
			return n, err
		}, expected, decide)
}

// delete removes the row find returns. It refuses with ErrInUse while inUse
// counts a connection as the row's own: all that record the name for Delete,
// only those the slot does not own for DeleteByID.
func (s *Store) delete(ctx context.Context, find func(context.Context, *sql.Tx) (bankapps.Stored, error), inUse func(context.Context, *sql.Tx, bankapps.Stored) (int, error), expected int64, decide func(cur bankapps.Stored) ([]audit.Event, error)) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := find(ctx, tx)
		if err != nil {
			return err
		}
		if cur.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: cur.Version}
		}
		n, err := inUse(ctx, tx, cur)
		if err != nil {
			return err
		}
		if n > 0 {
			return bankapps.ErrInUse
		}
		events, err := decide(cur)
		if err != nil {
			return err
		}
		if len(events) == 0 {
			return errors.New("bankapps: a delete needs an audit event")
		}
		if err := store.DeleteVersioned(ctx, tx, "bank_applications", cur.ID, cur.Version); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM integration_secrets WHERE owner_type = ? AND owner_key = ?", reg.OwnerBankApplication, cur.ID); err != nil {
			return err
		}
		return s.writeEvents(ctx, tx, cur.ID, s.now().UTC(), events)
	})
}
