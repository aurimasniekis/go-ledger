// Package matches persists payment matches (task X1, ADR-0035) in the tables
// of migration 0017_payment_matches and implements [matches.Store].
//
// Every write runs in one transaction that re-checks the match rules against
// the stored data (the single writer connection serialises writers, so the
// checks cannot race), writes the match and its history entry, increases the
// occurrence's version and records the audit event. The database backs the
// rules with constraints and triggers: one open match per transaction and
// occurrence, the same currency on all three, confirmation only on a reported
// transaction that is booked, or pending when a person confirms it, allowed state changes only, and no deletion of
// confirmed or reversed matches. Allocation sums are exact decimals and are
// never computed in SQL.
package matches

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	occstore "github.com/aurimasniekis/go-ledger/internal/store/occurrences"
	paymentstore "github.com/aurimasniekis/go-ledger/internal/store/payments"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// Store implements [matches.Store] on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
	newID func() string
	// zone is the reporting zone payment facts are derived in (see
	// paymentstore.Store.WithZone); UTC when unset.
	zone calendar.ZoneFunc
}

// Zone returns the reporting zone in force for the store right now: the fixed
// zone, or what the zone function returns at this moment (the zero zone means
// UTC). An operation does not use it: it asks the zone function with its own
// context, which pins the zone for the whole operation (ADR-0066 point 6a).
func (s *Store) Zone() calendar.Zone { return s.zone.In(context.Background()) }

// WithZone returns a copy of the store that derives payment facts in the
// reporting zone z (the zero zone means UTC).
func (s *Store) WithZone(z calendar.Zone) *Store {
	if s == nil {
		return nil
	}
	c := *s
	c.zone = calendar.FixedZone(z)
	return &c
}

// WithZoneFunc returns a copy of the store that asks f for the reporting zone
// at each operation (ADR-0066 point 6a: the zone can change while the server
// runs). A zone pinned in the operation's context ([calendar.WithZone]) wins.
func (s *Store) WithZoneFunc(f calendar.ZoneFunc) *Store {
	if s == nil {
		return nil
	}
	c := *s
	c.zone = f
	return &c
}

var _ matches.Store = (*Store)(nil)

// New returns a Store. aw records audit events and is required; now and newID
// default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("matches.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID}
}

// selectMatches reads matches with their transaction, or with the evidence
// snapshot when the transaction was purged (ADR-0082; the t columns are then
// NULL).
const selectMatches = "SELECT m.id, m.transaction_id, m.occurrence_id, m.amount, m.currency, m.origin, m.state, m.created_by_kind, m.created_by_user," +
	" m.decided_by_kind, m.decided_by_user, m.decided_at, m.reason, m.version, m.created_at, m.updated_at, m.created_by_via, m.decided_by_via," +
	" m.evidence_purged_at, m.evidence_amount, m.evidence_currency, m.evidence_booking_date, m.evidence_provider, m.evidence_counted, m.evidence_pending, m.bank_state, " + transactionColumns +
	" FROM payment_matches m LEFT JOIN bank_transactions t ON t.id = m.transaction_id"

const transactionColumns = "t.id, t.account_id, t.provider, t.booking_status, t.source_amount, t.source_currency, t.booking_date, t.value_date, t.transaction_date," +
	" t.raw_description, t.counterparty_name, t.no_longer_reported_at, t.superseded_by"

type rowScanner interface{ Scan(dest ...any) error }

// scanTransactionInto scans transactionColumns into dest. When they are all
// NULL (a match whose transaction was purged, read through the LEFT JOIN of
// selectMatches) dest stays zero.
func scanTransactionInto(dest *matches.Transaction) (args []any, finish func() error) {
	var id, account, provider, status, desc, counterparty sql.Null[string]
	var amt sql.Null[sqlvalue.Amount]
	var cur sql.Null[sqlvalue.Currency]
	var bd, vd, td sql.Null[sqlvalue.Date]
	var gone sql.Null[store.Timestamp]
	var superseded sql.Null[string]
	args = []any{&id, &account, &provider, &status, &amt, &cur, &bd, &vd, &td, &desc, &counterparty, &gone, &superseded}
	return args, func() error {
		if !id.Valid {
			return nil
		}
		dest.ID, dest.AccountID, dest.Provider, dest.Status = banking.TransactionID(id.V), banking.AccountID(account.V), provider.V, banking.BookingStatus(status.V)
		dest.Description, dest.Counterparty = desc.V, counterparty.V
		m, err := sqlvalue.Money(amt.V, cur.V)
		if err != nil {
			return err
		}
		dest.Amount = m
		dest.BookingDate, dest.ValueDate = bd.V.Date, vd.V.Date
		switch {
		case bd.Valid:
			dest.Date = bd.V.Date
		case vd.Valid:
			dest.Date = vd.V.Date
		default:
			dest.Date = td.V.Date
		}
		dest.NoLongerReportedAt, dest.SupersededBy = gone.V.Time, banking.TransactionID(superseded.V)
		return nil
	}
}

