// Package cashflow derives money in and money out per currency for a month
// from booked bank transactions (task B6a, ADR-0088). It never converts and
// never adds amounts of different currencies. Transfers between the person's
// own accounts are removed only where the person marked them: Ledger cannot
// recognise them automatically, because the providers' counterparty account
// identifiers are not imported (ADR-0088 point 2). A pairing heuristic finds
// possible transfers for the person to check; it never removes anything.
package cashflow

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Notice is what every presentation of the cash flow should show with it.
const Notice = "Money in and money out: what your banks booked in this period, per currency, as imported. " +
	"Nothing is converted and currencies are never added together. Pending transactions do not count until they are booked. " +
	"Transfers between your own accounts count unless you mark them. It is a record of booked transactions, never a statement of money that is safe to spend."

// DetectionNote says why own transfers are not recognised automatically.
const DetectionNote = "Transfers between your own accounts are not recognised automatically: the banks' counterparty account numbers are not imported. " +
	"Only transactions you marked as own transfers are left out. Possible transfers (an amount leaving one of your accounts and the same amount " +
	"arriving in another within 3 days) are listed for you to check; they still count until you mark them."

// TargetType is the audit target type of transfer marks: the target ID is the
// bank transaction.
const TargetType = "transaction"

// Mark is the person's decision on whether a bank transaction moved money
// between two of their own accounts. It is a correction kept apart from the
// bank fact, never written into it.
type Mark string

// Marks.
const (
	// MarkOwnTransfer: the transaction moved money between the person's own
	// accounts; it leaves money in and money out.
	MarkOwnTransfer Mark = "own_transfer"
	// MarkNotOwnTransfer: it did not; it counts, and it is never offered as
	// a possible transfer again.
	MarkNotOwnTransfer Mark = "not_own_transfer"
)

// Marks lists the valid marks.
func Marks() []Mark { return []Mark{MarkOwnTransfer, MarkNotOwnTransfer} }

// Valid reports whether m is a known mark.
func (m Mark) Valid() bool { return slices.Contains(Marks(), m) }

// TransferMark is a stored mark with who decided it and when.
type TransferMark struct {
	TransactionID banking.TransactionID
	Mark          Mark
	DecidedKind   audit.ActorKind
	DecidedUser   string
	DecidedVia    audit.Via
	DecidedAt     time.Time
	Version       int64
}

var (
	// ErrNoMark: the transaction has no transfer mark.
	ErrNoMark = errors.New("the transaction has no transfer mark")
	// ErrNotBooked: only a booked transaction counts as money moved, so only
	// a booked one can be marked.
	ErrNotBooked = errors.New("only a booked transaction can be marked: pending, cancelled and other transactions never count as money in or out")
	// ErrFutureMonth: the month has not started in the reporting time zone.
	ErrFutureMonth = errors.New("the month has not started yet")
)

// Row is a stored bank transaction as the cash flow reads it.
type Row struct {
	ID        banking.TransactionID
	AccountID banking.AccountID
	Status    banking.BookingStatus
	// Amount is the signed source amount in the bank's currency.
	Amount money.Money
	// Date is the date that places the transaction: the booking date, else
	// the value date, else the transaction date.
	Date             calendar.Date
	NoLongerReported bool
	Superseded       bool
	// Mark is the person's transfer mark, or "".
	Mark Mark
}

// Facts are the stored rows of a date range and the earliest date of every
// account's imported transactions.
type Facts struct {
	Rows []Row
	// Earliest is the earliest placing date of any stored transaction of an
	// account; an account with none is absent.
	Earliest map[banking.AccountID]calendar.Date
}

