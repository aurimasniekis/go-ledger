package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// OutlookPath is the outlook against recorded commitments (task FX3,
// ADR-0044).
const OutlookPath = APIPrefix + "/outlook"

// grantOutlookBalances lets a caller of the outlook see bank balances and
// account freshness: the grant that reads bank connections, their accounts
// and balances (task B4). Without it the outlook shows commitments only.
var grantOutlookBalances = authz.G(authz.ResourceConnections, authz.ActionRead)

type outlookRateJSON struct {
	Provider         string         `json:"provider"`
	Source           string         `json:"source"`
	Base             money.Currency `json:"base"`
	Quote            money.Currency `json:"quote"`
	Value            money.Decimal  `json:"value"`
	Date             calendar.Date  `json:"date"`
	RetrievedAt      time.Time      `json:"retrieved_at"`
	ConfirmedThrough calendar.Date  `json:"confirmed_through"`
}

func toOutlookRate(r *fx.Rate) *outlookRateJSON {
	if r == nil {
		return nil
	}
	return &outlookRateJSON{Provider: r.Provider, Source: r.Source, Base: r.Pair.Base, Quote: r.Pair.Quote, Value: r.Value, Date: r.Date,
		RetrievedAt: r.RetrievedAt.UTC(), ConfirmedThrough: r.ConfirmedThrough}
}

type outlookLineJSON struct {
	Currency            money.Currency     `json:"currency"`
	StillDue            money.Money        `json:"still_due"`
	Overdue             money.Money        `json:"overdue"`
	Upcoming            money.Money        `json:"upcoming"`
	PlannedOutflows     outlookPlannedJSON `json:"planned_outflows"`
	OverdueCount        int                `json:"overdue_count"`
	UnconvertedEvidence int                `json:"unconverted_evidence_count"`
	Balance             *money.Money       `json:"balance"`
	BalanceLessStillDue *money.Money       `json:"balance_less_still_due"`
	// PendingPayments are the payments confirmed while pending at the bank
	// that Balance does not have yet, also once booked (ADR-0128).
	PendingPayments         *outlookPaymentsAfterJSON `json:"pending_payments"`
	AccountCount            int                       `json:"account_count"`
	StaleAccountCount       int                       `json:"stale_account_count"`
	OldestBalanceObtainedAt *time.Time                `json:"oldest_balance_obtained_at"`
	OverdueMonths           []outlookOverdueMonthJSON `json:"overdue_months"`
	BalanceAsOf             *calendar.Date            `json:"balance_as_of"`
	PaymentsAfterBalance    *outlookPaymentsAfterJSON `json:"payments_after_balance"`
	// ByPurpose groups the usable balances of this currency by account
	// purpose (ADR-0093); the counting groups add up to Balance.
	ByPurpose []outlookPurposeJSON `json:"by_purpose"`
}

// outlookPurposeJSON is one purpose's balances in one currency (ADR-0093).
// Total keeps each bank's sign: an owed group (credit cards, loans) is not
// flipped.
type outlookPurposeJSON struct {
	Purpose                 banking.AccountPurpose `json:"purpose"`
	CountsTowardBalance     bool                   `json:"counts_toward_balance"`
	Owed                    bool                   `json:"owed"`
	Total                   money.Money            `json:"total"`
	AccountCount            int                    `json:"account_count"`
	StaleAccountCount       int                    `json:"stale_account_count"`
	BalanceAsOf             calendar.Date          `json:"balance_as_of"`
	OldestBalanceObtainedAt time.Time              `json:"oldest_balance_obtained_at"`
}

// outlookPlannedJSON is the window with every outstanding amount placed in the
// month it is planned to be paid (ADR-0050): total = still_due -
// deferred_beyond + adjustments. A plan is not payment: still_due is unchanged.
type outlookPlannedJSON struct {
	Total          money.Money `json:"total"`
	DeferredIn     money.Money `json:"deferred_in"`
	DeferredBeyond money.Money `json:"deferred_beyond"`
	Adjustments    money.Money `json:"adjustments"`
	// MissedCount and MissedOutstanding: active plans of the window whose date passed while something planned is unpaid,
	// and the outstanding principal of those occurrences.
	MissedCount       int         `json:"missed_count"`
	MissedOutstanding money.Money `json:"missed_outstanding"`
}