func scanMatch(r rowScanner) (matches.Match, error) {
	var m matches.Match
	var amount sqlvalue.Amount
	var currency sqlvalue.Currency
	var createdUser, decidedKind, decidedUser, reason, createdVia, decidedVia sql.Null[string]
	var decidedAt sql.Null[store.Timestamp]
	var created, updated store.Timestamp
	var txID, evProvider sql.Null[string]
	var evAt sql.Null[store.Timestamp]
	var evAmount sql.Null[sqlvalue.Amount]
	var evCurrency sql.Null[sqlvalue.Currency]
	var evDate sql.Null[sqlvalue.Date]
	var evCounted, evPending sql.Null[int64]
	var bankState sql.Null[string]
	targs, finish := scanTransactionInto(&m.Transaction)
	args := append([]any{&m.ID, &txID, &m.OccurrenceID, &amount, &currency, &m.Origin, &m.State, &m.CreatedBy.Kind, &createdUser,
		&decidedKind, &decidedUser, &decidedAt, &reason, &m.Version, &created, &updated, &createdVia, &decidedVia,
		&evAt, &evAmount, &evCurrency, &evDate, &evProvider, &evCounted, &evPending, &bankState}, targs...)
	if err := r.Scan(args...); err != nil {
		return matches.Match{}, err
	}
	if err := finish(); err != nil {
		return matches.Match{}, err
	}
	m.TransactionID, m.BankState = banking.TransactionID(txID.V), matches.BankState(bankState.V)
	if evAt.Valid {
		ev, err := sqlvalue.Money(evAmount.V, evCurrency.V)
		if err != nil {
			return matches.Match{}, err
		}
		m.Purged = &matches.PurgedEvidence{Amount: ev, BookingDate: evDate.V.Date, Provider: evProvider.V, Counted: evCounted.V == 1, Pending: evPending.V == 1, PurgedAt: evAt.V.Time}
	}
	a, err := sqlvalue.Money(amount, currency)
	if err != nil {
		return matches.Match{}, err
	}
	m.Amount, m.CreatedBy.UserID, m.CreatedBy.Via, m.CreatedAt, m.UpdatedAt = a, createdUser.V, audit.Via(createdVia.V), created.Time, updated.Time
	if decidedKind.Valid {
		m.DecidedBy = &matches.Decider{Kind: audit.ActorKind(decidedKind.V), UserID: decidedUser.V, Via: audit.Via(decidedVia.V)}
		at := decidedAt.V.Time
		m.DecidedAt = &at
	}
	if reason.Valid {
		r := reason.V
		m.Reason = &r
	}
	return m, nil
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

const maxIn = 500

func placeholders(n int) string { return "?" + strings.Repeat(", ?", n-1) }

// historyTx attaches each match's history, oldest first.
func historyTx(ctx context.Context, tx *sql.Tx, ms []matches.Match) error {
	index := make(map[string]int, len(ms))
	for i, m := range ms {
		index[m.ID] = i
	}
	for start := 0; start < len(ms); start += maxIn {
		chunk := ms[start:min(start+maxIn, len(ms))]
		args := make([]any, len(chunk))
		for i, m := range chunk {
			args[i] = m.ID
		}
		// rowid breaks ties of the same instant in the order the entries
		// were written.
		rows, err := tx.QueryContext(ctx, "SELECT e.match_id, e.id, e.action, e.state, e.amount, e.currency, e.actor_kind, e.actor_user, e.reason, e.at, e.actor_via"+
			" FROM payment_match_events e WHERE e.match_id IN ("+placeholders(len(chunk))+") ORDER BY e.at, e.rowid", args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var matchID string
			var e matches.Event
			var amount sqlvalue.Amount
			var currency sqlvalue.Currency
			var user, reason, via sql.Null[string]
			var at store.Timestamp
			if err := rows.Scan(&matchID, &e.ID, &e.Action, &e.State, &amount, &currency, &e.By.Kind, &user, &reason, &at, &via); err != nil {
				_ = rows.Close()
				return err
			}
			if e.Amount, err = sqlvalue.Money(amount, currency); err != nil {
				_ = rows.Close()
				return err
			}
			e.By.UserID, e.By.Via, e.At = user.V, audit.Via(via.V), at.Time
			if reason.Valid {
				r := reason.V
				e.Reason = &r
			}
			i := index[matchID]
			ms[i].History = append(ms[i].History, e)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if err := replacementsTx(ctx, tx, args, index, ms); err != nil {
			return err
		}
	}
	return nil
}

// replacementsTx attaches to each history entry the manual payments it marked
// replaced or made count again (ADR-0049). args are the match IDs of one chunk.
func replacementsTx(ctx context.Context, tx *sql.Tx, args []any, index map[string]int, ms []matches.Match) error {
	rows, err := tx.QueryContext(ctx, "SELECT match_id, manual_payment_id, replaced_event_id, restored_event_id FROM manual_payment_replacements"+
		" WHERE match_id IN ("+placeholders(len(args))+") ORDER BY rowid", args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var matchID, paymentID, replacedBy string
		var restoredBy sql.Null[string]
		if err := rows.Scan(&matchID, &paymentID, &replacedBy, &restoredBy); err != nil {
			return err
		}
		h := ms[index[matchID]].History
		for i := range h {
			switch h[i].ID {
			case replacedBy:
				h[i].Replaced = append(h[i].Replaced, paymentID)
			case restoredBy.V:
				if restoredBy.Valid {
					h[i].Restored = append(h[i].Restored, paymentID)
				}
			}
		}
	}
	return rows.Err()
}

func getTx(ctx context.Context, tx *sql.Tx, id string) (matches.Match, error) {
	m, err := scanMatch(tx.QueryRowContext(ctx, selectMatches+" WHERE m.id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return matches.Match{}, resource.ErrNotFound
	}
	if err != nil {
		return matches.Match{}, err
	}
	ms := []matches.Match{m}
	if err := historyTx(ctx, tx, ms); err != nil {
		return matches.Match{}, err
	}
	if err := attachUndo(ctx, tx, ms); err != nil {
		return matches.Match{}, err
	}
	if err := attachSuggestedInstead(ctx, tx, ms); err != nil {
		return matches.Match{}, err
	}
	return ms[0], nil
}

// Get returns one match with its transaction and history.
func (s *Store) Get(ctx context.Context, id string) (matches.Match, error) {
	var m matches.Match
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		m, err = getTx(ctx, tx, id)
		return err
	})
	return m, err
}

// NeedsReviewSQL is the SQL form of [matches.Match.NeedsReview] over the
// aliases of selectMatches (m for the match, t for its transaction): an open
// match whose transaction is no longer reported, was superseded, or is neither
// booked nor pending, or whose payment the bank dropped, booked with another
// amount or brought back after the occurrence was paid otherwise, after a person confirmed it (ADR-0128). A purged match has no transaction row and never needs
// review. A test runs both forms over every branch so they cannot drift.
const NeedsReviewSQL = "(m.state IN ('suggested', 'confirmed') AND t.id IS NOT NULL AND" +
	" (t.no_longer_reported_at IS NOT NULL OR t.superseded_by IS NOT NULL OR t.booking_status NOT IN ('booked', 'pending') OR coalesce(m.bank_state, '') IN ('dropped', 'amount_changed', 'already_paid')))"

// CountsTx reads the exact match counts in one query (decision C-UI-S6-1).
// The review membership is [NeedsReviewSQL], so a match counts once in
// to_review even when it is suggested and needs review.
func CountsTx(ctx context.Context, tx *sql.Tx) (matches.Counts, error) {
	var c matches.Counts
	err := tx.QueryRowContext(ctx, "SELECT"+
		" coalesce(sum(m.state = 'suggested'), 0),"+
		" coalesce(sum("+NeedsReviewSQL+"), 0),"+
		" coalesce(sum(m.state = 'suggested' OR "+NeedsReviewSQL+"), 0),"+
		" coalesce(sum(m.state = 'confirmed'), 0),"+
		" coalesce(sum(m.state IN ('rejected', 'reversed')), 0)"+
		" FROM payment_matches m LEFT JOIN bank_transactions t ON t.id = m.transaction_id").
		Scan(&c.Suggested, &c.NeedsReview, &c.ToReview, &c.Confirmed, &c.Closed)
	return c, err
}

// Counts returns the exact match counts per review segment.
func (s *Store) Counts(ctx context.Context) (matches.Counts, error) {
	var c matches.Counts
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		c, err = CountsTx(ctx, tx)
		return err
	})
	return c, err
}

