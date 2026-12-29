package presentation

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
)

// Readings implements [presentation.Store].
func (s *Store) Readings(ctx context.Context, ids []string) (map[string]presentation.Reading, error) {
	out := map[string]presentation.Reading{}
	if len(ids) == 0 {
		return out, nil
	}
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := readings(ctx, tx, list, out); err != nil {
			return fmt.Errorf("presentation: read answers: %w", err)
		}
		var named []string
		for _, r := range out {
			if r.Question != nil {
				for _, o := range r.Question.Options {
					named = append(named, o.CategoryID, o.LabelID)
				}
			}
		}
		if len(named) == 0 {
			return nil
		}
		names, err := definitionNames(ctx, tx, named)
		if err != nil {
			return err
		}
		for _, r := range out {
			if r.Question != nil {
				for i := range r.Question.Options {
					o := &r.Question.Options[i]
					o.Name = names[o.CategoryID+o.LabelID]
				}
			}
		}
		return nil
	})
	return out, err
}

func readings(ctx context.Context, tx *sql.Tx, list string, out map[string]presentation.Reading) error {
	rows, err := tx.QueryContext(ctx, "SELECT transaction_id, outcome, coalesce(question, ''), coalesce(options, '[]'), resolved_at IS NOT NULL FROM assistant_answers WHERE transaction_id IN (SELECT value FROM json_each(?))", list)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, outcome, question, options string
		var resolved bool
		if err := rows.Scan(&id, &outcome, &question, &options, &resolved); err != nil {
			return err
		}
		r := presentation.Reading{Outcome: banking.TransactionReading(outcome)}
		switch {
		case r.Outcome != banking.ReadingAsked:
		case resolved:
			r.Outcome = banking.ReadingRead
		default:
			r.Question = &presentation.Question{Text: question}
			if err := json.Unmarshal([]byte(options), &r.Question.Options); err != nil {
				return fmt.Errorf("the options of %s: %w", id, err)
			}
		}
		out[id] = r
	}
	return rows.Err()
}

func definitionNames(ctx context.Context, tx *sql.Tx, ids []string) (map[string]string, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT id, name FROM categories WHERE id IN (SELECT value FROM json_each(?1)) UNION ALL SELECT id, name FROM labels WHERE id IN (SELECT value FROM json_each(?1))", list)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}
