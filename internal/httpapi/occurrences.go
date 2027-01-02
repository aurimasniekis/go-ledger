package httpapi

import (
	"context"
	"errors"
	"fmt"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// OccurrencesPath is the occurrence collection (task C2, ADR-0027).
const OccurrencesPath = APIPrefix + "/occurrences"

// occurrenceJSON is the API representation of an occurrence with its derived
// payment state (task C3, ADR-0031).
type occurrenceJSON struct {
	ID           string             `json:"id"`
	CommitmentID string             `json:"commitment_id"`
	Month        calendar.YearMonth `json:"month"`
	DueDate      calendar.Date      `json:"due_date"`
	Amount       money.Money        `json:"amount"`
	Version      int64              `json:"version"`
	CreatedAt    time.Time          `json:"created_at"`
	UpdatedAt    time.Time          `json:"updated_at"`
	// CancelledAt and CancelledReason are null unless the occurrence was
	// cancelled (D31).
	CancelledAt     *time.Time       `json:"cancelled_at"`
	CancelledReason *string          `json:"cancelled_reason"`
	Payment         paymentStateJSON `json:"payment"`
	// AmountChange is set while a person's change of the expected amount of
	// this date stands (ADR-0129); null otherwise.
	AmountChange *amountChangeJSON `json:"amount_change"`
}

type amountChangeJSON struct {
	PreviousAmount money.Money `json:"previous_amount"`
	ThisDateOnly   bool        `json:"this_date_only"`
	SetAt          time.Time   `json:"set_at"`
}

func toOccurrenceJSON(o occurrences.Occurrence, st payments.State) occurrenceJSON {
	out := occurrenceJSON{ID: o.ID, CommitmentID: o.CommitmentID, Month: o.Month, DueDate: o.DueDate, Amount: o.Amount,
		Version: o.Version, CreatedAt: o.CreatedAt, UpdatedAt: o.UpdatedAt, CancelledAt: o.CancelledAt, Payment: toPaymentStateJSON(st)}
	if o.CancelledAt != nil {
		out.CancelledReason = &o.CancelledReason
	}
	if a := o.AmountSet; a != nil {
		out.AmountChange = &amountChangeJSON{PreviousAmount: a.Previous, ThisDateOnly: a.ThisDateOnly, SetAt: a.At}
	}
	return out
}

var occurrencesListSpec = withOrgFilters(ListSpec{Filters: map[string]FilterSpec{
	"month": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if _, err := calendar.ParseYearMonth(v); err != nil {
			return errors.New("month must be a month such as 2026-11")
		}
		return nil
	}},
	"due_date": {Ops: []FilterOp{OpGte, OpLte}, Check: checkISODate},
	"commitment_id": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if !resource.ValidID(v) {
			return errors.New("commitment_id must be a commitment identifier")
		}
		return nil
	}},
	"include_cancelled": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if v != "true" && v != "false" {
			return errors.New("include_cancelled must be true or false")
		}
		return nil
	}},
}})

// maxRangeDays is the longest due-date range a list may span (inclusive).
const maxRangeDays = 366

// OccurrencesSummaryPath is the monthly view (task C4, ADR-0034).
const OccurrencesSummaryPath = OccurrencesPath + "/summary"

// monthTotalsJSON is the exact totals of one currency. Every figure is a Money
// in that currency; nothing is summed across currencies.
type monthTotalsJSON struct {
	Currency money.Currency `json:"currency"`
	Due      money.Money    `json:"due"`
	Paid     money.Money    `json:"paid"`
	// PaidPending is the part of Paid still pending at the bank (ADR-0128).
	PaidPending     money.Money `json:"paid_pending"`
	Outstanding     money.Money `json:"outstanding"`
	Overdue         money.Money `json:"overdue"`
	Overpaid        money.Money `json:"overpaid"`
	OccurrenceCount int         `json:"occurrence_count"`
	OverdueCount    int         `json:"overdue_count"`
	// Upcoming is the part of Outstanding still due and not overdue (due
	// today or later); UpcomingCount counts those occurrences (ADR-0096).
	Upcoming             money.Money `json:"upcoming"`
	UpcomingCount        int         `json:"upcoming_count"`
	UnconvertedEvidenceN int         `json:"unconverted_evidence_count"`
	// Planned is what is planned to be paid this month (DF1, ADR-0050):
	// outstanding - deferred_out + carried_in + adjustments (fees still
	// planned: neither removed nor marked paid, whether or not the principal is
	// paid). Each outstanding amount is planned in exactly one month.
	Planned     money.Money `json:"planned"`
	DeferredOut money.Money `json:"deferred_out"`
	CarriedIn   money.Money `json:"carried_in"`
	Adjustments money.Money `json:"adjustments"`
}

