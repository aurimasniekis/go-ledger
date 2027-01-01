// Package contracts holds what a contract adds to a commitment (ADR-0124): its
// type, signing date and the amounts the person knows, and the figures derived
// from them and from the commitment's occurrences: paid, left, progress. A
// contract never changes an occurrence or a payment. Its end is the
// commitment's end date; only a fixed term needs one, and without one nothing
// is worked out about what is left.
package contracts

import (
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// Kind is the type of contract.
type Kind string

// Kinds of contract.
const (
	KindLease        Kind = "lease"
	KindLoan         Kind = "loan"
	KindInstallments Kind = "installments"
	KindFixedTerm    Kind = "fixed_term"
)

// Kinds lists the valid kinds.
func Kinds() []Kind { return []Kind{KindLease, KindLoan, KindInstallments, KindFixedTerm} }

// Fields are the writable members of a contract. Every amount is in the
// commitment's currency; the zero Money means not known.
type Fields struct {
	Kind     Kind
	SignedOn calendar.Date
	// PaidBeforeCount is how many payments were made before Ledger had the
	// transactions; 0 when not stated.
	PaidBeforeCount int
	// Total is what the contract says is paid over its whole life, Deposit
	// what was paid at the start, Final the closing (buy-out) payment and
	// PaidBefore what was paid in instalments before Ledger.
	Total, Deposit, Final, PaidBefore money.Money
}

// Contract is a stored contract.
type Contract struct {
	CommitmentID string
	Fields
	Version   int64
	CreatedAt time.Time
	UpdatedAt time.Time
}

// MaxPaidBeforeCount bounds the number of payments made before Ledger.
const MaxPaidBeforeCount = 10000

// Validate checks the fields against the commitment they belong to.
func (f Fields) Validate(c commitments.Fields) []commitments.FieldError {
	var errs []commitments.FieldError
	add := func(field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	if !slices.Contains(Kinds(), f.Kind) {
		add("kind", "kind must be lease, loan, installments or fixed_term")
	}
	if f.Kind == KindFixedTerm && c.EndDate == nil {
		add("end_date", "a fixed-term contract needs an end date: set it on the commitment first")
	}
	if f.PaidBeforeCount < 0 || f.PaidBeforeCount > MaxPaidBeforeCount {
		add("paid_before_count", "paid_before_count must be between 1 and 10000, or null")
	}
	for _, a := range []struct {
		name string
		m    money.Money
	}{{"total", f.Total}, {"deposit", f.Deposit}, {"final", f.Final}, {"paid_before", f.PaidBefore}} {
		switch {
		case !a.m.IsValid():
		case a.m.Currency() != c.Amount.Currency():
			add(a.name+".currency", a.name+" must be in the commitment's currency; amounts are never converted")
		case a.m.Sign() <= 0:
			add(a.name+".amount", a.name+" must be greater than zero, or null")
		}
	}
	return errs
}

// Due is one occurrence of the contract's commitment, stored or only planned.
type Due struct {
	// OccurrenceID is empty for one that is only planned.
	OccurrenceID string
	Month        calendar.YearMonth
	Date         calendar.Date
	Amount       money.Money
	// State is the payment state; nil for a planned one.
	State *payments.State
	// Evidence is the stored payment evidence.
	Evidence []payments.Evidence
}

// Status is where a payment of the contract stands.
type Status string

// Payment statuses of a contract.
const (
	StatusPaid Status = "paid"
	// StatusPaidBefore: covered by what the person says was paid before
	// Ledger had the transactions.
	StatusPaidBefore Status = "paid_before"
	// StatusOpen: its date has passed and part of it is still open.
	StatusOpen   Status = "open"
	StatusToCome Status = "to_come"
)

// Payment is one payment of the contract's calendar.
type Payment struct {
	OccurrenceID string
	Month        calendar.YearMonth
	Date         calendar.Date
	Amount       money.Money
	// Number counts the payments from 1, those made before the first
	// occurrence included.
	Number int
	Status Status
	// Outstanding is what is still to pay of it.
	Outstanding money.Money
}

// Figures are what a contract comes to as of today. Every amount is in the
// commitment's currency.
type Figures struct {
	Paid money.Money
	// PaidPending is the part of Paid that is still pending at the bank
	// (ADR-0128).
	PaidPending money.Money
	// Left is what is still open of past occurrences and the planned ones to
	// the end; the final payment is apart.
	Left money.Money
	// Calculated is the deposit, paid, left and final together; Difference
	// is the entered total less Calculated. Both are zero Money without a
	// total (Difference) or end (Calculated).
	Calculated money.Money
	Difference money.Money
	// ProgressPermille is paid of paid and left, in thousandths.
	ProgressPermille int
	PaidCount        int
	Count            int
	// MonthsLeft and DaysLeft are the time from today to the end: whole
	// months and the days beyond them; both zero after the end.
	MonthsLeft, DaysLeft int
	// Unrecorded counts past payments with nothing recorded against them:
	// they are still counted in Left.
	Unrecorded int
	// MarkedWithoutAmount counts payments marked paid without money that
	// covers them; OtherCurrency those with payments in another currency,
	// which are never counted.
	MarkedWithoutAmount int
	OtherCurrency       int
	Payments            []Payment
	// Next is the first payment still to be made from today on; nil when none.
	Next *Payment
}

// Compute derives the figures. dues are the commitment's occurrences from its
// start to its end, cancelled ones left out, in any order.
func Compute(f Fields, c commitments.Fields, dues []Due, today calendar.Date) (Figures, error) {
	cur := c.Amount.Currency()
	zero, err := money.Zero(cur, c.Amount.Amount().Scale())
	if err != nil {
		return Figures{}, err
	}
	dues = slices.Clone(dues)
	slices.SortStableFunc(dues, func(a, b Due) int { return a.Date.Compare(b.Date) })
	out := Figures{Paid: zero, PaidPending: zero, Left: zero, Payments: make([]Payment, 0, len(dues))}
	before := zero
	if f.PaidBefore.IsValid() && f.PaidBefore.Currency() == cur {
		before = f.PaidBefore
	}
	out.Paid = before
	// What was paid before Ledger covers the oldest payments with nothing
	// recorded, and only those before the first recorded payment: a payment
	// missed later is not hidden by it.
	remaining, leading, covered := before, true, 0
	for _, d := range dues {
		p := Payment{OccurrenceID: d.OccurrenceID, Month: d.Month, Date: d.Date, Amount: d.Amount, Outstanding: d.Amount, Status: StatusToCome}
		settled, recorded := false, false
		if s := d.State; s != nil {
			p.Outstanding = s.Outstanding
			settled = s.Status == payments.StatusPaid
			recorded = settled || s.Paid.Sign() > 0
			if s.Paid.Currency() == cur {
				if out.Paid, err = out.Paid.Add(s.Paid); err != nil {
					return Figures{}, err
				}
				if s.Pending.Currency() == cur {
					if out.PaidPending, err = out.PaidPending.Add(s.Pending); err != nil {
						return Figures{}, err
					}
				}
			}
			if len(s.Unconverted) > 0 {
				out.OtherCurrency++
			}
			if settled && s.Paid.Sign() == 0 {
				out.MarkedWithoutAmount++
			}
		}
		past := d.Date.Before(today)
		if recorded {
			leading = false
		}
		switch {
		case settled:
			p.Status = StatusPaid
		case past && leading && remaining.Sign() > 0 && d.Amount.Currency() == cur:
			part := p.Outstanding
			if n, _ := remaining.Cmp(part); n < 0 {
				part = remaining
			}
			if p.Outstanding, err = p.Outstanding.Sub(part); err != nil {
				return Figures{}, err
			}
			if remaining, err = remaining.Sub(part); err != nil {
				return Figures{}, err
			}
			p.Status = StatusOpen
			if p.Outstanding.Sign() == 0 {
				p.Status = StatusPaidBefore
				covered++
			}
		case past:
			p.Status = StatusOpen
			if !recorded {
				out.Unrecorded++
			}
		}
		if p.Outstanding.Currency() == cur {
			if out.Left, err = out.Left.Add(p.Outstanding); err != nil {
				return Figures{}, err
			}
		}
		out.Payments = append(out.Payments, p)
	}
	// Payments made before the first occurrence, as far as the person said.
	extra := max(0, f.PaidBeforeCount-covered)
	for i := range out.Payments {
		p := &out.Payments[i]
		p.Number = extra + i + 1
		if p.Status == StatusPaid || p.Status == StatusPaidBefore {
			out.PaidCount++
		}
		if out.Next == nil && p.Status == StatusToCome {
			next := *p
			out.Next = &next
		}
	}
	out.PaidCount += extra
	out.Count = extra + len(out.Payments)
	if whole, _ := out.Paid.Add(out.Left); whole.Sign() > 0 {
		out.ProgressPermille = permille(out.Paid, whole)
	}
	if c.EndDate != nil {
		out.MonthsLeft, out.DaysLeft = until(today, *c.EndDate)
		calc := out.Paid
		for _, m := range []money.Money{out.Left, f.Deposit, f.Final} {
			if m.IsValid() && m.Currency() == cur {
				if calc, err = calc.Add(m); err != nil {
					return Figures{}, err
				}
			}
		}
		out.Calculated = calc
		if f.Total.IsValid() && f.Total.Currency() == cur {
			if out.Difference, err = f.Total.Sub(calc); err != nil {
				return Figures{}, err
			}
		}
	}
	return out, nil
}

// permille is part of whole in thousandths, rounded down; whole is positive.
func permille(part, whole money.Money) int {
	a, b := part.Amount(), whole.Amount()
	scale := max(a.Scale(), b.Scale())
	x, errX := a.WithScale(scale)
	y, errY := b.WithScale(scale)
	if errX != nil || errY != nil || y.Sign() <= 0 {
		return 0
	}
	n := x.Coefficient()
	n.Mul(n, money.NewDecimal(1000, 0).Coefficient())
	return int(n.Quo(n, y.Coefficient()).Int64())
}

// until is the time from today to end as whole months and remaining days.
func until(today, end calendar.Date) (months, days int) {
	if !end.After(today) {
		return 0, 0
	}
	months = (end.Year()-today.Year())*12 + int(end.Month()) - int(today.Month())
	at, err := today.AddMonthsClamped(months)
	if err != nil {
		return 0, 0
	}
	if at.After(end) {
		months--
		if at, err = today.AddMonthsClamped(months); err != nil {
			return 0, 0
		}
	}
	return months, at.DaysUntil(end)
}
