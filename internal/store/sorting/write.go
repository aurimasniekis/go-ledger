package sorting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

// writer changes values inside one transaction and records each for run.
type writer struct {
	tx    *sql.Tx
	actor audit.Actor
	run   string
	at    time.Time
}

// set writes an automatic value where it may ([sorting.Stored.Takes]) and
// reports whether it did. st is brought up to date.
func (w writer) set(ctx context.Context, st *sorting.Stored, f sorting.Field, value string, origin organisation.Origin, source string) (bool, error) {
	if !st.Takes(f, value, origin) {
		return false, nil
	}
	if ok, err := w.valid(ctx, st, f, value); err != nil || !ok {
		return false, err
	}
	before := st.Of(f)
	if f == sorting.FieldLabels {
		before = st.Label(value)
	}
	if err := w.put(ctx, st, f, value, origin, source); err != nil {
		return false, err
	}
	return true, w.record(ctx, st.ID, f, before, record{Value: value, Origin: origin, Source: source})
}

// valid checks what stored data must allow: nothing archived, and a fee
// belongs to a payment that is not a fee itself.
func (w writer) valid(ctx context.Context, st *sorting.Stored, f sorting.Field, value string) (bool, error) {
	var q string
	switch f {
	case sorting.FieldCategory:
		q = "SELECT count(*) FROM categories WHERE id = ? AND archived_at IS NULL"
	case sorting.FieldLabels:
		q = "SELECT count(*) FROM labels WHERE id = ? AND archived_at IS NULL"
	case sorting.FieldFeeOf:
		if value == st.ID {
			return false, nil
		}
		n, err := count(ctx, w.tx, "SELECT (SELECT count(*) FROM transaction_fee_links WHERE payment_id = ?1) + (SELECT count(*) FROM transaction_fee_links WHERE fee_id = ?2 AND payment_id IS NOT NULL)", st.ID, value)
		if err != nil || n > 0 {
			return false, err
		}
		q = "SELECT count(*) FROM bank_transactions WHERE id = ?"
	default:
		return true, nil
	}
	n, err := count(ctx, w.tx, q, value)
	return n == 1, err
}

// put writes a value and brings st up to date. It checks nothing.
func (w writer) put(ctx context.Context, st *sorting.Stored, f sorting.Field, value string, origin organisation.Origin, source string) error {
	held := sorting.Held{Value: value, Origin: origin, Source: source}
	kind, user, via := who(w.actor)
	switch f {
	case sorting.FieldTitle, sorting.FieldBranch, sorting.FieldKind:
		if _, err := w.tx.ExecContext(ctx, "INSERT INTO transaction_details (transaction_id, field, value, origin, source, set_by_kind, set_by_user, set_by_via, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (transaction_id, field) DO UPDATE SET value = excluded.value, origin = excluded.origin, source = excluded.source, set_by_kind = excluded.set_by_kind,"+
			" set_by_user = excluded.set_by_user, set_by_via = excluded.set_by_via, set_at = excluded.set_at",
			st.ID, string(f), value, string(origin), source, kind, user, via, ts(w.at)); err != nil {
			return err
		}
		switch f {
		case sorting.FieldTitle:
			st.Title = held
		case sorting.FieldBranch:
			st.Branch = held
		default:
			st.Kind = held
		}
	case sorting.FieldFeeOf:
		if _, err := w.tx.ExecContext(ctx, "INSERT INTO transaction_fee_links (fee_id, payment_id, origin, source, set_by_kind, set_by_user, set_by_via, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (fee_id) DO UPDATE SET payment_id = excluded.payment_id, origin = excluded.origin, source = excluded.source, set_by_kind = excluded.set_by_kind,"+
			" set_by_user = excluded.set_by_user, set_by_via = excluded.set_by_via, set_at = excluded.set_at",
			st.ID, value, string(origin), source, kind, user, via, ts(w.at)); err != nil {
			return err
		}
		st.FeeOf = held
	case sorting.FieldCategory:
		if err := orgstore.PutCategoryTx(ctx, w.tx, w.actor, st.ID, value, origin, source, w.at); err != nil {
			return err
		}
		st.Category = held
	case sorting.FieldLabels:
		if err := orgstore.PutLabelTx(ctx, w.tx, w.actor, st.ID, value, origin, source, w.at); err != nil {
			return err
		}
		st.Labels = append(slices.DeleteFunc(st.Labels, func(h sorting.Held) bool { return h.Value == value }), held)
		st.RemovedLabels = slices.DeleteFunc(st.RemovedLabels, func(id string) bool { return id == value })
	case sorting.FieldMerchant:
		e, err := merchantstore.ActiveTx(ctx, w.tx, value)
		if err != nil {
			return err
		}
		from := merchants.SourceAssistant
		if origin == organisation.OriginRule {
			from = merchants.SourceRule
		}
		if err := merchantstore.PutAnswerTx(ctx, w.tx, st.ID, e, from, w.at); err != nil {
			return err
		}
		st.MerchantID, st.MerchantName, st.MerchantOrigin = e.ID, e.DisplayName, origin
	default:
		return errors.New("sorting: unknown field " + string(f))
	}
	return nil
}

