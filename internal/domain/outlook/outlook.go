// Package outlook compares bank balances with the recorded commitments still
// due (task FX3, ADR-0044): per currency first and, only as a secondary
// figure, converted into one reporting currency where an acceptable rate
// exists (decision D5). It is an outlook against recorded commitments: never
// a forecast and never a statement of money that is safe to spend.
//
// What is still due comes from the monthly view ([monthview]), so payment
// state is derived in one place (decision D7, ADR-0031, ADR-0034, ADR-0042);
// this package only adds the months up. Balances come from stored bank facts
// with each account's freshness ([banking.AccountFreshness]); only accounts
// whose purpose counts toward the balance are in it, and every usable balance
// is also grouped by purpose (ADR-0093). The accounts of a disconnected bank
// are listed with their last balance and are in no total (ADR-0112). Every figure is
// exact decimal arithmetic in Go; amounts in different currencies are never
// combined except through a conversion whose rate is reported with it.
package outlook

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// Notice is the wording every presentation of the outlook carries.
const Notice = "Outlook against recorded commitments: bank balances compared with the commitments Ledger has recorded as still due. " +
	"It covers recorded commitments only, is not a forecast and does not tell you how much money is safe to spend. For income, see the estimate."

// MaxMonthsBack bounds how far before the current month the outlook
// reads occurrences, so one request cannot read without limit. Anything
// older is reported through [Outlook.Truncated].
const MaxMonthsBack = 240

// pageSize is how many commitments one read of the store fetches.
const pageSize = 200

// Months reads one month of occurrences with their derived payment state;
// [monthview.Service] implements it.
type Months interface {
	Month(ctx context.Context, month calendar.YearMonth, today calendar.Date) (monthview.Summary, error)
}

// ScopedMonths is a [Months] that can restrict a month to some commitments;
// [monthview.Service] implements it. A bucket slice needs it.
type ScopedMonths interface {
	MonthScoped(ctx context.Context, month calendar.YearMonth, today calendar.Date, only map[string]struct{}) (monthview.Summary, error)
}

// Buckets reads buckets and their members (task O3, decision D12);
// organisation.Store implements it.
type Buckets interface {
	GetDefinition(ctx context.Context, k organisation.Kind, id string) (organisation.Definition, error)
	MemberIDs(ctx context.Context, bucketID string, t organisation.ObjectType) ([]string, error)
}

// Commitments lists commitment definitions; the outlook reads only their
// start dates, to know the first month that can hold an occurrence.
type Commitments interface {
	List(ctx context.Context, f commitments.ListFilter) ([]commitments.Commitment, error)
}

// Banks reads stored bank facts; banking.FactStore (internal/store/bankfacts)
// implements it.
type Banks interface {
	Connections(ctx context.Context) ([]banking.Connection, error)
	Accounts(ctx context.Context, id banking.ConnectionID) ([]banking.StoredAccount, error)
	Balances(ctx context.Context, id banking.AccountID) ([]banking.StoredBalance, error)
	AccountSync(ctx context.Context, id banking.AccountID) (banking.AccountSync, error)
}

// Converter converts money at the latest acceptable rate; *fx.Service
// implements it.
type Converter interface {
	Convert(ctx context.Context, from money.Money, to money.Currency) (fx.Conversion, error)
}

// CachedConverter is a Converter that can also convert from its cache alone,
// without waiting for a provider; *fx.Service implements it. The outlook uses
// it for the currencies still to convert after its conversion deadline, so a
// slow provider costs only the currencies that really needed it.
type CachedConverter interface {
	ConvertCached(ctx context.Context, from money.Money, to money.Currency) (fx.Conversion, error)
}

// PendingPayments reads the payments confirmed while they were pending at the
// bank (ADR-0128); payments.Store implements it.
type PendingPayments interface {
	PendingPayments(ctx context.Context) ([]payments.PendingPayment, error)
}

// PurposeSettings reads the per-purpose counting settings (task B8a,
// ADR-0089); the bank facts store implements it.
type PurposeSettings interface {
	PurposeSettings(ctx context.Context) ([]banking.PurposeSetting, error)
}

// Service builds outlooks. Banks and Rates may be nil: without Banks no
// balance is known, without Rates only amounts already in the reporting
// currency can be converted (every other currency is excluded and flagged).
type Service struct {
	Months      Months
	Commitments Commitments
	Banks       Banks
	// Pending reads the payments confirmed while they were pending at the bank
	// (ADR-0128). Nil means there are none.
	Pending PendingPayments
	// Purposes reads which account purposes count toward the balance
	// (ADR-0093). Nil means the defaults (only day_to_day counts): Banks is
	// never asked, so a wrapper around the bank-facts store cannot silently
	// hide the person's settings. The settings and the accounts are two reads,
	// not one snapshot: a settings change made during a build can show in one
	// and not the other, which a single-person store accepts (ADR-0093).
	Purposes PurposeSettings
	// Buckets is needed only to build a bucket slice ([Request.Bucket]).
	Buckets Buckets
	Rates   Converter
	// Today is today in the reporting zone.
	Today func() (calendar.Date, error)
	// Now is the clock for bank freshness; nil means time.Now.
	Now func() time.Time
	// BankStaleAfter is the bank-data staleness threshold; zero means
	// [banking.DefaultStaleAfter].
	BankStaleAfter time.Duration
	// BankStaleAfterFunc, when set, is read per request and overrides
	// BankStaleAfter, so the banking.stale_after runtime setting applies live.
	BankStaleAfterFunc func() time.Duration
	// Zone is the reporting zone. A balance with no reference date is dated
	// by the day it was obtained in this zone; zero means UTC.
	Zone calendar.Zone
	// ConvertTimeout bounds the whole conversion phase of one build: the
	// rate lookups (which may call the rate provider) of every currency
	// together. A currency not converted in time is excluded with
	// [ReasonConversionTimedOut] and the outlook is still returned. Zero
	// means no bound beyond the caller's context.
	ConvertTimeout time.Duration
}

// Request says what to build.
type Request struct {
	// Through is the last month whose commitments count; zero, or a month
	// before the current one, means the current month in the reporting zone:
	// everything due up to today is always counted and Through only extends
	// the upcoming part. It may not be beyond the occurrence horizon
	// ([occurrences.HorizonLimit]).
	Through calendar.YearMonth
	// Currency is the reporting currency of the secondary, converted
	// aggregate; zero means none is built.
	Currency money.Currency
	// Balances is whether the caller may see bank balances. When false no
	// balance is read and [Outlook.BalancesShown] is false.
	Balances bool
	// Bucket, when set, slices the outlook (decision D12, task O3): only the
	// commitments and accounts in that bucket are counted. It is a view, not
	// an allocation: no money is assigned to the bucket and a balance is still
	// the whole balance of each account in it.
	Bucket string
}