type outlookOverdueMonthJSON struct {
	Month  calendar.YearMonth `json:"month"`
	Count  int                `json:"count"`
	Amount money.Money        `json:"amount"`
}

type outlookPaymentsAfterJSON struct {
	Count  int         `json:"count"`
	Amount money.Money `json:"amount"`
}

type outlookBalanceJSON struct {
	Type          banking.BalanceType `json:"type"`
	ProviderType  string              `json:"provider_type"`
	Amount        money.Money         `json:"amount"`
	ReferenceDate *calendar.Date      `json:"reference_date"`
	ObtainedAt    time.Time           `json:"obtained_at"`
}

type outlookFreshnessJSON struct {
	State         banking.FreshnessState `json:"state"`
	Stale         bool                   `json:"stale"`
	LastSuccessAt *time.Time             `json:"last_success_at"`
	LastAttemptAt *time.Time             `json:"last_attempt_at"`
	LastErrorKind *string                `json:"last_error_kind"`
	LastErrorCode *string                `json:"last_error_code"`
	NoticeCode    *string                `json:"notice_code"`
}

type outlookAccountJSON struct {
	ID           banking.AccountID    `json:"id"`
	ConnectionID banking.ConnectionID `json:"connection_id"`
	Name         string               `json:"name"`
	Institution  string               `json:"institution"`
	Currency     money.Currency       `json:"currency"`
	// Purpose is the effective account purpose; whether the account counts
	// toward the balance depends on it (ADR-0093).
	Purpose       banking.AccountPurpose `json:"purpose"`
	PurposeSource banking.PurposeSource  `json:"purpose_source"`
	// ProviderAccountType is the bank's account-type code, null when the bank
	// gave none: an account with no type defaults to day_to_day.
	ProviderAccountType *string              `json:"provider_account_type"`
	Balances            []outlookBalanceJSON `json:"balances"`
	Counted             bool                 `json:"counted"`
	NotCountedReason    *outlook.NotCounted  `json:"not_counted_reason"`
	Freshness           outlookFreshnessJSON `json:"freshness"`
}

type outlookIncludedJSON struct {
	Currency      money.Currency   `json:"currency"`
	Rate          *outlookRateJSON `json:"rate"`
	AgeSeconds    *int64           `json:"age_seconds"`
	FromCache     bool             `json:"from_cache"`
	RefreshFailed bool             `json:"refresh_failed"`
}

type outlookExcludedJSON struct {
	Currency money.Currency   `json:"currency"`
	Status   fx.Status        `json:"status"`
	Reason   string           `json:"reason"`
	Rate     *outlookRateJSON `json:"rate"`
}

type outlookConvertedJSON struct {
	Currency             money.Currency        `json:"currency"`
	Complete             bool                  `json:"complete"`
	StillDue             money.Money           `json:"still_due"`
	Overdue              money.Money           `json:"overdue"`
	PlannedTotal         money.Money           `json:"planned_total"`
	Balance              *money.Money          `json:"balance"`
	BalanceLessStillDue  *money.Money          `json:"balance_less_still_due"`
	PendingPayments      *money.Money          `json:"pending_payments"`
	BalanceAccounts      int                   `json:"balance_account_count"`
	StaleBalanceAccounts int                   `json:"stale_balance_account_count"`
	Included             []outlookIncludedJSON `json:"included"`
	Excluded             []outlookExcludedJSON `json:"excluded"`
}

// outlookSliceJSON says the outlook is a slice: restricted to the commitments
// and accounts of one bucket (decision D12). It is absent on the whole outlook.
type outlookSliceJSON struct {
	Bucket          definitionJSON `json:"bucket"`
	CommitmentCount int            `json:"commitment_count"`
	AccountCount    int            `json:"account_count"`
	Note            string         `json:"note"`
}

