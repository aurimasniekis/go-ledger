package sorting

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
	"github.com/aurimasniekis/go-ledger/internal/store/sortingrules"
)

const runTarget = "sorting_run"

const runColumns = "id, kind, trigger, state, coalesce(reason, ''), planned, done, changed, started_by_kind, started_by_user, started_by_via, started_at, ended_at, undone_at"

func scanRun(scan func(...any) error) (sorting.Run, error) {
	var r sorting.Run
	var kind, via string
	var user sql.Null[string]
	var started store.Timestamp
	var ended, undone sql.Null[store.Timestamp]
	err := scan(&r.ID, &r.Kind, &r.Trigger, &r.State, &r.Reason, &r.Planned, &r.Done, &r.Changed, &kind, &user, &via, &started, &ended, &undone)
	r.StartedBy, r.StartedAt, r.EndedAt, r.UndoneAt = actorOf(kind, user, via), started.Time, timePtr(ended), timePtr(undone)
	return r, err
}

func runTx(ctx context.Context, tx *sql.Tx, id string) (sorting.Run, error) {
	r, err := scanRun(tx.QueryRowContext(ctx, "SELECT "+runColumns+" FROM sorting_runs WHERE id = ?", id).Scan)
	if noRows(err) {
		return sorting.Run{}, resource.ErrNotFound
	}
	return r, err
}

// Run returns one run or [resource.ErrNotFound].
func (s *Store) Run(ctx context.Context, id string) (sorting.Run, error) {
	var out sorting.Run
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = runTx(ctx, tx, id)
		return err
	})
	return out, err
}

// Runs returns up to limit+1 runs, newest first, older than before.
func (s *Store) Runs(ctx context.Context, kind sorting.RunKind, before string, limit int) ([]sorting.Run, error) {
	out := []sorting.Run{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return each(ctx, tx, func(scan func(...any) error) error {
			r, err := scanRun(scan)
			out = append(out, r)
			return err
		}, "SELECT "+runColumns+" FROM sorting_runs WHERE (?1 = '' OR kind = ?1) AND (?2 = '' OR id < ?2) ORDER BY id DESC LIMIT ?3", string(kind), before, limit+1)
	})
	return out, err
}

// StartRun records a run that is about to handle at most planned
// transactions. Only one of a kind runs at a time.
func (s *Store) StartRun(ctx context.Context, actor audit.Actor, kind sorting.RunKind, trigger sorting.Trigger, planned int) (sorting.Run, error) {
	at := s.time()
	id := s.newID()
	var out sorting.Run
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		by, user, via := who(actor)
		_, err := tx.ExecContext(ctx, "INSERT INTO sorting_runs (id, kind, trigger, state, planned, started_by_kind, started_by_user, started_by_via, started_at) VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?)",
			id, string(kind), string(trigger), planned, by, user, via, ts(at))
		if isUnique(err) {
			return sorting.ErrRunning
		}
		if err != nil {
			return err
		}
		if err := s.event(ctx, tx, audit.SortingRunStarted, actor, runTarget, id, at,
			map[string]string{"kind": string(kind), "trigger": string(trigger), "planned": strconv.Itoa(planned)}); err != nil {
			return err
		}
		out, err = runTx(ctx, tx, id)
		// The table does not keep the token, and what the run writes names it.
		out.StartedBy.TokenID = actor.TokenID
		return err
	})
	return out, err
}

// progress adds to what a run handled and counts what it changed. It is
// [sorting.ErrNotRunning] when the run was stopped.
func progress(ctx context.Context, tx *sql.Tx, id string, done int) error {
	res, err := tx.ExecContext(ctx, "UPDATE sorting_runs SET done = done + ?, changed = (SELECT count(DISTINCT transaction_id) FROM sorting_changes WHERE run_id = sorting_runs.id) WHERE id = ? AND state = 'running'", done, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return errors.Join(err, sorting.ErrNotRunning)
	}
	return nil
}

