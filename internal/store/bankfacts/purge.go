package bankfacts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	sqlite "modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// ---- purge (decision D8, ADR-0013 point 8, ADR-0081) ----

// The rows a purge of connection ?1 touches. Every query names the
// connection as ?1 so the plan and the purge read the same sets.
const (
	purgeAccounts     = "SELECT pa.id FROM bank_accounts pa WHERE pa.connection_id = ?1"
	purgeTransactions = "SELECT pt.id FROM bank_transactions pt WHERE pt.account_id IN (" + purgeAccounts + ")"

	// A derived payment match is one only automation ever touched: a
	// suggestion a rule or a model made, or a suggestion the engine itself
	// dropped, with no history entry by a person or a token. It is not
	// evidence (ADR-0035) and the engine can make it again; anything else
	// on the purged transactions is user data and blocks the purge.
	derivedMatch = "m.transaction_id IN (" + purgeTransactions + ") AND m.origin <> 'user'" +
		" AND (m.state = 'suggested' OR (m.state = 'rejected' AND m.decided_by_kind = 'system'))" +
		" AND NOT EXISTS (SELECT 1 FROM payment_match_events e WHERE e.match_id = m.id AND e.actor_kind <> 'system')"

	// Categories and labels on a purged transaction or account.
	onPurgedObject = "(transaction_id IN (" + purgeTransactions + ") OR account_id IN (" + purgeAccounts + "))"

	// Pending decision suggestions about a purged transaction or account.
	pendingSuggestion = "state = 'pending' AND ((object_type = 'transaction' AND object_id IN (" + purgeTransactions + "))" +
		" OR (object_type = 'account' AND object_id IN (" + purgeAccounts + ")))"

	// Open alerts about the connection itself.
	openConnectionAlert = "state = 'open' AND object_type = 'bank_connection' AND object_id = ?1"
)

// purgeReferences is every table with a foreign key to a bank table and what
// the purge does with its rows. A schema test fails when a migration adds a
// reference that is not listed here, so a new kind of user data cannot be
// silently deleted or silently block every purge.
var purgeReferences = map[string]string{
	"bank_accounts":          "bank fact: deleted",
	"bank_balance_snapshots": "bank fact: deleted",
	"bank_transactions":      "bank fact: deleted (superseded_by links cleared first)",
	"bank_refresh_runs":      "refresh bookkeeping: deleted",
	"bank_account_sync":      "refresh bookkeeping: deleted",
	"merchant_enrichments":   "derived (ADR-0051): deleted",
	"category_assignments":   "rule or model origin deleted; user origin blocks (ADR-0053)",
	"label_assignments":      "rule or model origin deleted; user origin blocks (ADR-0053)",
	"payment_matches":        "derived suggestions deleted; any other match blocks (ADR-0035)",
	"merchant_reviews":       "user decision: blocks (ADR-0051)",
	"bucket_members":         "user decision: blocks (ADR-0053)",
}

// purgeCounts are the plan's counting queries; args are (id, cutoff), cutoff
// being the oldest start of a running run that still blocks.
var purgeCounts = []struct {
	field func(*banking.PurgePlan) *int
	query string
}{
	{func(p *banking.PurgePlan) *int { return &p.Accounts }, "SELECT count(*) FROM bank_accounts WHERE connection_id = ?1"},
	{func(p *banking.PurgePlan) *int { return &p.Balances }, "SELECT count(*) FROM bank_balance_snapshots WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Transactions }, "SELECT count(*) FROM bank_transactions WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.RefreshRuns }, "SELECT count(*) FROM bank_refresh_runs WHERE connection_id = ?1"},
	{func(p *banking.PurgePlan) *int { return &p.Enrichments }, "SELECT count(*) FROM merchant_enrichments WHERE transaction_id IN (" + purgeTransactions + ")"},
	{func(p *banking.PurgePlan) *int { return &p.DerivedAssignments }, "SELECT (SELECT count(*) FROM category_assignments WHERE origin <> 'user' AND " + onPurgedObject + ") + (SELECT count(*) FROM label_assignments WHERE origin <> 'user' AND " + onPurgedObject + ")"},
	{func(p *banking.PurgePlan) *int { return &p.DerivedMatches }, "SELECT count(*) FROM payment_matches m WHERE " + derivedMatch},
	{func(p *banking.PurgePlan) *int { return &p.SupersededSuggestions }, "SELECT count(*) FROM decision_suggestions WHERE " + pendingSuggestion},
	{func(p *banking.PurgePlan) *int { return &p.ResolvedAlerts }, "SELECT count(*) FROM alerts WHERE " + openConnectionAlert},
	{func(p *banking.PurgePlan) *int { return &p.Blockers.PaidEvidence }, "SELECT count(*) FROM payment_matches WHERE transaction_id IN (" + purgeTransactions + ") AND state IN ('confirmed', 'reversed')"},
	{func(p *banking.PurgePlan) *int { return &p.Blockers.MatchDecisions }, "SELECT count(*) FROM payment_matches m WHERE m.transaction_id IN (" + purgeTransactions + ") AND m.state NOT IN ('confirmed', 'reversed') AND NOT (" + derivedMatch + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Blockers.MerchantDecisions }, "SELECT count(*) FROM merchant_reviews WHERE transaction_id IN (" + purgeTransactions + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Blockers.Assignments }, "SELECT (SELECT count(*) FROM category_assignments WHERE origin = 'user' AND " + onPurgedObject + ") + (SELECT count(*) FROM label_assignments WHERE origin = 'user' AND " + onPurgedObject + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Blockers.BucketMembers }, "SELECT count(*) FROM bucket_members WHERE account_id IN (" + purgeAccounts + ")"},
}

