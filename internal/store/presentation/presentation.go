// Package presentation stores how a transaction is shown (ADR-0121): its title,
// branch and kind, and the payment a fee belongs to, in the tables of migration
// 0048_readable_transactions. It never writes a bank transaction. Every change
// is written in one transaction with its audit event.
package presentation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var _ presentation.Store = (*Store)(nil)

// Store keeps transaction details on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
}

// New returns a Store. aw records the audit events and is required; now
// defaults to time.Now.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time) *Store {
	if aw == nil {
		panic("presentation.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	return &Store{db: db, audit: aw, now: now}
}

func jsonIDs(ids []string) (string, error) {
	b, err := json.Marshal(append([]string{}, ids...))
	return string(b), err
}

func storedActor(a audit.Actor) (kind string, user any, via string) {
	switch a.Kind {
	case audit.ActorUser, audit.ActorToken:
		if a.UserID != "" {
			user = a.UserID
		}
		return string(a.Kind), user, string(a.Channel())
	}
	return string(audit.ActorSystem), nil, string(audit.ViaSystem)
}

// lineSQL walks from each root (a JSON array, ?1) to the pending transactions
// it superseded, so that what was said about a pending payment holds for its
// booking. The depth is bounded as in the organisation store.
const lineSQL = "WITH RECURSIVE line(root, id, depth) AS (SELECT DISTINCT value, value, 0 FROM json_each(?1)" +
	" UNION ALL SELECT line.root, b.id, line.depth + 1 FROM line JOIN bank_transactions b ON b.superseded_by = line.id WHERE line.depth < 8) "

// heads returns, for each id, the transaction that stands for it now: itself,
// or the booking that superseded it.
func heads(ctx context.Context, tx *sql.Tx, ids []string) (map[string]string, error) {
	out := make(map[string]string, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "WITH RECURSIVE up(root, id, depth) AS (SELECT DISTINCT value, value, 0 FROM json_each(?1)"+
		" UNION ALL SELECT up.root, b.superseded_by, up.depth + 1 FROM up JOIN bank_transactions b ON b.id = up.id WHERE b.superseded_by IS NOT NULL AND up.depth < 8)"+
		" SELECT root, id FROM up ORDER BY depth", list)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var root, id string
		if err := rows.Scan(&root, &id); err != nil {
			return nil, err
		}
		out[root] = id // the farthest comes last
	}
	return out, rows.Err()
}

type setBy struct {
	origin, source, kind, via string
	user                      sql.Null[string]
	at                        store.Timestamp
}

func (s setBy) actor() audit.Actor {
	return audit.Actor{Kind: audit.ActorKind(s.kind), UserID: s.user.V, Via: audit.Via(s.via)}
}

const setByColumns = "origin, source, set_by_kind, set_by_user, set_by_via, set_at"

func (s *setBy) dest() []any {
	return []any{&s.origin, &s.source, &s.kind, &s.user, &s.via, &s.at}
}

