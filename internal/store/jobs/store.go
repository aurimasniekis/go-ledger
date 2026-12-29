// Package jobs persists the history of background jobs (task D, ADR-0125) in
// the job_runs and job_run_lines tables of migration 0051.
package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var _ jobs.Store = (*Store)(nil)

// Store keeps job runs on a [store.DB].
type Store struct{ db *store.DB }

// New returns a Store.
func New(db *store.DB) *Store { return &Store{db: db} }

const columns = "id, job, subject, trigger, state, counts, error_code, started_by_kind, started_by_user, started_by_via, started_at, ended_at"

func null(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// Start implements [jobs.Store].
func (s *Store) Start(ctx context.Context, r jobs.Record) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO job_runs ("+columns+") VALUES (?, ?, ?, ?, ?, '{}', NULL, ?, ?, ?, ?, NULL)",
			r.ID, string(r.Job), null(r.Subject), string(r.Trigger), string(jobs.StateRunning),
			string(r.By.Kind), null(r.By.UserID), string(r.By.Channel()), store.Timestamp{Time: r.StartedAt})
		return err
	})
}

// Finish implements [jobs.Store].
func (s *Store) Finish(ctx context.Context, r jobs.Record, lines []jobs.Line) error {
	counts, err := json.Marshal(r.Counts)
	if err != nil {
		return err
	}
	if r.Counts == nil {
		counts = []byte("{}")
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE job_runs SET state = ?, counts = ?, error_code = ?, ended_at = ? WHERE id = ? AND state = 'running'",
			string(r.State), string(counts), null(r.ErrorCode), store.Timestamp{Time: *r.EndedAt}, r.ID); err != nil {
			return err
		}
		for _, l := range lines {
			attrs, err := json.Marshal(l.Attrs)
			if err != nil {
				return err
			}
			if l.Attrs == nil || len(attrs) > 4000 {
				attrs = []byte("{}")
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO job_run_lines (run_id, seq, level, message, attrs, logged_at) VALUES (?, ?, ?, ?, ?, ?)",
				r.ID, l.Seq, l.Level, l.Message, string(attrs), store.Timestamp{Time: l.At}); err != nil {
				return err
			}
		}
		return nil
	})
}

// Delete implements [jobs.Store].
func (s *Store) Delete(ctx context.Context, id string) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM job_runs WHERE id = ?", id)
		return err
	})
}

// Interrupt implements [jobs.Store].
func (s *Store) Interrupt(ctx context.Context, at time.Time) (int, error) {
	return s.exec(ctx, "UPDATE job_runs SET state = 'interrupted', ended_at = ? WHERE state = 'running'", store.Timestamp{Time: at})
}

// Prune implements [jobs.Store].
func (s *Store) Prune(ctx context.Context, before time.Time, keep int) (int, error) {
	return s.exec(ctx, `DELETE FROM job_runs WHERE id IN (
		SELECT id FROM (
			SELECT id, state, started_at, row_number() OVER (PARTITION BY job, subject ORDER BY started_at DESC, id DESC) AS n FROM job_runs
		) WHERE n > ? AND started_at < ? AND state <> 'running')`, keep, store.Timestamp{Time: before})
}

func (s *Store) exec(ctx context.Context, query string, args ...any) (int, error) {
	var n int64
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, query, args...)
		if err != nil {
			return err
		}
		n, err = res.RowsAffected()
		return err
	})
	return int(n), err
}

func scan(row interface{ Scan(...any) error }) (jobs.Record, error) {
	var r jobs.Record
	var job, trigger, state, counts, kind, via string
	var subject, code, user sql.Null[string]
	var started store.Timestamp
	var ended sql.Null[store.Timestamp]
	if err := row.Scan(&r.ID, &job, &subject, &trigger, &state, &counts, &code, &kind, &user, &via, &started, &ended); err != nil {
		return jobs.Record{}, err
	}
	if err := json.Unmarshal([]byte(counts), &r.Counts); err != nil {
		return jobs.Record{}, err
	}
	r.Job, r.Subject, r.Trigger, r.State = domjobs.Name(job), subject.V, domjobs.Trigger(trigger), jobs.State(state)
	r.ErrorCode, r.By = code.V, audit.Actor{Kind: audit.ActorKind(kind), UserID: user.V, Via: audit.Via(via)}
	r.StartedAt = started.Time
	if ended.Valid {
		t := ended.V.Time
		r.EndedAt = &t
	}
	return r, nil
}

// Get implements [jobs.Store].
func (s *Store) Get(ctx context.Context, id string) (r jobs.Record, err error) {
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		r, err = scan(tx.QueryRowContext(ctx, "SELECT "+columns+" FROM job_runs WHERE id = ?", id))
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return r, jobs.ErrNotFound
	}
	return r, err
}

// List implements [jobs.Store].
func (s *Store) List(ctx context.Context, f jobs.Filter) ([]jobs.Record, error) {
	where, args := []string{"1 = 1"}, []any{}
	if f.Job != "" {
		where, args = append(where, "job = ?"), append(args, string(f.Job))
	}
	if f.Subject != "" {
		where, args = append(where, "subject = ?"), append(args, f.Subject)
	}
	if f.Before != "" {
		where, args = append(where, "id < ?"), append(args, f.Before)
	}
	limit := f.Limit
	if limit <= 0 {
		limit = -1
	}
	return query(ctx, s.db, scan, "SELECT "+columns+" FROM job_runs WHERE "+strings.Join(where, " AND ")+" ORDER BY id DESC LIMIT ?", append(args, limit)...)
}

// Lines implements [jobs.Store].
func (s *Store) Lines(ctx context.Context, id string, after, limit int) ([]jobs.Line, error) {
	if limit <= 0 {
		limit = -1
	}
	return query(ctx, s.db, func(row interface{ Scan(...any) error }) (jobs.Line, error) {
		var l jobs.Line
		var attrs string
		var at store.Timestamp
		if err := row.Scan(&l.Seq, &l.Level, &l.Message, &attrs, &at); err != nil {
			return l, err
		}
		l.At = at.Time
		return l, json.Unmarshal([]byte(attrs), &l.Attrs)
	}, "SELECT seq, level, message, attrs, logged_at FROM job_run_lines WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?", id, after, limit)
}

// Subjects implements [jobs.Store].
func (s *Store) Subjects(ctx context.Context, job domjobs.Name) ([]string, error) {
	return query(ctx, s.db, func(row interface{ Scan(...any) error }) (string, error) {
		var v sql.Null[string]
		err := row.Scan(&v)
		return v.V, err
	}, "SELECT DISTINCT subject FROM job_runs WHERE job = ? ORDER BY subject", string(job))
}

func query[T any](ctx context.Context, db *store.DB, scan func(interface{ Scan(...any) error }) (T, error), q string, args ...any) (out []T, err error) {
	err = db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			v, err := scan(rows)
			if err != nil {
				return err
			}
			out = append(out, v)
		}
		return rows.Err()
	})
	return out, err
}