// Store reads the facts and keeps transfer marks. Every mark change is
// audited in the same transaction.
type Store interface {
	// Facts returns the rows placed from from through to (inclusive).
	Facts(ctx context.Context, from, to calendar.Date) (Facts, error)
	// Mark returns a transaction's mark: [ErrNoMark] when it has none and
	// resource.ErrNotFound when the transaction does not exist.
	Mark(ctx context.Context, id banking.TransactionID) (TransferMark, error)
	// SetMark sets the mark. expected is the version of the mark it replaces,
	// or 0 to create one where there is none; a mismatch is a
	// *resource.VersionConflictError naming the current version (0: none).
	SetMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, mark Mark, expected int64) (TransferMark, error)
	// RestoreMark sets the mark again, undoing its removal at version removed:
	// only while there is no mark and that was the last removal, else a
	// *resource.RemovalSupersededError.
	RestoreMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, mark Mark, removed int64) (TransferMark, error)
	// ClearMark removes the mark at version expected; [ErrNoMark] when none.
	ClearMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, expected int64) error
}

// Account is an imported account as the coverage counts it.
type Account struct {
	ID       banking.AccountID
	Currency money.Currency
	// Stale is the account's freshness: its stored data may not be current.
	Stale bool
}

// PairWindowDays is how many days apart the two sides of a possible transfer
// may be placed.
const PairWindowDays = 3

// Span is a range of dates, both ends inclusive.
type Span struct {
	From, To calendar.Date
}

// Contains reports whether d lies in the span.
func (s Span) Contains(d calendar.Date) bool { return !d.Before(s.From) && !d.After(s.To) }

// Spans returns the span counted for month m as of today and the span it is
// compared with: the current month counts day 1 through today and compares
// with day 1 through the same day of the previous month (clamped to its
// length), so a month so far is never compared with a whole one; a completed
// month compares whole months (decision C-UI-PL Q3). A month after today's is
// [ErrFutureMonth].
func Spans(m calendar.YearMonth, today calendar.Date) (period, compare Span, partial bool, err error) {
	cur := today.YearMonth()
	if m.Compare(cur) > 0 {
		return Span{}, Span{}, false, ErrFutureMonth
	}
	prev, err := m.AddMonths(-1)
	if err != nil {
		return Span{}, Span{}, false, err
	}
	if m == cur {
		to, err := calendar.ClampedDate(prev.Year(), prev.Month(), today.Day())
		if err != nil {
			return Span{}, Span{}, false, err
		}
		return Span{From: m.First(), To: today}, Span{From: prev.First(), To: to}, true, nil
	}
	return Span{From: m.First(), To: m.Last()}, Span{From: prev.First(), To: prev.Last()}, false, nil
}

// Window is the date range whose rows [Compute] needs: both spans, widened by
// [PairWindowDays] below the comparison span and twice that above the period:
// a pair side just after the period end must still be checked against every
// candidate within [PairWindowDays] of it, or "ambiguous makes no pair" would
// give a different answer than over all rows.
func Window(period, compare Span) (Span, error) {
	from, err := compare.From.AddDays(-PairWindowDays)
	if err != nil {
		return Span{}, err
	}
	to, err := period.To.AddDays(2 * PairWindowDays)
	if err != nil {
		return Span{}, err
	}
	return Span{From: from, To: to}, nil
}

// Flow is a count of transactions with the money they moved in and out, both
// as positive amounts.
type Flow struct {
	Count int
	In    money.Money
	Out   money.Money
}

// Excluded counts the transactions of the period that are kept as facts but
// never count (banking.StoredTransaction.Countable): superseded first, then
// no longer reported, then by booking status.
type Excluded struct {
	Pending          int
	Cancelled        int
	Other            int
	Superseded       int
	NoLongerReported int
}

// PairSide is one side of a possible transfer.
type PairSide struct {
	TransactionID banking.TransactionID
	AccountID     banking.AccountID
	Date          calendar.Date
}

// Pair is a possible transfer between two of the person's accounts: an
// outgoing and an incoming booked transaction of the same currency and
// amount, on different accounts, placed at most [PairWindowDays] apart, each
// the other's only candidate. It is a suggestion only.
type Pair struct {
	Amount money.Money
	Out    PairSide
	In     PairSide
}

