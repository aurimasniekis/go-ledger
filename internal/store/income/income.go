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
	if i.Since, err = s.dateOf(ctx, updated.Time); err != nil {
		return i, err
	}
	i.Recorded, err = s.dateOf(ctx, created.Time)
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
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = s.storedDays(ctx, tx, "")
		return err
	})
	return out, err
}

// storedDays reads the stored days of an income, or of all when id is "".
func (s *Store) storedDays(ctx context.Context, tx *sql.Tx, id string) ([]income.Day, error) {
	arrivals, err := arrivals(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT id, income_id, scheduled_date, expected_date, amount, currency, amount_kind, coalesce(decision, ''), part_amount, coalesce(part_currency, currency), whole_amount, coalesce(whole_currency, currency), terms_at, version, created_at FROM expected_income_days"+
		" WHERE ?1 = '' OR income_id = ?1 ORDER BY expected_date, id", id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []income.Day
	for rows.Next() {
		var id string
		var d income.Day
		var scheduled, expected sqlvalue.Date
		var amount sqlvalue.Amount
		var cur sqlvalue.Currency
		var made store.Timestamp
		var part, whole sql.Null[sqlvalue.Amount]
		var partCur, wholeCur sqlvalue.Currency
		var given sql.Null[store.Timestamp]
		if err := rows.Scan(&id, &d.IncomeID, &scheduled, &expected, &amount, &cur, &d.Kind, &d.Decision, &part, &partCur, &whole, &wholeCur, &given, &d.Version, &made); err != nil {
			return nil, err
		}
		if part.Valid {
			if d.Planned.Part, err = sqlvalue.Money(part.V, partCur); err != nil {
				return nil, fmt.Errorf("income: planned amount of day %s: %w", id, err)
			}
		}
		if whole.Valid {
			if d.Planned.Whole, err = sqlvalue.Money(whole.V, wholeCur); err != nil {
				return nil, fmt.Errorf("income: whole salary of day %s: %w", id, err)
			}
			d.Planned.At = given.V.Time
		}
		if d.Amount, err = sqlvalue.Money(amount, cur); err != nil {
			return nil, fmt.Errorf("income: amount of day %s: %w", id, err)
		}
		if d.Made, err = s.dateOf(ctx, made.Time); err != nil {
			return nil, err
		}
		d.Scheduled, d.Expected, d.Arrivals = scheduled.Date, expected.Date, arrivals[id]
		out = append(out, d)
	}
	return out, rows.Err()
}

func arrivals(ctx context.Context, tx *sql.Tx, id string) (map[string][]income.Arrival, error) {
	rows, err := tx.QueryContext(ctx, "SELECT a.day_id, "+arrivalColumns+" FROM expected_income_arrivals a JOIN expected_income_days d ON d.id = a.day_id"+
		" LEFT JOIN bank_transactions t ON t.id = a.transaction_id WHERE ?1 = '' OR d.income_id = ?1 ORDER BY a.id", id)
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
		if err := s.storeDays(ctx, tx, out, nil, out.Since, out.Since, now); err != nil {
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
// today that are not among the stored ones yet.
func (s *Store) storeDays(ctx context.Context, tx *sql.Tx, i income.Income, stored []income.Day, from, today calendar.Date, now time.Time) error {
	for _, d := range income.Upcoming(i, stored, from, shift(today, income.StoreDays)) {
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
		stored, err := s.storedDays(ctx, tx, "")
		if err != nil {
			return err
		}
		of := map[string][]income.Day{}
		for _, d := range stored {
			of[d.IncomeID] = append(of[d.IncomeID], d)
		}
		for _, i := range all {
			if err := s.storeDays(ctx, tx, i, of[i.ID], shift(i.Since, 1), today, now); err != nil {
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
// terms. A new schedule also moves a day in its days of waiting
// ([income.MoveDays]).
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
	stored, err := s.storedDays(ctx, tx, old.ID)
	if err != nil {
		return old, err
	}
	if err := s.storeDays(ctx, tx, old, stored, shift(old.Since, 1), today, now); err != nil {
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
	if old.Schedule != out.Schedule || old.Start != out.Start || old.End != out.End {
		if err := s.move(ctx, tx, old, out, today, now); err != nil {
			return out, err
		}
	}
	return out, s.newTerms(ctx, tx, out, today, now)
}

// move applies [income.MoveDays] to the stored days. What the person said about
// a transaction and a day goes along with the day.
func (s *Store) move(ctx context.Context, tx *sql.Tx, old, changed income.Income, today calendar.Date, now time.Time) error {
	stored, err := s.storedDays(ctx, tx, changed.ID)
	if err != nil {
		return err
	}
	m := income.MoveDays(old, changed, stored, today)
	for _, d := range m.Store {
		if _, err := s.insertDay(ctx, tx, changed, d, now); err != nil {
			return err
		}
	}
	ts := store.Timestamp{Time: now}
	for _, d := range m.Moved {
		if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days SET expected_date = ?, updated_at = ?, version = version + 1 WHERE income_id = ? AND scheduled_date = ?",
			sqlvalue.Date{Date: d.Expected}, ts, changed.ID, sqlvalue.Date{Date: d.Scheduled}); err != nil {
			return err
		}
	}
	// Read first: a day can take the place of one and leave for another.
	type said struct {
		id string
		to calendar.Date
	}
	var all []said
	for from, to := range m.Gone {
		if to.IsZero() {
			continue
		}
		ids, err := arrivalIDs(ctx, tx, changed.ID, from)
		if err != nil {
			return err
		}
		for _, id := range ids {
			all = append(all, said{id, to})
		}
	}
	for _, a := range all {
		if _, err := tx.ExecContext(ctx, "UPDATE OR IGNORE expected_income_arrivals SET updated_at = ?1, version = version + 1,"+
			" day_id = (SELECT id FROM expected_income_days WHERE income_id = ?2 AND scheduled_date = ?3) WHERE id = ?4", ts, changed.ID, sqlvalue.Date{Date: a.to}, a.id); err != nil {
			return err
		}
	}
	for from := range m.Gone {
		if _, err := tx.ExecContext(ctx, "DELETE FROM expected_income_days WHERE income_id = ? AND scheduled_date = ?", changed.ID, sqlvalue.Date{Date: from}); err != nil {
			return err
		}
	}
	return nil
}

func arrivalIDs(ctx context.Context, tx *sql.Tx, incomeID string, scheduled calendar.Date) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT a.id FROM expected_income_arrivals a JOIN expected_income_days d ON d.id = a.day_id WHERE d.income_id = ? AND d.scheduled_date = ?", incomeID, sqlvalue.Date{Date: scheduled})
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// newTerms gives the stored days after today that nothing was said about the
// income's present amount, and stores the days that are near.
func (s *Store) newTerms(ctx context.Context, tx *sql.Tx, i income.Income, today calendar.Date, now time.Time) error {
	if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days AS d SET amount = ?1, currency = ?2, amount_kind = ?3, updated_at = ?4, version = version + 1"+
		" WHERE d.income_id = ?5 AND d.expected_date > ?6 AND d.decision IS NULL AND (d.amount <> ?1 OR d.currency <> ?2 OR d.amount_kind <> ?3)"+
		" AND NOT EXISTS (SELECT 1 FROM expected_income_arrivals a WHERE a.day_id = d.id AND a.state = 'confirmed')",
		sqlvalue.Amount{Decimal: i.Amount.Amount()}, i.Amount.Currency().Code(), i.Kind, store.Timestamp{Time: now}, i.ID, sqlvalue.Date{Date: today}); err != nil {
		return err
	}
	stored, err := s.storedDays(ctx, tx, i.ID)
	if err != nil {
		return err
	}
	return s.storeDays(ctx, tx, i, stored, shift(today, 1), today, now)
}

// day is the day of the income's schedule named by scheduled that is not
// stored, or nil.
func (s *Store) day(ctx context.Context, tx *sql.Tx, i income.Income, scheduled calendar.Date) (*income.ScheduledDay, error) {
	stored, err := s.storedDays(ctx, tx, i.ID)
	if err != nil {
		return nil, err
	}
	// The weekend rule moves a day by at most two.
	for _, d := range income.Upcoming(i, stored, shift(scheduled, -2), shift(scheduled, 2)) {
		if d.Scheduled == scheduled && d.Expected.After(i.Since) {
			return &d, nil
		}
	}
	return nil, nil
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
