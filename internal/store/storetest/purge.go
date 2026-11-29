package storetest

import (
	"context"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
)

// PurgeConnection purges connection id's bank facts the way "ledger purge
// connection" does (ADR-0082): it disconnects the connection first when it
// is not disconnected, then purges at its current version with the system as
// the audited actor. It returns the purge's plan and error unchanged.
func PurgeConnection(ctx context.Context, db *store.DB, id banking.ConnectionID, at time.Time) (banking.PurgePlan, error) {
	facts := bankfacts.New(db, nil).WithAudit(store.NewAuditLog(db))
	c, err := facts.Connection(ctx, id)
	if err != nil {
		return banking.PurgePlan{}, err
	}
	if c.Status != banking.ConnectionDisconnected {
		if c, err = facts.DisconnectConnection(ctx, id, c.Version, at); err != nil {
			return banking.PurgePlan{}, err
		}
	}
	return facts.PurgeConnection(ctx, banking.PurgeRequest{Connection: id, Expected: c.Version, At: at,
		Audit: func(p banking.PurgePlan) audit.Event { return banking.PurgeAudit(p, audit.System, "host", at) }})
}
