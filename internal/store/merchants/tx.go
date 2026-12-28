package merchants

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// The functions below work inside a transaction of the caller, for sorting
// runs (ADR-0122, ADR-0123), which record what they make so that it can be
// undone.

// ActiveTx returns a merchant that may get something new: one that was merged
// away gives the merchant it was merged into, an archived one is
// [merchants.ErrArchived].
func ActiveTx(ctx context.Context, tx *sql.Tx, id string) (merchants.Entity, error) {
	e, err := getEntity(ctx, tx, id)
	if err == nil && e.MergedInto != "" {
		e, err = getEntity(ctx, tx, e.MergedInto)
	}
	if err == nil && e.Archived() {
		err = merchants.ErrArchived
	}
	return e, err
}

// ByNameTx returns the merchant that a name or one of its spellings names, or
// [resource.ErrNotFound].
func ByNameTx(ctx context.Context, tx *sql.Tx, name string) (merchants.Entity, error) {
	id, err := merchantForName(ctx, tx, name)
	if err != nil {
		return merchants.Entity{}, err
	}
	if id == "" {
		return merchants.Entity{}, resource.ErrNotFound
	}
	return ActiveTx(ctx, tx, id)
}

// CreateTx makes a merchant for the assistant.
func (s *Store) CreateTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, name string, at time.Time) (merchants.Entity, error) {
	names, err := normalizeNames("name", name)
	if err != nil {
		return merchants.Entity{}, err
	}
	id, err := s.createEntity(ctx, tx, actor, names[0], merchants.AliasAssistant, at)
	if err != nil {
		return merchants.Entity{}, err
	}
	return getEntity(ctx, tx, id)
}

// AddSpellingTx adds a spelling the assistant found and returns the alias's
// ID, empty when the merchant has it already. It does not raise the version of
// a merchant that nobody has changed since it was made, so an undo can tell.
func (s *Store) AddSpellingTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, e merchants.Entity, name string, at time.Time) (string, error) {
	names, err := normalizeNames("name", name)
	if err != nil {
		return "", err
	}
	added, err := addAlias(ctx, tx, e.ID, names[0], merchants.AliasAssistant, at)
	if err != nil || !added {
		return "", err
	}
	key, _ := merchants.AliasKey(names[0])
	var id string
	if err := tx.QueryRowContext(ctx, "SELECT id FROM merchant_aliases WHERE alias_key = ?", key).Scan(&id); err != nil {
		return "", err
	}
	if e.Version > 1 {
		if err := bump(ctx, tx, e.ID, at); err != nil {
			return "", err
		}
	}
	return id, s.entityEvent(ctx, tx, audit.MerchantAliasAdded, actor, e.ID, at, nil)
}

// RemoveSpellingTx takes a spelling of the assistant's back. It reports false
// when it is gone already.
func (s *Store) RemoveSpellingTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, aliasID string, at time.Time) (bool, error) {
	var id, key string
	err := tx.QueryRowContext(ctx, "DELETE FROM merchant_aliases WHERE id = ? AND origin = 'assistant' RETURNING merchant_id, alias_key", aliasID).Scan(&id, &key)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE merchant_enrichments SET merchant_id = NULL WHERE merchant_id = ? AND source NOT IN ('assistant', 'rule') AND ledger_merchant_key(name) = ?", id, key); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE merchants SET version = version + 1, updated_at = ? WHERE id = ? AND version > 1", store.Timestamp{Time: at}, id); err != nil {
		return false, err
	}
	return true, s.entityEvent(ctx, tx, audit.MerchantAliasRemoved, actor, id, at, nil)
}

// DeleteUnusedTx deletes a merchant that the assistant made, unless somebody
// changed it since or something refers to it. It reports whether it did.
func (s *Store) DeleteUnusedTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, id string, at time.Time) (bool, error) {
	e, err := getEntity(ctx, tx, id)
	if errors.Is(err, resource.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, a := range e.Aliases {
		if a.Origin != merchants.AliasAssistant {
			return false, nil
		}
	}
	used, err := count(ctx, tx, "SELECT (SELECT count(*) FROM merchant_reviews WHERE merchant_id = ?1) + (SELECT count(*) FROM category_assignments WHERE merchant_id = ?1)"+
		" + (SELECT count(*) FROM label_assignments WHERE merchant_id = ?1) + (SELECT count(*) FROM merchants WHERE merged_into_id = ?1)"+
		" + (SELECT count(*) FROM sorting_rules WHERE merchant_id = ?1 OR set_merchant_id = ?1) + (SELECT count(*) FROM commitment_proposals WHERE merchant_id = ?1)"+
		" + (SELECT count(*) FROM merchant_enrichments WHERE merchant_id = ?1 AND source IN ('assistant', 'rule'))", id)
	if err != nil {
		return false, err
	}
	if e.Version != 1 || e.MergedInto != "" || used > 0 {
		return false, nil
	}
	if _, err := tx.ExecContext(ctx, "UPDATE merchant_enrichments SET merchant_id = NULL WHERE merchant_id = ?", id); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM merchant_aliases WHERE merchant_id = ?", id); err != nil {
		return false, err
	}
	if err := store.DeleteVersioned(ctx, tx, "merchants", id, e.Version); err != nil {
		return false, err
	}
	return true, s.entityEvent(ctx, tx, audit.MerchantDeleted, actor, id, at, map[string]string{"label_removals": "0"})
}

// PutAnswerTx records which merchant the assistant or a rule says a
// transaction belongs to. source is merchants.SourceAssistant or
// merchants.SourceRule.
func PutAnswerTx(ctx context.Context, tx *sql.Tx, transactionID string, e merchants.Entity, source string, at time.Time) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO merchant_enrichments (transaction_id, status, name, source, confidence, retrieved_at, merchant_id, recheck)"+
		" VALUES (?, 'identified', ?, ?, ?, ?, ?, 0)"+
		" ON CONFLICT (transaction_id) DO UPDATE SET status = excluded.status, name = excluded.name, logo_ref = '', source = excluded.source,"+
		" confidence = excluded.confidence, candidates = '[]', retrieved_at = excluded.retrieved_at, last_failed_at = NULL, merchant_id = excluded.merchant_id, recheck = 0",
		transactionID, e.DisplayName, source, int(merchants.MaxConfidence), store.Timestamp{Time: at}, e.ID)
	return err
}