type outlookJSON struct {
	AsOf   calendar.Date `json:"as_of"`
	Notice string        `json:"notice"`
	// Slice is null for the whole outlook and describes the bucket otherwise.
	Slice  *outlookSliceJSON `json:"slice"`
	Window struct {
		From      *calendar.YearMonth `json:"from"`
		Through   calendar.YearMonth  `json:"through"`
		Truncated bool                `json:"truncated"`
		// NotRecordedCount is the occurrences in the window counted nowhere
		// because they fell due before their commitment was recorded.
		NotRecordedCount int `json:"not_recorded_count"`
	} `json:"window"`
	Currencies []outlookLineJSON `json:"currencies"`
	Balances   struct {
		Shown bool   `json:"shown"`
		Note  string `json:"note"`
		// StaleAfterSeconds is how old the last successful refresh of an
		// account may be before its balance is flagged as not fresh; null
		// when balances are not shown.
		StaleAfterSeconds *int64 `json:"stale_after_seconds"`
		// CountedPurposes are the purposes whose accounts are in each
		// currency's balance (ADR-0093); empty when balances are not shown.
		CountedPurposes []banking.AccountPurpose `json:"counted_purposes"`
	} `json:"balances"`
	Accounts       []outlookAccountJSON  `json:"accounts"`
	Converted      *outlookConvertedJSON `json:"converted"`
	PlannedOutflow struct {
		Included bool   `json:"included"`
		Note     string `json:"note"`
	} `json:"planned_outflows"`
	Freshness struct {
		ComputedAt           time.Time  `json:"computed_at"`
		OccurrencesChangedAt *time.Time `json:"occurrences_changed_at"`
	} `json:"freshness"`
}

const (
	outlookBalancesShownNote = "Balances are the latest each bank reported; check each account's freshness before relying on them. " +
		"A balance counts only the accounts whose purpose counts toward it; the others are grouped by purpose beside it, and credit cards and loans are never in it. " +
		"The accounts of a disconnected bank are listed with their last balance and are in no total."
	outlookBalancesGrantNote  = "Bank balances are not shown: they need the connections:read grant."
	outlookBalancesSourceNote = "Bank balances are not available on this server."
	outlookPlannedNote        = "Planned outflows follow deferral plans: each outstanding amount is planned in the month of its plan's date, deferred amounts are shown apart as deferred in, and recorded fees still planned are added. A plan is not payment: what is still due is unchanged."
)

func optTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	u := t.UTC()
	return &u
}