// record writes what a value was and is now to the run's list. When the run
// changes a value again, what it was before the run stays.
func (w writer) record(ctx context.Context, id string, f sorting.Field, before sorting.Held, after record) error {
	if w.run == "" {
		return nil
	}
	was := []record{}
	if before.Origin != "" || before.Value != "" {
		was = append(was, record{Value: before.Value, Origin: before.Origin, Source: before.Source, Inherited: before.Inherited})
	}
	is := []record{after}
	var oldBefore sql.Null[string]
	var oldAfter string
	err := w.tx.QueryRowContext(ctx, "SELECT before_value, after_value FROM sorting_changes WHERE run_id = ? AND transaction_id = ? AND field = ?", w.run, id, string(f)).Scan(&oldBefore, &oldAfter)
	switch {
	case noRows(err):
	case err != nil:
		return err
	default:
		wasBefore := []record{}
		if oldBefore.Valid {
			if wasBefore, err = parse(oldBefore.V); err != nil {
				return err
			}
		}
		if f != sorting.FieldLabels {
			was = wasBefore
			break
		}
		had, err := parse(oldAfter)
		if err != nil {
			return err
		}
		if i := slices.IndexFunc(had, func(r record) bool { return r.Value == after.Value }); i >= 0 {
			had[i], is = after, had
			was = wasBefore
		} else {
			was, is = append(wasBefore, was...), append(had, after)
		}
	}
	var beforeJSON any
	if len(was) > 0 {
		b, err := json.Marshal(was)
		if err != nil {
			return err
		}
		beforeJSON = string(b)
	}
	afterJSON, err := json.Marshal(is)
	if err != nil {
		return err
	}
	_, err = w.tx.ExecContext(ctx, "INSERT INTO sorting_changes (run_id, transaction_id, field, before_value, after_value, source) VALUES (?, ?, ?, ?, ?, ?)"+
		" ON CONFLICT (run_id, transaction_id, field) DO UPDATE SET before_value = excluded.before_value, after_value = excluded.after_value, source = excluded.source, undone = 0",
		w.run, id, string(f), beforeJSON, string(afterJSON), after.Source)
	return err
}

// rules gives a transaction what the rules say, as far as may allows a rule to
// write, and reports whether anything changed.
func (w writer) rules(ctx context.Context, st *sorting.Stored, sorter sorting.Sorter, may func(ruleID string) bool) (bool, error) {
	changed := false
	for _, d := range decisions(st, sorter, may) {
		ok, err := w.set(ctx, st, d.field, d.Value, organisation.OriginRule, d.source)
		if errors.Is(err, merchants.ErrArchived) || errors.Is(err, resource.ErrNotFound) {
			continue // the rule's merchant takes nothing new
		}
		if err != nil {
			return changed, err
		}
		changed = changed || ok
	}
	return changed, nil
}

