// Package income persists expected income (ADR-0126) and the income a
// commitment is paid from (ADR-0127) in the tables of migrations 0053 and 0054. It
// implements [income.Store]. Every write runs in one transaction with its
// audit event, which carries no amount and no name.
package income

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

var _ income.Store = (*Store)(nil)

// Store keeps expected income on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	zone  calendar.ZoneFunc
	now   func() time.Time
	newID func() string
}

// New returns a Store. aw records audit events and is required; zone is the
// reporting zone (UTC when nil), which says what day a change was made on; now
// and newID default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, zone calendar.ZoneFunc, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("income.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, zone: zone, now: now, newID: newID}
}

func (s *Store) dateOf(ctx context.Context, at time.Time) (calendar.Date, error) {
	z := s.zone.In(ctx)
	if z.IsZero() {
		z = calendar.MustLoadZone("UTC")
	}
	return z.DateOf(at)
}

func orNull(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func dateOrNull(d calendar.Date) any {
	if d.IsZero() {
		return nil
	}
	return sqlvalue.Date{Date: d}
}

type scanner interface{ Scan(...any) error }

const columns = "id, name, amount, currency, amount_kind, coalesce(account_id, ''), schedule, every, coalesce(day, 0), weekend, start_date, end_date, coalesce(payer_key, ''), starts_stretch, coalesce(notes, ''), version, created_at, updated_at," +
	" coalesce(split_id, ''), coalesce(part, 0), coalesce(share, ''), coalesce(percent, '0'), (SELECT count(*) FROM expected_incomes o WHERE o.split_id = expected_incomes.split_id AND o.part IS NOT NULL)"

func (s *Store) scan(ctx context.Context, row scanner) (income.Income, error) {
	var i income.Income
	var amount sqlvalue.Amount
	var cur sqlvalue.Currency
	var start sqlvalue.Date
	var end sql.Null[sqlvalue.Date]
	var created, updated store.Timestamp
	var of income.PartOf
	var percent string
	err := row.Scan(&i.ID, &i.Name, &amount, &cur, &i.Kind, &i.AccountID, &i.Schedule.Kind, &i.Schedule.Every, &i.Schedule.Day, &i.Schedule.Weekend,
		&start, &end, &i.PayerKey, &i.StartsStretch, &i.Notes, &i.Version, &created, &updated,
		&of.SplitID, &of.Part, &of.Share, &percent, &of.Parts)
	if err != nil {
		return i, err
	}
	if of.SplitID != "" {
		if of.Percent, err = money.ParseDecimal(percent); err != nil {
			return i, fmt.Errorf("income: percentage of %s: %w", i.ID, err)
		}
		i.Split = &of
	}
	if i.Amount, err = sqlvalue.Money(amount, cur); err != nil {
		return i, fmt.Errorf("income: amount of %s: %w", i.ID, err)
	}
	i.Start, i.End, i.CreatedAt, i.UpdatedAt = start.Date, end.V.Date, created.Time, updated.Time
	i.Since, err = s.dateOf(ctx, updated.Time)
	return i, err
}

func (s *Store) get(ctx context.Context, tx *sql.Tx, id string) (income.Income, error) {
	i, err := s.scan(ctx, tx.QueryRowContext(ctx, "SELECT "+columns+" FROM expected_incomes WHERE id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return i, resource.ErrNotFound
	}
	return i, err
}

func (s *Store) list(ctx context.Context, tx *sql.Tx) ([]income.Income, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM expected_incomes ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []income.Income
	for rows.Next() {
		i, err := s.scan(ctx, rows)
		if err != nil {
			return nil, err
		}
		out = append(out, i)
	}
	return out, rows.Err()
}

// Get implements [income.Store].
func (s *Store) Get(ctx context.Context, id string) (income.Income, error) {
	var i income.Income
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		i, err = s.get(ctx, tx, id)
		return err
	})
	return i, err
}

// List implements [income.Store].
func (s *Store) List(ctx context.Context) ([]income.Income, error) {
	var out []income.Income
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = s.list(ctx, tx)
		return err
	})
	return out, err
}