func inList[T ~string](col string, vals []T, where *[]string, args *[]any) {
	if len(vals) == 0 {
		return
	}
	*where = append(*where, col+" IN ("+placeholders(len(vals))+")")
	for _, v := range vals {
		*args = append(*args, string(v))
	}
}

// List returns matches by ID with their transactions and histories.
func (s *Store) List(ctx context.Context, f matches.ListFilter) ([]matches.Match, error) {
	var where []string
	var args []any
	inList("m.transaction_id", f.TransactionIDs, &where, &args)
	inList("m.occurrence_id", f.OccurrenceIDs, &where, &args)
	inList("m.state", f.States, &where, &args)
	inList("m.origin", f.Origins, &where, &args)
	if f.NeedsReview != nil {
		if *f.NeedsReview {
			where = append(where, NeedsReviewSQL)
		} else {
			where = append(where, "NOT "+NeedsReviewSQL)
		}
	}
	orderBy := "m.id"
	switch f.Order {
	case matches.OrderUpdatedAsc, matches.OrderUpdatedDesc:
		op, dir := ">", ""
		if f.Order == matches.OrderUpdatedDesc {
			op, dir = "<", " DESC"
		}
		orderBy = "m.updated_at" + dir + ", m.id" + dir
		if f.After != "" {
			where = append(where, "(m.updated_at "+op+" ? OR (m.updated_at = ? AND m.id "+op+" ?))")
			ts := store.FormatTime(f.AfterUpdatedAt)
			args = append(args, ts, ts, f.After)
		}
	default:
		if f.After != "" {
			where = append(where, "m.id > ?")
			args = append(args, f.After)
		}
	}
	q := selectMatches
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	q += " ORDER BY " + orderBy
	if f.Limit > 0 {
		q += fmt.Sprintf(" LIMIT %d", f.Limit)
	}
	var out []matches.Match
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			m, err := scanMatch(rows)
			if err != nil {
				_ = rows.Close()
				return err
			}
			out = append(out, m)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if err := historyTx(ctx, tx, out); err != nil {
			return err
		}
		if err := attachUndo(ctx, tx, out); err != nil {
			return err
		}
		return attachSuggestedInstead(ctx, tx, out)
	})
	return out, err
}

func transactionTx(ctx context.Context, tx *sql.Tx, id banking.TransactionID) (matches.Transaction, error) {
	var t matches.Transaction
	args, finish := scanTransactionInto(&t)
	err := tx.QueryRowContext(ctx, "SELECT "+transactionColumns+" FROM bank_transactions t WHERE t.id = ?", string(id)).Scan(args...)
	if errors.Is(err, sql.ErrNoRows) {
		return matches.Transaction{}, matches.ErrTransactionNotFound
	}
	if err != nil {
		return matches.Transaction{}, err
	}
	return t, finish()
}