// EndRun records how a run ended. A run that has ended keeps its first end:
// that is [sorting.ErrNotRunning].
func (s *Store) EndRun(ctx context.Context, actor audit.Actor, id string, state sorting.RunState, reason string) (sorting.Run, error) {
	at := s.time()
	var out sorting.Run
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		r, err := runTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if r.State != sorting.RunRunning {
			return sorting.ErrNotRunning
		}
		if err := progress(ctx, tx, id, 0); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE sorting_runs SET state = ?, reason = ?, ended_at = ? WHERE id = ?", string(state), nullable(reason), ts(at), id); err != nil {
			return err
		}
		if out, err = runTx(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.SortingRunEnded, actor, runTarget, id, at,
			map[string]string{"kind": string(out.Kind), "state": string(state), "done": strconv.Itoa(out.Done), "changed": strconv.Itoa(out.Changed)})
	})
	return out, err
}

// Recover ends what was running when Ledger ended, before anything starts: the
// runs, and the sessions, which keep the most they could have cost.
func (s *Store) Recover(ctx context.Context) error {
	var ids []string
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		ids, err = texts(ctx, tx, "SELECT id FROM sorting_runs WHERE state = 'running'")
		return err
	})
	for _, id := range ids {
		_, e := s.EndRun(ctx, audit.System, id, sorting.RunInterrupted, "")
		err = errors.Join(err, e)
	}
	if err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE assistant_sessions SET ended_at = ?, error_code = 'interrupted' WHERE ended_at IS NULL", ts(s.time()))
		return err
	})
}

// may returns which rules can change a transaction in a scope.
func may(scope sorting.Scope, rules []sorting.Rule, imported time.Time) func(string) bool {
	saved := map[string]time.Time{}
	for _, r := range rules {
		saved[r.ID] = r.UpdatedAt
	}
	return func(id string) bool {
		return (len(scope.RuleIDs) == 0 || slices.Contains(scope.RuleIDs, id)) && (!scope.New || !imported.Before(saved[id]))
	}
}

// newWindow is how far back the pass after a refresh looks for payments whose
// merchant became known since.
const newWindow = 60 * 24 * time.Hour

func importTimes(ctx context.Context, tx *sql.Tx, ids []string) (map[string]time.Time, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	out := map[string]time.Time{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var id string
		var at store.Timestamp
		err := scan(&id, &at)
		out[id] = at.Time
		return err
	}, "SELECT id, imported_at FROM bank_transactions WHERE id IN (SELECT value FROM json_each(?))", list)
	return out, err
}

// Plan lists the transactions that rules would change, newest first.
func (s *Store) Plan(ctx context.Context, scope sorting.Scope) ([]string, error) {
	out := []string{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rules, err := sortingrules.All(ctx, tx)
		if err != nil {
			return err
		}
		for _, id := range scope.RuleIDs {
			if !slices.ContainsFunc(rules, func(r sorting.Rule) bool { return r.ID == id }) {
				return resource.ErrNotFound
			}
		}
		where, args := "", []any{}
		if scope.From != nil {
			where, args = where+" AND "+placingDate+" >= ?", append(args, scope.From.String())
		}
		if scope.New {
			where, args = where+" AND t.imported_at >= ?", append(args, ts(s.time().Add(-newWindow)))
		}
		ids, err := allIDs(ctx, tx, where, args...)
		if err != nil {
			return err
		}
		sorter := sorting.NewSorter(rules)
		for part := range slices.Chunk(ids, chunk) {
			got, err := s.load(ctx, tx, part)
			if err != nil {
				return err
			}
			imported, err := importTimes(ctx, tx, part)
			if err != nil {
				return err
			}
			for _, id := range part {
				if st := got[id]; st != nil && len(decisions(st, sorter, may(scope, rules, imported[id]))) > 0 {
					out = append(out, id)
				}
			}
		}
		return nil
	})
	return out, err
}

// ApplyRules lets the rules change the transactions of a run, piece by piece,
// so that others can write in between. The rules are read again for each piece:
// one that was changed or deleted since is not applied as it was.
func (s *Store) ApplyRules(ctx context.Context, run sorting.Run, scope sorting.Scope, ids []string) error {
	for part := range slices.Chunk(ids, chunk/4) {
		err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			rules, err := sortingrules.All(ctx, tx)
			if err != nil {
				return err
			}
			got, err := s.load(ctx, tx, part)
			if err != nil {
				return err
			}
			imported, err := importTimes(ctx, tx, part)
			if err != nil {
				return err
			}
			w := writer{tx: tx, actor: run.StartedBy, run: run.ID, at: s.time()}
			sorter := sorting.NewSorter(rules)
			for _, id := range part {
				if st := got[id]; st != nil {
					if _, err := w.rules(ctx, st, sorter, may(scope, rules, imported[id])); err != nil {
						return err
					}
				}
			}
			return progress(ctx, tx, run.ID, len(part))
		})
		if err != nil {
			return err
		}
	}
	return nil
}

