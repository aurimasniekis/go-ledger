package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// RemovedKind names a kind of record whose version continues when it is made
// again under the same key: the removed_versions table of migration 0046,
// which triggers keep.
type RemovedKind string

// Kinds whose removal can be named by the write that undoes it.
const (
	RemovedTransferMark   RemovedKind = "transfer_mark"
	RemovedAccountPurpose RemovedKind = "account_purpose"
)

// CheckLastRemoval returns a [resource.RemovalSupersededError] unless version
// is the one the last removal of this record took away. The caller has already
// found, in the same transaction, that the record does not exist.
func CheckLastRemoval(ctx context.Context, tx *sql.Tx, kind RemovedKind, key string, version int64) error {
	var last int64
	err := tx.QueryRowContext(ctx, "SELECT last_version FROM removed_versions WHERE kind = ? AND key = ?", string(kind), key).Scan(&last)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("store: read removed version: %w", err)
	}
	if last != version {
		return &resource.RemovalSupersededError{}
	}
	return nil
}