// planTx reads the plan of a purge of id at at inside tx.
func planTx(ctx context.Context, tx *sql.Tx, id banking.ConnectionID, at time.Time, lease time.Duration) (banking.PurgePlan, error) {
	if lease <= 0 {
		lease = banking.DefaultRunLease
	}
	c, err := connectionTx(ctx, tx, "id = ?", id)
	if err != nil {
		return banking.PurgePlan{}, err
	}
	p := banking.PurgePlan{Connection: c}
	for _, q := range purgeCounts {
		if err := tx.QueryRowContext(ctx, q.query, id).Scan(q.field(&p)); err != nil {
			return banking.PurgePlan{}, fmt.Errorf("bankfacts: plan purge of connection %s: %w", id, err)
		}
	}
	var running int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM bank_refresh_runs WHERE connection_id = ? AND outcome = 'running' AND started_at > ?", id, ts(at.Add(-lease))).Scan(&running); err != nil {
		return banking.PurgePlan{}, fmt.Errorf("bankfacts: read running refresh runs: %w", err)
	}
	p.RefreshRunning = running > 0
	return p, nil
}

// PlanPurge implements [banking.FactStore]: the dry run. It writes nothing.
func (s *Store) PlanPurge(ctx context.Context, id banking.ConnectionID, at time.Time, lease time.Duration) (banking.PurgePlan, error) {
	if err := requireTime("purge plan", at); err != nil {
		return banking.PurgePlan{}, err
	}
	var p banking.PurgePlan
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		p, err = planTx(ctx, tx, id, at, lease)
		return err
	})
	return p, err
}