// Coverage says how complete the figures of one currency can be.
type Coverage struct {
	// Accounts are the accounts in the currency or with a transaction in it in
	// either span; Stale of them are not fresh.
	Accounts int
	Stale    int
	// WithoutCounterpartyIDs are the accounts whose transactions carry no
	// counterparty account identifier, so own transfers cannot be recognised
	// automatically: today, every account (ADR-0088).
	WithoutCounterpartyIDs int
	// HistoryStartsAfterPeriodStart and HistoryStartsAfterCompareStart are the
	// accounts whose earliest imported transaction is after the start of the
	// period or of the comparison span, or that have none: their part of that
	// span may be missing.
	HistoryStartsAfterPeriodStart  int
	HistoryStartsAfterCompareStart int
}

// Week is the cash flow of one week of a span: Monday through Sunday, cut at
// the span's ends, so the first and last week of a month may be short
// (ADR-0094).
type Week struct {
	Span
	Flow
}

// Weeks splits s into calendar weeks that start on Monday, cut at the span's
// ends. They tile the span: every date of it is in exactly one week.
func Weeks(s Span) ([]Week, error) {
	var out []Week
	for from := s.From; !from.After(s.To); {
		// Days from from to the Sunday that ends its Monday-start week.
		toSunday := (7 - int(from.Weekday()) + int(time.Sunday)) % 7
		to, err := from.AddDays(toSunday)
		if err != nil {
			return nil, err
		}
		if to.After(s.To) {
			to = s.To
		}
		out = append(out, Week{Span: Span{From: from, To: to}})
		next, err := to.AddDays(1)
		if err != nil {
			return nil, err
		}
		from = next
	}
	return out, nil
}

// weekAt returns the index of the week holding d, or -1.
func weekAt(ws []Week, d calendar.Date) int {
	for i := range ws {
		if ws[i].Contains(d) {
			return i
		}
	}
	return -1
}

// Line is the cash flow of one currency.
type Line struct {
	Currency money.Currency
	// Counted is the period's booked transactions without the marked own
	// transfers; Previous is the same for the comparison span.
	Counted  Flow
	Previous Flow
	// Weeks and PreviousWeeks split Counted and Previous by week: the same
	// transactions under the same rules, so their sums are exactly Counted
	// and Previous.
	Weeks         []Week
	PreviousWeeks []Week
	// OwnTransfers are the period's transactions marked as own transfers,
	// removed from Counted.
	OwnTransfers Flow
	// Possible are the period's transactions in a possible transfer pair;
	// they are still in Counted. Pairs lists every pair with a side in the
	// period.
	Possible Flow
	Pairs    []Pair
	Excluded Excluded
	Coverage Coverage
}

// Result is the cash flow of a month.
type Result struct {
	Month   calendar.YearMonth
	AsOf    calendar.Date
	Partial bool
	Period  Span
	Compare Span
	Lines   []Line
}

