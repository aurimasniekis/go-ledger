package presentation

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/logos"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var _ logos.Store = (*Store)(nil)

// Logo implements [logos.Store].
func (s *Store) Logo(ctx context.Context, merchantID string) (logos.Logo, error) {
	l := logos.Logo{MerchantID: merchantID}
	var at store.Timestamp
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT status, domain, source, image, coalesce(sha256, ''), coalesce(provider_etag, ''), checked_at FROM merchant_logos WHERE merchant_id = ?", merchantID).
			Scan(&l.Status, &l.Domain, &l.Source, &l.Image, &l.SHA256, &l.ETag, &at)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return logos.Logo{}, resource.ErrNotFound
	}
	l.CheckedAt = at.Time
	return l, err
}

// LogoVersions returns the picture's version for each merchant in ids that has
// one, in one query. The version is part of the picture's address, so a browser
// may keep it.
func (s *Store) LogoVersions(ctx context.Context, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT merchant_id, substr(sha256, 1, 16) FROM merchant_logos WHERE status = 'stored' AND merchant_id IN (SELECT value FROM json_each(?))", list)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id, v string
			if err := rows.Scan(&id, &v); err != nil {
				return err
			}
			out[id] = v
		}
		return rows.Err()
	})
	return out, err
}

const wantedSelect = "SELECT m.id, coalesce(m.domain, ''), CASE WHEN l.status = 'stored' AND l.domain = m.domain THEN coalesce(l.provider_etag, '') ELSE '' END" +
	" FROM merchants m LEFT JOIN merchant_logos l ON l.merchant_id = m.id "

// Due implements [logos.Store].
func (s *Store) Due(ctx context.Context, checked, failed time.Time, limit int) ([]logos.Wanted, error) {
	var out []logos.Wanted
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, wantedSelect+"WHERE m.domain IS NOT NULL AND m.archived_at IS NULL AND (l.merchant_id IS NULL OR l.domain <> m.domain"+
			" OR (l.status IN ('stored', 'none') AND l.checked_at < ?) OR (l.status = 'failed' AND l.checked_at < ?))"+
			" ORDER BY l.checked_at IS NOT NULL, l.checked_at, m.id LIMIT ?", store.Timestamp{Time: checked}, store.Timestamp{Time: failed}, limit)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var w logos.Wanted
			if err := rows.Scan(&w.MerchantID, &w.Domain, &w.ETag); err != nil {
				return err
			}
			out = append(out, w)
		}
		return rows.Err()
	})
	return out, err
}

// Want implements [logos.Store].
func (s *Store) Want(ctx context.Context, merchantID string) (logos.Wanted, error) {
	var w logos.Wanted
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, wantedSelect+"WHERE m.id = ?", merchantID).Scan(&w.MerchantID, &w.Domain, &w.ETag)
	})
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return w, resource.ErrNotFound
	case err == nil && w.Domain == "":
		return w, logos.ErrNoDomain
	}
	return w, err
}

// Save implements [logos.Store].
func (s *Store) Save(ctx context.Context, l logos.Logo) error {
	var img, sum, etag any
	if l.Status == logos.StatusStored {
		h := sha256.Sum256(l.Image)
		img, sum = l.Image, hex.EncodeToString(h[:])
		if l.ETag != "" {
			etag = l.ETag
		}
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		// The picture of the same website survives a failed look.
		if l.Status == logos.StatusFailed {
			res, err := tx.ExecContext(ctx, "UPDATE merchant_logos SET checked_at = ? WHERE merchant_id = ? AND status = 'stored' AND domain = ?",
				store.Timestamp{Time: logos.RetryStored(l.CheckedAt)}, l.MerchantID, l.Domain)
			if err != nil {
				return err
			}
			if n, err := res.RowsAffected(); err != nil || n > 0 {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO merchant_logos (merchant_id, status, domain, source, image, sha256, provider_etag, checked_at)"+
			" SELECT id, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM merchants WHERE id = ?1 AND domain = ?3"+
			" ON CONFLICT (merchant_id) DO UPDATE SET status = excluded.status, domain = excluded.domain, source = excluded.source, image = excluded.image,"+
			" sha256 = excluded.sha256, provider_etag = excluded.provider_etag, checked_at = excluded.checked_at",
			l.MerchantID, string(l.Status), l.Domain, l.Source, img, sum, etag, store.Timestamp{Time: l.CheckedAt})
		return err
	})
}

// Touch implements [logos.Store].
func (s *Store) Touch(ctx context.Context, merchantID string, at time.Time) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE merchant_logos SET checked_at = ? WHERE merchant_id = ?", store.Timestamp{Time: at}, merchantID)
		return err
	})
}

func (s *Store) logoEvent(ctx context.Context, tx *sql.Tx, action audit.Action, actor audit.Actor, id string) error {
	_, _, via := storedActor(actor)
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: action, Actor: actor, TargetType: "merchant", TargetID: id, At: s.now().UTC(), Details: map[string]string{"via": via}})
}

// Remove implements [logos.Store].
func (s *Store) Remove(ctx context.Context, actor audit.Actor, merchantID string) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, "UPDATE merchant_logos SET status = 'removed', image = NULL, sha256 = NULL, provider_etag = NULL, checked_at = ? WHERE merchant_id = ? AND status = 'stored'",
			store.Timestamp{Time: s.now().UTC()}, merchantID)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n == 0 {
			return resource.ErrNotFound
		}
		return s.logoEvent(ctx, tx, audit.MerchantLogoRemoved, actor, merchantID)
	})
}

// Requested implements [logos.Store].
func (s *Store) Requested(ctx context.Context, actor audit.Actor, merchantID string) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return s.logoEvent(ctx, tx, audit.MerchantLogoRequested, actor, merchantID)
	})
}