// effectiveDetails returns the details that hold for each root: the nearest
// one along its line, unless that one could not have replaced a farther one
// (an inherited value of the person outranks the booking's automatic one).
func effectiveDetails(ctx context.Context, tx *sql.Tx, ids []string) (map[string]presentation.Details, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, lineSQL+"SELECT line.root, line.depth, d.field, d.value, "+prefixed("d")+
		" FROM line JOIN transaction_details d ON d.transaction_id = line.id ORDER BY line.depth, line.id", list)
	if err != nil {
		return nil, fmt.Errorf("presentation: read details: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]presentation.Details{}
	for rows.Next() {
		var root, field, value string
		var depth int
		var by setBy
		if err := rows.Scan(append([]any{&root, &depth, &field, &value}, by.dest()...)...); err != nil {
			return nil, err
		}
		d := &presentation.Detail{Value: value, Origin: organisation.Origin(by.origin), Source: by.source, By: by.actor(), At: by.at.Time, Inherited: depth > 0}
		cur := out[root]
		if old := cur.Detail(presentation.Field(field)); old != nil && organisation.CanReplace(d.Origin, old.Origin) {
			continue
		}
		switch presentation.Field(field) {
		case presentation.FieldTitle:
			cur.Title = d
		case presentation.FieldBranch:
			cur.Branch = d
		case presentation.FieldKind:
			cur.Kind = d
		}
		out[root] = cur
	}
	return out, rows.Err()
}

func prefixed(alias string) string {
	return alias + ".origin, " + alias + ".source, " + alias + ".set_by_kind, " + alias + ".set_by_user, " + alias + ".set_by_via, " + alias + ".set_at"
}

// effectiveLinks returns the fee link that holds for each root, its payment
// given as the transaction that stands for it now.
func effectiveLinks(ctx context.Context, tx *sql.Tx, ids []string) (map[string]*presentation.FeeLink, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, lineSQL+"SELECT line.root, line.depth, l.payment_id, "+prefixed("l")+
		" FROM line JOIN transaction_fee_links l ON l.fee_id = line.id ORDER BY line.depth, line.id", list)
	if err != nil {
		return nil, fmt.Errorf("presentation: read fee links: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]*presentation.FeeLink{}
	var payments []string
	for rows.Next() {
		var root string
		var depth int
		var payment sql.Null[string]
		var by setBy
		if err := rows.Scan(append([]any{&root, &depth, &payment}, by.dest()...)...); err != nil {
			return nil, err
		}
		l := &presentation.FeeLink{Origin: organisation.Origin(by.origin), Source: by.source, By: by.actor(), At: by.at.Time, Inherited: depth > 0}
		if payment.Valid {
			l.PaymentID = &payment.V
			payments = append(payments, payment.V)
		}
		if old := out[root]; old != nil && organisation.CanReplace(l.Origin, old.Origin) {
			continue
		}
		out[root] = l
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	now, err := heads(ctx, tx, payments)
	if err != nil {
		return nil, err
	}
	for _, l := range out {
		if l.PaymentID != nil {
			id := now[*l.PaymentID]
			l.PaymentID = &id
		}
	}
	return out, nil
}

// feesOf returns the fees of each root, sorted: the fees whose link holds and
// leads to the transaction that stands for the root now.
func feesOf(ctx context.Context, tx *sql.Tx, ids []string) (map[string][]string, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, lineSQL+"SELECT DISTINCT line.root, l.fee_id FROM line JOIN transaction_fee_links l ON l.payment_id = line.id", list)
	if err != nil {
		return nil, fmt.Errorf("presentation: read fees: %w", err)
	}
	defer func() { _ = rows.Close() }()
	named := map[string][]string{}
	var fees []string
	for rows.Next() {
		var root, fee string
		if err := rows.Scan(&root, &fee); err != nil {
			return nil, err
		}
		named[root] = append(named[root], fee)
		fees = append(fees, fee)
	}
	if err := rows.Err(); err != nil || len(fees) == 0 {
		return nil, err
	}
	now, err := heads(ctx, tx, append(slices.Clone(ids), fees...))
	if err != nil {
		return nil, err
	}
	var current []string
	for _, f := range fees {
		current = append(current, now[f])
	}
	links, err := effectiveLinks(ctx, tx, current)
	if err != nil {
		return nil, err
	}
	out := map[string][]string{}
	for root, fs := range named {
		for _, f := range fs {
			f = now[f]
			if l := links[f]; l != nil && l.PaymentID != nil && *l.PaymentID == now[root] && !slices.Contains(out[root], f) {
				out[root] = append(out[root], f)
			}
		}
		slices.Sort(out[root])
	}
	return out, nil
}

func batch(ctx context.Context, tx *sql.Tx, ids []string) (map[string]presentation.Details, error) {
	out, err := effectiveDetails(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	links, err := effectiveLinks(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	fees, err := feesOf(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	for id, l := range links {
		d := out[id]
		d.FeeOf = l
		out[id] = d
	}
	for id, f := range fees {
		if len(f) > 0 {
			d := out[id]
			d.Fees = f
			out[id] = d
		}
	}
	return out, nil
}

func one(ctx context.Context, tx *sql.Tx, id string) (presentation.Details, error) {
	m, err := batch(ctx, tx, []string{id})
	return m[id], err
}

// Batch implements [presentation.Store].
func (s *Store) Batch(ctx context.Context, ids []string) (map[string]presentation.Details, error) {
	if len(ids) == 0 {
		return map[string]presentation.Details{}, nil
	}
	var out map[string]presentation.Details
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = batch(ctx, tx, ids)
		return err
	})
	return out, err
}

func exists(ctx context.Context, tx *sql.Tx, id string) error {
	if !resource.ValidID(id) {
		return resource.ErrNotFound
	}
	var n int
	err := tx.QueryRowContext(ctx, "SELECT 1 FROM bank_transactions WHERE id = ?", id).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return resource.ErrNotFound
	}
	return err
}

// Get implements [presentation.Store].
func (s *Store) Get(ctx context.Context, id string) (presentation.Details, error) {
	var out presentation.Details
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if err := exists(ctx, tx, id); err != nil {
			return err
		}
		out, err = one(ctx, tx, id)
		return err
	})
	return out, err
}

