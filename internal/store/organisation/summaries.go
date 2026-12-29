package organisation

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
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
		all, err := loadEffectives(ctx, tx, t, ids)
		if err != nil {
			return err
		}
		for id, e := range all {
			a := organisation.Assignments{Object: organisation.ObjectRef{Type: t, ID: id}}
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

// Assigned implements [organisation.Store].
func (s *Store) Assigned(ctx context.Context, t organisation.ObjectType, ids []string) (map[string]organisation.Assignments, error) {
	if !t.Valid() {
		return nil, fieldErr("object_type", "unknown object type")
	}
	if len(ids) == 0 {
		return map[string]organisation.Assignments{}, nil
	}
	var out map[string]organisation.Assignments
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = readAssigned(ctx, tx, t, ids)
		return err
	})
	return out, err
}

// readAssigned is the category and labels that hold for each object of type t
// in ids (without its buckets), in six queries however many there are.
func readAssigned(ctx context.Context, tx *sql.Tx, t organisation.ObjectType, ids []string) (map[string]organisation.Assignments, error) {
	all, err := loadEffectives(ctx, tx, t, ids)
	if err != nil {
		return nil, err
	}
	var catIDs, labelIDs []string
	for _, e := range all {
		if e.category != nil && e.category.categoryID.Valid {
			catIDs = append(catIDs, e.category.categoryID.V)
		}
		labelIDs = append(labelIDs, e.order...)
	}
	cats, err := definitions(ctx, tx, organisation.KindCategory, catIDs)
	if err != nil {
		return nil, err
	}
	var parentIDs []string
	for _, d := range cats {
		if d.ParentID != nil {
			parentIDs = append(parentIDs, *d.ParentID)
		}
	}
	parents, err := definitions(ctx, tx, organisation.KindCategory, parentIDs)
	if err != nil {
		return nil, err
	}
	for id, d := range cats {
		if d.ParentID != nil {
			d.ParentName = parents[*d.ParentID].Name
			cats[id] = d
		}
	}
	labels, err := definitions(ctx, tx, organisation.KindLabel, labelIDs)
	if err != nil {
		return nil, err
	}
	byName := func(a, b organisation.LabelAssignment) int {
		return strings.Compare(organisation.NameKey(a.Label.Name), organisation.NameKey(b.Label.Name))
	}
	out := make(map[string]organisation.Assignments, len(all))
	for id, e := range all {
		a := organisation.Assignments{Object: organisation.ObjectRef{Type: t, ID: id}}
		if c := e.category; c != nil {
			a.Category = &organisation.CategoryAssignment{Origin: c.origin, Source: c.source, By: c.by, At: c.at, Inherited: c.inherited}
			if c.categoryID.Valid {
				d, ok := cats[c.categoryID.V]
				if !ok {
					return nil, fmt.Errorf("organisation: category %s is assigned but missing", c.categoryID.V)
				}
				a.Category.Category = &d
			}
		}
		for _, lid := range e.order {
			r := e.labels[lid]
			d, ok := labels[lid]
			if !ok {
				return nil, fmt.Errorf("organisation: label %s is assigned but missing", lid)
			}
			la := organisation.LabelAssignment{Label: d, Origin: r.origin, Source: r.source, By: r.by, At: r.at, Removed: r.removed, Inherited: r.inherited}
			if r.removed {
				a.Removed = append(a.Removed, la)
			} else {
				a.Labels = append(a.Labels, la)
			}
		}
		slices.SortFunc(a.Labels, byName)
		slices.SortFunc(a.Removed, byName)
		out[id] = a
	}
	return out, nil
}

// definitions returns the definitions of kind k in ids, by ID, in one query.
func definitions(ctx context.Context, tx *sql.Tx, k organisation.Kind, ids []string) (map[string]organisation.Definition, error) {
	out := map[string]organisation.Definition{}
	if len(ids) == 0 {
		return out, nil
	}
	ids = slices.Clone(ids)
	slices.Sort(ids)
	list, err := jsonIDs(slices.Compact(ids))
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, defSelect(k)+" WHERE id IN (SELECT value FROM json_each(?))", list)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		d, err := scanDef(k, rows)
		if err != nil {
			return nil, err
		}
		out[d.ID] = d
	}
	return out, rows.Err()
}

// Summaries implements [organisation.Store].
func (s *Store) Summaries(ctx context.Context, t organisation.ObjectType, ids []string) (map[string]organisation.Summary, error) {
	all, err := s.Assigned(ctx, t, ids)
	if err != nil {
		return nil, err
	}
	out := map[string]organisation.Summary{}
	for id, a := range all {
		if sum := summaryOf(a); sum.Category != nil || len(sum.Labels) > 0 {
			out[id] = sum
		}
	}
	return out, nil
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