// ErrBucketUnavailable is returned when a slice is asked for but the service
// has no bucket source.
var ErrBucketUnavailable = errors.New("outlook: buckets are not available")

// Slice says which bucket an outlook is restricted to and how much of it was
// selected. It is present on a sliced outlook only.
type Slice struct {
	Bucket organisation.Definition
	// Commitments and Accounts count the bucket's members.
	Commitments int
	Accounts    int
}

// SliceNotice is the wording every presentation of a sliced outlook carries.
const SliceNotice = "Slice of the outlook: only the commitments and the accounts in this bucket are counted. " +
	"A bucket allocates no money: each balance is the whole balance of an account in the bucket, not a share of it, " +
	"and the figures are not budgets and not money that is safe to spend."

// ErrBeyondHorizon is returned when Through is later than the occurrence
// horizon allows.
var ErrBeyondHorizon = occurrences.ErrBeyondHorizon

// Outlook is the comparison as of one day.
type Outlook struct {
	AsOf calendar.Date
	// From and Through are the months read: Through is always the month used
	// (never zero); From is the month of the earliest commitment start
	// (bounded by [MaxMonthsBack]) and zero when there are no commitments, or
	// none starts by Through.
	From, Through calendar.YearMonth
	// Truncated is true when commitments start before From: occurrences
	// older than [MaxMonthsBack] months are not counted.
	Truncated bool
	// Currencies has one line per currency that has a commitment still due,
	// or a counted balance, sorted by code.
	Currencies []CurrencyLine
	// BalancesShown is false when the caller may not see balances or no
	// bank facts are available; Accounts is then empty and no line has a
	// balance.
	BalancesShown bool
	Accounts      []Account
	// Converted is the secondary aggregate in Request.Currency; nil when
	// none was asked for.
	Converted *Converted
	// OccurrencesChangedAt is the newest change among the occurrences read;
	// nil when none was read.
	OccurrencesChangedAt *time.Time
	// BankStaleAfter is the staleness threshold applied to bank data (the
	// configured one, or [banking.DefaultStaleAfter]); zero when balances are
	// not shown.
	BankStaleAfter time.Duration
	// NotRecordedCount is the number of occurrences in the window that are
	// counted nowhere because they fell due before their commitment was
	// recorded (D38 1a): they owe nothing here, but are listed in the
	// monthly view.
	NotRecordedCount int
	// Slice is set when the outlook was restricted to a bucket.
	Slice *Slice
	// Rows are the occurrences of the window the figures are made of, in the
	// order of their months: what [Outlook.Items] lists and the estimate
	// places on its days (ADR-0127).
	Rows []monthview.Row
	// Confirmed are the payments confirmed while they were pending at the bank,
	// of the accounts counted in Balance, with whether the balance has each
	// (ADR-0128). The estimate counts them as the outlook does.
	Confirmed []ConfirmedPayment
	// CountedPurposes lists, in display order, the purposes whose accounts
	// count toward Balance in this build (ADR-0093); empty when balances are
	// not shown. Owed purposes are never in it.
	CountedPurposes []banking.AccountPurpose
}

// CurrencyLine is the comparison for one currency. Nothing in it is
// converted.
//
//   - StillDue is the outstanding amount of every occurrence from From through
//     Through, as the monthly view derives it: paid, cancelled and "not
//     recorded" occurrences owe nothing (D7, D38, D41).
//   - Overdue is the part of StillDue past its original due date, within a
//     documented grace period or not (D7).
//   - Upcoming is StillDue less Overdue.
//   - Balance is the sum of the counted balances of accounts in this
//     currency: only accounts whose purpose counts toward the balance
//     (ADR-0093); nil when no such account has one (or balances are not
//     shown). Owed purposes (credit cards, loans) are never in it.
//   - PendingPayments are the payments confirmed while they were pending at the
//     bank that Balance does not have yet, still pending or booked since
//     (ADR-0128): money that is no longer in StillDue and has not left the
//     balance yet. Nil when Balance is.
//   - BalanceLessStillDue is Balance less StillDue and less PendingPayments;
//     nil when Balance is.
type CurrencyLine struct {
	Currency money.Currency
	StillDue money.Money
	Overdue  money.Money
	Upcoming money.Money
	// Planned is how the same window looks when each outstanding amount is
	// placed in the month it is planned to be paid (deferral plans, DF1/DF3,
	// D-DF 8). It never changes StillDue, Overdue or Upcoming.
	Planned             PlannedFigures
	OverdueCount        int
	Balance             *money.Money
	BalanceLessStillDue *money.Money
	PendingPayments     *PaymentsAfter
	// Accounts counts the accounts whose balance is counted in Balance;
	// StaleAccounts those of them whose data is not fresh.
	Accounts      int
	StaleAccounts int
	// OldestBalanceAt is the earliest time a counted balance was obtained.
	OldestBalanceAt *time.Time
	// UnconvertedEvidence counts occurrences with payment evidence in
	// another currency: such evidence is never converted and counted nowhere.
	UnconvertedEvidence int
	// OverdueMonths says which months the overdue part comes from, oldest
	// first (empty when nothing is overdue): the drill-down to the monthly
	// view.
	OverdueMonths []OverdueMonth
	// BalanceAsOf is the date of the oldest counted balance: its reference
	// date, or the UTC date it was obtained when the bank gave none. Zero when
	// no balance is counted. The balance itself is never adjusted.
	BalanceAsOf calendar.Date
	// PaymentsAfterBalance is the payment evidence in this currency dated
	// after BalanceAsOf: recorded payments the bank balance may not yet
	// reflect. It is a caveat only and is never netted into Balance. A payment
	// confirmed while it was pending is in PendingPayments or in Balance
	// instead, and so is the part of a record it may be the same payment as.
	// Nil when no balance is counted.
	PaymentsAfterBalance *PaymentsAfter
	// ByPurpose has one group per account purpose with a usable balance in
	// this currency, in display order ([banking.AccountPurposes]); empty when
	// balances are not shown. The groups that count toward the balance add up
	// to Balance exactly; the others are shown beside it, never in it.
	ByPurpose []PurposeGroup
}