func optString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func toOutlookJSON(o outlook.Outlook, balancesAllowed, balancesAvailable bool, now time.Time) outlookJSON {
	out := outlookJSON{AsOf: o.AsOf, Notice: outlook.Notice, Currencies: make([]outlookLineJSON, len(o.Currencies)), Accounts: make([]outlookAccountJSON, len(o.Accounts))}
	if !o.From.IsZero() {
		from := o.From
		out.Window.From = &from
	}
	if sl := o.Slice; sl != nil {
		out.Slice = &outlookSliceJSON{Bucket: toDefinitionJSON(sl.Bucket), CommitmentCount: sl.Commitments, AccountCount: sl.Accounts, Note: outlook.SliceNotice}
	}
	out.Window.Through, out.Window.Truncated, out.Window.NotRecordedCount = o.Through, o.Truncated, o.NotRecordedCount
	for i, l := range o.Currencies {
		out.Currencies[i] = outlookLineJSON{Currency: l.Currency, StillDue: l.StillDue, Overdue: l.Overdue, Upcoming: l.Upcoming,
			PlannedOutflows: outlookPlannedJSON{Total: l.Planned.Total, DeferredIn: l.Planned.DeferredIn, DeferredBeyond: l.Planned.DeferredBeyond, Adjustments: l.Planned.Adjustments, MissedCount: l.Planned.MissedCount, MissedOutstanding: l.Planned.MissedOutstanding}, OverdueCount: l.OverdueCount,
			UnconvertedEvidence: l.UnconvertedEvidence, Balance: l.Balance, BalanceLessStillDue: l.BalanceLessStillDue,
			AccountCount: l.Accounts, StaleAccountCount: l.StaleAccounts, OldestBalanceObtainedAt: l.OldestBalanceAt,
			OverdueMonths: make([]outlookOverdueMonthJSON, len(l.OverdueMonths)), ByPurpose: make([]outlookPurposeJSON, len(l.ByPurpose))}
		for j, g := range l.ByPurpose {
			out.Currencies[i].ByPurpose[j] = outlookPurposeJSON{Purpose: g.Purpose, CountsTowardBalance: g.CountsTowardBalance, Owed: g.Owed, Total: g.Total,
				AccountCount: g.Accounts, StaleAccountCount: g.StaleAccounts, BalanceAsOf: g.BalanceAsOf, OldestBalanceObtainedAt: g.OldestBalanceAt.UTC()}
		}
		for j, m := range l.OverdueMonths {
			out.Currencies[i].OverdueMonths[j] = outlookOverdueMonthJSON{Month: m.Month, Count: m.Count, Amount: m.Amount}
		}
		if !l.BalanceAsOf.IsZero() {
			d := l.BalanceAsOf
			out.Currencies[i].BalanceAsOf = &d
		}
		if p := l.PendingPayments; p != nil {
			out.Currencies[i].PendingPayments = &outlookPaymentsAfterJSON{Count: p.Count, Amount: p.Amount}
		}
		if p := l.PaymentsAfterBalance; p != nil {
			out.Currencies[i].PaymentsAfterBalance = &outlookPaymentsAfterJSON{Count: p.Count, Amount: p.Amount}
		}
	}
	out.Balances.Shown = o.BalancesShown
	out.Balances.CountedPurposes = append([]banking.AccountPurpose{}, o.CountedPurposes...)
	if o.BalancesShown {
		secs := int64(o.BankStaleAfter / time.Second)
		out.Balances.StaleAfterSeconds = &secs
	}
	switch {
	case o.BalancesShown:
		out.Balances.Note = outlookBalancesShownNote
	case !balancesAllowed:
		out.Balances.Note = outlookBalancesGrantNote
	case !balancesAvailable:
		out.Balances.Note = outlookBalancesSourceNote
	}
	for i, a := range o.Accounts {
		aj := outlookAccountJSON{ID: a.ID, ConnectionID: a.ConnectionID, Name: a.Name, Institution: a.Institution, Currency: a.Currency, Purpose: a.Purpose, PurposeSource: a.PurposeSource, ProviderAccountType: optString(a.TypeCode),
			Balances: make([]outlookBalanceJSON, len(a.Balances)), Counted: a.NotCounted == "",
			Freshness: outlookFreshnessJSON{State: a.Freshness.State, Stale: a.Freshness.Stale, LastSuccessAt: optTime(a.Freshness.LastSuccessAt),
				LastAttemptAt: optTime(a.Freshness.LastAttemptAt), LastErrorKind: optString(string(a.Freshness.LastErrorKind)),
				LastErrorCode: optString(a.Freshness.LastErrorCode), NoticeCode: optString(a.Freshness.NoticeCode)}}
		if a.NotCounted != "" {
			nc := a.NotCounted
			aj.NotCountedReason = &nc
		}
		for j, b := range a.Balances {
			bj := outlookBalanceJSON{Type: b.Type, ProviderType: b.ProviderType, Amount: b.Amount, ObtainedAt: b.ObtainedAt.UTC()}
			if !b.ReferenceDate.IsZero() {
				ref := b.ReferenceDate
				bj.ReferenceDate = &ref
			}
			aj.Balances[j] = bj
		}
		out.Accounts[i] = aj
	}
	if c := o.Converted; c != nil {
		cj := &outlookConvertedJSON{Currency: c.Currency, Complete: c.Complete(), StillDue: c.StillDue, Overdue: c.Overdue, PlannedTotal: c.PlannedTotal, Balance: c.Balance,
			BalanceLessStillDue: c.BalanceLessStillDue, PendingPayments: c.PendingPayments, BalanceAccounts: c.BalanceAccounts, StaleBalanceAccounts: c.StaleBalanceAccounts, Included: make([]outlookIncludedJSON, len(c.Included)), Excluded: make([]outlookExcludedJSON, len(c.Excluded))}
		for i, u := range c.Included {
			ij := outlookIncludedJSON{Currency: u.Currency, Rate: toOutlookRate(u.Rate), FromCache: u.FromCache, RefreshFailed: u.RefreshFailed}
			if u.Rate != nil {
				age := int64(u.Age / time.Second)
				ij.AgeSeconds = &age
			}
			cj.Included[i] = ij
		}
		for i, x := range c.Excluded {
			cj.Excluded[i] = outlookExcludedJSON{Currency: x.Currency, Status: x.Status, Reason: x.Reason, Rate: toOutlookRate(x.Rate)}
		}
		out.Converted = cj
	}
	out.PlannedOutflow.Included, out.PlannedOutflow.Note = true, outlookPlannedNote
	out.Freshness.ComputedAt = now.UTC()
	out.Freshness.OccurrencesChangedAt = o.OccurrencesChangedAt
	return out
}

