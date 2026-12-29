package organisation

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// The functions below write inside a transaction of the caller, for sorting
// runs (ADR-0122, ADR-0123), which record each value they change together with
// the change. They check nothing: the caller decided with
// [organisation.CanReplace] what may be written.

// PutCategoryTx gives a transaction a category of an automatic origin, or of
// the person's.
func PutCategoryTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, transactionID, categoryID string, origin organisation.Origin, source string, at time.Time) error {
	return upsertCategory(ctx, tx, organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: transactionID}, &categoryID, origin, source, actor, at)
}

// PutLabelTx puts a label on a transaction.
func PutLabelTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, transactionID, labelID string, origin organisation.Origin, source string, at time.Time) error {
	return upsertLabel(ctx, tx, organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: transactionID}, labelID, false, origin, source, actor, at)
}

// CreateLabelTx creates a label with the color the fewest labels have, or
// returns the active one that has the name already; created says which.
func (s *Store) CreateLabelTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, name string, at time.Time) (d organisation.Definition, created bool, err error) {
	f := organisation.Fields{Name: name}.Normalized()
	if err := commitments.Validation(f.Validate(organisation.KindLabel)); err != nil {
		return organisation.Definition{}, false, err
	}
	var id string
	err = tx.QueryRowContext(ctx, "SELECT id FROM labels WHERE name_key = ?", organisation.NameKey(f.Name)).Scan(&id)
	if err == nil {
		d, err = getDef(ctx, tx, organisation.KindLabel, id)
		if err == nil && d.Archived() {
			return organisation.Definition{}, false, organisation.ErrArchived
		}
		return d, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return organisation.Definition{}, false, err
	}
	color, err := leastUsedColor(ctx, tx, organisation.KindLabel)
	if err != nil {
		return organisation.Definition{}, false, err
	}
	d = organisation.Definition{ID: s.newID(), Kind: organisation.KindLabel, Name: f.Name, Color: color, Version: 1, CreatedAt: at, UpdatedAt: at}
	ts := store.Timestamp{Time: at}
	if _, err := tx.ExecContext(ctx, "INSERT INTO labels (id, name, name_key, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
		d.ID, d.Name, organisation.NameKey(d.Name), string(d.Color), ts, ts); err != nil {
		return organisation.Definition{}, false, err
	}
	return d, true, s.definitionEvent(ctx, tx, audit.OrganisationDefinitionCreated, actor, d, at, nil)
}

// DeleteLabelTx deletes a label nothing refers to.
func (s *Store) DeleteLabelTx(ctx context.Context, tx *sql.Tx, actor audit.Actor, d organisation.Definition, at time.Time) error {
	if err := store.DeleteVersioned(ctx, tx, "labels", d.ID, d.Version); err != nil {
		return err
	}
	return s.definitionEvent(ctx, tx, audit.OrganisationDefinitionDeleted, actor, d, at, map[string]string{"reassigned": "0"})
}

// LabelTx returns a label.
func LabelTx(ctx context.Context, tx *sql.Tx, id string) (organisation.Definition, error) {
	return getDef(ctx, tx, organisation.KindLabel, id)
}
