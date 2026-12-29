package sorting

import (
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

const consentTarget = "assistant_consent"

func consentTx(ctx context.Context, tx *sql.Tx) (*sorting.Consent, error) {
	var c sorting.Consent
	var fields, kind, via string
	var user sql.Null[string]
	var at store.Timestamp
	err := tx.QueryRowContext(ctx, "SELECT id, fields, text_version, granted_by_kind, granted_by_user, granted_by_via, granted_at FROM assistant_consents WHERE revoked_at IS NULL").
		Scan(&c.ID, &fields, &c.TextVersion, &kind, &user, &via, &at)
	if noRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	c.GrantedBy, c.GrantedAt = actorOf(kind, user, via), at.Time
	return &c, json.Unmarshal([]byte(fields), &c.Fields)
}

// Consent returns the consent in force, or nil.
func (s *Store) Consent(ctx context.Context) (*sorting.Consent, error) {
	var out *sorting.Consent
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = consentTx(ctx, tx)
		return err
	})
	return out, err
}

// Grant records a consent. An earlier one ends with it.
func (s *Store) Grant(ctx context.Context, actor audit.Actor, fields []string, textVersion int) (*sorting.Consent, error) {
	at := s.time()
	id := s.newID()
	list, err := jsonIDs(fields)
	if err != nil {
		return nil, err
	}
	var out *sorting.Consent
	err = s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := s.revoke(ctx, tx, actor, at); err != nil {
			return err
		}
		kind, user, via := who(actor)
		if _, err := tx.ExecContext(ctx, "INSERT INTO assistant_consents (id, fields, text_version, granted_by_kind, granted_by_user, granted_by_via, granted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			id, list, textVersion, kind, user, via, ts(at)); err != nil {
			return err
		}
		if err := s.event(ctx, tx, audit.AssistantConsentGranted, actor, consentTarget, id, at,
			map[string]string{"fields": strconv.Itoa(len(fields)), "text_version": strconv.Itoa(textVersion)}); err != nil {
			return err
		}
		out, err = consentTx(ctx, tx)
		return err
	})
	return out, err
}

func (s *Store) revoke(ctx context.Context, tx *sql.Tx, actor audit.Actor, at time.Time) (bool, error) {
	kind, user, via := who(actor)
	var id string
	err := tx.QueryRowContext(ctx, "UPDATE assistant_consents SET revoked_by_kind = ?, revoked_by_user = ?, revoked_by_via = ?, revoked_at = ? WHERE revoked_at IS NULL RETURNING id", kind, user, via, ts(at)).Scan(&id)
	if noRows(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, s.event(ctx, tx, audit.AssistantConsentRevoked, actor, consentTarget, id, at, nil)
}

// Revoke ends the consent, or is [resource.ErrNotFound] without one. A session
// that runs can save nothing from then on.
func (s *Store) Revoke(ctx context.Context, actor audit.Actor) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		done, err := s.revoke(ctx, tx, actor, s.time())
		if err == nil && !done {
			err = resource.ErrNotFound
		}
		return err
	})
}