type decision struct {
	field sorting.Field
	sorting.Decision
	source string
}

// commitmentRule stands for the ID of a rule where a category comes from the
// commitment of a confirmed payment.
const commitmentRule = ""

// decisions lists what the rules say about st and what is not so yet.
func decisions(st *sorting.Stored, sorter sorting.Sorter, may func(string) bool) []decision {
	res := sorter.Sort(st.Transaction)
	var out []decision
	add := func(f sorting.Field, d *sorting.Decision) {
		if d != nil && (may == nil || may(d.RuleID)) && st.Takes(f, d.Value, organisation.OriginRule) {
			out = append(out, decision{f, *d, sorting.RuleSource(d.RuleID)})
		}
	}
	add(sorting.FieldMerchant, res.Merchant)
	add(sorting.FieldTitle, res.Title)
	add(sorting.FieldCategory, res.Category)
	if c := st.Commitment; c != nil && res.Category == nil && (may == nil || may(commitmentRule)) && st.Takes(sorting.FieldCategory, c.Value, organisation.OriginRule) {
		out = append(out, decision{sorting.FieldCategory, sorting.Decision{Value: c.Value}, c.Source})
	}
	for _, l := range res.Labels {
		add(sorting.FieldLabels, &l)
	}
	return out
}

// stands reports whether a transaction still holds a value a run wrote, on
// its own row.
func stands(st *sorting.Stored, f sorting.Field, r record) bool {
	held := st.Of(f)
	if f == sorting.FieldLabels {
		held = st.Label(r.Value)
	}
	return !held.Inherited && held.Value == r.Value && held.Origin == r.Origin && (f == sorting.FieldMerchant || held.Source == r.Source)
}

// takeBack puts the value before a run's back, or removes the run's, where it
// still stands. A merchant that a lookup had named is looked up again.
func (w writer) takeBack(ctx context.Context, st *sorting.Stored, f sorting.Field, before, after []record) (left bool, err error) {
	for _, r := range after {
		if !stands(st, f, r) {
			left = true
			continue
		}
		i := 0
		if f == sorting.FieldLabels {
			i = slices.IndexFunc(before, func(b record) bool { return b.Value == r.Value })
		}
		if i >= 0 && i < len(before) && before[i].Origin.Automatic() && !before[i].Inherited {
			b := before[i]
			ok, err := w.valid(ctx, st, f, b.Value)
			if err != nil {
				return left, err
			}
			if ok {
				err = w.put(ctx, st, f, b.Value, b.Origin, b.Source)
				if err == nil {
					continue
				}
				if !errors.Is(err, merchants.ErrArchived) && !errors.Is(err, resource.ErrNotFound) {
					return left, err
				}
			}
		}
		if err := w.remove(ctx, st, f, r.Value); err != nil {
			return left, err
		}
	}
	return left, nil
}

func (w writer) remove(ctx context.Context, st *sorting.Stored, f sorting.Field, value string) error {
	var err error
	switch f {
	case sorting.FieldTitle, sorting.FieldBranch, sorting.FieldKind:
		_, err = w.tx.ExecContext(ctx, "DELETE FROM transaction_details WHERE transaction_id = ? AND field = ?", st.ID, string(f))
	case sorting.FieldFeeOf:
		_, err = w.tx.ExecContext(ctx, "DELETE FROM transaction_fee_links WHERE fee_id = ?", st.ID)
	case sorting.FieldCategory:
		_, err = w.tx.ExecContext(ctx, "DELETE FROM category_assignments WHERE object_type = 'transaction' AND object_id = ?", st.ID)
	case sorting.FieldLabels:
		_, err = w.tx.ExecContext(ctx, "DELETE FROM label_assignments WHERE object_type = 'transaction' AND object_id = ? AND label_id = ?", st.ID, value)
	case sorting.FieldMerchant:
		_, err = w.tx.ExecContext(ctx, "DELETE FROM merchant_enrichments WHERE transaction_id = ? AND source IN ('assistant', 'rule')", st.ID)
	}
	return err
}