func (s *Store) event(ctx context.Context, tx *sql.Tx, action audit.Action, actor audit.Actor, id string, at time.Time, details map[string]string) error {
	_, _, via := storedActor(actor)
	details["via"] = via
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: action, Actor: actor, TargetType: "transaction", TargetID: id, At: at, Details: details})
}

func fieldErr(field, msg string) error {
	return commitments.Validation([]commitments.FieldError{{Field: field, Message: msg}})
}

func putDetail(ctx context.Context, tx *sql.Tx, id string, f presentation.Field, value string, o organisation.Origin, source string, actor audit.Actor, at time.Time) error {
	kind, user, via := storedActor(actor)
	_, err := tx.ExecContext(ctx, "INSERT INTO transaction_details (transaction_id, field, value, "+setByColumns+") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"+
		" ON CONFLICT (transaction_id, field) DO UPDATE SET value = excluded.value, origin = excluded.origin, source = excluded.source,"+
		" set_by_kind = excluded.set_by_kind, set_by_user = excluded.set_by_user, set_by_via = excluded.set_by_via, set_at = excluded.set_at",
		id, string(f), value, string(o), source, kind, user, via, store.Timestamp{Time: at})
	return err
}

func putLink(ctx context.Context, tx *sql.Tx, id string, payment *string, o organisation.Origin, source string, actor audit.Actor, at time.Time) error {
	kind, user, via := storedActor(actor)
	_, err := tx.ExecContext(ctx, "INSERT INTO transaction_fee_links (fee_id, payment_id, "+setByColumns+") VALUES (?, ?, ?, ?, ?, ?, ?, ?)"+
		" ON CONFLICT (fee_id) DO UPDATE SET payment_id = excluded.payment_id, origin = excluded.origin, source = excluded.source,"+
		" set_by_kind = excluded.set_by_kind, set_by_user = excluded.set_by_user, set_by_via = excluded.set_by_via, set_at = excluded.set_at",
		id, payment, string(o), source, kind, user, via, store.Timestamp{Time: at})
	return err
}

// from names the origin of what a change replaces.
func from[T any](v *T, origin func(*T) organisation.Origin) string {
	if v == nil {
		return "none"
	}
	return string(origin(v))
}

func detailOrigin(d *presentation.Detail) organisation.Origin { return d.Origin }
func linkOrigin(l *presentation.FeeLink) organisation.Origin  { return l.Origin }

// write runs one change of a transaction and returns what holds after it.
func (s *Store) write(ctx context.Context, id string, do func(ctx context.Context, tx *sql.Tx, cur presentation.Details, at time.Time) error) (presentation.Details, error) {
	at := s.now().UTC()
	var out presentation.Details
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := exists(ctx, tx, id); err != nil {
			return err
		}
		cur, err := one(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := do(ctx, tx, cur, at); err != nil {
			return err
		}
		out, err = one(ctx, tx, id)
		return err
	})
	return out, err
}

// Set implements [presentation.Store].
func (s *Store) Set(ctx context.Context, actor audit.Actor, id string, f presentation.Field, value string) (presentation.Details, error) {
	value = presentation.NormalizeValue(value)
	if err := commitments.Validation(presentation.CheckValue(f, value)); err != nil {
		return presentation.Details{}, err
	}
	return s.write(ctx, id, func(ctx context.Context, tx *sql.Tx, cur presentation.Details, at time.Time) error {
		old := cur.Detail(f)
		if old != nil && !old.Inherited && old.Origin == organisation.OriginUser && old.Value == value {
			return nil // nothing changes
		}
		if err := putDetail(ctx, tx, id, f, value, organisation.OriginUser, "", actor, at); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.TransactionDetailChanged, actor, id, at, map[string]string{"field": string(f), "change": "set",
			"origin": string(organisation.OriginUser), "from": from(old, detailOrigin)})
	})
}