// Compute derives the cash flow of month m as of today from the facts (which
// must cover [Window] of the spans) and the accounts.
func Compute(m calendar.YearMonth, today calendar.Date, facts Facts, accounts []Account) (Result, error) {
	period, compare, partial, err := Spans(m, today)
	if err != nil {
		return Result{}, err
	}
	res := Result{Month: m, AsOf: today, Partial: partial, Period: period, Compare: compare}
	periodWeeks, err := Weeks(period)
	if err != nil {
		return Result{}, err
	}
	compareWeeks, err := Weeks(compare)
	if err != nil {
		return Result{}, err
	}
	lines := map[string]*Line{}
	members := map[string]map[banking.AccountID]bool{}
	line := func(c money.Currency) *Line {
		l := lines[c.Code()]
		if l == nil {
			l = &Line{Currency: c, Counted: zeroFlow(c), Previous: zeroFlow(c), OwnTransfers: zeroFlow(c), Possible: zeroFlow(c), Pairs: []Pair{},
				Weeks: zeroWeeks(periodWeeks, c), PreviousWeeks: zeroWeeks(compareWeeks, c)}
			lines[c.Code()] = l
			members[c.Code()] = map[banking.AccountID]bool{}
		}
		return l
	}
	for _, a := range accounts {
		if a.Currency.IsZero() || a.Currency.Code() == "XXX" {
			continue // several currencies: its transactions name theirs
		}
		line(a.Currency)
		members[a.Currency.Code()][a.ID] = true
	}
	for _, r := range facts.Rows {
		inPeriod, inCompare := period.Contains(r.Date), compare.Contains(r.Date)
		if !inPeriod && !inCompare {
			continue
		}
		l := line(r.Amount.Currency())
		members[r.Amount.Currency().Code()][r.AccountID] = true
		if !countable(r) {
			if inPeriod {
				exclude(&l.Excluded, r)
			}
			continue
		}
		switch {
		case r.Mark == MarkOwnTransfer && inPeriod:
			err = l.OwnTransfers.add(r.Amount)
		case r.Mark == MarkOwnTransfer:
		case inPeriod:
			if err = l.Counted.add(r.Amount); err == nil {
				err = l.Weeks[weekAt(l.Weeks, r.Date)].add(r.Amount)
			}
		default:
			if err = l.Previous.add(r.Amount); err == nil {
				err = l.PreviousWeeks[weekAt(l.PreviousWeeks, r.Date)].add(r.Amount)
			}
		}
		if err != nil {
			return Result{}, err
		}
	}
	for _, p := range pairs(facts.Rows) {
		outIn, inIn := period.Contains(p.Out.Date), period.Contains(p.In.Date)
		if !outIn && !inIn {
			continue
		}
		l := line(p.Amount.Currency())
		l.Pairs = append(l.Pairs, p)
		if outIn {
			if err := l.Possible.add(p.Amount.Neg()); err != nil {
				return Result{}, err
			}
		}
		if inIn {
			if err := l.Possible.add(p.Amount); err != nil {
				return Result{}, err
			}
		}
	}
	stale := map[banking.AccountID]bool{}
	for _, a := range accounts {
		stale[a.ID] = a.Stale
	}
	for code, l := range lines {
		for id := range members[code] {
			l.Coverage.Accounts++
			if stale[id] {
				l.Coverage.Stale++
			}
			l.Coverage.WithoutCounterpartyIDs++
			first, ok := facts.Earliest[id]
			if !ok || first.After(period.From) {
				l.Coverage.HistoryStartsAfterPeriodStart++
			}
			if !ok || first.After(compare.From) {
				l.Coverage.HistoryStartsAfterCompareStart++
			}
		}
		res.Lines = append(res.Lines, *l)
	}
	slices.SortFunc(res.Lines, func(a, b Line) int { return strings.Compare(a.Currency.Code(), b.Currency.Code()) })
	if res.Lines == nil {
		res.Lines = []Line{}
	}
	return res, nil
}

// Counts reports whether the row counts as money moved: booked, still
// reported, not superseded and not marked as an own transfer. It is the one
// rule of what counts, shared with the spending figures (ADR-0124).
func Counts(r Row) bool { return countable(r) && r.Mark != MarkOwnTransfer }

func countable(r Row) bool {
	return r.Status == banking.StatusBooked && !r.NoLongerReported && !r.Superseded
}

func exclude(e *Excluded, r Row) {
	switch {
	case r.Superseded:
		e.Superseded++
	case r.NoLongerReported:
		e.NoLongerReported++
	case r.Status == banking.StatusPending:
		e.Pending++
	case r.Status == banking.StatusCancelled:
		e.Cancelled++
	default:
		e.Other++
	}
}

func zeroWeeks(spans []Week, c money.Currency) []Week {
	out := make([]Week, len(spans))
	for i, w := range spans {
		out[i] = Week{Span: w.Span, Flow: zeroFlow(c)}
	}
	return out
}

func zeroFlow(c money.Currency) Flow {
	digits, ok := c.MinorUnits()
	if !ok {
		digits = 0
	}
	z, _ := money.Zero(c, digits)
	return Flow{In: z, Out: z}
}

// add counts one signed amount: positive is money in, negative money out (as
// a positive amount), zero only counts.
func (f *Flow) add(m money.Money) error {
	f.Count++
	var err error
	switch m.Sign() {
	case 1:
		f.In, err = f.In.Add(m)
	case -1:
		f.Out, err = f.Out.Add(m.Abs())
	}
	return err
}

