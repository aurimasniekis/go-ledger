// Package users persists user accounts (task A1, ADR-0021) in the table of
// migration 0006_users. It implements [users.Store]: every write runs in one
// transaction that checks the last-administrator invariant and records its
// audit events through a [store.AuditWriter].
package users

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// Store implements [users.Store] on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
	newID func() string
}

var _ users.Store = (*Store)(nil)

// New returns a Store. aw records audit events and is required; now and newID
// default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("users.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID}
}

const table = "users"

const columns = "id, username, display_name, role, disabled, disabled_at, version, created_at, updated_at"

type querier interface {
	QueryRowContext(ctx context.Context, q string, args ...any) *sql.Row
}

func scan(row interface{ Scan(...any) error }) (users.User, error) {
	var u users.User
	var role string
	var disabledAt sql.NullString
	var created, updated store.Timestamp
	if err := row.Scan(&u.ID, &u.Username, &u.DisplayName, &role, &u.Disabled, &disabledAt, &u.Version, &created, &updated); err != nil {
		return users.User{}, err
	}
	u.Role = authz.Role(role)
	u.CreatedAt, u.UpdatedAt = created.Time, updated.Time
	if disabledAt.Valid {
		t, err := store.ParseTime(disabledAt.String)
		if err != nil {
			return users.User{}, err
		}
		u.DisabledAt = &t
	}
	return u, nil
}

func get(ctx context.Context, q querier, id string) (users.User, error) {
	u, err := scan(q.QueryRowContext(ctx, "SELECT "+columns+" FROM "+table+" WHERE id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return users.User{}, resource.ErrNotFound
	}
	return u, err
}

func usernameTaken(ctx context.Context, tx *sql.Tx, username, exceptID string) (bool, error) {
	var n int
	err := tx.QueryRowContext(ctx, "SELECT count(*) FROM "+table+" WHERE username = ? AND id <> ?", username, exceptID).Scan(&n)
	return n > 0, err
}

// Create inserts a user at version 1 and records user.created.
func (s *Store) Create(ctx context.Context, actor audit.Actor, n users.New) (users.User, error) {
	if err := n.Validate(); err != nil {
		return users.User{}, err
	}
	now := s.now().UTC()
	u := users.User{ID: s.newID(), Username: n.Username, DisplayName: n.DisplayName, Role: n.Role, Version: 1, CreatedAt: now, UpdatedAt: now}
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		taken, err := usernameTaken(ctx, tx, u.Username, u.ID)
		if err != nil {
			return err
		}
		if taken {
			return users.ErrUsernameTaken
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO "+table+" (id, username, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
			u.ID, u.Username, u.DisplayName, string(u.Role), store.Timestamp{Time: now}, store.Timestamp{Time: now}); err != nil {
			return err
		}
		return s.audit.WriteAudit(ctx, tx, users.CreatedEvent(actor, u, now))
	})
	if err != nil {
		return users.User{}, err
	}
	return u, nil
}

// securityQuery derives [users.Security] from recorded data only: an active
// TOTP secret (user_totp.secret, migration 0013), an OIDC link (oidc_links,
// 0015), the latest successful sign-in in the append-only audit log (by its
// target index; a sign-in is recorded with the session it starts) and when the
// current password was set (user_passwords.changed_at, 0010, written only by
// setting a password: a rehash keeps it).
const securityQuery = `SELECT u.id,
    EXISTS (SELECT 1 FROM user_totp t WHERE t.user_id = u.id AND t.secret IS NOT NULL),
    EXISTS (SELECT 1 FROM oidc_links l WHERE l.user_id = u.id),
    (SELECT a.occurred_at FROM audit_log a WHERE a.target_type = 'user' AND a.target_id = u.id AND a.action = ? ORDER BY a.seq DESC LIMIT 1),
    (SELECT p.changed_at FROM user_passwords p WHERE p.user_id = u.id)
FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`

// Security returns the sign-in security of the users ids (see
// [users.Security]); an unknown ID has no entry.
func (s *Store) Security(ctx context.Context, ids []string) (map[string]users.Security, error) {
	out := make(map[string]users.Security, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, securityQuery, string(audit.SignInSucceeded), string(list))
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id string
			var sec users.Security
			var signIn, changed sql.NullString
			if err := rows.Scan(&id, &sec.TwoFactorEnabled, &sec.SSOLinked, &signIn, &changed); err != nil {
				return err
			}
			if sec.LastSignInAt, err = nullTime(signIn); err != nil {
				return err
			}
			if sec.PasswordChangedAt, err = nullTime(changed); err != nil {
				return err
			}
			out[id] = sec
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// PasswordChangedAt reads the one member of [Store.Security] that GET /me
// shows, without the rest of it.
func (s *Store) PasswordChangedAt(ctx context.Context, id string) (*time.Time, error) {
	var changed sql.NullString
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, "SELECT changed_at FROM user_passwords WHERE user_id = ?", id).Scan(&changed)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return nullTime(changed)
}

func nullTime(v sql.NullString) (*time.Time, error) {
	if !v.Valid {
		return nil, nil
	}
	t, err := store.ParseTime(v.String)
	if err != nil {
		return nil, err
	}
	t = t.UTC()
	return &t, nil
}