// automaticBefore returns the last value a rule or the assistant gave a field
// that was not undone, from the history of the sorting runs (ADR-0122), or
// none. Resetting a person's value brings it back. A run that was undone as a
// whole gives nothing, also where its undo left a person's value alone.
func automaticBefore(ctx context.Context, tx *sql.Tx, id, field string) (value, source string, o organisation.Origin, ok bool, err error) {
	var raw string
	err = tx.QueryRowContext(ctx, "SELECT c.after_value FROM sorting_changes c JOIN sorting_runs r ON r.id = c.run_id"+
		" WHERE c.transaction_id = ? AND c.field = ? AND c.undone = 0 AND r.undone_at IS NULL ORDER BY r.started_at DESC, r.id DESC LIMIT 1", id, field).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", false, nil
	}
	if err != nil {
		return "", "", "", false, err
	}
	var after []struct {
		Value  string
		Origin organisation.Origin
		Source string
	}
	if err := json.Unmarshal([]byte(raw), &after); err != nil {
		return "", "", "", false, fmt.Errorf("presentation: reading the sorting history: %w", err)
	}
	if len(after) == 0 || after[0].Value == "" {
		return "", "", "", false, nil
	}
	return after[0].Value, after[0].Source, after[0].Origin, true, nil
}

// undoChanges marks an automatic value as taken back, so that no later run
// writes it again.
func undoChanges(ctx context.Context, tx *sql.Tx, id, field, source string) error {
	_, err := tx.ExecContext(ctx, "UPDATE sorting_changes SET undone = 1 WHERE transaction_id = ? AND field = ? AND source = ? AND undone = 0", id, field, source)
	return err
}

// Reset implements [presentation.Store].
func (s *Store) Reset(ctx context.Context, actor audit.Actor, id string, f presentation.Field) (presentation.Details, error) {
	if !f.Valid() {
		return presentation.Details{}, fieldErr("field", "field must be title, branch or kind")
	}
	return s.write(ctx, id, func(ctx context.Context, tx *sql.Tx, cur presentation.Details, at time.Time) error {
		var by setBy
		err := tx.QueryRowContext(ctx, "DELETE FROM transaction_details WHERE transaction_id = ? AND field = ? RETURNING "+setByColumns, id, string(f)).Scan(by.dest()...)
		if errors.Is(err, sql.ErrNoRows) {
			if cur.Detail(f) != nil {
				return presentation.ErrInherited
			}
			return presentation.ErrNothingStored
		}
		if err != nil {
			return err
		}
		if by.origin != string(organisation.OriginUser) {
			if err := undoChanges(ctx, tx, id, string(f), by.source); err != nil {
				return err
			}
		}
		if v, source, o, ok, err := automaticBefore(ctx, tx, id, string(f)); err != nil {
			return err
		} else if ok && len(presentation.CheckValue(f, v)) == 0 {
			if err := putDetail(ctx, tx, id, f, v, o, source, audit.Actor{Kind: audit.ActorSystem}, at); err != nil {
				return err
			}
		}
		return s.event(ctx, tx, audit.TransactionDetailChanged, actor, id, at, map[string]string{"field": string(f), "change": "reset",
			"origin": string(organisation.OriginUser), "from": by.origin})
	})
}

// checkPayment refuses a payment that does not exist and a chain: a fee has no
// fees of its own, and a payment with a payment is a fee.
func checkPayment(ctx context.Context, tx *sql.Tx, fee string, cur presentation.Details, payment string) error {
	if err := exists(ctx, tx, payment); errors.Is(err, resource.ErrNotFound) {
		return fieldErr("payment_id", "payment_id names no transaction")
	} else if err != nil {
		return err
	}
	now, err := heads(ctx, tx, []string{fee, payment})
	if err != nil {
		return err
	}
	if now[fee] == now[payment] {
		return fieldErr("payment_id", "payment_id must be another transaction")
	}
	of, err := effectiveLinks(ctx, tx, []string{now[payment]})
	if err != nil {
		return err
	}
	if l := of[now[payment]]; len(cur.Fees) > 0 || (l != nil && l.PaymentID != nil) {
		return presentation.ErrFeeOfFee
	}
	return nil
}

func samePayment(l *presentation.FeeLink, payment *string) bool {
	return l != nil && (l.PaymentID == nil) == (payment == nil) && (payment == nil || *l.PaymentID == *payment)
}

