package sorting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// openQuestion finds the open question about a transaction, or about the
// pending one it replaced.
const openQuestion = line + "SELECT a.transaction_id, a.options FROM line l JOIN assistant_answers a ON a.transaction_id = l.id WHERE a.question IS NOT NULL AND a.resolved_at IS NULL ORDER BY l.depth LIMIT 1"

// Questions returns the open questions, oldest first, of the given
// transactions or without any of all.
func (s *Store) Questions(ctx context.Context, ids ...string) ([]sorting.Question, error) {
	out := []sorting.Question{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = []sorting.Question{}
		var asked []string
		// A booking that replaced the pending transaction takes the question over.
		err := each(ctx, tx, func(scan func(...any) error) error {
			var q sorting.Question
			var options string
			var at store.Timestamp
			if err := scan(&q.ID, &q.Question, &options, &at); err != nil {
				return err
			}
			q.AskedAt = at.Time
			asked = append(asked, q.ID)
			out = append(out, q)
			return json.Unmarshal([]byte(options), &out[len(out)-1].Options)
		}, "WITH RECURSIVE up (id, next, asked, depth) AS (SELECT t.id, t.superseded_by, t.id, 0 FROM assistant_answers a JOIN bank_transactions t ON t.id = a.transaction_id WHERE a.question IS NOT NULL AND a.resolved_at IS NULL"+
			" UNION SELECT t.id, t.superseded_by, up.asked, up.depth + 1 FROM up JOIN bank_transactions t ON t.id = up.next WHERE up.depth < 8)"+
			" SELECT up.id, a.question, a.options, a.asked_at FROM up JOIN assistant_answers a ON a.transaction_id = up.asked JOIN bank_transactions t ON t.id = up.id"+
			" WHERE up.next IS NULL AND t.booking_status <> 'cancelled' ORDER BY a.asked_at, up.id")
		if err != nil {
			return err
		}
		got, err := s.load(ctx, tx, asked)
		if err != nil {
			return err
		}
		kept := out[:0]
		for _, q := range out {
			if st := got[q.ID]; st != nil && (len(ids) == 0 || slices.Contains(ids, q.ID)) {
				q.Stored = *st
				for i := range q.Options {
					if err := nameOption(ctx, tx, &q.Options[i]); err != nil {
						return err
					}
				}
				kept = append(kept, q)
			}
		}
		out = kept
		return nil
	})
	return out, err
}

func nameOption(ctx context.Context, tx *sql.Tx, o *sorting.Option) error {
	var err error
	switch {
	case o.CategoryID != "":
		err = tx.QueryRowContext(ctx, "SELECT name FROM categories WHERE id = ?", o.CategoryID).Scan(&o.Name)
	case o.LabelID != "":
		err = tx.QueryRowContext(ctx, "SELECT name FROM labels WHERE id = ?", o.LabelID).Scan(&o.Name)
	}
	if noRows(err) {
		return nil // deleted since; answering with it is refused
	}
	return err
}

// Answer takes the person's answer to the question about a transaction: the
// option with this place in the list, counted from 0. A category, a label or a
// kind becomes the person's own value; a text changes nothing.
func (s *Store) Answer(ctx context.Context, actor audit.Actor, transactionID string, option int) (sorting.Option, error) {
	var asked, name string
	var opt sorting.Option
	list, err := jsonIDs([]string{transactionID})
	if err != nil {
		return opt, err
	}
	read := func(ctx context.Context, tx *sql.Tx) (sorting.Option, error) {
		var raw string
		var options []sorting.Option
		err := tx.QueryRowContext(ctx, openQuestion, list).Scan(&asked, &raw)
		if noRows(err) {
			n, err := count(ctx, tx, line+"SELECT count(*) FROM line l JOIN assistant_answers a ON a.transaction_id = l.id WHERE a.question IS NOT NULL", list)
			if err == nil && n == 0 {
				return opt, resource.ErrNotFound
			}
			return opt, errors.Join(err, sorting.ErrAnswered)
		}
		if err != nil {
			return opt, err
		}
		if err := json.Unmarshal([]byte(raw), &options); err != nil {
			return opt, err
		}
		if option < 0 || option >= len(options) {
			return opt, fieldErr("option", "names no answer of this question")
		}
		return options[option], nil
	}
	if err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if opt, err = read(ctx, tx); err != nil {
			return err
		}
		named := opt
		err = nameOption(ctx, tx, &named)
		name = named.Name
		return err
	}); err != nil {
		return opt, err
	}
	// The question is closed in the transaction that sets the value, and only
	// if it is still the same one.
	closeIt := func(kind string) func(context.Context, *sql.Tx) error {
		return func(ctx context.Context, tx *sql.Tx) error {
			now, err := read(ctx, tx)
			if err != nil {
				return err
			}
			if now != opt {
				return sorting.ErrAnswered
			}
			at := s.time()
			if _, err := tx.ExecContext(ctx, "UPDATE assistant_answers SET resolved_at = ? WHERE transaction_id = ?", ts(at), asked); err != nil {
				return err
			}
			return s.event(ctx, tx, audit.AssistantQuestionAnswered, actor, "transaction", transactionID, at, map[string]string{"answer": kind})
		}
	}
	obj := organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: transactionID}
	switch {
	case opt.CategoryID != "":
		_, err = s.org.SetCategoryWith(ctx, actor, obj, &opt.CategoryID, closeIt("category"))
	case opt.LabelID != "":
		_, err = s.org.AddLabelsWith(ctx, actor, obj, []string{opt.LabelID}, closeIt("label"))
	case opt.Kind != "":
		err = s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			got, err := s.load(ctx, tx, []string{transactionID})
			if err != nil {
				return err
			}
			st := got[transactionID]
			if st == nil {
				return resource.ErrNotFound
			}
			if err := (writer{tx: tx, actor: actor, at: s.time()}).put(ctx, st, sorting.FieldKind, opt.Kind, organisation.OriginUser, ""); err != nil {
				return err
			}
			return closeIt("kind")(ctx, tx)
		})
	default:
		err = s.db.WriteTx(ctx, closeIt("text"))
	}
	opt.Name = name
	return opt, err
}

// Settled closes the open question about a transaction after a person set
// field f of it elsewhere, when that is what the question was about.
func (s *Store) Settled(ctx context.Context, transactionID string, f sorting.Field) error {
	list, err := jsonIDs([]string{transactionID})
	if err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var asked, raw string
		err := tx.QueryRowContext(ctx, openQuestion, list).Scan(&asked, &raw)
		if noRows(err) {
			return nil
		}
		if err != nil {
			return err
		}
		var options []sorting.Option
		if err := json.Unmarshal([]byte(raw), &options); err != nil {
			return err
		}
		if !slices.ContainsFunc(options, func(o sorting.Option) bool {
			return f == sorting.FieldCategory && o.CategoryID != "" || f == sorting.FieldLabels && o.LabelID != "" || f == sorting.FieldKind && o.Kind != ""
		}) {
			return nil
		}
		_, err = tx.ExecContext(ctx, "UPDATE assistant_answers SET resolved_at = ? WHERE transaction_id = ?", ts(s.time()), asked)
		return err
	})
}