// confirmedAllocations lists the amounts confirmed from a transaction,
// leaving out the match except (when correcting it).
func confirmedAllocations(ctx context.Context, tx *sql.Tx, transactionID banking.TransactionID, except string) ([]money.Money, error) {
	rows, err := tx.QueryContext(ctx, "SELECT amount, currency FROM payment_matches WHERE transaction_id = ? AND state = 'confirmed' AND id <> ?", string(transactionID), except)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []money.Money
	for rows.Next() {
		var a sqlvalue.Amount
		var c sqlvalue.Currency
		if err := rows.Scan(&a, &c); err != nil {
			return nil, err
		}
		m, err := sqlvalue.Money(a, c)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// checkConfirm runs matches.CheckConfirm against the stored data, leaving the
// match except out of the allocations and the occurrence's evidence, and the
// matches in closing out of the evidence (see droppedToClose).
func (s *Store) checkConfirm(ctx context.Context, tx *sql.Tx, t matches.Transaction, o occurrences.Occurrence, amount money.Money, except string, allow bool, closing ...matches.Match) error {
	others, err := confirmedAllocations(ctx, tx, t.ID, except)
	if err != nil {
		return err
	}
	facts, err := paymentstore.FactsTx(ctx, tx, s.zone.In(ctx), []string{o.ID})
	if err != nil {
		return err
	}
	f := facts[o.ID]
	kept := f.Evidence[:0:0]
	for _, e := range f.Evidence {
		if e.Kind != payments.EvidenceBankTransaction || e.ID != except {
			kept = append(kept, e)
		}
	}
	// Every other confirmed match of the occurrence counts toward the
	// overpayment check, countable or not: a transaction the provider
	// reports again would count again, and must not double-count.
	rows, err := tx.QueryContext(ctx, "SELECT id, amount, currency FROM payment_matches WHERE occurrence_id = ? AND state = 'confirmed' AND id <> ?", o.ID, except)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		var a sqlvalue.Amount
		var c sqlvalue.Currency
		if err := rows.Scan(&id, &a, &c); err != nil {
			return err
		}
		if slices.ContainsFunc(closing, func(c matches.Match) bool { return c.ID == id }) {
			continue
		}
		if slices.ContainsFunc(kept, func(e payments.Evidence) bool { return e.Kind == payments.EvidenceBankTransaction && e.ID == id }) {
			continue
		}
		m, err := sqlvalue.Money(a, c)
		if err != nil {
			return err
		}
		kept = append(kept, payments.Evidence{Kind: payments.EvidenceBankTransaction, ID: id, OccurrenceID: o.ID, Amount: m})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	// A manual payment a match replaces (ADR-0049) counts again while that
	// match's transaction does not count (X5c). Every confirmed match is
	// counted here, countable or not, and so is the match being checked
	// (whose replacements ConfirmReplacing has just written): the records
	// they replace stay out of this check, or the payment would count twice.
	replaced, err := activelyReplaced(ctx, tx, o.ID)
	if err != nil {
		return err
	}
	f.Evidence = slices.DeleteFunc(kept, func(e payments.Evidence) bool { return e.Kind == payments.EvidenceManual && replaced[e.ID] })
	return matches.CheckConfirm(t, others, amount, o, f, allow)
}

// activelyReplaced returns the occurrence's manual payments that a match
// replaces now (an active manual_payment_replacements row, ADR-0049).
func activelyReplaced(ctx context.Context, tx *sql.Tx, occurrenceID string) (map[string]bool, error) {
	rows, err := tx.QueryContext(ctx, "SELECT r.manual_payment_id FROM manual_payment_replacements r JOIN manual_payments p ON p.id = r.manual_payment_id"+
		" WHERE p.occurrence_id = ? AND r.restored_at IS NULL", occurrenceID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// entry is a history entry to record: the change, the state and amount after
// it and the reason given.
type entry struct {
	action matches.Action
	state  matches.State
	amount money.Money
	reason *string
	// id is the entry's identifier when the caller chose it in advance (to
	// refer to it from manual_payment_replacements); empty for a new one.
	id string
}

// event appends a history entry with how its actor came (migration 0023) and
// the occurrence's version after the change.
func (s *Store) event(ctx context.Context, tx *sql.Tx, matchID string, e entry, actor audit.Actor, occurrenceVersion int64, at time.Time) error {
	if e.id == "" {
		e.id = s.newID()
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)"+
		" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		e.id, matchID, string(e.action), string(e.state), sqlvalue.Amount{Decimal: e.amount.Amount()}, sqlvalue.Currency{Currency: e.amount.Currency()},
		string(storedKind(actor.Kind)), nullable(actor.UserID), e.reason, store.Timestamp{Time: at}, string(storedVia(actor)), occurrenceVersion)
	if err != nil {
		return fmt.Errorf("matches: history: %w", err)
	}
	return nil
}

// storedKind keeps the actor kinds the tables accept; anything else is
// recorded as the system.
func storedKind(k audit.ActorKind) audit.ActorKind {
	switch k {
	case audit.ActorUser, audit.ActorToken:
		return k
	}
	return audit.ActorSystem
}

// storedVia is how the actor came, kept consistent with storedKind: an actor
// recorded as the system came as the system.
func storedVia(actor audit.Actor) audit.Via {
	if storedKind(actor.Kind) == audit.ActorSystem {
		return audit.ViaSystem
	}
	return actor.Channel()
}

// change is one match's part of a decision: the match, its state before and
// the history entry to record.
type change struct {
	id   string
	from matches.State
	e    entry
}

// finish completes a change of one match; see finishAll. before are the
// changes of other matches the same decision made, recorded ahead of it.
func (s *Store) finish(ctx context.Context, tx *sql.Tx, e entry, actor audit.Actor, id, occurrenceID string, from matches.State, at time.Time, before ...change) (matches.Change, error) {
	ms, res, err := s.finishAll(ctx, tx, append(before, change{id, from, e}), actor, occurrenceID, at)
	if err != nil {
		return matches.Change{}, err
	}
	return matches.Change{Match: ms[len(ms)-1], Result: res}, nil
}

// finishAll completes one decision about matches of one occurrence: it bumps
// the occurrence's version once, appends each match's history entry (with that
// new version), records the audit events and reads the results.
func (s *Store) finishAll(ctx context.Context, tx *sql.Tx, changes []change, actor audit.Actor, occurrenceID string, at time.Time) ([]matches.Match, payments.Change, error) {
	o, err := occstore.GetTx(ctx, tx, occurrenceID)
	if err != nil {
		return nil, payments.Change{}, err
	}
	v, err := store.UpdateVersioned(ctx, tx, "commitment_occurrences", "updated_at = ?", o.ID, o.Version, store.Timestamp{Time: at})
	if err != nil {
		return nil, payments.Change{}, err
	}
	// All entries first: the undo a match reports depends on its group's.
	for _, c := range changes {
		if err := s.event(ctx, tx, c.id, c.e, actor, v, at); err != nil {
			return nil, payments.Change{}, err
		}
	}
	out := make([]matches.Match, len(changes))
	for i, c := range changes {
		if out[i], err = getTx(ctx, tx, c.id); err != nil {
			return nil, payments.Change{}, err
		}
		ev := matches.AuditEvent(c.e.action, actor, out[i], c.from, at)
		ev.Details["via"] = string(storedVia(actor)) // the same provenance the history entry stores
		if len(changes) > 1 {                        // a group decision
			ev.Details["occurrence_version"] = strconv.FormatInt(v, 10)
		}
		if err := s.audit.WriteAudit(ctx, tx, ev); err != nil {
			return nil, payments.Change{}, err
		}
	}
	ch, err := paymentstore.ChangeTx(ctx, tx, s.zone.In(ctx), o.ID)
	if err != nil {
		return nil, payments.Change{}, err
	}
	return out, ch, nil
}

// Create stores a new match after checking it against the transaction, the
// occurrence and, for a confirmation, the allocations and evidence already
// recorded.
func (s *Store) Create(ctx context.Context, actor audit.Actor, n matches.New) (matches.Change, error) {
	if err := commitments.Validation(n.Validate()); err != nil {
		return matches.Change{}, err
	}
	var ch matches.Change
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		t, err := transactionTx(ctx, tx, n.TransactionID)
		if err != nil {
			return err
		}
		o, err := occstore.GetTx(ctx, tx, n.OccurrenceID)
		if errors.Is(err, resource.ErrNotFound) {
			return matches.ErrOccurrenceNotFound
		}
		if err != nil {
			return err
		}
		if o.CancelledAt != nil {
			return occurrences.ErrCancelled
		}
		if err := matches.CheckTarget(t, o, n.Amount); err != nil {
			return err
		}
		var open int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM payment_matches WHERE transaction_id = ? AND occurrence_id = ? AND state IN ('suggested', 'confirmed')",
			string(t.ID), o.ID).Scan(&open); err != nil {
			return err
		}
		if open > 0 {
			return matches.ErrDuplicate
		}
		automated := automation(actor)
		if automated && n.Origin == matches.OriginUser {
			return matches.ErrActorOrigin
		}
		if automated && n.AllowOverpayment {
			return matches.ErrActorOverpayment
		}
		action := matches.ActionSuggested
		var closing []matches.Match
		// "|| automated": an automation actor is held to the automatic rules
		// whatever origin it claims, as in Confirm and Correct.
		if n.State == matches.StateConfirmed && (n.Origin == matches.OriginAutoRule || automated) {
			var others int
			if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM payment_matches WHERE transaction_id = ? AND state IN ('suggested', 'confirmed')", string(t.ID)).Scan(&others); err != nil {
				return err
			}
			tol, err := commitmentTolerance(ctx, tx, o.ID)
			if err != nil {
				return err
			}
			planned, err := activePlannedDate(ctx, tx, o.ID)
			if err != nil {
				return err
			}
			if err := matches.CheckAutoPlanned(t, others, n.Amount, o, tol, planned); err != nil {
				return err
			}
			if n.RuleID != "" {
				if err := checkRuleConfirming(ctx, tx, n.RuleID); err != nil {
					return err
				}
			}
		}
		if n.State == matches.StateConfirmed {
			if closing, err = s.droppedToClose(ctx, tx, actor, t, o, n.Amount, "", n.AllowOverpayment); err != nil {
				return err
			}
			action = matches.ActionConfirmed
		}
		now := s.now().UTC()
		id := s.newID()
		changes, err := closeDropped(ctx, tx, actor, closing, now)
		if err != nil {
			return err
		}
		var decidedKind, decidedUser, decidedVia, decidedAt, tolAmt, tolCur, bankState any
		if n.State == matches.StateConfirmed {
			tol, err := s.withinTolerance(ctx, tx, o, n.Amount, "")
			if err != nil {
				return err
			}
			if tol != nil {
				tolAmt, tolCur = sqlvalue.Amount{Decimal: tol.Amount()}, sqlvalue.Currency{Currency: tol.Currency()}
			}
			decidedKind, decidedUser, decidedVia, decidedAt = string(storedKind(actor.Kind)), nullable(actor.UserID), string(storedVia(actor)), store.Timestamp{Time: now}
			bankState = pendingState(t)
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO payment_matches (id, transaction_id, occurrence_id, amount, currency, origin, state, created_by_kind, created_by_user,"+
			" decided_by_kind, decided_by_user, decided_at, reason, created_at, updated_at, tolerance_amount, tolerance_currency, created_by_via, decided_by_via, bank_state)"+
			" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			id, string(t.ID), o.ID, sqlvalue.Amount{Decimal: n.Amount.Amount()}, sqlvalue.Currency{Currency: n.Amount.Currency()}, string(n.Origin), string(n.State),
			string(storedKind(actor.Kind)), nullable(actor.UserID), decidedKind, decidedUser, decidedAt, n.Reason, store.Timestamp{Time: now}, store.Timestamp{Time: now}, tolAmt, tolCur,
			string(storedVia(actor)), decidedVia, bankState); err != nil {
			if isUniqueViolation(err) {
				return matches.ErrDuplicate
			}
			return fmt.Errorf("matches: create: %w", err)
		}
		if n.RuleID != "" {
			// Record which rule made the match. A rule deleted since the
			// snapshot leaves no link: the match is then an ordinary
			// suggestion that the built-in rule decides.
			if _, err := tx.ExecContext(ctx, "INSERT INTO payment_match_rules (match_id, rule_id) SELECT ?, id FROM matching_rules WHERE id = ?", id, n.RuleID); err != nil {
				return fmt.Errorf("matches: create: link rule: %w", err)
			}
		}
		ch, err = s.finish(ctx, tx, entry{action, n.State, n.Amount, n.Reason, ""}, actor, id, o.ID, "", now, changes...)
		return err
	})
	return ch, err
}