// PurposeGroup is the balances of one currency held in accounts of one
// purpose (ADR-0093). Only accounts whose balance is usable are in it (not
// an account that the bank no longer reports, that has no balance, only a
// balance type of unknown meaning, or whose bank is disconnected).
//
// Total is the sum of the balances as each bank reported them, sign
// included: for an owed purpose (a credit card or a loan) Ledger does not
// flip or reinterpret the sign, so whether a figure means money owed or a
// credit follows the bank's own convention, which is not verified.
type PurposeGroup struct {
	Purpose banking.AccountPurpose
	// CountsTowardBalance is whether this group is part of Balance.
	CountsTowardBalance bool
	// Owed marks credit cards and loans: never part of Balance.
	Owed  bool
	Total money.Money
	// Accounts counts the accounts in Total; StaleAccounts those of them whose
	// data is not fresh.
	Accounts      int
	StaleAccounts int
	// BalanceAsOf is the oldest bank date among the group's balances (its
	// reference date, or the date it was obtained in the reporting zone);
	// OldestBalanceAt the earliest time one of them was obtained.
	BalanceAsOf     calendar.Date
	OldestBalanceAt time.Time
}

// PlannedFigures are the planned outflows of one currency over the window,
// summed from the monthly view's planned figures (ADR-0050):
//
//		Total = StillDue - DeferredBeyond + Adjustments
//
//	  - DeferredIn is the outstanding amount of occurrences planned into a later
//	    month of the window than their own: still due and, past the due date,
//	    overdue, but planned later. It is part of StillDue and of Total, shown
//	    apart so a deferral never reads as money that stopped being owed.
//	  - DeferredBeyond is the part of StillDue whose active plan puts it in a
//	    month after the window: still owed, not planned inside the window.
//	  - Adjustments sums the recorded fees and charges of the plans that are
//	    still planned in the window (neither removed nor marked paid), whether
//	    or not the principal is paid. They are not part of StillDue.
//
// A plan is not payment and not forgiveness: StillDue keeps counting every
// deferred amount. The principal figures count only occurrences of the
// window's own months: an amount deferred into the window from before a
// truncated window (see [Outlook.Truncated]) is not in StillDue, so it is in
// none of DeferredIn, DeferredBeyond and Total. The identity above therefore
// holds in a truncated window too and no figure is understated or negative
// because of it. Fees still planned in the window stay in Adjustments.
//
// MissedCount and MissedOutstanding count the active plans of the window's
// occurrences whose planned date has passed while something planned is still
// unpaid ([deferrals.Plan.Missed]), and the outstanding principal of those
// occurrences. A cancelled occurrence whose plan still has an unpaid fee is
// counted (with no principal), as on the monthly view. A missed plan stays in every other figure as it was.
type PlannedFigures struct {
	Total             money.Money
	DeferredIn        money.Money
	DeferredBeyond    money.Money
	Adjustments       money.Money
	MissedCount       int
	MissedOutstanding money.Money
}

// owedOf is the outstanding principal of a state, zero for an occurrence that
// fell due before its commitment was recorded.
func owedOf(st payments.State, zero money.Money) money.Money {
	if st.Status != payments.StatusPaid && st.Timing == payments.StatusNotRecorded {
		return zero
	}
	return st.Outstanding
}

// OverdueMonth is the overdue part of one currency that falls in one month.
type OverdueMonth struct {
	Month  calendar.YearMonth
	Count  int
	Amount money.Money
}

// PaymentsAfter counts payment evidence and sums its amounts.
type PaymentsAfter struct {
	Count  int
	Amount money.Money
}

// Balance is the balance of an account that the outlook counts or shows.
type Balance struct {
	banking.Balance
	ObtainedAt time.Time
	// AsOf is the bank's date of the balance: its reference date, else the day
	// it was obtained in the reporting zone. Set by [Service.Build].
	AsOf calendar.Date
}

// contains reports whether the balance already has the payment taken off
// (ADR-0128 point 7). A booked balance has it only once it is booked. An
// expected one is the booked one with the pending items the bank knew when it
// was obtained. Whether an available one has a pending payment is not known, so
// it has not.
func (b Balance) contains(p payments.PendingPayment) bool {
	return p.In(b.ObtainedAt, b.AsOf, b.Type == banking.BalanceExpected)
}

// ConfirmedPayment is a payment confirmed while it was pending at the bank, of
// an account counted in the balance (ADR-0128).
type ConfirmedPayment struct {
	payments.PendingPayment
	// InBalance: the balance has it. Otherwise Off, which is its amount less
	// what its occurrence still owes when it does not count
	// ([payments.PendingPayment.AlreadyPaid]), is in PendingPayments.
	InBalance bool
	Off       money.Money
}

// Covers is how much of what was recorded by hand for the same occurrence may
// be this payment: until the person says whether it is the same one, its money
// is taken off once, as the bank's.
func (c ConfirmedPayment) Covers() (money.Money, bool) {
	switch {
	case !c.AlreadyPaid:
		return money.Money{}, false
	case c.InBalance:
		return c.Amount, true
	}
	return c.Off, true
}

// Covered takes what the bank's payments cover off the payments recorded by
// hand, one record at a time.
type Covered map[string]money.Money

// Cover adds up what the payments cover, per occurrence.
func Cover(list []ConfirmedPayment) Covered {
	out := Covered{}
	for _, c := range list {
		if v, ok := c.Covers(); ok {
			if have, ok := out[c.OccurrenceID]; ok {
				v, _ = v.Add(have) // an occurrence has one currency
			}
			out[c.OccurrenceID] = v
		}
	}
	return out
}

// Rest is what of a recorded payment is not covered.
func (c Covered) Rest(occurrence string, recorded money.Money) money.Money {
	have, ok := c[occurrence]
	if !ok || have.Currency() != recorded.Currency() {
		return recorded
	}
	used := recorded
	if n, _ := have.Cmp(recorded); n < 0 {
		used = have
	}
	c[occurrence], _ = have.Sub(used)
	rest, _ := recorded.Sub(used)
	return rest
}

// NotCounted says why an account adds nothing to the totals.
type NotCounted string

const (
	// NotCountedNoBalance: the bank has reported no balance for the account.
	NotCountedNoBalance NotCounted = "no_balance"
	// NotCountedNoLongerReported: the provider stopped returning the account.
	NotCountedNoLongerReported NotCounted = "no_longer_reported"
	// NotCountedOtherType: the only balances reported are of a type whose
	// meaning is unknown ([banking.BalanceOther]).
	NotCountedOtherType NotCounted = "unsupported_balance_type"
	// NotCountedPurpose: the account's purpose does not count toward the
	// balance (its counting setting, ADR-0093). Its balance is in its
	// purpose group ([CurrencyLine.ByPurpose]).
	NotCountedPurpose NotCounted = "purpose_not_counted"
	// NotCountedDisconnected: the person disconnected the account's bank. Its
	// last balance stays stored and in [Account.Balances], and is in no total:
	// not Balance, a purpose group or the converted aggregate (ADR-0112). Only
	// the stored status counts: a connection merely displayed as disconnected
	// because its application is switched off (ADR-0066) is still counted, as
	// are failed, stale and reconnect-required ones.
	NotCountedDisconnected NotCounted = "disconnected"
	// NotCountedOwed: a credit card or a loan, never counted toward the
	// balance; its balance is in its purpose group as owed.
	NotCountedOwed NotCounted = "owed"
)