// SetFeeOf implements [presentation.Store].
func (s *Store) SetFeeOf(ctx context.Context, actor audit.Actor, id string, payment *string) (presentation.Details, error) {
	return s.write(ctx, id, func(ctx context.Context, tx *sql.Tx, cur presentation.Details, at time.Time) error {
		change := "none"
		if payment != nil {
			change = "set"
			if err := checkPayment(ctx, tx, id, cur, *payment); err != nil {
				return err
			}
		}
		if l := cur.FeeOf; samePayment(l, payment) && !l.Inherited && l.Origin == organisation.OriginUser {
			return nil
		}
		if err := putLink(ctx, tx, id, payment, organisation.OriginUser, "", actor, at); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.TransactionFeeLinkChanged, actor, id, at, map[string]string{"change": change,
			"origin": string(organisation.OriginUser), "from": from(cur.FeeOf, linkOrigin)})
	})
}

// ResetFeeOf implements [presentation.Store].
func (s *Store) ResetFeeOf(ctx context.Context, actor audit.Actor, id string) (presentation.Details, error) {
	return s.write(ctx, id, func(ctx context.Context, tx *sql.Tx, cur presentation.Details, at time.Time) error {
		var by setBy
		err := tx.QueryRowContext(ctx, "DELETE FROM transaction_fee_links WHERE fee_id = ? RETURNING "+setByColumns, id).Scan(by.dest()...)
		if errors.Is(err, sql.ErrNoRows) {
			if cur.FeeOf != nil {
				return presentation.ErrInherited
			}
			return presentation.ErrNothingStored
		}
		if err != nil {
			return err
		}
		if by.origin != string(organisation.OriginUser) {
			if err := undoChanges(ctx, tx, id, "fee_of", by.source); err != nil {
				return err
			}
		}
		if v, source, o, ok, err := automaticBefore(ctx, tx, id, "fee_of"); err != nil {
			return err
		} else if ok && checkPayment(ctx, tx, id, cur, v) == nil {
			if err := putLink(ctx, tx, id, &v, o, source, audit.Actor{Kind: audit.ActorSystem}, at); err != nil {
				return err
			}
		}
		return s.event(ctx, tx, audit.TransactionFeeLinkChanged, actor, id, at, map[string]string{"change": "reset",
			"origin": string(organisation.OriginUser), "from": by.origin})
	})
}

// ApplyAutomatic implements [presentation.Store].
func (s *Store) ApplyAutomatic(ctx context.Context, actor audit.Actor, id string, a presentation.Automatic) (presentation.AutomaticResult, error) {
	if err := commitments.Validation(a.Validate()); err != nil {
		return presentation.AutomaticResult{}, err
	}
	var res presentation.AutomaticResult
	_, err := s.write(ctx, id, func(ctx context.Context, tx *sql.Tx, cur presentation.Details, at time.Time) error {
		res = presentation.AutomaticResult{}
		values := a.Values()
		for _, f := range presentation.Fields() {
			v, ok := values[f]
			old := cur.Detail(f)
			if !ok || (old != nil && (old.Value == v || !organisation.CanReplace(old.Origin, a.Origin))) {
				continue
			}
			if err := putDetail(ctx, tx, id, f, v, a.Origin, a.Source, actor, at); err != nil {
				return err
			}
			if err := s.event(ctx, tx, audit.TransactionDetailChanged, actor, id, at, map[string]string{"field": string(f), "change": "set",
				"origin": string(a.Origin), "from": from(old, detailOrigin)}); err != nil {
				return err
			}
			res.Applied = append(res.Applied, f)
		}
		if old := cur.FeeOf; a.FeeOf != nil && !samePayment(old, a.FeeOf) && (old == nil || organisation.CanReplace(old.Origin, a.Origin)) {
			if err := checkPayment(ctx, tx, id, cur, *a.FeeOf); err != nil {
				return err
			}
			if err := putLink(ctx, tx, id, a.FeeOf, a.Origin, a.Source, actor, at); err != nil {
				return err
			}
			if err := s.event(ctx, tx, audit.TransactionFeeLinkChanged, actor, id, at, map[string]string{"change": "set",
				"origin": string(a.Origin), "from": from(old, linkOrigin)}); err != nil {
				return err
			}
			res.FeeOfApplied = true
		}
		return nil
	})
	if err != nil {
		return presentation.AutomaticResult{}, err
	}
	return res, nil
}