// arrival values as they count (ADR-0126 point 6): a copy kept from deleted
// bank data counts, a transaction only while it stands.
var arrivalColumns = "coalesce(a.transaction_id, ''), a.state, a.origin, coalesce(a.purged_amount, t.source_amount), coalesce(a.purged_currency, t.source_currency)," +
	" coalesce(a.purged_date, t.booking_date, t.value_date, t.transaction_date), coalesce(nullif(trim(t.counterparty_name), ''), t.raw_description, '')," +
	" a.state = 'confirmed' AND (a.transaction_id IS NULL OR (" + bankfacts.CountableSQL("t") + "))"

// StoredDays implements [income.Store].
func (s *Store) StoredDays(ctx context.Context) ([]income.Day, error) {
	var out []income.Day
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		arrivals, err := arrivals(ctx, tx)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT id, income_id, scheduled_date, expected_date, amount, currency, amount_kind, coalesce(decision, ''), version FROM expected_income_days ORDER BY expected_date, id")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id string
			var d income.Day
			var scheduled, expected sqlvalue.Date
			var amount sqlvalue.Amount
			var cur sqlvalue.Currency
			if err := rows.Scan(&id, &d.IncomeID, &scheduled, &expected, &amount, &cur, &d.Kind, &d.Decision, &d.Version); err != nil {
				return err
			}
			if d.Amount, err = sqlvalue.Money(amount, cur); err != nil {
				return fmt.Errorf("income: amount of day %s: %w", id, err)
			}
			d.Scheduled, d.Expected, d.Arrivals = scheduled.Date, expected.Date, arrivals[id]
			out = append(out, d)
		}
		return rows.Err()
	})
	return out, err
}

func arrivals(ctx context.Context, tx *sql.Tx) (map[string][]income.Arrival, error) {
	rows, err := tx.QueryContext(ctx, "SELECT a.day_id, "+arrivalColumns+" FROM expected_income_arrivals a LEFT JOIN bank_transactions t ON t.id = a.transaction_id ORDER BY a.id")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string][]income.Arrival{}
	for rows.Next() {
		var day string
		var a income.Arrival
		var amount sqlvalue.Amount
		var cur sqlvalue.Currency
		var date sqlvalue.Date
		if err := rows.Scan(&day, &a.TransactionID, &a.State, &a.Origin, &amount, &cur, &date, &a.Text, &a.Counts); err != nil {
			return nil, err
		}
		if a.Amount, err = sqlvalue.Money(amount, cur); err != nil {
			return nil, err
		}
		a.Date = date.Date
		out[day] = append(out[day], a)
	}
	return out, rows.Err()
}

func (s *Store) event(ctx context.Context, tx *sql.Tx, a audit.Action, actor audit.Actor, target, id string, at time.Time, details map[string]string) error {
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: a, Actor: actor, TargetType: target, TargetID: id, At: at, Details: details})
}

// check validates fields and that the account exists.
func check(ctx context.Context, tx *sql.Tx, f income.Fields) error {
	if errs := f.Validate(); len(errs) > 0 {
		return &commitments.ValidationError{Errors: errs}
	}
	if f.AccountID == "" {
		return nil
	}
	var ok bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM bank_accounts WHERE id = ?)", f.AccountID).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return income.ErrUnknownAccount
	}
	return nil
}

func values(f income.Fields) []any {
	return []any{f.Name, sqlvalue.Amount{Decimal: f.Amount.Amount()}, f.Amount.Currency().Code(), f.Kind, orNull(string(f.AccountID)), f.Schedule.Kind, f.Schedule.Every,
		sql.NullInt64{Int64: int64(f.Schedule.Day), Valid: f.Schedule.Day != 0}, f.Schedule.Weekend, sqlvalue.Date{Date: f.Start}, dateOrNull(f.End), orNull(f.PayerKey), f.StartsStretch, orNull(f.Notes)}
}