type changeRow struct {
	run, transaction string
	field            sorting.Field
	before, after    []record
	source           string
	undone           bool
}

func changeRows(ctx context.Context, tx *sql.Tx, where string, args ...any) ([]changeRow, error) {
	var out []changeRow
	err := each(ctx, tx, func(scan func(...any) error) error {
		var c changeRow
		var before sql.Null[string]
		var after string
		if err := scan(&c.run, &c.transaction, &c.field, &before, &after, &c.source, &c.undone); err != nil {
			return err
		}
		var err error
		if before.Valid {
			if c.before, err = parse(before.V); err != nil {
				return err
			}
		}
		c.after, err = parse(after)
		out = append(out, c)
		return err
	}, "SELECT run_id, transaction_id, field, before_value, after_value, source, undone FROM sorting_changes WHERE "+where, args...)
	return out, err
}

func transactionsOf(rows []changeRow) []string {
	var ids []string
	for _, r := range rows {
		ids = append(ids, r.transaction)
	}
	slices.Sort(ids)
	return slices.Compact(ids)
}

// Changes returns up to limit+1 changed values of a run, ordered by
// transaction, after the given transaction and field.
func (s *Store) Changes(ctx context.Context, runID, afterID, afterField string, limit int) ([]sorting.Change, error) {
	out := []sorting.Change{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		run, err := runTx(ctx, tx, runID)
		if err != nil {
			return err
		}
		rows, err := changeRows(ctx, tx, "run_id = ? AND (transaction_id, field) > (?, ?) ORDER BY transaction_id, field LIMIT ?", runID, afterID, afterField, limit+1)
		if err != nil {
			return err
		}
		got, err := s.load(ctx, tx, transactionsOf(rows))
		if err != nil {
			return err
		}
		names := map[string]string{}
		values := func(f sorting.Field, rs []record) ([]sorting.Value, error) {
			vs := []sorting.Value{}
			for _, r := range rs {
				v := sorting.Value{Value: r.Value}
				table := map[sorting.Field]string{sorting.FieldCategory: "name FROM categories", sorting.FieldLabels: "name FROM labels", sorting.FieldMerchant: "display_name FROM merchants"}[f]
				if table != "" && r.Value != "" {
					name, ok := names[r.Value]
					if !ok {
						if err := tx.QueryRowContext(ctx, "SELECT "+table+" WHERE id = ?", r.Value).Scan(&name); err != nil && !noRows(err) {
							return nil, err
						}
						names[r.Value] = name
					}
					v.Name = name
				}
				vs = append(vs, v)
			}
			return vs, nil
		}
		for _, r := range rows {
			c := sorting.Change{RunID: r.run, RunKind: run.Kind, TransactionID: r.transaction, Field: r.field, Source: r.source, Undone: r.undone}
			if c.Before, err = values(r.field, r.before); err != nil {
				return err
			}
			if c.After, err = values(r.field, r.after); err != nil {
				return err
			}
			if st := got[r.transaction]; st != nil {
				c.Stands = !r.undone && !slices.ContainsFunc(r.after, func(a record) bool { return !stands(st, r.field, a) })
			}
			out = append(out, c)
		}
		return nil
	})
	return out, err
}