// registerOutlook registers GET /outlook (task FX3, ADR-0044). It needs
// commitments:read like the monthly view it builds on; balances are added
// only for a caller that also holds connections:read. reporting returns the
// default currency of the converted aggregate (zero or nil: none unless
// asked); it is read per request, as the currency can change while the
// server runs (ADR-0066 point 16).
func registerOutlook(s *Server, base outlook.Service, zone calendar.ZoneFunc, reporting func() money.Currency, now func() time.Time) {
	if now == nil {
		now = time.Now
	}
	s.HandleAPI("GET "+OutlookPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// One zone for the whole outlook: the one in force when the request
		// started (ADR-0066 point 6a).
		svc := base
		if zone != nil {
			z := zone.In(r.Context())
			svc.Zone = z
			svc.Today = func() (calendar.Date, error) { return todayIn(z, now) }
		}
		q := r.URL.Query()
		for k := range q {
			if k != "through" && k != "currency" && k != "bucket" {
				WriteError(w, r, Validation(k, "unknown parameter "+k+"; the outlook takes through, currency and bucket"))
				return
			}
		}
		// The reporting currency in force now (ADR-0066 point 16).
		req := outlook.Request{}
		if reporting != nil {
			req.Currency = reporting()
		}
		if raw, ok := q["through"]; ok {
			if len(raw) != 1 {
				WriteError(w, r, Validation("through", "through may be given once, such as through=2026-12"))
				return
			}
			m, err := calendar.ParseYearMonth(raw[0])
			if err != nil {
				WriteError(w, r, Validation("through", "through must be a month such as 2026-12"))
				return
			}
			req.Through = m
		}
		if raw, ok := q["currency"]; ok {
			if len(raw) != 1 {
				WriteError(w, r, Validation("currency", "currency may be given once, such as currency=EUR"))
				return
			}
			c, err := money.ParseCurrency(raw[0])
			if err != nil {
				WriteError(w, r, Validation("currency", "currency must be an ISO 4217 code such as EUR"))
				return
			}
			req.Currency = c
		}
		p, _ := authz.FromContext(r.Context())
		if raw, ok := q["bucket"]; ok {
			if len(raw) != 1 || !resource.ValidID(raw[0]) {
				WriteError(w, r, Validation("bucket", "bucket must be given once, as a bucket identifier"))
				return
			}
			// A slice reads the bucket and its members.
			if !p.Allows(grantOrganisationRead) {
				WriteError(w, r, Forbidden("slicing the outlook by a bucket requires the "+grantOrganisationRead.String()+" grant"))
				return
			}
			req.Bucket = raw[0]
		}
		allowed := p.Allows(grantOutlookBalances)
		req.Balances = allowed
		o, err := svc.Build(r.Context(), req)
		if err != nil {
			if req.Bucket != "" && errors.Is(err, resource.ErrNotFound) {
				err = Validation("bucket", "bucket does not exist")
			}
			if errors.Is(err, outlook.ErrBeyondHorizon) {
				err = Validation("through", fmt.Sprintf("through must be within %d months after the current month", occurrences.MaxMonthsAhead))
			}
			WriteError(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, toOutlookJSON(o, allowed, svc.Banks != nil, now()))
	}))
}