// automation says whether the actor is neither a user nor a token: such a
// change is held to the automatic-matching rules (decision D8) whatever origin
// it claims.
func automation(actor audit.Actor) bool {
	return actor.Kind != audit.ActorUser && actor.Kind != audit.ActorToken
}

func isUniqueViolation(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

// at reads a match and checks its version.
func at(ctx context.Context, tx *sql.Tx, id string, expected int64) (matches.Match, error) {
	m, err := getTx(ctx, tx, id)
	if err != nil {
		return matches.Match{}, err
	}
	if m.Version != expected {
		return matches.Match{}, &resource.VersionConflictError{Expected: expected, Current: m.Version}
	}
	if m.Purged != nil {
		return matches.Match{}, matches.ErrEvidencePurged
	}
	return m, nil
}

// decide moves a match from one of the states in from to the state to.
//
// check, when set, runs inside the transaction before the change, with the
// identifier the change's history entry will have and the change's time. It
// returns the changes it made to other matches as part of the decision. An
// unmatch restores the manual payments the match replaced (ADR-0049).
func (s *Store) decide(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string, a matches.Action, to matches.State,
	check func(ctx context.Context, tx *sql.Tx, m matches.Match, eventID string, now time.Time) ([]change, error), from ...matches.State) (matches.Change, error) {
	if err := commitments.Validation(matches.ValidateReason(reason)); err != nil {
		return matches.Change{}, err
	}
	var ch matches.Change
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		m, err := at(ctx, tx, id, expected)
		if err != nil {
			return err
		}
		allowed := false
		for _, f := range from {
			allowed = allowed || m.State == f
		}
		if !allowed {
			return matches.ErrTransition
		}
		if automation(actor) {
			if err := refuseAutomation(ctx, tx, a, m); err != nil {
				return err
			}
		}
		now := s.now().UTC()
		eventID := s.newID()
		var others []change
		if check != nil {
			if others, err = check(ctx, tx, m, eventID, now); err != nil {
				return err
			}
		}
		if a == matches.ActionUnmatched {
			if err := s.restore(ctx, tx, actor, m, eventID, a, now); err != nil {
				return err
			}
		}
		if err := writeDecision(ctx, tx, actor, m, to, reason, now); err != nil {
			return err
		}
		ch, err = s.finish(ctx, tx, entry{a, to, m.Amount, reason, eventID}, actor, m.ID, m.OccurrenceID, m.State, now, others...)
		return err
	})
	return ch, err
}