// Create implements [income.Store]. The days from today on are stored as they
// come near; none before the income was entered.
func (s *Store) Create(ctx context.Context, actor audit.Actor, f income.Fields) (income.Income, error) {
	now := s.now().UTC()
	var out income.Income
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if err := check(ctx, tx, f); err != nil {
			return err
		}
		if out, err = s.insert(ctx, tx, f, "", now); err != nil {
			return err
		}
		if err := s.storeDays(ctx, tx, out, out.Since, out.Since, now); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeCreated, actor, income.TargetType, out.ID, now, map[string]string{"currency": f.Amount.Currency().Code()})
	})
	return out, err
}

// insert adds an income, in the salary splitID when it is one of its parts.
func (s *Store) insert(ctx context.Context, tx *sql.Tx, f income.Fields, splitID string, now time.Time) (income.Income, error) {
	id, ts := s.newID(), store.Timestamp{Time: now}
	_, err := tx.ExecContext(ctx, "INSERT INTO expected_incomes (id, name, amount, currency, amount_kind, account_id, schedule, every, day, weekend, start_date, end_date, payer_key, starts_stretch, notes, split_id, created_at, updated_at)"+
		" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", append(append([]any{id}, values(f)...), orNull(splitID), ts, ts)...)
	if err != nil {
		return income.Income{}, err
	}
	return s.get(ctx, tx, id)
}

func shift(d calendar.Date, n int) calendar.Date {
	if s, err := d.AddDays(n); err == nil {
		return s
	}
	return d
}

// storeDays stores the days expected from from until [income.StoreDays] after
// today that are not stored yet.
func (s *Store) storeDays(ctx context.Context, tx *sql.Tx, i income.Income, from, today calendar.Date, now time.Time) error {
	for _, d := range i.Schedule.Days(i.Start, i.End, from, shift(today, income.StoreDays)) {
		if _, err := s.insertDay(ctx, tx, i, d, now); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) insertDay(ctx context.Context, tx *sql.Tx, i income.Income, d income.ScheduledDay, now time.Time) (string, error) {
	id, ts := s.newID(), store.Timestamp{Time: now}
	_, err := tx.ExecContext(ctx, "INSERT INTO expected_income_days (id, income_id, scheduled_date, expected_date, amount, currency, amount_kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (income_id, scheduled_date) DO NOTHING",
		id, i.ID, sqlvalue.Date{Date: d.Scheduled}, sqlvalue.Date{Date: d.Expected}, sqlvalue.Amount{Decimal: i.Amount.Amount()}, i.Amount.Currency().Code(), i.Kind, ts, ts)
	return id, err
}

// Prepare implements [income.Store].
func (s *Store) Prepare(ctx context.Context) error {
	now := s.now().UTC()
	today, err := s.dateOf(ctx, now)
	if err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		all, err := s.list(ctx, tx)
		if err != nil {
			return err
		}
		for _, i := range all {
			if err := s.storeDays(ctx, tx, i, shift(i.Since, 1), today, now); err != nil {
				return err
			}
		}
		return nil
	})
}

// changedFields names what differs, for the audit entry.
func changedFields(a, b income.Fields) string {
	var out []string
	for _, f := range []struct {
		name string
		same bool
	}{
		{"name", a.Name == b.Name},
		{"amount", a.Amount.Currency() == b.Amount.Currency() && a.Amount.Equal(b.Amount)},
		{"amount_kind", a.Kind == b.Kind}, {"account_id", a.AccountID == b.AccountID}, {"schedule", a.Schedule == b.Schedule},
		{"start_date", a.Start == b.Start}, {"end_date", a.End == b.End}, {"payer", a.PayerKey == b.PayerKey},
		{"starts_stretch", a.StartsStretch == b.StartsStretch}, {"notes", a.Notes == b.Notes},
	} {
		if !f.same {
			out = append(out, f.name)
		}
	}
	return strings.Join(out, ",")
}