// Undo takes back what a run changed: all of it, or with a transaction what it
// changed there, or with a field too that value. A value that a person or a
// later run changed since stays and is counted. The whole undo also removes
// what the run made, as far as nobody uses or changed it.
func (s *Store) Undo(ctx context.Context, actor audit.Actor, runID, transactionID string, f sorting.Field) (sorting.Undo, error) {
	at := s.time()
	var out sorting.Undo
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = sorting.Undo{}
		run, err := runTx(ctx, tx, runID)
		if err != nil {
			return err
		}
		whole := transactionID == ""
		if whole {
			if run.State == sorting.RunRunning {
				return sorting.ErrStillRunning
			}
			if run.UndoneAt != nil {
				return sorting.ErrUndone
			}
		}
		rows, err := changeRows(ctx, tx, "run_id = ?1 AND (?2 = '' OR transaction_id = ?2) AND (?3 = '' OR field = ?3) ORDER BY transaction_id, field", runID, transactionID, string(f))
		if err != nil {
			return err
		}
		if !whole {
			if len(rows) == 0 {
				return resource.ErrNotFound
			}
			if !slices.ContainsFunc(rows, func(r changeRow) bool { return !r.undone }) {
				return sorting.ErrUndone
			}
		}
		w := writer{tx: tx, actor: actor, at: at}
		for part := range slices.Chunk(rows, chunk) {
			got, err := s.load(ctx, tx, transactionsOf(part))
			if err != nil {
				return err
			}
			for _, r := range part {
				if r.undone {
					continue
				}
				left := true
				if st := got[r.transaction]; st != nil {
					if left, err = w.takeBack(ctx, st, r.field, r.before, r.after); err != nil {
						return err
					}
				}
				if left {
					out.Left++
					if whole {
						continue
					}
				} else {
					out.Restored++
				}
				if _, err := tx.ExecContext(ctx, "UPDATE sorting_changes SET undone = 1 WHERE run_id = ? AND transaction_id = ? AND field = ?", r.run, r.transaction, string(r.field)); err != nil {
					return err
				}
			}
		}
		if !whole {
			if out.Restored == 0 {
				return sorting.ErrChangedSince
			}
			return s.event(ctx, tx, audit.SortingValueUndone, actor, "transaction", transactionID, at,
				map[string]string{"kind": string(run.Kind), "restored": strconv.Itoa(out.Restored), "left": strconv.Itoa(out.Left)})
		}
		if err := s.removeCreated(ctx, tx, actor, runID, at, &out); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE assistant_answers SET resolved_at = ? WHERE question IS NOT NULL AND resolved_at IS NULL AND session_id IN (SELECT id FROM assistant_sessions WHERE run_id = ?)", ts(at), runID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE sorting_runs SET undone_at = ? WHERE id = ?", ts(at), runID); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.SortingRunUndone, actor, runTarget, runID, at, map[string]string{"kind": string(run.Kind),
			"restored": strconv.Itoa(out.Restored), "left": strconv.Itoa(out.Left), "removed": strconv.Itoa(out.Removed), "kept": strconv.Itoa(out.Kept)})
	})
	return out, err
}

