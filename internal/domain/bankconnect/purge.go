package bankconnect

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// The purge of a disconnected connection while the server runs (ADR-0111). It
// is the store's purge of ADR-0082, with two of the host command's guarantees
// kept another way: the refresh engine's lock stands in for the instance lock,
// and the confirmation of an exact preview for repeating the connection id.

// ErrPurgeBackup means the backup before a purge could not be written:
// nothing was purged.
var ErrPurgeBackup = errors.New("bankconnect: the backup before the purge failed")

// excluder keeps refreshes of a connection out while fn runs;
// *bankimport.Engine implements it.
type excluder interface {
	Exclusive(id banking.ConnectionID, fn func() error) error
}

// PurgeBackup is the verified backup written before a purge.
type PurgeBackup struct {
	// Name is the file's name, without its directory.
	Name string
	// Discard deletes the file again, for a purge that did not happen.
	Discard func() error
}

// Purged is a purge carried out.
type Purged struct {
	Plan   banking.PurgePlan
	Backup string
	At     time.Time
}

// PlanPurge is the preview of a purge: what it would delete, keep and change,
// with counts only. It writes nothing. at is when it was read.
func (s *Service) PlanPurge(ctx context.Context, id banking.ConnectionID) (plan banking.PurgePlan, at time.Time, err error) {
	at = s.now()
	plan, err = s.Facts.PlanPurge(ctx, id, at, 0)
	return plan, at, err
}

// Purge deletes a disconnected connection and its bank facts, provided the
// connection is at version expected and confirmation is the fingerprint of the
// plan as it is now ([banking.ErrPurgeChanged] otherwise). A refresh that runs
// refuses it ([banking.ErrRefreshInProgress]) and none can start meanwhile. A
// verified backup is written first; without one nothing is purged
// ([ErrPurgeBackup]). The checks are repeated inside the purge's transaction,
// so a change during the backup refuses it too. A purge that did not happen
// leaves no backup behind.
func (s *Service) Purge(ctx context.Context, actor audit.Actor, id banking.ConnectionID, expected int64, confirmation string) (Purged, error) {
	if confirmation == "" {
		return Purged{}, banking.ErrPurgeChanged
	}
	lock, ok := s.Engine.(excluder)
	if !ok || s.PurgeBackup == nil {
		return Purged{}, errors.New("bankconnect: a purge needs an engine that can hold refreshes back, and a backup")
	}
	if s.PurgeTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, s.PurgeTimeout)
		defer cancel()
	}
	var out Purged
	err := lock.Exclusive(id, func() error {
		at := s.now()
		plan, err := s.Facts.PlanPurge(ctx, id, at, 0)
		if err != nil {
			return err
		}
		if err := plan.Check(expected, confirmation); err != nil {
			return fmt.Errorf("bankconnect: purge connection %s: %w", id, err)
		}
		backup, err := s.PurgeBackup(ctx, at)
		if err != nil {
			if cerr := ctx.Err(); cerr != nil {
				return fmt.Errorf("bankconnect: backup before the purge: %w", cerr)
			}
			return fmt.Errorf("%w: %w", ErrPurgeBackup, err)
		}
		done, err := s.Facts.PurgeConnection(ctx, banking.PurgeRequest{Connection: id, Expected: expected, Confirmation: confirmation, At: at,
			Audit: func(p banking.PurgePlan) audit.Event { return banking.PurgeAudit(p, actor, "api", at) }})
		if err != nil {
			s.discardBackup(ctx, id, backup)
			return err
		}
		out = Purged{Plan: done, Backup: backup.Name, At: at}
		// The answer may be lost on its way: the log names the backup too.
		s.log().Info("a disconnected bank connection was purged", "connection_id", string(id), "backup", backup.Name)
		return nil
	})
	return out, err
}

// discardBackup deletes the backup of a purge that failed, but only when the
// connection is confirmed to be still there: a failure that leaves the outcome
// unknown keeps the backup.
func (s *Service) discardBackup(ctx context.Context, id banking.ConnectionID, b PurgeBackup) {
	if _, err := s.Facts.Connection(context.WithoutCancel(ctx), id); err != nil || b.Discard == nil {
		return
	}
	if err := b.Discard(); err != nil {
		s.log().Warn("the backup of a purge that did not happen could not be deleted", "connection_id", string(id), "backup", b.Name, "error", err.Error())
	}
}