// writeDecision records the actor's decision on the match: its new state, who
// decided, when and why. What the bank did (bank_state) is answered by it, and
// starts again for a payment that is pending.
func writeDecision(ctx context.Context, tx *sql.Tx, actor audit.Actor, m matches.Match, to matches.State, reason *string, now time.Time) error {
	var bankState any
	if to == matches.StateConfirmed {
		bankState = pendingState(m.Transaction)
	}
	_, err := store.UpdateVersioned(ctx, tx, "payment_matches", "state = ?, bank_state = ?, decided_by_kind = ?, decided_by_user = ?, decided_by_via = ?, decided_at = ?, reason = ?, updated_at = ?",
		m.ID, m.Version, string(to), bankState, string(storedKind(actor.Kind)), nullable(actor.UserID), string(storedVia(actor)), store.Timestamp{Time: now}, reason, store.Timestamp{Time: now})
	return err
}

// refuseAutomation applies decision D33 to a decision by automation. Unmatch
// and reverse are refused outright, its own confirmations included: a
// provider reversal signal is a warning for the user, not an automatic
// undo. Reject is allowed only for a suggestion with no person in its history.
func refuseAutomation(ctx context.Context, tx *sql.Tx, a matches.Action, m matches.Match) error {
	switch a {
	case matches.ActionUnmatched, matches.ActionReversed:
		return matches.ErrActorUndo
	case matches.ActionRejected:
		return refuseUndo(ctx, tx, m)
	}
	return nil
}

// refuseUndo refuses a reject of a suggestion a person touched. A person
// did when any history event (suggestion, confirmation, correction) came from
// a user or token; a correction does not change the latest decision, so the
// history is the rule. The DecidedBy check below is only a fast path to the
// same answer.
func refuseUndo(ctx context.Context, tx *sql.Tx, m matches.Match) error {
	if m.DecidedBy != nil && (m.DecidedBy.Kind == audit.ActorUser || m.DecidedBy.Kind == audit.ActorToken) {
		return matches.ErrActorUndo
	}
	var n int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM payment_match_events WHERE match_id = ? AND actor_kind IN ('user', 'token')", m.ID).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return matches.ErrActorUndo
	}
	return nil
}

// Confirm confirms a suggestion: the transaction must be countable, the
// allocation must fit the transaction and, unless allowed, the occurrence's
// amount.
func (s *Store) Confirm(ctx context.Context, actor audit.Actor, id string, expected int64, allow bool, reason *string) (matches.Change, error) {
	return s.confirm(ctx, actor, id, expected, allow, reason)
}

// checkRuleConfirming refuses an automatic confirmation for a rule that is
// gone, archived, disabled or not marked as confirming right now.
func checkRuleConfirming(ctx context.Context, tx *sql.Tx, ruleID string) error {
	var confirming, enabled, archived int
	err := tx.QueryRowContext(ctx, "SELECT confirming, enabled, archived_at IS NOT NULL FROM matching_rules WHERE id = ?", ruleID).Scan(&confirming, &enabled, &archived)
	if errors.Is(err, sql.ErrNoRows) {
		return matches.ErrAutoRule
	}
	if err != nil {
		return err
	}
	if confirming == 0 || enabled == 0 || archived != 0 {
		return matches.ErrAutoRule
	}
	return nil
}

// ConfirmAuto confirms one of the matching engine's suggestions as the
// system (task X2, ADR-0039). The automatic rules apply as for any automation
// actor; the tolerance is the commitment's match tolerance as the write
// transaction reads it (none means an exact amount), never a caller's value; a
// model suggestion is never confirmed this way.
func (s *Store) ConfirmAuto(ctx context.Context, id string, expected int64, reason *string) (matches.Change, error) {
	return s.confirm(ctx, audit.System, id, expected, false, reason)
}

// commitmentTolerance reads the match tolerance of the commitment an
// occurrence belongs to; the zero value means none.
func commitmentTolerance(ctx context.Context, tx *sql.Tx, occurrenceID string) (money.Money, error) {
	var amt sql.Null[sqlvalue.Amount]
	var cur sql.Null[sqlvalue.Currency]
	err := tx.QueryRowContext(ctx, "SELECT c.match_tolerance_amount, c.match_tolerance_currency FROM commitment_occurrences o JOIN commitments c ON c.id = o.commitment_id WHERE o.id = ?",
		occurrenceID).Scan(&amt, &cur)
	if err != nil {
		return money.Money{}, err
	}
	if !amt.Valid {
		return money.Money{}, nil
	}
	return sqlvalue.Money(amt.V, cur.V)
}

// activePlannedDate is the planned date of the occurrence's active deferral
// plan, nil when it has none (an undone plan does not count). It is read
// inside the write transaction, like the tolerance (decision D-DF 7).
func activePlannedDate(ctx context.Context, tx *sql.Tx, occurrenceID string) (*calendar.Date, error) {
	var d sqlvalue.Date
	err := tx.QueryRowContext(ctx, "SELECT planned_date FROM deferral_plans WHERE occurrence_id = ? AND undone_at IS NULL", occurrenceID).Scan(&d)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &d.Date, nil
}