// Account is one bank account with the balances the outlook counts (one per
// currency: an account in XXX can hold several) and its data freshness.
type Account struct {
	ID           banking.AccountID
	ConnectionID banking.ConnectionID
	Name         string
	Institution  string
	Currency     money.Currency
	// Purpose is the account's effective purpose (the person's choice, else the
	// default) and PurposeSource where it comes from. Whether the account
	// counts toward Balance depends on it (ADR-0093).
	Purpose       banking.AccountPurpose
	PurposeSource banking.PurposeSource
	// TypeCode is the bank's account-type code as reported, empty when the
	// bank gave none (or none usable): the account's default purpose is then
	// day_to_day, not a mapping (ADR-0093).
	TypeCode  string
	Balances  []Balance
	Freshness banking.Freshness
	// NotCounted is empty when Balances are counted in Balance. With
	// [NotCountedPurpose] or [NotCountedOwed] they are still in the
	// account's purpose group; with any other reason they are in no total.
	NotCounted NotCounted
}

// BalancePreference is the order in which balance types are chosen when an
// account reports several in one fetch: the booked balance first, as the
// bank's own settled figure, then expected, then available (which can
// include an overdraft facility). Other types are never counted.
var BalancePreference = []banking.BalanceType{banking.BalanceBooked, banking.BalanceExpected, banking.BalanceAvailable}

// Converted is the secondary aggregate in one reporting currency (D5). Only
// currencies whose conversion is acceptable ([fx.Conversion.Acceptable]) are
// in it; the others are in Excluded with the reason, so the total is never
// presented as complete when it is not.
type Converted struct {
	Currency money.Currency
	StillDue money.Money
	Overdue  money.Money
	// PlannedTotal is the per-currency planned total converted with the same
	// rate and rounding as StillDue; the other planned figures (deferred in,
	// beyond, fees, missed) stay per currency only.
	PlannedTotal money.Money
	// Balance, PendingPayments and BalanceLessStillDue are nil when balances are
	// not shown or no included currency has a balance.
	Balance             *money.Money
	PendingPayments     *money.Money
	BalanceLessStillDue *money.Money
	// BalanceAccounts counts the accounts behind Balance (of included
	// currencies only); StaleBalanceAccounts those of them whose data is
	// not fresh. Stale balances are counted, and flagged here.
	BalanceAccounts      int
	StaleBalanceAccounts int
	Included             []RateUse
	Excluded             []Exclusion
}

// Complete reports whether every currency line is in the aggregate.
func (c Converted) Complete() bool { return len(c.Excluded) == 0 }

// RateUse is a currency counted in the aggregate and the rate used for it
// (nil Rate for the reporting currency itself).
type RateUse struct {
	Currency  money.Currency
	Rate      *fx.Rate
	Age       time.Duration
	FromCache bool
	// RefreshFailed is true when a provider refresh was due and failed: the
	// rate came from the cache and is still within the freshness policy.
	RefreshFailed bool
}

// Exclusion is a currency left out of the aggregate.
type Exclusion struct {
	Currency money.Currency
	// Status is stale or missing; Reason says why (an fx reason, or
	// "conversion_failed").
	Status fx.Status
	Reason string
	// Rate is the rate found too old, for a stale conversion.
	Rate *fx.Rate
}

// ReasonConversionFailed marks a conversion the rate service refused with an
// error (for example an invalid pair): the currency is excluded.
const ReasonConversionFailed = "conversion_failed"

// ReasonConversionTimedOut marks a currency left unconverted because the
// conversion phase ran out of time ([Service.ConvertTimeout]); its rate
// may exist but was not obtained in time.
const ReasonConversionTimedOut = "conversion_timed_out"