// RootAccountID returns the ID of the root account (decision D25,
// ADR-0029): the first user created on this database, the earliest
// created_at, ties broken by insertion order. On a fresh database that is the
// owner the bootstrap command made (ledger token create --create, or ledger
// auth set-password --create). Users are never deleted, so the root account
// never changes, and it stays the root account while disabled or demoted. It
// returns resource.ErrNotFound when there are no users.
func (s *Store) RootAccountID(ctx context.Context) (string, error) {
	var id string
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT id FROM "+table+" ORDER BY created_at, rowid LIMIT 1").Scan(&id)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", resource.ErrNotFound
	}
	return id, err
}

// Get returns one user or resource.ErrNotFound.
func (s *Store) Get(ctx context.Context, id string) (users.User, error) {
	var u users.User
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		u, err = get(ctx, tx, id)
		return err
	})
	return u, err
}

// List returns up to f.Limit+1 users after f.After in ID order.
func (s *Store) List(ctx context.Context, f users.ListFilter) ([]users.User, error) {
	where := []string{"id > ?"}
	args := []any{f.After}
	if len(f.Roles) > 0 {
		where = append(where, "role IN (?"+strings.Repeat(", ?", len(f.Roles)-1)+")")
		for _, r := range f.Roles {
			args = append(args, string(r))
		}
	}
	if f.Disabled != nil {
		where = append(where, "disabled = ?")
		args = append(args, *f.Disabled)
	}
	if f.UsernamePrefix != "" {
		where = append(where, "substr(username, 1, length(?)) = ?")
		args = append(args, f.UsernamePrefix, f.UsernamePrefix)
	}
	args = append(args, f.Limit+1)
	var out []users.User
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM "+table+" WHERE "+strings.Join(where, " AND ")+" ORDER BY id LIMIT ?", args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			u, err := scan(rows)
			if err != nil {
				return err
			}
			out = append(out, u)
		}
		return rows.Err()
	})
	return out, err
}

// Update applies p when the user still has version expected, keeps at least
// one active administrator and records one audit event per kind of change.
func (s *Store) Update(ctx context.Context, actor audit.Actor, id string, expected int64, p users.Patch) (users.User, error) {
	if err := p.Validate(); err != nil {
		return users.User{}, err
	}
	var out users.User
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		before, err := get(ctx, tx, id)
		if err != nil {
			return err
		}
		if before.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: before.Version}
		}
		after := p.Apply(before)
		if sameUser(before, after) {
			// Nothing changes: no write, no version bump, no audit event.
			out = before
			return nil
		}
		if before.ActiveAdministrator() && !after.ActiveAdministrator() {
			var others int
			if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM "+table+" WHERE role = ? AND disabled = 0 AND id <> ?",
				string(authz.RoleAdministrator), id).Scan(&others); err != nil {
				return err
			}
			if err := users.CheckLastAdministrator(before, after, others); err != nil {
				return err
			}
		}
		if after.Username != before.Username {
			taken, err := usernameTaken(ctx, tx, after.Username, id)
			if err != nil {
				return err
			}
			if taken {
				return users.ErrUsernameTaken
			}
		}
		now := s.now().UTC()
		var disabledAt any
		switch {
		case after.Disabled && !before.Disabled:
			disabledAt = store.Timestamp{Time: now}
		case after.Disabled:
			disabledAt = before.DisabledAt.UTC().Format(store.TimeLayout)
		}
		set := "username = ?, display_name = ?, role = ?, disabled = ?, disabled_at = ?, updated_at = ?"
		if _, err := store.UpdateVersioned(ctx, tx, table, set, id, expected,
			after.Username, after.DisplayName, string(after.Role), after.Disabled, disabledAt, store.Timestamp{Time: now}); err != nil {
			return err
		}
		for _, e := range users.ChangeEvents(actor, before, after, now) {
			if err := s.audit.WriteAudit(ctx, tx, e); err != nil {
				return err
			}
		}
		out, err = get(ctx, tx, id)
		return err
	})
	return out, err
}

// sameUser reports whether a and b hold the same editable fields.
func sameUser(a, b users.User) bool {
	same := a.Username == b.Username && a.Role == b.Role && a.Disabled == b.Disabled
	if a.DisplayName == nil || b.DisplayName == nil {
		return same && a.DisplayName == b.DisplayName
	}
	return same && *a.DisplayName == *b.DisplayName
}

// CheckVersion returns the user when it still has version expected.
func (s *Store) CheckVersion(ctx context.Context, id string, expected int64) (users.User, error) {
	u, err := s.Get(ctx, id)
	if err != nil {
		return users.User{}, err
	}
	if u.Version != expected {
		return users.User{}, &resource.VersionConflictError{Expected: expected, Current: u.Version}
	}
	return u, nil
}

// Principal returns the principal of an enabled user with its current role.
func (s *Store) Principal(ctx context.Context, id string) (authz.Principal, error) {
	u, err := s.Get(ctx, id)
	if err != nil {
		return authz.Principal{}, err
	}
	if u.Disabled {
		return authz.Principal{}, users.ErrDisabled
	}
	return authz.UserPrincipal(u.ID, u.Role), nil
}