// monthFreshnessJSON says how current the view is. Bank data age is not part
// of it yet: no bank-connection endpoint exists to read it from.
type monthFreshnessJSON struct {
	// ComputedAt is when this response was derived; statuses are derived on
	// every read.
	ComputedAt time.Time `json:"computed_at"`
	// OccurrencesChangedAt is the newest update among the month's
	// occurrences; null for an empty month.
	OccurrencesChangedAt *time.Time    `json:"occurrences_changed_at"`
	Bank                 monthBankJSON `json:"bank"`
}

// monthBankJSON is what the month view knows about bank data. Available is
// true when at least one bank connection exists (connected or not). Reading is
// what the screens say ([bankconnect.Read]); State is the same in the older,
// smaller set of values. State is "none" without a connection and "unknown"
// when the connections could not be read.
type monthBankJSON struct {
	Available     bool           `json:"available"`
	Connections   int            `json:"connections"`
	State         string         `json:"state"`
	LastSuccessAt *time.Time     `json:"last_success_at"`
	Note          string         `json:"note"`
	Reading       string         `json:"reading"`
	Banks         int            `json:"banks"`
	BanksAffected int            `json:"banks_affected"`
	Accounts      int            `json:"accounts"`
	BankDate      *calendar.Date `json:"bank_date"`
	OldestSuccess *time.Time     `json:"oldest_success_at"`
}

// bankViews reads the connections as the bank connection routes show them;
// *bankconnect.Service implements it.
type bankViews interface {
	Snapshot(ctx context.Context) ([]bankconnect.View, error)
}

// monthBank derives the bank part of the freshness from the connections.
func monthBank(ctx context.Context, banks bankViews) monthBankJSON {
	out := monthBankJSON{State: "none", Reading: "none", Note: bankNoneNote}
	if banks == nil {
		return out
	}
	views, err := banks.Snapshot(ctx)
	if err != nil {
		return monthBankJSON{State: "unknown", Reading: "unknown", Note: bankUnknownNote}
	}
	zone, _ := calendar.ZoneFrom(ctx)
	r := bankconnect.Read(views, zone)
	if r.State == bankconnect.ReadingNone {
		return out
	}
	out.Available, out.Connections = true, len(views)
	out.State, out.Reading, out.Note = string(bankState[r.State]), string(r.State), bankNote[r.State]
	out.Banks, out.BanksAffected, out.Accounts = r.Banks, r.Affected, r.Accounts
	if !r.BankDate.IsZero() {
		out.BankDate = &r.BankDate
	}
	out.OldestSuccess = timePtr(r.OldestSuccessAt)
	// last_success_at keeps its meaning: the newest fetch of any account.
	var last time.Time
	for _, v := range views {
		for _, a := range v.Accounts {
			if !a.NoLonger && a.Freshness.LastSuccessAt.After(last) {
				last = a.Freshness.LastSuccessAt
			}
		}
	}
	out.LastSuccessAt = timePtr(last)
	return out
}

// monthItemJSON is an occurrence of the monthly view: the occurrence plus the
// name of its commitment, so a row can be read without a second request.
type monthItemJSON struct {
	occurrenceJSON
	CommitmentName string `json:"commitment_name"`
	// Deferral is the occurrence's active deferral plan (DF1), null when
	// none. It never changes the payment state beside it.
	Deferral *deferralPlanJSON `json:"deferral"`
	// CommitmentAmount is the commitment's amount today when this date still
	// expects another one (ADR-0129); null otherwise.
	CommitmentAmount *money.Money `json:"commitment_amount"`
}

// monthSummaryItemJSON is an occurrence of the monthly view summary: the
// list's item plus its commitment's kind, its payment evidence and, when
// paid, the date and the evidence it was paid on (ADR-0096).
type monthSummaryItemJSON struct {
	monthItemJSON
	CommitmentKind *commitments.Kind `json:"commitment_kind"`
	// Evidence is every piece of payment evidence, oldest first: manual
	// payments (user records) and confirmed bank matches, whose bank member
	// holds the bank's own facts.
	Evidence []paymentEvidenceJSON `json:"evidence"`
	// Paid is set only when the payment status is paid.
	Paid *monthPaidJSON `json:"paid"`
}