// Build returns the outlook for r.
func (s Service) Build(ctx context.Context, r Request) (Outlook, error) {
	if s.Months == nil || s.Commitments == nil || s.Today == nil {
		return Outlook{}, errors.New("outlook: service needs Months, Commitments and Today")
	}
	today, err := s.Today()
	if err != nil {
		return Outlook{}, fmt.Errorf("outlook: resolving today: %w", err)
	}
	through := r.Through
	if through == (calendar.YearMonth{}) {
		through = today.YearMonth()
	}
	if through.Compare(occurrences.HorizonLimit(today)) > 0 {
		return Outlook{}, ErrBeyondHorizon
	}
	// Every occurrence due up to today is always counted: a Through before
	// the current month never drops an overdue obligation, it only has
	// nothing to add to the upcoming part.
	if through.Compare(today.YearMonth()) < 0 {
		through = today.YearMonth()
	}
	// Through is always the month used, even when no commitment starts by it:
	// the zero YearMonth does not encode, so the response would be empty.
	out := Outlook{AsOf: today, Through: through, Currencies: []CurrencyLine{}, Accounts: []Account{}}

	// A bucket slice: the commitments and accounts of the bucket only.
	var onlyCommitments map[string]struct{}
	var onlyAccounts map[banking.AccountID]struct{}
	months := s.Months
	if r.Bucket != "" {
		scoped, ok := s.Months.(ScopedMonths)
		if s.Buckets == nil || !ok {
			return Outlook{}, ErrBucketUnavailable
		}
		def, err := s.Buckets.GetDefinition(ctx, organisation.KindBucket, r.Bucket)
		if err != nil {
			return Outlook{}, err
		}
		cids, err := s.Buckets.MemberIDs(ctx, r.Bucket, organisation.ObjectCommitment)
		if err != nil {
			return Outlook{}, err
		}
		aids, err := s.Buckets.MemberIDs(ctx, r.Bucket, organisation.ObjectAccount)
		if err != nil {
			return Outlook{}, err
		}
		onlyCommitments, onlyAccounts = make(map[string]struct{}, len(cids)), make(map[banking.AccountID]struct{}, len(aids))
		for _, id := range cids {
			onlyCommitments[id] = struct{}{}
		}
		for _, id := range aids {
			onlyAccounts[banking.AccountID(id)] = struct{}{}
		}
		out.Slice = &Slice{Bucket: def, Commitments: len(cids), Accounts: len(aids)}
		months = monthsFunc(func(ctx context.Context, m calendar.YearMonth, t calendar.Date) (monthview.Summary, error) {
			return scoped.MonthScoped(ctx, m, t, onlyCommitments)
		})
	}

	lines := map[money.Currency]*CurrencyLine{}
	// The purpose groups of each currency (ADR-0093).
	groups := map[money.Currency]map[banking.AccountPurpose]*PurposeGroup{}
	// Payment evidence of the window, per currency, for the caveat about
	// payments dated after a balance.
	type paid struct {
		date       calendar.Date
		amount     money.Money
		kind       payments.EvidenceKind
		id         string
		occurrence string
	}
	// What each occurrence still owes: a payment that came back after its
	// occurrence was paid otherwise is taken off only beyond that (ADR-0128).
	owed := map[string]money.Money{}
	evidence := map[money.Currency][]paid{}
	line := func(cur money.Currency, scale int32) *CurrencyLine {
		l := lines[cur]
		if l == nil {
			z, _ := money.Zero(cur, scale)
			l = &CurrencyLine{Currency: cur, StillDue: z, Overdue: z, Upcoming: z, Planned: PlannedFigures{Total: z, DeferredIn: z, DeferredBeyond: z, Adjustments: z, MissedOutstanding: z}}
			lines[cur] = l
		}
		return l
	}

	first, ok, err := s.firstMonth(ctx, onlyCommitments)
	if err != nil {
		return Outlook{}, err
	}
	if ok && first.Compare(through) <= 0 {
		from := first
		earliest, err := today.YearMonth().AddMonths(-(MaxMonthsBack - 1))
		if err != nil {
			return Outlook{}, fmt.Errorf("outlook: window: %w", err)
		}
		if from.Compare(earliest) < 0 {
			from, out.Truncated = earliest, true
		}
		out.From = from
		var latest time.Time
		for m := from; m.Compare(through) <= 0; {
			sum, err := months.Month(ctx, m, today)
			if err != nil {
				return Outlook{}, fmt.Errorf("outlook: reading %s: %w", m, err)
			}
			if sum.LatestChange != nil && sum.LatestChange.After(latest) {
				latest = *sum.LatestChange
			}
			out.Rows = append(out.Rows, sum.Rows...)
			for _, row := range sum.Rows {
				st := row.State
				cur := row.Occurrence.Amount.Currency()
				// A plan is missed by the same rule as on the monthly view, so a
				// cancelled occurrence whose plan still has an unpaid fee counts
				// too (D-DF-b 2a); it owes no principal, so it adds zero outstanding.
				if row.Deferral != nil && row.Deferral.Active() && row.Deferral.Missed(st, today) {
					scale := row.Occurrence.Amount.Amount().Scale()
					zero, _ := money.Zero(cur, scale)
					l := line(cur, scale)
					l.Planned.MissedCount++
					l.Planned.MissedOutstanding, _ = l.Planned.MissedOutstanding.Add(owedOf(st, zero))
				}
				if st.Status == payments.StatusCancelled {
					continue
				}
				if st.Status != payments.StatusPaid && st.Timing == payments.StatusNotRecorded {
					out.NotRecordedCount++
				}
				nothing, _ := money.Zero(cur, row.Occurrence.Amount.Amount().Scale())
				owed[row.Occurrence.ID] = owedOf(st, nothing)
				for _, e := range row.Evidence {
					// Evidence in another currency is never counted (D5).
					// A payment pending at the bank is taken off apart, and one
					// whose bank was purged meanwhile has no balance to be
					// missing from (ADR-0128).
					if e.Amount.Currency() == cur && !e.Pending && !e.PurgedPending {
						evidence[cur] = append(evidence[cur], paid{e.Date, e.Amount, e.Kind, e.ID, row.Occurrence.ID})
					}
				}
			}
			for _, t := range sum.Totals {
				// A fee still planned on a paid occurrence has no outstanding amount but is a planned outflow.
				if t.Outstanding.Sign() == 0 && t.Unconverted == 0 && t.Planned.Sign() == 0 && t.DeferredOut.Sign() == 0 && t.CarriedIn.Sign() == 0 && t.Adjustments.Sign() == 0 {
					continue
				}
				l := line(t.Currency, t.Outstanding.Amount().Scale())
				// Same currency on both sides: Add cannot fail.
				l.StillDue, _ = l.StillDue.Add(t.Outstanding)
				l.Overdue, _ = l.Overdue.Add(t.Overdue)
				l.OverdueCount += t.OverdueCount
				if t.OverdueCount > 0 {
					l.OverdueMonths = append(l.OverdueMonths, OverdueMonth{Month: m, Count: t.OverdueCount, Amount: t.Overdue})
				}
				l.UnconvertedEvidence += t.Unconverted
				// Carried-in amounts of occurrences before the window are not in StillDue: they
				// are left out of the principal planned figures.
				outside, _ := money.Zero(t.Currency, t.Outstanding.Amount().Scale())
				for _, c := range sum.CarriedIn {
					if c.Occurrence.Month.Compare(from) < 0 && c.Occurrence.Amount.Currency() == t.Currency && c.State.Status != payments.StatusCancelled {
						outside, _ = outside.Add(owedOf(c.State, outside))
					}
				}
				carried, _ := t.CarriedIn.Sub(outside)
				l.Planned.Total, _ = l.Planned.Total.Add(t.Planned)
				l.Planned.Total, _ = l.Planned.Total.Sub(outside)
				// Each month's deferred_out and in-window carried_in cancel inside the window;
				// what is left of deferred_out is planned after it.
				l.Planned.DeferredBeyond, _ = l.Planned.DeferredBeyond.Add(t.DeferredOut)
				l.Planned.DeferredBeyond, _ = l.Planned.DeferredBeyond.Sub(carried)
				l.Planned.DeferredIn, _ = l.Planned.DeferredIn.Add(carried)
				l.Planned.Adjustments, _ = l.Planned.Adjustments.Add(t.Adjustments)
			}
			if m, err = m.AddMonths(1); err != nil {
				return Outlook{}, fmt.Errorf("outlook: window: %w", err)
			}
		}
		if !latest.IsZero() {
			out.OccurrencesChangedAt = &latest
		}
	}

	if r.Balances && s.Banks != nil {
		// Read once, so the accounts and the reported threshold agree even if
		// the setting changes during the build.
		stale := s.bankStaleAfter()
		accounts, err := s.accounts(ctx, onlyAccounts, stale)
		if err != nil {
			return Outlook{}, err
		}
		counting, err := s.counting(ctx)
		if err != nil {
			return Outlook{}, err
		}
		var pending []payments.PendingPayment
		if s.Pending != nil {
			if pending, err = s.Pending.PendingPayments(ctx); err != nil {
				return Outlook{}, fmt.Errorf("outlook: reading pending payments: %w", err)
			}
		}
		out.BalancesShown = true
		out.BankStaleAfter = stale
		if out.BankStaleAfter <= 0 {
			out.BankStaleAfter = banking.DefaultStaleAfter
		}
		out.CountedPurposes = []banking.AccountPurpose{}
		for _, p := range banking.AccountPurposes() {
			if counting[p] {
				out.CountedPurposes = append(out.CountedPurposes, p)
			}
		}
		for i := range accounts {
			a := &accounts[i]
			// An account without a usable balance is in no total at all.
			if a.NotCounted != "" {
				continue
			}
			inBalance := false
			switch {
			case a.Purpose.Owed():
				a.NotCounted = NotCountedOwed
			case !counting[a.Purpose]:
				a.NotCounted = NotCountedPurpose
			default:
				inBalance = true
			}
			for n, b := range a.Balances {
				cur := b.Amount.Currency()
				l := line(cur, b.Amount.Amount().Scale())
				asOf := b.ReferenceDate
				if asOf.IsZero() {
					obtained, zerr := s.zone().DateOf(b.ObtainedAt)
					if zerr != nil {
						return Outlook{}, fmt.Errorf("outlook: balance date: %w", zerr)
					}
					asOf = obtained
				}
				a.Balances[n].AsOf = asOf
				// Every usable balance is in its purpose group.
				if groups[cur] == nil {
					groups[cur] = map[banking.AccountPurpose]*PurposeGroup{}
				}
				g := groups[cur][a.Purpose]
				if g == nil {
					g = &PurposeGroup{Purpose: a.Purpose, CountsTowardBalance: inBalance, Owed: a.Purpose.Owed(), Total: b.Amount, BalanceAsOf: asOf, OldestBalanceAt: b.ObtainedAt}
					groups[cur][a.Purpose] = g
				} else {
					// Same currency: Add cannot fail.
					g.Total, _ = g.Total.Add(b.Amount)
					if asOf.Before(g.BalanceAsOf) {
						g.BalanceAsOf = asOf
					}
					if b.ObtainedAt.Before(g.OldestBalanceAt) {
						g.OldestBalanceAt = b.ObtainedAt
					}
				}
				g.Accounts++
				if a.Freshness.Stale {
					g.StaleAccounts++
				}
				if !inBalance {
					continue
				}
				if l.Balance == nil {
					v := b.Amount
					l.Balance = &v
					z, _ := money.Zero(cur, b.Amount.Amount().Scale())
					l.PendingPayments = &PaymentsAfter{Amount: z}
				} else {
					v, _ := l.Balance.Add(b.Amount)
					l.Balance = &v
				}
				for _, p := range pending {
					if p.AccountID != string(a.ID) || p.Amount.Currency() != cur {
						continue
					}
					c := ConfirmedPayment{PendingPayment: p, InBalance: a.Balances[n].contains(p), Off: p.Amount}
					if due, ok := owed[p.OccurrenceID]; ok && p.AlreadyPaid && !c.InBalance {
						// Same currency on all: nothing here can fail.
						if n, _ := due.Cmp(p.Amount); n > 0 {
							due = p.Amount
						}
						c.Off, _ = p.Amount.Sub(due)
						owed[p.OccurrenceID], _ = owed[p.OccurrenceID].Sub(due)
					}
					if !c.InBalance && c.Off.Sign() > 0 {
						l.PendingPayments.Count++
						l.PendingPayments.Amount, _ = l.PendingPayments.Amount.Add(c.Off)
					}
					out.Confirmed = append(out.Confirmed, c)
				}
				l.Accounts++
				if a.Freshness.Stale {
					l.StaleAccounts++
				}
				if l.BalanceAsOf.IsZero() || asOf.Before(l.BalanceAsOf) {
					l.BalanceAsOf = asOf
				}
				if l.OldestBalanceAt == nil || b.ObtainedAt.Before(*l.OldestBalanceAt) {
					at := b.ObtainedAt
					l.OldestBalanceAt = &at
				}
			}
		}
		out.Accounts = accounts
	}

	codes := make([]money.Currency, 0, len(lines))
	for c := range lines {
		codes = append(codes, c)
	}
	slices.SortFunc(codes, func(a, b money.Currency) int { return strings.Compare(a.Code(), b.Code()) })
	covered := Cover(out.Confirmed)
	for _, c := range codes {
		l := lines[c]
		l.Upcoming, _ = l.StillDue.Sub(l.Overdue)
		l.ByPurpose = []PurposeGroup{}
		for _, p := range banking.AccountPurposes() {
			if g := groups[c][p]; g != nil {
				l.ByPurpose = append(l.ByPurpose, *g)
			}
		}
		if l.Balance != nil {
			d, _ := l.Balance.Sub(l.StillDue)
			d, _ = d.Sub(l.PendingPayments.Amount)
			l.BalanceLessStillDue = &d
			z, _ := money.Zero(c, l.Balance.Amount().Scale())
			after := PaymentsAfter{Amount: z}
			for _, p := range evidence[c] {
				if !p.date.After(l.BalanceAsOf) {
					continue
				}
				if p.kind == payments.EvidenceManual {
					p.amount = covered.Rest(p.occurrence, p.amount)
				} else if slices.ContainsFunc(out.Confirmed, func(c ConfirmedPayment) bool { return c.MatchID == p.id }) {
					continue // in the balance, or in PendingPayments
				}
				if p.amount.Sign() == 0 {
					continue
				}
				after.Count++
				// Same currency: Add cannot fail.
				after.Amount, _ = after.Amount.Add(p.amount)
			}
			l.PaymentsAfterBalance = &after
		}
		out.Currencies = append(out.Currencies, *l)
	}

	if !r.Currency.IsZero() {
		conv, err := s.convert(ctx, r.Currency, out.Currencies, out.BalancesShown)
		if err != nil {
			return Outlook{}, err
		}
		out.Converted = &conv
	}
	return out, nil
}