// PossiblePairs returns the possible transfers among rows, as [Compute] finds
// them: a suggestion only, never a reason to leave a row out.
func PossiblePairs(rows []Row) []Pair { return pairs(rows) }

// pairs finds the possible transfers among the countable, unmarked rows: an
// outgoing row and an incoming one on another account, same currency and
// absolute amount, at most PairWindowDays apart, each the other's only
// candidate. Ambiguous candidates make no pair: the person decides.
//
// Rows are grouped by currency and absolute amount first (equal values of
// different scales share a group), so the work grows with the rows of one
// amount, not with all rows: [PossibleTransfers] runs it over a whole
// transaction history.
func pairs(rows []Row) []Pair {
	type group struct{ outs, ins []Row }
	groups := map[string]*group{}
	var keys []string
	for _, r := range rows {
		if !countable(r) || r.Mark != "" || r.Amount.Sign() == 0 {
			continue
		}
		k := r.Amount.Currency().Code() + " " + r.Amount.Amount().Abs().SortKey()
		g := groups[k]
		if g == nil {
			g = &group{}
			groups[k] = g
			keys = append(keys, k)
		}
		if r.Amount.Sign() < 0 {
			g.outs = append(g.outs, r)
		} else {
			g.ins = append(g.ins, r)
		}
	}
	candidates := func(r Row, others []Row) []Row {
		var out []Row
		for _, o := range others {
			if o.AccountID == r.AccountID || !sameAmount(o.Amount.Abs(), r.Amount.Abs()) {
				continue
			}
			d := r.Date.DaysUntil(o.Date)
			if d < -PairWindowDays || d > PairWindowDays {
				continue
			}
			out = append(out, o)
		}
		return out
	}
	var found []Pair
	for _, k := range keys {
		g := groups[k]
		for _, o := range g.outs {
			c := candidates(o, g.ins)
			if len(c) != 1 {
				continue
			}
			in := c[0]
			if len(candidates(in, g.outs)) != 1 {
				continue
			}
			found = append(found, Pair{Amount: in.Amount.Abs(),
				Out: PairSide{TransactionID: o.ID, AccountID: o.AccountID, Date: o.Date},
				In:  PairSide{TransactionID: in.ID, AccountID: in.AccountID, Date: in.Date}})
		}
	}
	slices.SortFunc(found, func(a, b Pair) int {
		if c := a.Out.Date.Compare(b.Out.Date); c != 0 {
			return c
		}
		return strings.Compare(string(a.Out.TransactionID), string(b.Out.TransactionID))
	})
	return found
}

// PossibleTransfers returns the transactions that are one side of a possible
// transfer among rows: the same pairs the cash flow lists (an outgoing and an
// incoming countable, unmarked transaction of the same currency and amount on
// two accounts, at most [PairWindowDays] apart, each the other's only
// candidate). Whether a row pairs depends on rows up to twice
// [PairWindowDays] away from it, so the answer is exact for the rows placed in
// a span when rows covers [PairSpan] of it. It is a suggestion only.
func PossibleTransfers(rows []Row) map[banking.TransactionID]bool {
	out := map[banking.TransactionID]bool{}
	for _, p := range pairs(rows) {
		out[p.Out.TransactionID], out[p.In.TransactionID] = true, true
	}
	return out
}

// PairSpan widens s by twice [PairWindowDays] on both sides: the rows
// [PossibleTransfers] needs to decide every row placed in s. A zero end stays
// zero (unbounded).
func PairSpan(s Span) (Span, error) {
	out := s
	var err error
	if !s.From.IsZero() {
		if out.From, err = s.From.AddDays(-2 * PairWindowDays); err != nil {
			return Span{}, err
		}
	}
	if !s.To.IsZero() {
		if out.To, err = s.To.AddDays(2 * PairWindowDays); err != nil {
			return Span{}, err
		}
	}
	return out, nil
}

// sameAmount is equal amounts in the same currency (1.5 and 1.50 are equal).
func sameAmount(a, b money.Money) bool {
	c, err := a.Cmp(b)
	return err == nil && c == 0
}