// paymentEvidenceJSON is one piece of payment evidence. Amount is what is
// allocated to the occurrence (for a bank match, the match decision); date is
// the date it counts on. Bank is null for a manual payment.
type paymentEvidenceJSON struct {
	Kind    payments.EvidenceKind `json:"kind"`
	ID      string                `json:"id"`
	Amount  money.Money           `json:"amount"`
	Date    calendar.Date         `json:"date"`
	Counted bool                  `json:"counted"`
	// Pending is true while the bank has not booked the payment a person
	// confirmed; PurgedWhilePending when its bank data was purged before it
	// did, so nobody will (ADR-0128).
	Pending            bool              `json:"pending"`
	PurgedWhilePending bool              `json:"purged_while_pending"`
	Bank               *evidenceBankJSON `json:"bank"`
}

// evidenceBankJSON is the bank fact behind a bank match, unchanged by any
// decision. Description is null whenever no bank text is shown: without
// banking:read, once the transaction was purged (purged_at is then set), or
// when no bank facts were loaded. BankTextRedacted is then true, so it is true
// exactly when Description is null (ADR-0096 point 3).
type evidenceBankJSON struct {
	Source           string         `json:"source"`
	TransactionID    *string        `json:"transaction_id"`
	BookingDate      *calendar.Date `json:"booking_date"`
	Description      *string        `json:"description"`
	BankTextRedacted bool           `json:"bank_text_redacted"`
	PurgedAt         *time.Time     `json:"purged_at"`
}

// monthPaidJSON dates a paid occurrence by one piece of its evidence.
type monthPaidJSON struct {
	Date       calendar.Date         `json:"date"`
	Kind       payments.EvidenceKind `json:"kind"`
	EvidenceID string                `json:"evidence_id"`
	ByOverride bool                  `json:"by_override"`
}

func toPaymentEvidenceJSON(e payments.Evidence, cur money.Currency, bankText bool) paymentEvidenceJSON {
	out := paymentEvidenceJSON{Kind: e.Kind, ID: e.ID, Amount: e.Amount, Date: e.Date, Counted: e.Amount.Currency() == cur, Pending: e.Pending, PurgedWhilePending: e.PurgedPending}
	if e.Kind != payments.EvidenceBankTransaction {
		return out
	}
	b := &evidenceBankJSON{Source: "bank"}
	if !e.PurgedAt.IsZero() {
		at := e.PurgedAt
		b.PurgedAt = &at
	}
	if f := e.Bank; f != nil {
		if f.TransactionID != "" {
			id := f.TransactionID
			b.TransactionID = &id
		}
		b.BookingDate = datePtr(f.BookingDate)
		if bankText && f.DescriptionKnown {
			d := f.Description
			b.Description = &d
		}
	}
	// bank_text_redacted is true exactly when description is null: without the
	// grant, after a purge, or with no bank facts loaded. It is never false
	// while no bank text is shown (ADR-0096).
	b.BankTextRedacted = b.Description == nil
	out.Bank = b
	return out
}

func toSummaryItemJSON(r monthview.Row, asOf calendar.Date, bankText bool) monthSummaryItemJSON {
	it := monthSummaryItemJSON{monthItemJSON: monthItemJSON{occurrenceJSON: toOccurrenceJSON(r.Occurrence, r.State), CommitmentName: r.CommitmentName, CommitmentAmount: r.CommitmentAmount},
		Evidence: make([]paymentEvidenceJSON, len(r.Evidence))}
	if r.CommitmentKind != "" {
		k := r.CommitmentKind
		it.CommitmentKind = &k
	}
	if r.Deferral != nil {
		d := toDeferralPlanJSON(*r.Deferral, r.Occurrence.DueDate, r.State, asOf)
		it.Deferral = &d
	}
	for i, e := range r.Evidence {
		it.Evidence[i] = toPaymentEvidenceJSON(e, r.Occurrence.Amount.Currency(), bankText)
	}
	if p := r.Paid; p != nil {
		it.Paid = &monthPaidJSON{Date: p.Date, Kind: p.Evidence.Kind, EvidenceID: p.Evidence.ID, ByOverride: p.ByOverride}
	}
	return it
}