// zone is the reporting zone, UTC when none was set.
func (s Service) zone() calendar.Zone {
	if s.Zone.IsZero() {
		return calendar.MustLoadZone("UTC")
	}
	return s.Zone
}

// firstMonth is the month of the earliest commitment start.
// A non-nil only restricts it to those commitments.
func (s Service) firstMonth(ctx context.Context, only map[string]struct{}) (calendar.YearMonth, bool, error) {
	var first calendar.YearMonth
	found := false
	after := ""
	for {
		page, err := s.Commitments.List(ctx, commitments.ListFilter{After: after, Limit: pageSize})
		if err != nil {
			return calendar.YearMonth{}, false, fmt.Errorf("outlook: listing commitments: %w", err)
		}
		more := len(page) > pageSize
		if more {
			page = page[:pageSize]
		}
		for _, c := range page {
			if _, in := only[c.ID]; only != nil && !in {
				continue
			}
			m := c.StartDate.YearMonth()
			if !found || m.Compare(first) < 0 {
				first, found = m, true
			}
		}
		if !more || len(page) == 0 {
			return first, found, nil
		}
		after = page[len(page)-1].ID
	}
}

// monthsFunc adapts a function to [Months].
type monthsFunc func(ctx context.Context, month calendar.YearMonth, today calendar.Date) (monthview.Summary, error)

