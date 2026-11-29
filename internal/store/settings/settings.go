// Package settings persists the stored settings layer (ADR-0066) in the
// setting_groups table of migration 0033_setting_groups, and the sealed
// integration secrets in integration_secrets (migration 0034). It implements
// [settings.Store]: one row per settings group, inserted on the group's first
// write with version 2 (the API synthesises version 1 until then), changed only
// under optimistic concurrency, and audited in the same transaction. Secrets
// arrive sealed: this package never sees a plain value.
package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var (
	_ settings.Store       = (*Store)(nil)
	_ settings.SecretStore = (*Store)(nil)
	_ settings.StampStore  = (*Store)(nil)
)

// TargetType is the audit target type of a settings write; the target ID is
// the group name.
const TargetType = "setting_group"

// Store keeps setting groups on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
	newID func() string
}

// New returns a Store. aw records every write and is required; now and newID
// default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("settings.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID}
}

const columns = "id, name, stored, version, created_at, updated_at"

type row struct {
	id string
	settings.Stored
}

func scan(r interface{ Scan(...any) error }) (row, error) {
	var (
		out        row
		stored     string
		created, u store.Timestamp
	)
	if err := r.Scan(&out.id, &out.Name, &stored, &out.Version, &created, &u); err != nil {
		return row{}, err
	}
	if err := json.Unmarshal([]byte(stored), &out.Values); err != nil {
		return row{}, fmt.Errorf("settings: stored document of group %s is not a JSON object", out.Name)
	}
	if out.Values == nil {
		out.Values = map[string]json.RawMessage{}
	}
	out.Exists, out.CreatedAt, out.UpdatedAt = true, created.Time, u.Time
	return out, nil
}

// Groups returns every stored row, ordered by name.
func (s *Store) Groups(ctx context.Context) ([]settings.Stored, error) {
	var out []settings.Stored
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = readGroups(ctx, tx)
		return err
	})
	return out, err
}

// ReadGroups returns every stored row through a plain read-only connection
// (see [store.OpenReadOnly]), for diagnostics that must not lock or migrate
// the database.
func ReadGroups(ctx context.Context, db *sql.DB) ([]settings.Stored, error) {
	return readGroups(ctx, db)
}

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func readGroups(ctx context.Context, q querier) ([]settings.Stored, error) {
	rows, err := q.QueryContext(ctx, "SELECT "+columns+" FROM setting_groups ORDER BY name")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []settings.Stored
	for rows.Next() {
		r, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r.Stored)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	_ = rows.Close()
	for i := range out {
		if out[i].Secrets, err = groupSecrets(ctx, q, out[i].Name); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// groupSecrets returns the sealed secrets of a settings group.
func groupSecrets(ctx context.Context, q querier, group string) (map[string]settings.SealedSecret, error) {
	out := map[string]settings.SealedSecret{}
	g, ok := settings.Lookup(group)
	if !ok {
		return out, nil
	}
	ot, key := g.SecretOwner()
	rows, err := q.QueryContext(ctx, "SELECT secret_name, sealed, set_at FROM integration_secrets WHERE owner_type = ? AND owner_key = ? ORDER BY secret_name", ot, key)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var (
			name, sealed string
			at           store.Timestamp
		)
		if err := rows.Scan(&name, &sealed, &at); err != nil {
			return nil, err
		}
		out[name] = settings.SealedSecret{Sealed: sealed, SetAt: at.Time}
	}
	return out, rows.Err()
}

func get(ctx context.Context, tx *sql.Tx, name string) (row, error) {
	r, err := scan(tx.QueryRowContext(ctx, "SELECT "+columns+" FROM setting_groups WHERE name = ?", name))
	if errors.Is(err, sql.ErrNoRows) {
		r, err = row{Stored: settings.Stored{Name: name, Version: 1, Values: map[string]json.RawMessage{}}}, nil
	}
	if err != nil {
		return row{}, err
	}
	r.Secrets, err = groupSecrets(ctx, tx, name)
	return r, err
}

// Write implements [settings.Store].
func (s *Store) Write(ctx context.Context, group string, expected int64, decide func(cur settings.Stored) (settings.Change, error)) (settings.Stored, error) {
	if !settings.NamePattern.MatchString(group) {
		return settings.Stored{}, fmt.Errorf("settings: invalid group name")
	}
	var out settings.Stored
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := get(ctx, tx, group)
		if err != nil {
			return err
		}
		if cur.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: cur.Version}
		}
		ch, err := decide(cur.Stored)
		if err != nil {
			return err
		}
		if len(ch.Events) == 0 {
			out = cur.Stored
			return nil
		}
		values := ch.Values
		if values == nil {
			values = map[string]json.RawMessage{}
		}
		doc, err := json.Marshal(values) // sorted keys: the stored text is stable
		if err != nil {
			return err
		}
		now := s.now().UTC()
		next := cur
		next.Values, next.UpdatedAt, next.Exists = values, now, true
		if !cur.Exists {
			// Insert on first write (ADR-0066 point 9): the synthesised
			// representation was version 1, so the row starts at 2. A
			// concurrent first write loses on the unique name.
			next.id, next.CreatedAt, next.Version = s.newID(), now, 2
			_, err = tx.ExecContext(ctx, "INSERT INTO setting_groups ("+columns+") VALUES (?, ?, ?, ?, ?, ?)",
				next.id, group, string(doc), next.Version, store.Timestamp{Time: now}, store.Timestamp{Time: now})
			if err != nil {
				if strings.Contains(err.Error(), "UNIQUE constraint failed") {
					return &resource.VersionConflictError{Expected: expected, Current: 2}
				}
				return err
			}
		} else {
			next.Version, err = store.UpdateVersioned(ctx, tx, "setting_groups", "stored = ?, updated_at = ?", cur.id, cur.Version,
				string(doc), store.Timestamp{Time: now})
			if err != nil {
				return err
			}
		}
		if len(ch.CredentialKeys) > 0 {
			// Internal bookkeeping in the settings table, never part of a
			// representation: when the credentials last changed and which.
			if _, err := tx.ExecContext(ctx, "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)"+
				" ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
				stampKey(group), strings.Join(ch.CredentialKeys, ","), store.Timestamp{Time: now}); err != nil {
				return err
			}
		}
		next.Secrets, err = writeSecrets(ctx, tx, group, cur.Secrets, ch.Secrets, ch.Events[0].Actor, now)
		if err != nil {
			return err
		}
		for _, e := range ch.Events {
			ev := e
			// An event keeps its own target when it names one (S3: a
			// reclassification is audited against what it reclassifies).
			if ev.TargetType == "" {
				ev.TargetType, ev.TargetID = TargetType, group
			}
			ev.At = now
			if err := s.audit.WriteAudit(ctx, tx, ev); err != nil {
				return err
			}
		}
		out = next.Stored
		return nil
	})
	if err != nil {
		return settings.Stored{}, err
	}
	return out, nil
}