// PurgeConnection implements [banking.FactStore]. In one write transaction
// it reads the plan, refuses at a stale version or with the plan's refusal,
// then deletes the connection's derived rows, its transactions, balance
// snapshots, accounts, refresh runs and account refresh state and the
// connection itself (through [store.DeleteVersioned]), moves pending decision
// suggestions about the purged rows to superseded, resolves open alerts about
// the connection and writes r.Audit's entry. Each statement must touch
// exactly the rows the plan counted, or nothing is written.
//
// User data is never deleted or detached: every table that refers to bank
// facts does so with ON DELETE RESTRICT, so even a blocker the plan did not
// count fails the purge with [banking.ErrPurgeBlocked]. superseded_by links
// between the purged transactions are cleared first: SQLite checks that
// self-reference per row, so the delete order would otherwise decide whether
// the purge fails. Ending the provider session is the disconnect's job and
// happens first (the plan refuses a connection that is not disconnected).
func (s *Store) PurgeConnection(ctx context.Context, r banking.PurgeRequest) (banking.PurgePlan, error) {
	if err := requireTime("purge", r.At); err != nil {
		return banking.PurgePlan{}, err
	}
	if r.Audit == nil {
		return banking.PurgePlan{}, errors.New("bankfacts: a purge is audited: PurgeRequest.Audit is required")
	}
	if s.audit == nil {
		return banking.PurgePlan{}, errors.New("bankfacts: a purge needs an audit writer (WithAudit)")
	}
	id := r.Connection
	var plan banking.PurgePlan
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		p, err := planTx(ctx, tx, id, r.At, r.Lease)
		if err != nil {
			return err
		}
		if p.Connection.Version != r.Expected {
			return fmt.Errorf("bankfacts: connection %s: %w", id, &resource.VersionConflictError{Expected: r.Expected, Current: p.Connection.Version})
		}
		plan = p
		if refusal := p.Refusal(); refusal != nil {
			return fmt.Errorf("bankfacts: purge connection %s: %w", id, refusal)
		}
		at := ts(r.At)
		steps := []struct {
			what  string
			query string
			args  []any
			want  int
		}{
			{"superseded links", "UPDATE bank_transactions SET superseded_by = NULL WHERE superseded_by IS NOT NULL AND account_id IN (" + purgeAccounts + ")", []any{id}, -1},
			{"derived payment matches", "DELETE FROM payment_matches WHERE id IN (SELECT m.id FROM payment_matches m WHERE " + derivedMatch + ")", []any{id}, p.DerivedMatches},
			{"pending decision suggestions", "UPDATE decision_suggestions SET state = 'superseded', decided_at = ?2, version = version + 1 WHERE " + pendingSuggestion, []any{id, at}, p.SupersededSuggestions},
			{"open alerts", "UPDATE alerts SET state = 'resolved', closed_at = ?2, version = version + 1 WHERE " + openConnectionAlert, []any{id, at}, p.ResolvedAlerts},
			{"account refresh state", "DELETE FROM bank_account_sync WHERE account_id IN (" + purgeAccounts + ")", []any{id}, -1},
			{"refresh runs", "DELETE FROM bank_refresh_runs WHERE connection_id = ?1", []any{id}, p.RefreshRuns},
			// Merchant enrichment is derived, re-fetchable data (ADR-0051); a
			// merchant decision is user data and blocks the purge like a match.
			{"merchant enrichments", "DELETE FROM merchant_enrichments WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, p.Enrichments},
			// Categories and labels a rule or a model assigned are derived and can
			// be assigned again; what the person decided (origin user, including
			// a cleared category or a removed label) and bucket membership is user
			// data and blocks the purge like a match (ADR-0053).
			{"derived categories", "DELETE FROM category_assignments WHERE origin <> 'user' AND " + onPurgedObject, []any{id}, -1},
			{"derived labels", "DELETE FROM label_assignments WHERE origin <> 'user' AND " + onPurgedObject, []any{id}, -1},
			{"transactions", "DELETE FROM bank_transactions WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.Transactions},
			{"balance snapshots", "DELETE FROM bank_balance_snapshots WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.Balances},
			{"accounts", "DELETE FROM bank_accounts WHERE connection_id = ?1", []any{id}, p.Accounts},
		}
		assignments := 0
		for _, st := range steps {
			res, err := tx.ExecContext(ctx, st.query, st.args...)
			if err != nil {
				return purgeError(id, err)
			}
			n, err := res.RowsAffected()
			if err != nil {
				return err
			}
			if st.what == "derived categories" || st.what == "derived labels" {
				assignments += int(n)
			}
			if st.want >= 0 && int(n) != st.want {
				return fmt.Errorf("bankfacts: purge connection %s: %s: %d rows, the plan counted %d", id, st.what, n, st.want)
			}
		}
		if assignments != p.DerivedAssignments {
			return fmt.Errorf("bankfacts: purge connection %s: derived assignments: %d rows, the plan counted %d", id, assignments, p.DerivedAssignments)
		}
		if err := store.DeleteVersioned(ctx, tx, "bank_connections", string(id), r.Expected); err != nil {
			return purgeError(id, err)
		}
		return s.audit.WriteAudit(ctx, tx, r.Audit(p))
	})
	if err != nil {
		if errors.Is(err, banking.ErrPurgeBlocked) || errors.Is(err, banking.ErrPurgeConnected) || errors.Is(err, banking.ErrRefreshInProgress) {
			// The caller gets the plan that refused, to show what blocks.
			return plan, err
		}
		return banking.PurgePlan{}, err
	}
	return plan, nil
}

// purgeError reports a foreign-key violation, by SQLite's extended result
// code, as [banking.ErrPurgeBlocked]. SQLite reports a violated ON DELETE
// RESTRICT action with the trigger-class code, an unresolved plain foreign
// key with the foreign-key one; neither can come from anything else in the
// purge's deletes, which fire no triggers that raise (the derived matches it
// deletes are never confirmed or reversed, whose delete trigger raises).
//
// SQLITE_CONSTRAINT_TRIGGER is also the code of any RAISE(ABORT, ...) in a
// trigger, not only of an ON DELETE RESTRICT violation. A future BEFORE DELETE
// trigger on a bank table, or on a table the purge deletes from, that raises
// would therefore be reported as ErrPurgeBlocked too. Whoever adds such a
// trigger must revisit this mapping and the purge's statements (B1 re-review N1).
func purgeError(id banking.ConnectionID, err error) error {
	if serr, ok := errors.AsType[*sqlite.Error](err); ok && (serr.Code() == sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY || serr.Code() == sqlite3.SQLITE_CONSTRAINT_TRIGGER) {
		return fmt.Errorf("bankfacts: purge connection %s: %w", id, banking.ErrPurgeBlocked)
	}
	return fmt.Errorf("bankfacts: purge connection %s: %w", id, err)
}