func (f monthsFunc) Month(ctx context.Context, month calendar.YearMonth, today calendar.Date) (monthview.Summary, error) {
	return f(ctx, month, today)
}

// accounts reads every stored account with its counted balances and
// freshness, ordered by connection and account ID. A non-nil only restricts it
// to those accounts. staleAfter is the threshold in force for this build.
func (s Service) accounts(ctx context.Context, only map[banking.AccountID]struct{}, staleAfter time.Duration) ([]Account, error) {
	now := time.Now
	if s.Now != nil {
		now = s.Now
	}
	at := now()
	conns, err := s.Banks.Connections(ctx)
	if err != nil {
		return nil, fmt.Errorf("outlook: listing bank connections: %w", err)
	}
	slices.SortFunc(conns, func(a, b banking.Connection) int { return strings.Compare(string(a.ID), string(b.ID)) })
	out := []Account{}
	for _, c := range conns {
		accts, err := s.Banks.Accounts(ctx, c.ID)
		if err != nil {
			return nil, fmt.Errorf("outlook: listing accounts: %w", err)
		}
		slices.SortFunc(accts, func(a, b banking.StoredAccount) int { return strings.Compare(string(a.ID), string(b.ID)) })
		for _, sa := range accts {
			if _, in := only[sa.ID]; only != nil && !in {
				continue
			}
			bals, err := s.Banks.Balances(ctx, sa.ID)
			if err != nil {
				return nil, fmt.Errorf("outlook: reading balances: %w", err)
			}
			sync, err := s.Banks.AccountSync(ctx, sa.ID)
			if err != nil {
				return nil, fmt.Errorf("outlook: reading refresh state: %w", err)
			}
			a := Account{ID: sa.ID, ConnectionID: c.ID, Name: sa.Name, Institution: c.Institution.Name, Currency: sa.Currency, Purpose: sa.EffectivePurpose(),
				PurposeSource: sa.PurposeSource(), TypeCode: sa.TypeCode, Balances: Latest(bals), Freshness: banking.AccountFreshness(c.Status, sync, at, staleAfter)}
			switch {
			case !sa.NoLongerReportedAt.IsZero():
				a.NotCounted = NotCountedNoLongerReported
			case len(bals) == 0:
				a.NotCounted = NotCountedNoBalance
			case len(a.Balances) == 0:
				a.NotCounted = NotCountedOtherType
			case c.Status == banking.ConnectionDisconnected:
				a.NotCounted = NotCountedDisconnected
			}
			out = append(out, a)
		}
	}
	return out, nil
}

// Latest picks the balances to count from an account's snapshots: per
// currency, the most recently obtained fetch, and in it the first type of
// [BalancePreference]. Balances are append-only snapshots, so re-importing
// the same figures adds snapshots but never a second counted balance.
// Results are sorted by currency code.
func Latest(all []banking.StoredBalance) []Balance {
	newest := map[money.Currency]time.Time{}
	for _, b := range all {
		if !slices.Contains(BalancePreference, b.Type) {
			continue
		}
		cur := b.Amount.Currency()
		if t, ok := newest[cur]; !ok || b.ObtainedAt.After(t) {
			newest[cur] = b.ObtainedAt
		}
	}
	chosen := map[money.Currency]banking.StoredBalance{}
	for _, b := range all {
		cur := b.Amount.Currency()
		rank := slices.Index(BalancePreference, b.Type)
		if rank < 0 || !b.ObtainedAt.Equal(newest[cur]) {
			continue
		}
		if have, ok := chosen[cur]; !ok || rank < slices.Index(BalancePreference, have.Type) ||
			rank == slices.Index(BalancePreference, have.Type) && betterBalance(b, have) {
			chosen[cur] = b
		}
	}
	out := make([]Balance, 0, len(chosen))
	for _, b := range chosen {
		out = append(out, Balance{Balance: b.Balance, ObtainedAt: b.ObtainedAt})
	}
	slices.SortFunc(out, func(a, b Balance) int { return strings.Compare(a.Amount.Currency().Code(), b.Amount.Currency().Code()) })
	return out
}

// providerRank orders provider balance codes of the same type: ITBD
// (interim booked) over CLBD (closing booked), OPBD (opening booked) and
// PRCD (previous closing); unknown codes rank last.
var providerRank = []string{"ITBD", "CLBD", "OPBD", "PRCD"}

func providerRankOf(code string) int {
	if i := slices.Index(providerRank, strings.ToUpper(strings.TrimSpace(code))); i >= 0 {
		return i
	}
	return len(providerRank)
}

// betterBalance reports whether a should be counted over b, both of the same
// preference type and fetch: provider type rank, then the newest reference
// date, then the provider code and the amount text. The stored ID is random
// and never decides, so identical bank data counts the same balance after
// every re-import.
func betterBalance(a, b banking.StoredBalance) bool {
	if ra, rb := providerRankOf(a.ProviderType), providerRankOf(b.ProviderType); ra != rb {
		return ra < rb
	}
	if c := a.ReferenceDate.Compare(b.ReferenceDate); c != 0 {
		return c > 0
	}
	if c := strings.Compare(a.ProviderType, b.ProviderType); c != 0 {
		return c < 0
	}
	return a.Amount.String() > b.Amount.String()
}