type monthSummaryJSON struct {
	Month calendar.YearMonth     `json:"month"`
	AsOf  calendar.Date          `json:"as_of"`
	Items []monthSummaryItemJSON `json:"items"`
	// CarriedIn are occurrences of earlier months whose active deferral plan
	// falls in this month (DF1). They keep their own month and due date and
	// count only in the planned figures.
	CarriedIn []monthSummaryItemJSON `json:"carried_in"`
	Totals    []monthTotalsJSON      `json:"totals"`
	Freshness monthFreshnessJSON     `json:"freshness"`
	// Filter is set when the month was restricted by category or label: the
	// rows and the totals then cover only the matching commitments (task O3).
	Filter *orgFilterJSON `json:"filter"`
	// Income is the month's expected income and its stretches (ADR-0127), null
	// without income:read and for a filtered month.
	Income *monthIncomeJSON `json:"income"`
}

const (
	bankNoneNote    = "No bank connection exists; the totals cover recorded commitments and manual payments only."
	bankUnknownNote = "Bank connections could not be read just now, so their data age is unknown."
)

// bankState is the state member for each reading: the values the member had
// before reading existed. None of them is fresh unless the reading is.
var bankState = map[bankconnect.ReadingState]banking.FreshnessState{
	bankconnect.ReadingFresh:             banking.FreshnessFresh,
	bankconnect.ReadingStale:             banking.FreshnessStale,
	bankconnect.ReadingOldBankDate:       banking.FreshnessStale,
	bankconnect.ReadingBankDateUnknown:   banking.FreshnessStale,
	bankconnect.ReadingNeverRefreshed:    banking.FreshnessNeverRefreshed,
	bankconnect.ReadingFailed:            banking.FreshnessFailed,
	bankconnect.ReadingReconnectRequired: banking.FreshnessReconnectRequired,
	bankconnect.ReadingApplicationOff:    banking.FreshnessDisconnected,
	bankconnect.ReadingDisconnected:      banking.FreshnessDisconnected,
	// As for a connection that never completed, which is not counted either:
	// nothing is being fetched.
	bankconnect.ReadingNoAccounts: banking.FreshnessDisconnected,
}

// bankNote says what a reading means for what the view shows.
var bankNote = map[bankconnect.ReadingState]string{
	bankconnect.ReadingFresh:             "Bank data is current.",
	bankconnect.ReadingStale:             "Bank data is stale: a bank was not fetched within the staleness limit, or not since its access was renewed.",
	bankconnect.ReadingOldBankDate:       "A bank's own date for a balance is more than 3 days behind the fetch; the data may be out of date.",
	bankconnect.ReadingBankDateUnknown:   "The bank's own date for a balance is not known, so the data is not called current.",
	bankconnect.ReadingNeverRefreshed:    "A bank is connected but no data has been fetched from it yet.",
	bankconnect.ReadingFailed:            "The latest bank fetch failed; the data may be out of date.",
	bankconnect.ReadingApplicationOff:    "A bank application is turned off; that bank's data is not being updated.",
	bankconnect.ReadingDisconnected:      "No bank is being fetched; the bank data is not being updated.",
	bankconnect.ReadingReconnectRequired: "A bank connection needs a new consent; its data is not being updated.",
	bankconnect.ReadingNoAccounts:        "A connected bank reports no accounts, so no bank data is being updated.",
}

// toMonthSummaryJSON converts a month. Without bankText (the banking:read
// grant) the bank descriptions of the evidence are null.
func toMonthSummaryJSON(s monthview.Summary, now time.Time, bank monthBankJSON, bankText bool) monthSummaryJSON {
	out := monthSummaryJSON{Month: s.Month, AsOf: s.AsOf, Items: make([]monthSummaryItemJSON, len(s.Rows)), CarriedIn: make([]monthSummaryItemJSON, len(s.CarriedIn)), Totals: make([]monthTotalsJSON, len(s.Totals))}
	item := func(r monthview.Row) monthSummaryItemJSON { return toSummaryItemJSON(r, s.AsOf, bankText) }
	for i, r := range s.Rows {
		out.Items[i] = item(r)
	}
	for i, r := range s.CarriedIn {
		out.CarriedIn[i] = item(r)
	}
	for i, t := range s.Totals {
		out.Totals[i] = monthTotalsJSON{Currency: t.Currency, Due: t.Due, Paid: t.Paid, PaidPending: t.PaidPending, Outstanding: t.Outstanding, Overdue: t.Overdue, Overpaid: t.Overpaid,
			Upcoming: t.Upcoming, UpcomingCount: t.UpcomingCount, OccurrenceCount: t.Occurrences, OverdueCount: t.OverdueCount, UnconvertedEvidenceN: t.Unconverted,
			Planned: t.Planned, DeferredOut: t.DeferredOut, CarriedIn: t.CarriedIn, Adjustments: t.Adjustments}
	}
	out.Freshness.ComputedAt = now.UTC()
	out.Freshness.OccurrencesChangedAt = s.LatestChange
	out.Freshness.Bank = bank
	return out
}