// withinTolerance returns the commitment's match tolerance when a confirmed
// match of amount to o is confirmed within it: the occurrence's counted
// evidence, with this match, is confirmed bank matches alone (no manual
// payment), in the occurrence's currency, short of its amount by no more than
// the tolerance (D39 5a, ADR-0042). Nil otherwise. except is the match being
// confirmed or corrected, left out of the existing evidence.
func (s *Store) withinTolerance(ctx context.Context, tx *sql.Tx, o occurrences.Occurrence, amount money.Money, except string) (*money.Money, error) {
	tol, err := commitmentTolerance(ctx, tx, o.ID)
	if err != nil {
		return nil, err
	}
	cur := o.Amount.Currency()
	if !tol.IsValid() || tol.Currency() != cur || tol.Sign() <= 0 || amount.Currency() != cur {
		return nil, nil
	}
	facts, err := paymentstore.FactsTx(ctx, tx, s.zone.In(ctx), []string{o.ID})
	if err != nil {
		return nil, err
	}
	total := amount
	for _, e := range facts[o.ID].Evidence {
		switch {
		case e.Kind == payments.EvidenceBankTransaction && e.ID == except:
		case e.Kind != payments.EvidenceBankTransaction:
			return nil, nil // manual evidence: the user's own payment is never rounded up
		case e.Amount.Currency() == cur:
			if total, err = total.Add(e.Amount); err != nil {
				return nil, err
			}
		}
	}
	if c, _ := total.Cmp(o.Amount); c >= 0 {
		return nil, nil
	}
	gap, _ := o.Amount.Sub(total)
	if c, _ := gap.Cmp(tol); c > 0 {
		return nil, nil
	}
	return &tol, nil
}

// recordTolerance stores on the match the tolerance it is confirmed within,
// or clears it (migration 0021).
func (s *Store) recordTolerance(ctx context.Context, tx *sql.Tx, id string, o occurrences.Occurrence, amount money.Money) error {
	tol, err := s.withinTolerance(ctx, tx, o, amount, id)
	if err != nil {
		return err
	}
	var amt, cur any
	if tol != nil {
		amt, cur = sqlvalue.Amount{Decimal: tol.Amount()}, sqlvalue.Currency{Currency: tol.Currency()}
	}
	_, err = tx.ExecContext(ctx, "UPDATE payment_matches SET tolerance_amount = ?, tolerance_currency = ? WHERE id = ?", amt, cur, id)
	return err
}

func (s *Store) confirm(ctx context.Context, actor audit.Actor, id string, expected int64, allow bool, reason *string) (matches.Change, error) {
	return s.confirmWith(ctx, actor, id, expected, allow, reason, nil)
}

// confirmWith confirms a suggestion, or accepts a payment that was booked with
// another amount than the one confirmed while it was pending, or came back after
// the occurrence was paid otherwise (ADR-0128). before, when set, runs inside the
// transaction ahead of the confirmation's checks (ConfirmReplacing marks the
// manual payments replaced there, so the checks see the evidence that
// remains).
func (s *Store) confirmWith(ctx context.Context, actor audit.Actor, id string, expected int64, allow bool, reason *string,
	before func(ctx context.Context, tx *sql.Tx, m matches.Match, eventID string, now time.Time) error) (matches.Change, error) {
	return s.decide(ctx, actor, id, expected, reason, matches.ActionConfirmed, matches.StateConfirmed, func(ctx context.Context, tx *sql.Tx, m matches.Match, eventID string, now time.Time) ([]change, error) {
		accept := m.State == matches.StateConfirmed
		back := m.BankState == matches.BankAlreadyPaid
		if accept && (automation(actor) || (!back && (m.BankState != matches.BankAmountChanged || before != nil))) {
			return nil, matches.ErrTransition
		}
		if before != nil {
			if err := before(ctx, tx, m, eventID, now); err != nil {
				return nil, err
			}
		}
		o, err := occstore.GetTx(ctx, tx, m.OccurrenceID)
		if err != nil {
			return nil, err
		}
		if err := matches.CheckTarget(m.Transaction, o, m.Amount); err != nil {
			return nil, err
		}
		if accept {
			// A changed amount adds nothing: the match counts already, so what it
			// pays the occurrence was allowed before. One that came back after
			// the occurrence was paid otherwise does not count yet.
			if err := s.checkConfirm(ctx, tx, m.Transaction, o, m.Amount, m.ID, allow || !back); err != nil {
				return nil, err
			}
			return nil, s.recordTolerance(ctx, tx, m.ID, o, m.Amount)
		}
		if automation(actor) {
			if allow {
				return nil, matches.ErrActorOverpayment
			}
			if m.Origin == matches.OriginModel {
				return nil, matches.ErrAutoModel
			}
			var others int
			if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM payment_matches WHERE transaction_id = ? AND id <> ? AND state IN ('suggested', 'confirmed')",
				string(m.Transaction.ID), m.ID).Scan(&others); err != nil {
				return nil, err
			}
			tolerance, err := commitmentTolerance(ctx, tx, o.ID)
			if err != nil {
				return nil, err
			}
			planned, err := activePlannedDate(ctx, tx, o.ID)
			if err != nil {
				return nil, err
			}
			if err := matches.CheckAutoPlanned(m.Transaction, others, m.Amount, o, tolerance, planned); err != nil {
				return nil, err
			}
			// A suggestion a rule made is confirmed only while that rule is
			// still active and confirming, as this transaction reads it
			// (ADR-0072 point 4), not as the run's snapshot did.
			var ruleID sql.NullString
			if err := tx.QueryRowContext(ctx, "SELECT rule_id FROM payment_match_rules WHERE match_id = ?", m.ID).Scan(&ruleID); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return nil, err
			}
			if ruleID.Valid {
				if err := checkRuleConfirming(ctx, tx, ruleID.String); err != nil {
					return nil, err
				}
			}
		}
		closing, err := s.droppedToClose(ctx, tx, actor, m.Transaction, o, m.Amount, m.ID, allow)
		if err != nil {
			return nil, err
		}
		changes, err := closeDropped(ctx, tx, actor, closing, now)
		if err != nil {
			return nil, err
		}
		// Record, inside this transaction, whether it is confirmed within
		// the tolerance, so a later tolerance edit never changes it.
		return changes, s.recordTolerance(ctx, tx, m.ID, o, m.Amount)
	}, matches.StateSuggested, matches.StateConfirmed)
}