// stampKey is the key of a group's credential stamp in the settings table.
func stampKey(group string) string { return "credentials_changed:" + group }

// CredentialStamp implements [settings.StampStore].
func (s *Store) CredentialStamp(ctx context.Context, group string) (settings.CredentialStamp, error) {
	var out settings.CredentialStamp
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var (
			keys string
			at   store.Timestamp
		)
		err := tx.QueryRowContext(ctx, "SELECT value, updated_at FROM settings WHERE key = ?", stampKey(group)).Scan(&keys, &at)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		out = settings.CredentialStamp{At: at.Time, Keys: strings.Split(keys, ",")}
		return nil
	})
	return out, err
}

// writeSecrets sets or clears the group's secrets named in changes and returns
// the group's secrets after the change.
func writeSecrets(ctx context.Context, tx *sql.Tx, group string, cur map[string]settings.SealedSecret, changes map[string]*string,
	by audit.Actor, now time.Time) (map[string]settings.SealedSecret, error) {
	out := make(map[string]settings.SealedSecret, len(cur)+len(changes))
	for k, v := range cur {
		out[k] = v
	}
	if len(changes) == 0 {
		return out, nil
	}
	g, ok := settings.Lookup(group)
	if !ok {
		return nil, settings.ErrUnknownGroup
	}
	ot, key := g.SecretOwner()
	kind, user, token := actorColumns(by)
	for _, name := range sortedNames(changes) {
		m, ok := g.Member(name)
		if !ok || !m.Secret {
			return nil, fmt.Errorf("settings: %s is not a secret of group %s", name, group)
		}
		sealed := changes[name]
		if sealed == nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM integration_secrets WHERE owner_type = ? AND owner_key = ? AND secret_name = ?", ot, key, name); err != nil {
				return nil, err
			}
			delete(out, name)
			continue
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO integration_secrets (owner_type, owner_key, secret_name, sealed, set_at, set_by_kind, set_by_user, set_by_token)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (owner_type, owner_key, secret_name) DO UPDATE SET sealed = excluded.sealed, set_at = excluded.set_at,
    set_by_kind = excluded.set_by_kind, set_by_user = excluded.set_by_user, set_by_token = excluded.set_by_token`,
			ot, key, name, *sealed, store.Timestamp{Time: now}, kind, user, token)
		if err != nil {
			return nil, err
		}
		out[name] = settings.SealedSecret{Sealed: *sealed, SetAt: now}
	}
	return out, nil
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

func sortedNames[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// ResealTargetType and ResealTargetID are the audit target of a reseal: it
// covers every integration secret.
const (
	ResealTargetType = "integration_secrets"
	ResealTargetID   = "all"
)

// Reseal implements [settings.SecretStore].
func (s *Store) Reseal(ctx context.Context, decide func(rows []settings.SealedRow) ([]settings.SealedRow, *audit.Event, error)) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT owner_type, owner_key, secret_name, sealed FROM integration_secrets ORDER BY owner_type, owner_key, secret_name")
		if err != nil {
			return err
		}
		var all []settings.SealedRow
		for rows.Next() {
			var r settings.SealedRow
			if err := rows.Scan(&r.OwnerType, &r.OwnerKey, &r.Name, &r.Sealed); err != nil {
				_ = rows.Close()
				return err
			}
			all = append(all, r)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		updates, ev, err := decide(all)
		if err != nil || len(updates) == 0 {
			return err
		}
		for _, u := range updates {
			res, err := tx.ExecContext(ctx, "UPDATE integration_secrets SET sealed = ? WHERE owner_type = ? AND owner_key = ? AND secret_name = ?",
				u.Sealed, u.OwnerType, u.OwnerKey, u.Name)
			if err != nil {
				return err
			}
			if n, err := res.RowsAffected(); err != nil || n != 1 {
				return fmt.Errorf("settings: reseal of %s changed %d rows", u.SecretRef, n)
			}
		}
		if ev == nil {
			return errors.New("settings: a reseal needs an audit event")
		}
		e := *ev
		e.TargetType, e.TargetID, e.At = ResealTargetType, ResealTargetID, s.now().UTC()
		return s.audit.WriteAudit(ctx, tx, e)
	})
}