// Occurrences are derived from commitment definitions, so reading them needs
// the commitments read grant; there is no separate occurrence grant.
func registerOccurrences(s *Server, org organisation.Store, st occurrences.Reader, pay payments.Store, cs commitments.Store, plans deferrals.Reader, todayFn today, grace payments.GraceFunc, now func() time.Time, banks bankViews, incomeOf func(*http.Request, monthview.Summary, calendar.Date) (*monthIncomeJSON, error)) {
	if now == nil {
		now = time.Now
	}
	s.HandleAPI("GET "+OccurrencesPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, occurrencesListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		months := q.Filter("month", OpEq)
		gtes, ltes := q.Filter("due_date", OpGte), q.Filter("due_date", OpLte)
		ranged := len(gtes) > 0 || len(ltes) > 0
		if ranged && len(months) > 0 {
			WriteError(w, r, Validation("month", "give either month or due_date[gte] with due_date[lte], not both"))
			return
		}
		t, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		var month calendar.YearMonth
		var from, to calendar.Date
		if ranged {
			if len(gtes) != 1 || len(ltes) != 1 {
				WriteError(w, r, Validation("due_date[gte]", "a date range needs due_date[gte] and due_date[lte], each once, such as due_date[gte]=2026-11-20&due_date[lte]=2026-12-19"))
				return
			}
			from, _ = calendar.ParseDate(gtes[0]) // checked by the spec
			to, _ = calendar.ParseDate(ltes[0])
			if to.Before(from) {
				WriteError(w, r, Validation("due_date[lte]", "due_date[lte] must not be before due_date[gte]"))
				return
			}
			if from.DaysUntil(to) >= maxRangeDays {
				WriteError(w, r, Validation("due_date[lte]", fmt.Sprintf("the date range must span at most %d days", maxRangeDays)))
				return
			}
			if to.YearMonth().Compare(occurrences.HorizonLimit(t)) > 0 {
				WriteError(w, r, Validation("due_date[lte]", fmt.Sprintf("due_date[lte] must be within %d months after the current month", occurrences.MaxMonthsAhead)))
				return
			}
		} else {
			if len(months) != 1 {
				WriteError(w, r, Validation("month", "month is required, once, such as month=2026-11, or give due_date[gte] with due_date[lte]"))
				return
			}
			month, _ = calendar.ParseYearMonth(months[0]) // checked by the spec
			if month.Compare(occurrences.HorizonLimit(t)) > 0 {
				WriteError(w, r, Validation("month", fmt.Sprintf("month must be within %d months after the current month", occurrences.MaxMonthsAhead)))
				return
			}
		}
		inc := q.Filter("include_cancelled", OpEq)
		if len(inc) > 1 {
			WriteError(w, r, Validation("include_cancelled", "include_cancelled cannot be both true and false"))
			return
		}
		commitmentIDs := q.Filter("commitment_id", OpEq)
		// The category and label filters are those of the commitment.
		if ids, active, err := selectOrganised(r, org, organisation.ObjectCommitment, q.Filter("category_id", OpEq), q.Filter("label_id", OpEq)); err != nil {
			WriteError(w, r, err)
			return
		} else if active {
			if len(commitmentIDs) > 0 {
				ids = intersectIDs(commitmentIDs, ids)
			}
			if len(ids) == 0 {
				WriteJSON(w, http.StatusOK, NewPage([]monthItemJSON{}, q, func(o monthItemJSON) string { return o.ID }))
				return
			}
			commitmentIDs = ids
		}
		items, err := st.List(r.Context(), occurrences.ListFilter{Month: month, From: from, To: to, CommitmentIDs: commitmentIDs, After: q.After, Limit: q.Limit,
			IncludeCancelled: slices.Contains(inc, "true")})
		if err != nil {
			if errors.Is(err, occurrences.ErrCursorGone) {
				err = Validation("cursor", "cursor is not valid; start again from the first page")
			}
			WriteError(w, r, err)
			return
		}
		ids := make([]string, len(items))
		for i, o := range items {
			ids[i] = o.ID
		}
		facts, err := pay.Facts(r.Context(), ids)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		active := map[string]deferrals.Plan{}
		if plans != nil && len(ids) > 0 {
			if active, err = plans.Active(r.Context(), ids); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		// The zero commitment stands for a deleted one: no name and no amount.
		known := map[string]commitments.Commitment{}
		out := make([]monthItemJSON, len(items))
		for i, o := range items {
			st := payments.Derive(r.Context(), o, facts[o.ID], t, grace)
			it := monthItemJSON{occurrenceJSON: toOccurrenceJSON(o, st)}
			c, ok := known[o.CommitmentID]
			if !ok && cs != nil {
				// A cancelled occurrence can outlive its deleted commitment: no name then.
				var err error
				c, err = cs.Get(r.Context(), o.CommitmentID)
				if err != nil && !errors.Is(err, resource.ErrNotFound) {
					WriteError(w, r, err)
					return
				}
				known[o.CommitmentID] = c
			}
			it.CommitmentName, it.CommitmentAmount = c.Name, monthview.NewerAmount(o, st, c.Amount, t)
			if p, ok := active[o.ID]; ok {
				d := toDeferralPlanJSON(p, o.DueDate, st, t)
				it.Deferral = &d
			}
			out[i] = it
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(o monthItemJSON) string { return o.ID }))
	}))
	view := monthview.Service{Occurrences: st, Payments: pay, Grace: grace, Commitments: cs, Deferrals: plans}
	s.HandleAPI("GET "+OccurrencesSummaryPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for k := range r.URL.Query() {
			if k != "month" && k != "category_id" && k != "label_id" {
				WriteError(w, r, Validation(k, "unknown parameter "+k+"; the summary takes month, category_id and label_id"))
				return
			}
		}
		categories, labels := r.URL.Query()["category_id"], r.URL.Query()["label_id"]
		for _, c := range categories {
			if !resource.ValidID(c) {
				WriteError(w, r, Validation("category_id", "category_id must be a category identifier"))
				return
			}
		}
		for _, l := range labels {
			if !resource.ValidID(l) {
				WriteError(w, r, Validation("label_id", "label_id must be a label identifier"))
				return
			}
		}
		raw := r.URL.Query()["month"]
		if len(raw) > 1 {
			WriteError(w, r, Validation("month", "month must be given once, such as month=2026-11"))
			return
		}
		var month calendar.YearMonth
		if len(raw) == 1 {
			var err error
			if month, err = calendar.ParseYearMonth(raw[0]); err != nil {
				WriteError(w, r, Validation("month", "month must be a month such as 2026-11"))
				return
			}
		}
		var only map[string]struct{}
		ids, active, err := selectOrganised(r, org, organisation.ObjectCommitment, categories, labels)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if active {
			only = make(map[string]struct{}, len(ids))
			for _, id := range ids {
				only[id] = struct{}{}
			}
		}
		today, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		if month.IsZero() { // no month: the current reporting month; the response echoes it
			month = today.YearMonth()
		}
		sum, err := view.MonthScoped(r.Context(), month, today, only)
		if err != nil {
			if errors.Is(err, occurrences.ErrBeyondHorizon) {
				err = Validation("month", fmt.Sprintf("month must be within %d months after the current month", occurrences.MaxMonthsAhead))
			}
			WriteError(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		p, _ := authz.FromContext(r.Context())
		res := toMonthSummaryJSON(sum, now(), monthBank(r.Context(), banks), p.Allows(grantBankingRead))
		res.Filter = orgFilterEcho(categories, labels, "occurrences of commitments")
		if !active {
			// A part of the commitments says nothing about what a salary has to pay.
			if res.Income, err = incomeOf(r, sum, today); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		WriteJSON(w, http.StatusOK, res)
	}))
	registerCommitmentHistory(s, st, pay, cs, plans, todayFn, grace)
	s.HandleAPI("GET "+OccurrencesPath+"/{id}", Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o, err := st.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, err)
			return
		}
		t, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		facts, err := pay.Facts(r.Context(), []string{o.ID})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		SetVersion(w, o.Version)
		WriteJSON(w, http.StatusOK, toOccurrenceJSON(o, payments.Derive(r.Context(), o, facts[o.ID], t, grace)))
	}))
}
