// Package sorting persists how transactions are sorted (task B, ADR-0122 and
// ADR-0123) in the tables of migration 0049_sorting: the person's rules, the
// runs of rules and of the assistant with each value they changed, and the
// assistant's consent, sessions and answers.
//
// A value is written in the same transaction as its record in
// sorting_changes, so what a run did can always be undone. What may be
// written is decided there again with [organisation.CanReplace]: a person's
// value is never replaced. No bank fact is ever written.
package sorting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

// Store keeps rules, runs and the assistant's records on a [store.DB].
type Store struct {
	db        *store.DB
	audit     store.AuditWriter
	now       func() time.Time
	newID     func() string
	merchants *merchantstore.Store
	org       *orgstore.Store
	threshold merchants.Confidence
	zone      calendar.ZoneFunc
}

// New returns a Store. aw records audit events and is required; now and newID
// default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("sorting.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID, threshold: merchants.DefaultThreshold,
		merchants: merchantstore.New(db, aw, now), org: orgstore.New(db, aw, now, newID)}
}

// WithZoneFunc returns a copy that counts days and months in the zone f
// returns; UTC without one.
func (s *Store) WithZoneFunc(f calendar.ZoneFunc) *Store {
	c := *s
	c.zone = f
	return &c
}

func (s *Store) time() time.Time { return s.now().UTC() }

func ts(t time.Time) store.Timestamp { return store.Timestamp{Time: t} }

func timePtr(t sql.Null[store.Timestamp]) *time.Time {
	if !t.Valid {
		return nil
	}
	return &t.V.Time
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// who returns how an actor is stored.
func who(actor audit.Actor) (kind string, user any, via string) {
	switch actor.Kind {
	case audit.ActorUser, audit.ActorToken:
		return string(actor.Kind), nullable(actor.UserID), string(actor.Channel())
	}
	return string(audit.ActorSystem), nil, string(audit.ViaSystem)
}

func actorOf(kind string, user sql.Null[string], via string) audit.Actor {
	return audit.Actor{Kind: audit.ActorKind(kind), UserID: user.V, Via: audit.Via(via)}
}

func (s *Store) event(ctx context.Context, tx *sql.Tx, a audit.Action, actor audit.Actor, target, id string, at time.Time, details map[string]string) error {
	_, _, via := who(actor)
	if details == nil {
		details = map[string]string{}
	}
	details["via"] = via
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: a, Actor: actor, TargetType: target, TargetID: id, At: at, Details: details})
}

func jsonIDs(ids []string) (string, error) {
	if ids == nil {
		ids = []string{}
	}
	b, err := json.Marshal(ids)
	return string(b), err
}

func count(ctx context.Context, tx *sql.Tx, q string, args ...any) (int, error) {
	var n int
	err := tx.QueryRowContext(ctx, q, args...).Scan(&n)
	return n, err
}

// each runs f for every row of a query.
func each(ctx context.Context, tx *sql.Tx, f func(scan func(...any) error) error, q string, args ...any) error {
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := f(rows.Scan); err != nil {
			return err
		}
	}
	return rows.Err()
}

func texts(ctx context.Context, tx *sql.Tx, q string, args ...any) ([]string, error) {
	var out []string
	err := each(ctx, tx, func(scan func(...any) error) error {
		var v string
		if err := scan(&v); err != nil {
			return err
		}
		out = append(out, v)
		return nil
	}, q, args...)
	return out, err
}

func isUnique(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func noRows(err error) bool { return errors.Is(err, sql.ErrNoRows) }
