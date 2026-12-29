package contracts

import (
	"context"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// TargetType is the audit target type of contracts; the target is the
// commitment.
const TargetType = "commitment"

// Store keeps what contracts add to commitments. Every change is audited in the
// same transaction, without amounts.
type Store interface {
	// Get returns a commitment's contract, or resource.ErrNotFound.
	Get(ctx context.Context, commitmentID string) (Contract, error)
	// List returns every contract by commitment ID.
	List(ctx context.Context) (map[string]Contract, error)
	// Set writes a commitment's contract. expected is the version it
	// replaces, 0 for a new one; a mismatch is a
	// *resource.VersionConflictError naming the current version (0: none).
	Set(ctx context.Context, actor audit.Actor, commitmentID string, expected int64, f Fields) (Contract, error)
	// Delete removes it at version expected.
	Delete(ctx context.Context, actor audit.Actor, commitmentID string, expected int64) error
}
