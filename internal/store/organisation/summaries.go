package organisation

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// Batched reads for list pages (ADR-0105): each is a fixed number of queries
// per call, never one per item.

// jsonIDs is a JSON array for json_each: one bound parameter however many ids
// there are.
func jsonIDs(ids []string) (string, error) {
	if ids == nil {
		ids = []string{}
	}
	b, err := json.Marshal(ids)
	return string(b), err
}

// UsedBy implements [organisation.Store].
func (s *Store) UsedBy(ctx context.Context, k organisation.Kind, ids []string) (map[string]int, error) {
	if err := checkKind(k); err != nil {
		return nil, err
	}
	out := map[string]int{}
	if len(ids) == 0 {
		return out, nil
	}
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	var q string
	switch k {
	case organisation.KindCategory:
		q = "SELECT category_id, count(*) FROM category_assignments WHERE category_id IN (SELECT value FROM json_each(?)) GROUP BY category_id"
	case organisation.KindLabel:
		q = "SELECT label_id, count(*) FROM label_assignments WHERE removed = 0 AND label_id IN (SELECT value FROM json_each(?)) GROUP BY label_id"
	default:
		q = "SELECT bucket_id, count(*) FROM bucket_members WHERE bucket_id IN (SELECT value FROM json_each(?)) GROUP BY bucket_id"
	}
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, q, list)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id string
			var n int
			if err := rows.Scan(&id, &n); err != nil {
				return err
			}
			out[id] = n
		}
		return rows.Err()
	})
	return out, err
}

// AssignmentIDs returns, for each object, what decides whether a model may
// still be asked about it: the category's origin and identifier, and the
// identifiers of the labels it has or a person removed. Definitions carry
// their identifier only.
func (s *Store) AssignmentIDs(ctx context.Context, t organisation.ObjectType, ids []string) (map[string]organisation.Assignments, error) {
	if !t.Valid() {
		return nil, fieldErr("object_type", "unknown object type")
	}
	out := make(map[string]organisation.Assignments, len(ids))
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		for _, id := range ids {
			obj := organisation.ObjectRef{Type: t, ID: id}
			e, err := loadEffective(ctx, tx, obj)
			if err != nil {
				return err
			}
			a := organisation.Assignments{Object: obj}
			if c := e.category; c != nil {
				a.Category = &organisation.CategoryAssignment{Origin: c.origin}
				if c.categoryID.Valid {
					a.Category.Category = &organisation.Definition{ID: c.categoryID.V}
				}
			}
			for _, lid := range e.order {
				l := organisation.LabelAssignment{Label: organisation.Definition{ID: lid}, Removed: e.labels[lid].removed}
				if l.Removed {
					a.Removed = append(a.Removed, l)
				} else {
					a.Labels = append(a.Labels, l)
				}
			}
			out[id] = a
		}
		return nil
	})
	return out, err
}

// Summaries implements [organisation.Store]. A transaction's effective
// organisation follows the pending rows it superseded, so transactions are
// read one by one (as [Store.Categories] does); every other object type is
// read in three queries for the whole batch.
func (s *Store) Summaries(ctx context.Context, t organisation.ObjectType, ids []string) (map[string]organisation.Summary, error) {
	if !t.Valid() {
		return nil, fieldErr("object_type", "unknown object type")
	}
	out := map[string]organisation.Summary{}
	if len(ids) == 0 {
		return out, nil
	}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if t == organisation.ObjectTransaction {
			for _, id := range ids {
				a, err := readAssignments(ctx, tx, organisation.ObjectRef{Type: t, ID: id})
				if err != nil {
					return err
				}
				if sum := summaryOf(a); sum.Category != nil || len(sum.Labels) > 0 {
					out[id] = sum
				}
			}
			return nil
		}
		return s.summariesBatch(ctx, tx, t, ids, out)
	})
	return out, err
}

func summaryOf(a organisation.Assignments) organisation.Summary {
	var sum organisation.Summary
	if a.Category != nil && a.Category.Category != nil {
		d := *a.Category.Category
		sum.Category = &d
	}
	for _, l := range a.Labels {
		sum.Labels = append(sum.Labels, l.Label)
	}
	return sum
}

func (s *Store) summariesBatch(ctx context.Context, tx *sql.Tx, t organisation.ObjectType, ids []string, out map[string]organisation.Summary) error {
	list, err := jsonIDs(ids)
	if err != nil {
		return err
	}
	pairs := func(q string) (map[string][]string, error) {
		rows, err := tx.QueryContext(ctx, q, string(t), list)
		if err != nil {
			return nil, err
		}
		defer func() { _ = rows.Close() }()
		m := map[string][]string{}
		for rows.Next() {
			var obj, def string
			if err := rows.Scan(&obj, &def); err != nil {
				return nil, err
			}
			m[obj] = append(m[obj], def)
		}
		return m, rows.Err()
	}
	cats, err := pairs("SELECT object_id, category_id FROM category_assignments WHERE object_type = ? AND category_id IS NOT NULL AND object_id IN (SELECT value FROM json_each(?))")
	if err != nil {
		return err
	}
	labels, err := pairs("SELECT object_id, label_id FROM label_assignments WHERE object_type = ? AND removed = 0 AND object_id IN (SELECT value FROM json_each(?)) ORDER BY label_id")
	if err != nil {
		return err
	}
	defs := func(k organisation.Kind, byObj map[string][]string) (map[string]organisation.Definition, error) {
		var want []string
		for _, ds := range byObj {
			want = append(want, ds...)
		}
		slices.Sort(want)
		want = slices.Compact(want)
		m := map[string]organisation.Definition{}
		if len(want) == 0 {
			return m, nil
		}
		dl, err := jsonIDs(want)
		if err != nil {
			return nil, err
		}
		rows, err := tx.QueryContext(ctx, defSelect(k)+" WHERE id IN (SELECT value FROM json_each(?))", dl)
		if err != nil {
			return nil, err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			d, err := scanDef(k, rows)
			if err != nil {
				return nil, err
			}
			m[d.ID] = d
		}
		return m, rows.Err()
	}
	catDefs, err := defs(organisation.KindCategory, cats)
	if err != nil {
		return err
	}
	labelDefs, err := defs(organisation.KindLabel, labels)
	if err != nil {
		return err
	}
	for obj, cs := range cats {
		if d, ok := catDefs[cs[0]]; ok {
			sum := out[obj]
			sum.Category = &d
			out[obj] = sum
		}
	}
	for obj, ls := range labels {
		sum := out[obj]
		for _, id := range ls {
			if d, ok := labelDefs[id]; ok {
				sum.Labels = append(sum.Labels, d)
			}
		}
		slices.SortFunc(sum.Labels, func(a, b organisation.Definition) int {
			return strings.Compare(organisation.NameKey(a.Name), organisation.NameKey(b.Name))
		})
		out[obj] = sum
	}
	return nil
}