// convert builds the secondary aggregate in to. Each currency line is
// converted as a whole (one rounding per figure, half-even, by the rate
// service); a currency without an acceptable rate is excluded entirely, so
// its balance and its commitments are never half counted.
func (s Service) convert(ctx context.Context, to money.Currency, lines []CurrencyLine, balances bool) (Converted, error) {
	scale := int32(0)
	if d, ok := to.MinorUnits(); ok {
		scale = d
	}
	zero, err := money.Zero(to, scale)
	if err != nil {
		return Converted{}, fmt.Errorf("outlook: reporting currency: %w", err)
	}
	out := Converted{Currency: to, StillDue: zero, Overdue: zero, PlannedTotal: zero, Included: []RateUse{}, Excluded: []Exclusion{}}
	var balance *money.Money
	pending := zero
	parent := ctx
	if s.ConvertTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, s.ConvertTimeout)
		defer cancel()
	}
	for _, l := range lines {
		// A line that is there only for its purpose groups (balances that do
		// not count, and nothing due) has nothing to convert: it must not
		// need a rate, nor make the aggregate incomplete.
		if l.Balance == nil && len(l.ByPurpose) > 0 && l.StillDue.Sign() == 0 && l.Overdue.Sign() == 0 && l.Planned.Total.Sign() == 0 {
			continue
		}
		figures := []money.Money{l.StillDue, l.Overdue, l.Planned.Total}
		if balances && l.Balance != nil {
			figures = append(figures, *l.Balance, l.PendingPayments.Amount)
		}
		values := make([]money.Money, len(figures))
		var use RateUse
		var excl *Exclusion
		// One rate per currency, taken once: every figure of the line is
		// converted with it, so the reported provenance is the rate used
		// for all of them even if a refresh lands meanwhile.
		var c fx.Conversion
		var err error
		// The reporting currency itself needs no rate, so it always converts.
		timedOut := l.Currency != to && ctx.Err() != nil && parent.Err() == nil
		if !timedOut {
			c, err = s.conversion(ctx, figures[0], to)
			timedOut = err != nil && ctx.Err() != nil && parent.Err() == nil
		}
		if timedOut {
			// Out of time for a provider answer: a rate already cached still
			// converts (its age and staleness are judged as usual). Only a
			// currency with no usable cached rate is excluded as timed out.
			if cc, ok := s.Rates.(CachedConverter); ok {
				if cached, cerr := cc.ConvertCached(parent, figures[0], to); cerr == nil && (cached.Acceptable() || (cached.Status == fx.StatusStale && cached.Rate != nil)) {
					// A stale cached rate is reported as stale (below), not
					// as a timeout: the rate exists, it is just too old.
					c, err, timedOut = cached, nil, false
				}
			}
		}
		switch {
		case timedOut:
			excl = &Exclusion{Currency: l.Currency, Status: fx.StatusMissing, Reason: ReasonConversionTimedOut}
		case err != nil:
			excl = &Exclusion{Currency: l.Currency, Status: fx.StatusMissing, Reason: ReasonConversionFailed}
		case !c.Acceptable():
			excl = &Exclusion{Currency: l.Currency, Status: c.Status, Reason: string(c.Reason), Rate: c.Rate}
		default:
			values[0] = c.Value
			use = RateUse{Currency: l.Currency, Rate: c.Rate, Age: c.Age, FromCache: c.FromCache, RefreshFailed: c.RefreshError != nil}
			if c.Identity {
				use.Rate, use.Age, use.FromCache = nil, 0, false
			}
			for i := 1; i < len(figures); i++ {
				if values[i], err = applyRate(figures[i], c, to); err != nil {
					excl = &Exclusion{Currency: l.Currency, Status: fx.StatusMissing, Reason: ReasonConversionFailed}
					break
				}
			}
		}
		if excl != nil {
			out.Excluded = append(out.Excluded, *excl)
			continue
		}
		out.Included = append(out.Included, use)
		if len(values) == 5 {
			out.BalanceAccounts += l.Accounts
			out.StaleBalanceAccounts += l.StaleAccounts
		}
		out.StillDue, _ = out.StillDue.Add(values[0])
		out.Overdue, _ = out.Overdue.Add(values[1])
		out.PlannedTotal, _ = out.PlannedTotal.Add(values[2])
		if len(values) == 5 {
			pending, _ = pending.Add(values[4])
			if balance == nil {
				v := values[3]
				balance = &v
			} else {
				v, _ := balance.Add(values[3])
				balance = &v
			}
		}
	}
	if balance != nil {
		out.Balance, out.PendingPayments = balance, &pending
		d, _ := balance.Sub(out.StillDue)
		d, _ = d.Sub(pending)
		out.BalanceLessStillDue = &d
	}
	return out, nil
}

// Apply converts a figure with the rate the aggregate used for its currency,
// rounded as every other figure of the aggregate.
func (c Converted) Apply(from money.Money) (money.Money, bool) {
	for _, u := range c.Included {
		if u.Currency == from.Currency() {
			v, err := applyRate(from, fx.Conversion{Rate: u.Rate, Identity: u.Rate == nil}, c.Currency)
			return v, err == nil
		}
	}
	return money.Money{}, false
}

// applyRate converts a figure with the rate of c, rounding like the rate
// service does: half-even to the minor units of to.
func applyRate(from money.Money, c fx.Conversion, to money.Currency) (money.Money, error) {
	if c.Identity || c.Rate == nil {
		return from, nil
	}
	v := from.Amount().Mul(c.Rate.Value)
	if digits, ok := to.MinorUnits(); ok {
		v = v.RoundHalfEven(digits)
	}
	return money.New(v, to)
}

// conversion converts one figure; without a rate service only the
// reporting currency itself converts (identity) and every other currency is
// missing with [fx.ReasonNoProvider].
func (s Service) conversion(ctx context.Context, from money.Money, to money.Currency) (fx.Conversion, error) {
	if s.Rates != nil {
		return s.Rates.Convert(ctx, from, to)
	}
	c := fx.Conversion{From: from, To: to}
	if from.Currency() == to {
		c.Status, c.Identity, c.Value, c.Exact = fx.StatusOK, true, from, from
		return c, nil
	}
	c.Status, c.Reason = fx.StatusMissing, fx.ReasonNoProvider
	return c, nil
}

// counting says, for every purpose, whether its accounts count toward the
// balance in this build: the stored settings (or each purpose's default), and
// never an owed purpose, whatever its setting (ADR-0093).
func (s Service) counting(ctx context.Context) (map[banking.AccountPurpose]bool, error) {
	out := map[banking.AccountPurpose]bool{}
	for _, p := range banking.AccountPurposes() {
		out[p] = p.DefaultCountsTowardBalance()
	}
	if src := s.Purposes; src != nil {
		list, err := src.PurposeSettings(ctx)
		if err != nil {
			return nil, fmt.Errorf("outlook: reading purpose settings: %w", err)
		}
		for _, st := range list {
			if st.Purpose.Valid() {
				out[st.Purpose] = st.CountsTowardBalance
			}
		}
	}
	for p := range out {
		if p.Owed() {
			out[p] = false
		}
	}
	return out, nil
}

// bankStaleAfter is the staleness threshold in force now.
func (s Service) bankStaleAfter() time.Duration {
	if s.BankStaleAfterFunc != nil {
		return s.BankStaleAfterFunc()
	}
	return s.BankStaleAfter
}