// removeCreated removes the labels, merchants, spellings and websites a run
// made. Spellings go before merchants, which hold them.
func (s *Store) removeCreated(ctx context.Context, tx *sql.Tx, actor audit.Actor, runID string, at time.Time, out *sorting.Undo) error {
	type object struct{ kind, id string }
	var objects []object
	err := each(ctx, tx, func(scan func(...any) error) error {
		var o object
		err := scan(&o.kind, &o.id)
		objects = append(objects, o)
		return err
	}, "SELECT object_type, object_id FROM sorting_created WHERE run_id = ? AND undone = 0"+
		" ORDER BY CASE object_type WHEN 'label' THEN 0 WHEN 'merchant_domain' THEN 1 WHEN 'merchant' THEN 2 ELSE 3 END, object_id", runID)
	if err != nil {
		return err
	}
	for _, o := range objects {
		removed := false
		switch o.kind {
		case "label":
			removed, err = s.removeLabel(ctx, tx, actor, o.id, at)
		case "merchant":
			removed, err = s.merchants.DeleteUnusedTx(ctx, tx, actor, o.id, at)
		case "merchant_alias":
			// A merchant that was removed took its spellings with it.
			var n int
			if n, err = count(ctx, tx, "SELECT count(*) FROM merchant_aliases WHERE id = ?", o.id); err == nil && n == 0 {
				removed = true
				break
			}
			if err == nil {
				removed, err = s.merchants.RemoveSpellingTx(ctx, tx, actor, o.id, at)
			}
		case "merchant_domain":
			var res sql.Result
			if res, err = tx.ExecContext(ctx, "UPDATE merchants SET domain = NULL, domain_origin = NULL WHERE id = ? AND domain_origin = 'model'", o.id); err == nil {
				var n int64
				n, err = res.RowsAffected()
				removed = n > 0
			}
		}
		if err != nil {
			return err
		}
		if !removed {
			out.Kept++
			continue
		}
		out.Removed++
		if _, err := tx.ExecContext(ctx, "UPDATE sorting_created SET undone = 1 WHERE run_id = ? AND object_type = ? AND object_id = ?", runID, o.kind, o.id); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) removeLabel(ctx context.Context, tx *sql.Tx, actor audit.Actor, id string, at time.Time) (bool, error) {
	d, err := orgstore.LabelTx(ctx, tx, id)
	if errors.Is(err, resource.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	n, err := count(ctx, tx, "SELECT (SELECT count(*) FROM label_assignments WHERE label_id = ?1) + (SELECT count(*) FROM sorting_rule_labels WHERE label_id = ?1) + (SELECT count(*) FROM budgets WHERE label_id = ?1)", id)
	if err != nil || n > 0 || d.Version != 1 {
		return false, err
	}
	return true, s.org.DeleteLabelTx(ctx, tx, actor, d, at)
}

// Results returns how the transactions of a period were sorted, newest first,
// and counts them. by picks who sorted them; empty is all that were sorted.
func (s *Store) Results(ctx context.Context, from, to string, by sorting.By) ([]sorting.Sorted, sorting.Month, error) {
	out := []sorting.Sorted{}
	var m sorting.Month
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out, m = []sorting.Sorted{}, sorting.Month{}
		ids, err := allIDs(ctx, tx, " AND "+placingDate+" >= ? AND "+placingDate+" < ?", from, to)
		if err != nil {
			return err
		}
		m.Total = len(ids)
		list, err := jsonIDs(ids)
		if err != nil {
			return err
		}
		const these = "transaction_id IN (SELECT value FROM json_each(?))"
		if m.Asked, err = count(ctx, tx, "SELECT count(*) FROM assistant_answers WHERE question IS NOT NULL AND resolved_at IS NULL AND "+these, list); err != nil {
			return err
		}
		rows, err := changeRows(ctx, tx, these+" ORDER BY run_id", list)
		if err != nil {
			return err
		}
		changes := map[string][]changeRow{}
		for _, r := range rows {
			changes[r.transaction] = append(changes[r.transaction], r)
		}
		made := map[string]bool{}
		err = each(ctx, tx, func(scan func(...any) error) error {
			var run, id string
			err := scan(&run, &id)
			made[run+id] = true
			return err
		}, "SELECT run_id, object_id FROM sorting_created WHERE undone = 0 AND object_type IN ('label', 'merchant')")
		if err != nil {
			return err
		}
		for part := range slices.Chunk(ids, chunk) {
			got, err := s.load(ctx, tx, part)
			if err != nil {
				return err
			}
			for _, id := range part {
				st := got[id]
				if st == nil {
					continue
				}
				r := sorted(*st, changes[id], made)
				switch r.By {
				case sorting.ByRule:
					m.Rules++
				case sorting.ByAssistant:
					m.Assistant++
				case sorting.ByPerson:
					m.Person++
				}
				if r.By != sorting.ByNobody && (by == "" || by == r.By) {
					out = append(out, r)
				}
			}
		}
		return nil
	})
	return out, m, err
}

// sorted says who sorted a transaction: who gave the category, or without one
// who gave the title.
func sorted(st sorting.Stored, changes []changeRow, made map[string]bool) sorting.Sorted {
	r := sorting.Sorted{Stored: st, By: sorting.ByNobody}
	held := st.Category
	if held.Origin == "" {
		held = st.Title
	}
	switch held.Origin {
	case organisation.OriginUser:
		r.By = sorting.ByPerson
	case organisation.OriginRule:
		r.By = sorting.ByRule
		if id, ok := strings.CutPrefix(held.Source, "rule:"); ok {
			r.RuleID = id
		}
	case organisation.OriginModel:
		r.By = sorting.ByAssistant
	}
	for _, c := range changes {
		if c.field == sorting.FieldCategory && len(c.after) > 0 && st.Category.Origin == organisation.OriginUser && c.after[0].Value != st.Category.Value {
			r.Said, r.SaidBy = c.after[0].Value, ""
			switch {
			case c.after[0].Origin == organisation.OriginModel:
				r.SaidBy = sorting.ByAssistant
			case strings.HasPrefix(c.source, "rule:"):
				r.SaidBy = sorting.ByRule
			}
		}
		if c.undone {
			continue
		}
		for _, a := range c.after {
			if !stands(&st, c.field, a) {
				continue
			}
			r.RunID = c.run
			switch {
			case !made[c.run+a.Value]:
			case c.field == sorting.FieldMerchant:
				r.NewMerchant = true
			case c.field == sorting.FieldLabels:
				r.NewLabels = append(r.NewLabels, a.Value)
			}
		}
	}
	return r
}