// Reject rejects a suggestion.
func (s *Store) Reject(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error) {
	return s.decide(ctx, actor, id, expected, reason, matches.ActionRejected, matches.StateRejected, nil, matches.StateSuggested)
}

// Unmatch undoes a confirmation: the transaction does not pay the
// occurrence. The occurrence's status is derived again without it.
func (s *Store) Unmatch(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error) {
	return s.decide(ctx, actor, id, expected, reason, matches.ActionUnmatched, matches.StateRejected, nil, matches.StateConfirmed)
}

// Reverse marks a confirmed match reversed: the payment was reversed, and the
// occurrence reopens.
func (s *Store) Reverse(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error) {
	return s.decide(ctx, actor, id, expected, reason, matches.ActionReversed, matches.StateReversed, nil, matches.StateConfirmed)
}

// Unconfirm takes back a confirmation (decision D42 1a, ADR-0045): the match
// is a suggestion again, exactly as it was before it was confirmed. Its
// decision and the tolerance snapshot of the confirmation (D41 3a) are
// cleared and its reason is the suggestion's again; the reason given here is
// kept in the history entry only. The occurrence's payment state is derived
// again without it.
//
// Only the person who confirmed it may (a token acts as its owner, D42 3a);
// automation never may (D33). And only inside the undo window, which the
// store checks inside the write transaction (undoChecksTx), all three at once:
//
//  1. the confirmation is the match's latest change (no correction since);
//  2. it is the person's latest match decision (no match event by them on any
//     match since, later by insertion order or later by time, so a clock
//     stepped back cannot hide a later decision; rowid reuse cannot produce a
//     later row with a lower rowid, and the one gap left is a later decision
//     that was deleted, ADR-0045 limitations): the undo notice is replaced by
//     their next change (D37);
//  3. nothing else changed the occurrence since: its version is still the one
//     the confirmation left (another match, a manual payment or its deletion,
//     a status override, a terms change, a cancellation).
//
// A match created confirmed was never a suggestion and is refused
// (ErrNotUnconfirmable): unmatch undoes it.
func (s *Store) Unconfirm(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error) {
	if err := commitments.Validation(matches.ValidateReason(reason)); err != nil {
		return matches.Change{}, err
	}
	if automation(actor) {
		return matches.Change{}, matches.ErrActorUndo
	}
	var ch matches.Change
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		m, err := at(ctx, tx, id, expected)
		if err != nil {
			return err
		}
		if m.State != matches.StateConfirmed {
			return matches.ErrTransition
		}
		c, err := undoCheckTx(ctx, tx, m)
		if err != nil {
			return err
		}
		if err := c.allows(actor.UserID); err != nil {
			return err
		}
		now := s.now().UTC()
		// Manual payments the confirmation replaced count again (ADR-0049):
		// with the match a suggestion again, the occurrence's evidence is
		// exactly what it was before the confirmation.
		eventID := s.newID()
		if err := s.restore(ctx, tx, actor, m, eventID, matches.ActionUnconfirmed, now); err != nil {
			return err
		}
		if err := backToSuggested(ctx, tx, m, c.lastRow, now); err != nil {
			return err
		}
		ch, err = s.finish(ctx, tx, entry{matches.ActionUnconfirmed, matches.StateSuggested, m.Amount, reason, eventID}, actor, m.ID, m.OccurrenceID, m.State, now)
		return err
	})
	return ch, err
}

// Correct changes the allocated amount of a suggested or confirmed match. A
// confirmed match is checked again with its new amount.
func (s *Store) Correct(ctx context.Context, actor audit.Actor, id string, expected int64, amount money.Money, allow bool, reason *string) (matches.Change, error) {
	if err := commitments.Validation(append(matches.ValidateAmount(amount), matches.ValidateReason(reason)...)); err != nil {
		return matches.Change{}, err
	}
	if automation(actor) {
		return matches.Change{}, matches.ErrActorCorrect
	}
	var ch matches.Change
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		m, err := at(ctx, tx, id, expected)
		if err != nil {
			return err
		}
		if !m.State.Open() {
			return matches.ErrTransition
		}
		o, err := occstore.GetTx(ctx, tx, m.OccurrenceID)
		if err != nil {
			return err
		}
		if err := matches.CheckTarget(m.Transaction, o, amount); err != nil {
			return err
		}
		if m.State == matches.StateConfirmed {
			if err := s.checkConfirm(ctx, tx, m.Transaction, o, amount, m.ID, allow); err != nil {
				return err
			}
		}
		now := s.now().UTC()
		// A correction answers a payment booked with another amount, or back
		// after the occurrence was paid otherwise (ADR-0128).
		bankState := nullable(string(m.BankState))
		if m.BankState == matches.BankAmountChanged || m.BankState == matches.BankAlreadyPaid {
			bankState = pendingState(m.Transaction)
		}
		if _, err := store.UpdateVersioned(ctx, tx, "payment_matches", "amount = ?, bank_state = ?, reason = ?, updated_at = ?",
			m.ID, expected, sqlvalue.Amount{Decimal: amount.Amount()}, bankState, reason, store.Timestamp{Time: now}); err != nil {
			return err
		}
		if m.State == matches.StateConfirmed {
			if err := s.recordTolerance(ctx, tx, m.ID, o, amount); err != nil {
				return err
			}
		}
		ch, err = s.finish(ctx, tx, entry{matches.ActionCorrected, m.State, amount, reason, ""}, actor, m.ID, o.ID, m.State, now)
		return err
	})
	return ch, err
}