// Update implements [income.Store]. Days through today, and later ones with an
// arrival or a decision, stay as they were expected; the others follow the new
// terms.
func (s *Store) Update(ctx context.Context, actor audit.Actor, id string, expected int64, f income.Fields) (income.Income, error) {
	now := s.now().UTC()
	today, err := s.dateOf(ctx, now)
	if err != nil {
		return income.Income{}, err
	}
	var out income.Income
	err = s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		old, err := s.get(ctx, tx, id)
		if err != nil {
			return err
		}
		if old.Split != nil {
			return income.ErrPart
		}
		if err := check(ctx, tx, f); err != nil {
			return err
		}
		if out, err = s.change(ctx, tx, old, expected, f, today, now); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeUpdated, actor, income.TargetType, id, now, map[string]string{"fields": changedFields(old.Fields, f)})
	})
	return out, err
}

// change gives an income new terms from tomorrow on.
func (s *Store) change(ctx context.Context, tx *sql.Tx, old income.Income, expected int64, f income.Fields, today calendar.Date, now time.Time) (income.Income, error) {
	if err := s.storeDays(ctx, tx, old, shift(old.Since, 1), today, now); err != nil {
		return old, err
	}
	if _, err := store.UpdateVersioned(ctx, tx, "expected_incomes", "name = ?, amount = ?, currency = ?, amount_kind = ?, account_id = ?, schedule = ?, every = ?, day = ?, weekend = ?, start_date = ?, end_date = ?, payer_key = ?, starts_stretch = ?, notes = ?, updated_at = ?",
		old.ID, expected, append(values(f), store.Timestamp{Time: now})...); err != nil {
		return old, err
	}
	out, err := s.get(ctx, tx, old.ID)
	if err != nil {
		return out, err
	}
	return out, s.reschedule(ctx, tx, out, today, now)
}

// reschedule brings the stored days after today that nothing was said about to
// the income's present terms.
func (s *Store) reschedule(ctx context.Context, tx *sql.Tx, i income.Income, today calendar.Date, now time.Time) error {
	type open struct {
		id        string
		scheduled sqlvalue.Date
	}
	rows, err := tx.QueryContext(ctx, "SELECT d.id, d.scheduled_date FROM expected_income_days d WHERE d.income_id = ? AND d.expected_date > ? AND d.decision IS NULL"+
		" AND NOT EXISTS (SELECT 1 FROM expected_income_arrivals a WHERE a.day_id = d.id AND a.state = 'confirmed')", i.ID, sqlvalue.Date{Date: today})
	if err != nil {
		return err
	}
	var days []open
	for rows.Next() {
		var d open
		if err := rows.Scan(&d.id, &d.scheduled); err != nil {
			_ = rows.Close()
			return err
		}
		days = append(days, d)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for _, d := range days {
		on := day(i, d.scheduled.Date)
		if on == nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM expected_income_days WHERE id = ?", d.id); err != nil {
				return err
			}
			continue
		}
		if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days SET expected_date = ?1, amount = ?2, currency = ?3, amount_kind = ?4, updated_at = ?5, version = version + 1 WHERE id = ?6"+
			" AND (expected_date <> ?1 OR amount <> ?2 OR currency <> ?3 OR amount_kind <> ?4)",
			sqlvalue.Date{Date: on.Expected}, sqlvalue.Amount{Decimal: i.Amount.Amount()}, i.Amount.Currency().Code(), i.Kind, store.Timestamp{Time: now}, d.id); err != nil {
			return err
		}
	}
	return s.storeDays(ctx, tx, i, shift(today, 1), today, now)
}

// day is the day of the income's schedule named by scheduled, or nil.
func day(i income.Income, scheduled calendar.Date) *income.ScheduledDay {
	// The weekend rule moves a day by at most two.
	for _, d := range i.Schedule.Days(i.Start, i.End, shift(scheduled, -2), shift(scheduled, 2)) {
		if d.Scheduled == scheduled {
			return &d
		}
	}
	return nil
}

// Delete implements [income.Store].
func (s *Store) Delete(ctx context.Context, actor audit.Actor, id string, expected int64) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := s.get(ctx, tx, id)
		if err != nil {
			return err
		}
		if cur.Split != nil {
			return income.ErrPart
		}
		if err := store.DeleteVersioned(ctx, tx, "expected_incomes", id, expected); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeDeleted, actor, income.TargetType, id, now, map[string]string{"currency": cur.Amount.Currency().Code()})
	})
}
