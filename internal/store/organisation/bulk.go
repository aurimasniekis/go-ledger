package organisation

import (
	"context"
	"database/sql"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// AllTransactions returns the effective category and labels of every
// transaction that has one, as [Store.Get] reports them (what is inherited
// from superseded pending rows included, removed labels left out), in a fixed
// number of queries. Spending reads it: one query per transaction would not do
// for a span of two years.
func (s *Store) AllTransactions(ctx context.Context) (map[string]organisation.Effective, error) {
	out := map[string]organisation.Effective{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		preds, next := map[string][]string{}, map[string]string{}
		err := each(ctx, tx, "SELECT id, superseded_by FROM bank_transactions WHERE superseded_by IS NOT NULL ORDER BY id", func(r *sql.Rows) error {
			var id, by string
			if err := r.Scan(&id, &by); err != nil {
				return err
			}
			preds[by], next[id] = append(preds[by], id), by
			return nil
		})
		if err != nil {
			return err
		}
		categories := map[string]catRow{}
		err = each(ctx, tx, "SELECT object_id, category_id, origin FROM category_assignments WHERE object_type = 'transaction'", func(r *sql.Rows) error {
			var id string
			var c catRow
			if err := r.Scan(&id, &c.categoryID, &c.origin); err != nil {
				return err
			}
			categories[id] = c
			return nil
		})
		if err != nil {
			return err
		}
		labels := map[string][]labelRow{}
		err = each(ctx, tx, "SELECT object_id, label_id, removed, origin FROM label_assignments WHERE object_type = 'transaction' ORDER BY object_id, label_id", func(r *sql.Rows) error {
			var id string
			var l labelRow
			if err := r.Scan(&id, &l.labelID, &l.removed, &l.origin); err != nil {
				return err
			}
			labels[id] = append(labels[id], l)
			return nil
		})
		if err != nil {
			return err
		}
		// Every transaction with a row of its own, and every one that may
		// inherit one.
		todo := map[string]bool{}
		add := func(id string) {
			for range 9 {
				todo[id] = true
				n, ok := next[id]
				if !ok || todo[n] {
					return
				}
				id = n
			}
		}
		for id := range categories {
			add(id)
		}
		for id := range labels {
			add(id)
		}
		for id := range todo {
			e := mergeLineage(id, preds, categories, labels)
			if e.CategoryID != "" || len(e.LabelIDs) > 0 {
				out[id] = e
			}
		}
		return nil
	})
	return out, err
}

// AllKinds returns the kind of payment of every transaction that has one,
// inherited from the superseded pending row where it has none of its own.
// Spending reads it to set cash and own transfers apart.
func (s *Store) AllKinds(ctx context.Context) (map[banking.TransactionID]string, error) {
	out := map[banking.TransactionID]string{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		next := map[string]string{}
		err := each(ctx, tx, "SELECT id, superseded_by FROM bank_transactions WHERE superseded_by IS NOT NULL", func(r *sql.Rows) error {
			var id, by string
			if err := r.Scan(&id, &by); err != nil {
				return err
			}
			next[id] = by
			return nil
		})
		if err != nil {
			return err
		}
		own := map[string]string{}
		err = each(ctx, tx, "SELECT transaction_id, value FROM transaction_details WHERE field = 'kind' ORDER BY transaction_id", func(r *sql.Rows) error {
			var id, kind string
			if err := r.Scan(&id, &kind); err != nil {
				return err
			}
			own[id] = kind
			return nil
		})
		if err != nil {
			return err
		}
		for id, kind := range own {
			out[banking.TransactionID(id)] = kind
			for range 8 {
				n, ok := next[id]
				if _, has := own[n]; !ok || has {
					break
				}
				out[banking.TransactionID(n)], id = kind, n
			}
		}
		return nil
	})
	return out, err
}

// mergeLineage is [loadEffective] over rows already read.
func mergeLineage(id string, preds map[string][]string, categories map[string]catRow, labels map[string][]labelRow) organisation.Effective {
	ids, frontier := []string{id}, []string{id}
	for depth := 0; depth < 8 && len(frontier) > 0; depth++ {
		var next []string
		for _, cur := range frontier {
			for _, p := range preds[cur] {
				if !slices.Contains(ids, p) {
					ids, next = append(ids, p), append(next, p)
				}
			}
		}
		frontier = next
	}
	var category *catRow
	merged := map[string]labelRow{}
	var order []string
	for _, x := range ids {
		if r, ok := categories[x]; ok && (category == nil || !organisation.CanReplace(r.origin, category.origin)) {
			category = &r
		}
		for _, r := range labels[x] {
			cur, seen := merged[r.labelID]
			if seen && organisation.CanReplace(r.origin, cur.origin) {
				continue
			}
			merged[r.labelID] = r
			if !seen {
				order = append(order, r.labelID)
			}
		}
	}
	var e organisation.Effective
	if category != nil && category.categoryID.Valid {
		e.CategoryID = category.categoryID.V
	}
	for _, l := range order {
		if !merged[l].removed {
			e.LabelIDs = append(e.LabelIDs, l)
		}
	}
	return e
}

// each runs a query and hands every row to fn.
func each(ctx context.Context, tx *sql.Tx, query string, fn func(*sql.Rows) error) error {
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := fn(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}
