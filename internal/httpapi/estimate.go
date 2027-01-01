package httpapi

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/estimate"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// The estimate from salary to salary and what is behind the outlook's totals
// (ADR-0127).
const (
	EstimatePath     = APIPrefix + "/estimate"
	OutlookItemsPath = OutlookPath + "/items"
)

// namedCommitments reads each commitment once per request: the outlook names
// the same ones in every month of its window.
type namedCommitments struct {
	from commitments.Store
	read map[string]commitments.Commitment
}

// Get implements the reader of [monthview.Service].
func (n namedCommitments) Get(ctx context.Context, id string) (commitments.Commitment, error) {
	if c, ok := n.read[id]; ok {
		return c, nil
	}
	c, err := n.from.Get(ctx, id)
	if err == nil {
		n.read[id] = c
	}
	return c, err
}

// outlook is the outlook builder for one request, whose rows are named.
func (x incomes) outlook(ctx context.Context) outlook.Service {
	svc, months := x.ol, x.months
	months.Commitments = namedCommitments{x.d.Commitments, map[string]commitments.Commitment{}}
	svc.Months = months
	svc.Zone = x.d.Zone.In(ctx)
	svc.Today = func() (calendar.Date, error) { return x.today(ctx) }
	return svc
}

// suggested returns the payments that wait for an answer, by occurrence.
func (x incomes) suggested(ctx context.Context) (map[string][]matches.Match, error) {
	all, err := x.d.Matches.List(ctx, matches.ListFilter{States: []matches.State{matches.StateSuggested}})
	if err != nil {
		return nil, err
	}
	out := map[string][]matches.Match{}
	for _, m := range all {
		out[m.OccurrenceID] = append(out[m.OccurrenceID], m)
	}
	return out, nil
}

func (x incomes) estimate(ctx context.Context) estimate.Service {
	inc := x.service(ctx)
	return estimate.Service{Outlook: x.outlook(ctx), Income: inc, Choices: inc.Store.Choices, Facts: inc.Facts, Today: inc.Today,
		Waiting: func(ctx context.Context) (map[string]bool, error) {
			all, err := x.suggested(ctx)
			out := map[string]bool{}
			for id := range all {
				out[id] = true
			}
			return out, err
		}}
}

type estimatePointJSON struct {
	Date   calendar.Date `json:"date"`
	Amount money.Money   `json:"amount"`
	About  bool          `json:"about"`
}

func toPoint(p *estimate.Point) *estimatePointJSON {
	if p == nil {
		return nil
	}
	return &estimatePointJSON{Date: p.Date, Amount: p.Amount, About: p.About}
}

type estimateJSON struct {
	AsOf          calendar.Date          `json:"as_of"`
	Until         calendar.Date          `json:"until"`
	Notice        string                 `json:"notice"`
	BalancesShown bool                   `json:"balances_shown"`
	Currencies    []estimateCurrencyJSON `json:"currencies"`
	Converted     *estimateConvertedJSON `json:"converted"`
}

type estimateCurrencyJSON struct {
	Currency     money.Currency        `json:"currency"`
	Standing     *estimateStandingJSON `json:"standing"`
	Income       money.Money           `json:"income"`
	Payments     money.Money           `json:"payments"`
	AheadIn      *money.Money          `json:"booked_ahead_in"`
	AheadOut     *money.Money          `json:"booked_ahead_out"`
	About        bool                  `json:"about"`
	Days         []estimateDayJSON     `json:"days"`
	Stretches    []estimateStretchJSON `json:"stretches"`
	Incomes      []estimateIncomeJSON  `json:"incomes"`
	PlannedLater estimateLaterJSON     `json:"planned_later"`
	Accounts     []estimateAccountJSON `json:"accounts"`
}

type estimateLaterJSON struct {
	Total money.Money           `json:"total"`
	Items []estimatePaymentJSON `json:"items"`
}

type estimateStandingJSON struct {
	Balance          money.Money        `json:"balance"`
	BalanceFrom      calendar.Date      `json:"balance_from"`
	BalanceTo        calendar.Date      `json:"balance_to"`
	BookedIn         money.Money        `json:"booked_in"`
	BookedOut        money.Money        `json:"booked_out"`
	RecordedPayments money.Money        `json:"recorded_payments"`
	PendingPayments  money.Money        `json:"pending_payments"`
	Start            money.Money        `json:"start"`
	End              *estimatePointJSON `json:"end"`
	Lowest           *estimatePointJSON `json:"lowest"`
	PaymentsFirst    *estimatePointJSON `json:"payments_first"`
	Stale            bool               `json:"stale"`
}

type estimateDayJSON struct {
	Date     calendar.Date `json:"date"`
	Income   money.Money   `json:"income"`
	Payments money.Money   `json:"payments"`
	AheadIn  *money.Money  `json:"booked_ahead_in"`
	AheadOut *money.Money  `json:"booked_ahead_out"`
	End      *money.Money  `json:"end"`
	About    bool          `json:"about"`
}

type stretchStartJSON struct {
	IncomeID     string        `json:"income_id"`
	Name         string        `json:"name"`
	Scheduled    calendar.Date `json:"scheduled_date"`
	Date         calendar.Date `json:"date"`
	NameWithDate bool          `json:"name_with_date"`
}

// stretchJSON is what a stretch of the estimate and of a month share.
type stretchJSON struct {
	From          calendar.Date      `json:"from"`
	To            calendar.Date      `json:"to"`
	StartsWith    []stretchStartJSON `json:"starts_with"`
	Income        money.Money        `json:"income"`
	Payments      money.Money        `json:"payments"`
	AheadIn       *money.Money       `json:"booked_ahead_in"`
	AheadOut      *money.Money       `json:"booked_ahead_out"`
	AfterPayments *money.Money       `json:"after_payments"`
	InBank        *estimatePointJSON `json:"in_bank"`
	Lowest        *estimatePointJSON `json:"lowest"`
	About         bool               `json:"about"`
}

func toStretchJSON(s estimate.Stretch) stretchJSON {
	out := stretchJSON{From: s.From, To: s.To, StartsWith: make([]stretchStartJSON, len(s.Starts)), Income: s.Income, Payments: s.Payments, AheadIn: s.Ahead.In, AheadOut: s.Ahead.Out,
		AfterPayments: s.After, InBank: toPoint(s.InBank), Lowest: toPoint(s.Lowest), About: s.About}
	for i, x := range s.Starts {
		out.StartsWith[i] = stretchStartJSON{IncomeID: x.IncomeID, Name: x.Name, Scheduled: x.Scheduled, Date: x.On, NameWithDate: x.NameWithDate}
	}
	return out
}

type estimateStretchJSON struct {
	stretchJSON
	Items []estimatePaymentJSON `json:"items"`
}

type estimatePaymentJSON struct {
	OccurrenceID string             `json:"occurrence_id"`
	CommitmentID string             `json:"commitment_id"`
	Name         string             `json:"name"`
	State        string             `json:"state"`
	DueDate      calendar.Date      `json:"due_date"`
	PlannedDate  *calendar.Date     `json:"planned_date"`
	Date         calendar.Date      `json:"date"`
	Amount       money.Money        `json:"amount"`
	PlannedFees  money.Money        `json:"planned_fees"`
	PlacedBy     estimate.Placement `json:"placed_by"`
	PaidFrom     *paidFromJSON      `json:"paid_from"`
	SalaryDate   *calendar.Date     `json:"salary_date"`
	PaymentWaits bool               `json:"payment_waits"`
}

const (
	stateOverdue  = "overdue"
	stateUpcoming = "upcoming"
)

func toEstimatePayments(ps []estimate.Payment, today calendar.Date) []estimatePaymentJSON {
	out := make([]estimatePaymentJSON, len(ps))
	for i, p := range ps {
		out[i] = estimatePaymentJSON{OccurrenceID: p.OccurrenceID, CommitmentID: p.CommitmentID, Name: p.Name, State: stateUpcoming, DueDate: p.Due, PlannedDate: datePtr(p.Planned),
			Date: p.Date, Amount: p.Amount, PlannedFees: p.Fees, PlacedBy: p.PlacedBy, SalaryDate: datePtr(p.Salary), PaymentWaits: p.Waits}
		if p.Overdue(today) {
			out[i].State = stateOverdue
		}
		if c := p.Choice(); c != nil {
			out[i].PaidFrom = toPaidFromJSON(*c)
		}
	}
	return out
}

type estimateIncomeJSON struct {
	IncomeID   string             `json:"income_id"`
	Name       string             `json:"name"`
	Scheduled  calendar.Date      `json:"scheduled_date"`
	Expected   calendar.Date      `json:"expected_date"`
	Amount     money.Money        `json:"amount"`
	AmountKind income.AmountKind  `json:"amount_kind"`
	Arrived    money.Money        `json:"arrived"`
	InQuestion money.Money        `json:"in_question"`
	Counted    money.Money        `json:"counted"`
	CountsOn   *calendar.Date     `json:"counts_on"`
	NotCounted *string            `json:"not_counted"`
	CheckedAt  *time.Time         `json:"checked_at"`
	AccountID  *banking.AccountID `json:"account_id"`
	Account    *incomeAccountJSON `json:"account"`
}

type estimateAccountJSON struct {
	ID               banking.AccountID      `json:"id"`
	Name             string                 `json:"name"`
	Institution      string                 `json:"institution"`
	Purpose          banking.AccountPurpose `json:"purpose"`
	Balance          *money.Money           `json:"balance"`
	BalanceDate      *calendar.Date         `json:"balance_date"`
	Counted          bool                   `json:"counted"`
	NotCountedReason *string                `json:"not_counted_reason"`
	State            banking.FreshnessState `json:"state"`
	CheckedAt        *time.Time             `json:"checked_at"`
}

type estimateIncludedJSON struct {
	Currency     money.Currency   `json:"currency"`
	Rate         *outlookRateJSON `json:"rate"`
	StartsAtZero bool             `json:"starts_at_zero"`
}

type estimateExcludedJSON struct {
	Currency money.Currency `json:"currency"`
	Reason   string         `json:"reason"`
}

type estimateConvertedJSON struct {
	Currency money.Currency         `json:"currency"`
	Complete bool                   `json:"complete"`
	End      *estimatePointJSON     `json:"end"`
	Days     []*estimatePointJSON   `json:"days"`
	Included []estimateIncludedJSON `json:"included"`
	Excluded []estimateExcludedJSON `json:"excluded"`
}

// estimateAccounts lists the accounts that have money in the currency.
func estimateAccounts(all []outlook.Account, c money.Currency) []estimateAccountJSON {
	out := []estimateAccountJSON{}
	for _, a := range all {
		j := estimateAccountJSON{ID: a.ID, Name: a.Name, Institution: a.Institution, Purpose: a.Purpose, Counted: a.NotCounted == "",
			NotCountedReason: strPtr(string(a.NotCounted)), State: a.Freshness.State, CheckedAt: timePtr(a.Freshness.LastSuccessAt)}
		n := slices.IndexFunc(a.Balances, func(b outlook.Balance) bool { return b.Amount.Currency() == c })
		if n < 0 && (len(a.Balances) > 0 || a.Currency != c) {
			continue
		}
		if n >= 0 {
			j.Balance, j.BalanceDate = &a.Balances[n].Amount, datePtr(a.Balances[n].AsOf)
		}
		out = append(out, j)
	}
	return out
}

func toEstimateJSON(e estimate.Estimate) estimateJSON {
	out := estimateJSON{AsOf: e.AsOf, Until: e.Until, Notice: estimate.Notice, BalancesShown: e.BalancesShown, Currencies: make([]estimateCurrencyJSON, len(e.Lines))}
	names := map[banking.AccountID]*incomeAccountJSON{}
	for _, a := range e.Accounts {
		names[a.ID] = &incomeAccountJSON{ID: a.ID, Name: a.Name, Institution: a.Institution}
	}
	for n, l := range e.Lines {
		c := estimateCurrencyJSON{Currency: l.Currency, Income: l.Income, Payments: l.Payments, AheadIn: l.Ahead.In, AheadOut: l.Ahead.Out, About: l.About, Days: make([]estimateDayJSON, len(l.Days)),
			Stretches: make([]estimateStretchJSON, len(l.Stretches)), Incomes: make([]estimateIncomeJSON, len(l.Incomes)),
			PlannedLater: estimateLaterJSON{Total: l.LaterTotal, Items: toEstimatePayments(l.Later, e.AsOf)}, Accounts: estimateAccounts(e.Accounts, l.Currency)}
		if s := l.Start; s != nil {
			c.Standing = &estimateStandingJSON{Balance: s.Balance, BalanceFrom: s.From, BalanceTo: s.To, BookedIn: s.BookedIn, BookedOut: s.BookedOut, RecordedPayments: s.Recorded, PendingPayments: s.Pending,
				Start: s.Amount(), End: toPoint(l.End), Lowest: toPoint(l.Lowest), PaymentsFirst: toPoint(l.PaymentsFirst), Stale: s.Stale}
		}
		for i, d := range l.Days {
			c.Days[i] = estimateDayJSON{Date: d.Date, Income: d.Income, Payments: d.Payments, AheadIn: d.Ahead.In, AheadOut: d.Ahead.Out, End: d.End, About: d.About}
		}
		for i, s := range l.Stretches {
			c.Stretches[i] = estimateStretchJSON{toStretchJSON(s), toEstimatePayments(s.Items, e.AsOf)}
		}
		for i, d := range l.Incomes {
			c.Incomes[i] = estimateIncomeJSON{IncomeID: d.IncomeID, Name: d.Name, Scheduled: d.Scheduled, Expected: d.Expected, Amount: d.Amount, AmountKind: d.Kind, Arrived: d.Arrived(),
				InQuestion: d.InQuestion, Counted: d.Counted, CountsOn: datePtr(d.On), NotCounted: strPtr(string(d.Reason)), CheckedAt: timePtr(e.Checked[d.AccountID]),
				AccountID: accountPtr(d.AccountID), Account: names[d.AccountID]}
		}
		out.Currencies[n] = c
	}
	if c := e.Converted; c != nil {
		j := &estimateConvertedJSON{Currency: c.Currency, Complete: len(c.Excluded) == 0, End: toPoint(&c.End), Days: make([]*estimatePointJSON, len(c.Days)),
			Included: make([]estimateIncludedJSON, len(c.Included)), Excluded: make([]estimateExcludedJSON, len(c.Excluded))}
		for i := range c.Days {
			j.Days[i] = toPoint(&c.Days[i])
		}
		for i, u := range c.Included {
			j.Included[i] = estimateIncludedJSON{Currency: u.Currency, Rate: toOutlookRate(u.Rate), StartsAtZero: u.FromZero}
		}
		for i, u := range c.Excluded {
			j.Excluded[i] = estimateExcludedJSON{Currency: u.Currency, Reason: u.Reason}
		}
		out.Converted = j
	}
	return out
}

func queryCurrency(r *http.Request) (money.Currency, error) {
	raw, ok := r.URL.Query()["currency"]
	if !ok {
		return money.Currency{}, nil
	}
	c, err := money.ParseCurrency(raw[0])
	if err != nil || len(raw) != 1 {
		return c, Validation("currency", "currency must be given once, as an ISO 4217 code such as EUR")
	}
	return c, nil
}

// tried returns the saved choices of "Paid from" with the one the request asks
// to try, checked as saving it would be. Nothing is written.
//
//   - try_occurrence with try_income and try_day: for this occurrence.
//   - try_occurrence alone: this occurrence by its date.
//   - try_commitment with try_income and try_pick: every time.
//   - try_commitment alone: no salary, every time.
//   - both: the commitment's as above, and the occurrence's own taken back.
func tried(r *http.Request, st income.Store) (func(context.Context) (income.Choices, error), error) {
	q := r.URL.Query()
	val := map[string]string{}
	for _, k := range []string{"try_occurrence", "try_commitment", "try_income", "try_day", "try_pick"} {
		raw, ok := q[k]
		if !ok {
			continue
		}
		if len(raw) != 1 || raw[0] == "" {
			return nil, Validation(k, k+" must be given once")
		}
		if (k == "try_occurrence" || k == "try_commitment" || k == "try_income") && !resource.ValidID(raw[0]) {
			return nil, Validation(k, k+" must be an identifier")
		}
		val[k] = raw[0]
	}
	occurrence, commitment, incomeID := val["try_occurrence"], val["try_commitment"], val["try_income"]
	if len(val) == 0 {
		return st.Choices, nil
	}
	if occurrence == "" && commitment == "" {
		return nil, Validation("try_occurrence", "try_occurrence or try_commitment says what to try a salary for")
	}
	with, without := "try_day", "try_pick"
	if commitment != "" {
		with, without = without, with
	}
	if val[without] != "" {
		return nil, Validation(without, "try_day goes with an occurrence, try_pick with a commitment")
	}
	if (incomeID == "") != (val[with] == "") {
		return nil, Validation(with, "try_income and "+with+" go together")
	}
	var c income.Choice
	var err error
	if commitment != "" {
		pick := income.Pick(val["try_pick"])
		if incomeID != "" && !pick.Valid() {
			return nil, Validation("try_pick", "try_pick must be on_or_before or after")
		}
		c, err = st.TryForCommitment(r.Context(), commitment, incomeID, pick)
	} else {
		var day calendar.Date
		if incomeID != "" {
			if day, err = calendar.ParseDate(val["try_day"]); err != nil {
				return nil, Validation("try_day", "try_day must be a date YYYY-MM-DD")
			}
		}
		c, err = st.TryForOccurrence(r.Context(), occurrence, incomeID, day)
	}
	switch {
	case errors.Is(err, resource.ErrNotFound) && commitment != "":
		return nil, Validation("try_commitment", "no such commitment")
	case errors.Is(err, resource.ErrNotFound):
		return nil, Validation("try_occurrence", "no such occurrence")
	case errors.Is(err, income.ErrUnknownIncome), errors.Is(err, income.ErrCurrency):
		return nil, Validation("try_income", err.Error())
	case errors.Is(err, income.ErrNoDay):
		return nil, Validation("try_day", err.Error())
	case err != nil:
		return nil, err
	}
	return func(ctx context.Context) (income.Choices, error) {
		all, err := st.Choices(ctx)
		if err != nil {
			return all, err
		}
		if commitment == "" {
			all.Occurrences[occurrence] = c
			return all, nil
		}
		delete(all.Occurrences, occurrence)
		if incomeID == "" {
			delete(all.Commitments, commitment)
		} else {
			all.Commitments[commitment] = c
		}
		return all, nil
	}, nil
}

func registerEstimate(s *Server, x incomes) {
	s.HandleAPI("GET "+EstimatePath, Requires(grantIncomeRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !requireAlso(w, r, grantCommitmentsRead) {
			return
		}
		if x.d.Income == nil {
			WriteError(w, r, Unavailable("expected income is not available", nil))
			return
		}
		if err := onlyParameters(r, "until", "currency", "try_occurrence", "try_commitment", "try_income", "try_day", "try_pick"); err != nil {
			WriteError(w, r, err)
			return
		}
		until, err := queryDate(r, "until")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		cur, err := queryCurrency(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if cur.IsZero() && x.d.ReportingCurrency != nil {
			cur = x.d.ReportingCurrency()
		}
		svc := x.estimate(r.Context())
		if svc.Choices, err = tried(r, x.d.Income.Store); err != nil {
			WriteError(w, r, err)
			return
		}
		e, err := svc.Build(r.Context(), estimate.Request{Until: until, Currency: cur, Balances: principalAllows(r, grantConnectionsRead)})
		if errors.Is(err, estimate.ErrUntil) {
			err = Validation("until", estimate.ErrUntil.Error())
		}
		if err != nil {
			WriteError(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, toEstimateJSON(e))
	}))
	registerOutlookItems(s, x)
}

type outlookPaymentJSON struct {
	Date    calendar.Date      `json:"date"`
	Amount  money.Money        `json:"amount"`
	Account *incomeAccountJSON `json:"account"`
}

type outlookItemPaymentJSON struct {
	State string                `json:"state"`
	Kind  payments.EvidenceKind `json:"kind"`
	ID    string                `json:"id"`
	// Pending is true while the bank has not booked the payment.
	Pending bool `json:"pending"`
	outlookPaymentJSON
	Text *string `json:"text"`
}

type outlookItemJSON struct {
	OccurrenceID string                   `json:"occurrence_id"`
	CommitmentID string                   `json:"commitment_id"`
	Name         string                   `json:"name"`
	Kind         commitments.Kind         `json:"kind"`
	DueDate      calendar.Date            `json:"due_date"`
	State        string                   `json:"state"`
	PlannedDate  *calendar.Date           `json:"planned_date"`
	PlanMissed   bool                     `json:"plan_missed"`
	PlannedFees  money.Money              `json:"planned_fees"`
	Amount       money.Money              `json:"amount"`
	Paid         money.Money              `json:"paid"`
	Outstanding  money.Money              `json:"outstanding"`
	Payments     []outlookItemPaymentJSON `json:"payments"`
	LastPayments []outlookPaymentJSON     `json:"last_payments"`
	LastAccount  *incomeAccountJSON       `json:"last_account"`
}

type outlookItemsTotalJSON struct {
	Currency money.Currency `json:"currency"`
	State    string         `json:"state"`
	Count    int            `json:"count"`
	Amount   money.Money    `json:"amount"`
}

type outlookItemsJSON struct {
	AsOf    calendar.Date           `json:"as_of"`
	Through calendar.YearMonth      `json:"through"`
	Totals  []outlookItemsTotalJSON `json:"totals"`
	Items   []outlookItemJSON       `json:"items"`
}

// lastPayments is how many earlier payments an item shows.
const lastPayments = 3

// itemsView is what turns outlook rows into items for one caller.
type itemsView struct {
	see       sees
	accounts  map[banking.AccountID]income.AccountInfo
	accountOf map[string]banking.AccountID
	paid      map[string][]payments.Evidence
	suggested map[string][]matches.Match
}

func (v itemsView) payment(e payments.Evidence) outlookPaymentJSON {
	out := outlookPaymentJSON{Date: e.Date, Amount: e.Amount}
	if e.Bank != nil {
		out.Account = v.see.account(v.accounts, v.accountOf[e.Bank.TransactionID])
	}
	return out
}

func (v itemsView) item(it outlook.Item, today calendar.Date) outlookItemJSON {
	o := it.Occurrence
	out := outlookItemJSON{OccurrenceID: o.ID, CommitmentID: o.CommitmentID, Name: it.CommitmentName, Kind: it.CommitmentKind, DueDate: o.DueDate, State: stateUpcoming,
		PlannedFees: it.Fees, Amount: o.Amount, Paid: it.State.Paid, Outstanding: it.Outstanding, Payments: []outlookItemPaymentJSON{}, LastPayments: []outlookPaymentJSON{}}
	if it.Overdue {
		out.State = stateOverdue
	}
	if d, ok := outlook.PlannedDate(it.Row); ok {
		out.PlannedDate, out.PlanMissed = &d, it.Deferral.Missed(it.State, today)
	}
	for _, e := range it.Evidence {
		p := outlookItemPaymentJSON{State: "linked", Kind: e.Kind, ID: e.ID, Pending: e.Pending, outlookPaymentJSON: v.payment(e)}
		if e.Bank != nil {
			p.Text = v.see.text(e.Bank.Description)
		}
		out.Payments = append(out.Payments, p)
	}
	for _, m := range v.suggested[o.ID] {
		out.Payments = append(out.Payments, outlookItemPaymentJSON{State: "suggested", Kind: payments.EvidenceBankTransaction, ID: m.ID, Pending: m.Transaction.Pending(), Text: v.see.text(m.Transaction.Description),
			outlookPaymentJSON: outlookPaymentJSON{Date: m.Transaction.Date, Amount: m.Amount, Account: v.see.account(v.accounts, m.Transaction.AccountID)}})
	}
	slices.SortStableFunc(out.Payments, func(a, b outlookItemPaymentJSON) int { return a.Date.Compare(b.Date) })
	for _, e := range v.paid[o.CommitmentID] { // newest first
		p := v.payment(e)
		if out.LastAccount == nil {
			out.LastAccount = p.Account
		}
		if e.OccurrenceID != o.ID && len(out.LastPayments) < lastPayments {
			out.LastPayments = append(out.LastPayments, p)
		}
	}
	return out
}

// itemsView reads what the items of an outlook show beside its rows.
func (x incomes) itemsView(ctx context.Context, o outlook.Outlook, see sees) (itemsView, error) {
	v := itemsView{see: see, accountOf: map[string]banking.AccountID{}, paid: map[string][]payments.Evidence{}}
	var err error
	if v.suggested, err = x.suggested(ctx); err != nil {
		return v, err
	}
	var ids []banking.TransactionID
	for _, row := range o.Rows {
		for _, e := range row.Evidence {
			e.OccurrenceID = row.Occurrence.ID
			v.paid[row.Occurrence.CommitmentID] = append(v.paid[row.Occurrence.CommitmentID], e)
			if e.Bank != nil && e.Bank.TransactionID != "" {
				ids = append(ids, banking.TransactionID(e.Bank.TransactionID))
			}
		}
	}
	for _, es := range v.paid {
		slices.SortStableFunc(es, func(a, b payments.Evidence) int { return b.Date.Compare(a.Date) })
	}
	if !see.accounts || x.d.Income == nil {
		return v, nil
	}
	if v.accounts, err = x.d.Income.Accounts(ctx); err != nil {
		return v, err
	}
	if len(ids) == 0 {
		return v, nil
	}
	txs, err := x.d.BankFacts.TransactionsByID(ctx, ids)
	for _, t := range txs {
		v.accountOf[string(t.ID)] = t.AccountID
	}
	return v, err
}

func registerOutlookItems(s *Server, x incomes) {
	s.HandleAPI("GET "+OutlookItemsPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		out, err := x.items(w, r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if out != nil {
			w.Header().Set("Cache-Control", "no-store")
			WriteJSON(w, http.StatusOK, out)
		}
	}))
}

func (x incomes) items(w http.ResponseWriter, r *http.Request) (*outlookItemsJSON, error) {
	if err := onlyParameters(r, "through", "currency", "state", "bucket"); err != nil {
		return nil, err
	}
	q := r.URL.Query()
	req := outlook.Request{}
	if raw, ok := q["through"]; ok {
		m, err := calendar.ParseYearMonth(raw[0])
		if err != nil || len(raw) != 1 {
			return nil, Validation("through", "through must be given once, as a month such as 2026-12")
		}
		req.Through = m
	}
	cur, err := queryCurrency(r)
	if err != nil {
		return nil, err
	}
	state := q["state"]
	if len(state) > 1 || len(state) == 1 && state[0] != stateOverdue && state[0] != stateUpcoming {
		return nil, Validation("state", "state must be given once, as overdue or upcoming")
	}
	if raw, ok := q["bucket"]; ok {
		if len(raw) != 1 || !resource.ValidID(raw[0]) {
			return nil, Validation("bucket", "bucket must be given once, as a bucket identifier")
		}
		if !requireAlso(w, r, grantOrganisationRead) {
			return nil, nil
		}
		req.Bucket = raw[0]
	}
	o, err := x.outlook(r.Context()).Build(r.Context(), req)
	switch {
	case req.Bucket != "" && errors.Is(err, resource.ErrNotFound):
		return nil, Validation("bucket", "bucket does not exist")
	case errors.Is(err, outlook.ErrBeyondHorizon):
		return nil, Validation("through", fmt.Sprintf("through must be within %d months after the current month", occurrences.MaxMonthsAhead))
	case err != nil:
		return nil, err
	}
	view, err := x.itemsView(r.Context(), o, seesOf(r))
	if err != nil {
		return nil, err
	}
	out := &outlookItemsJSON{AsOf: o.AsOf, Through: o.Through, Totals: []outlookItemsTotalJSON{}, Items: []outlookItemJSON{}}
	for _, it := range o.Items() {
		j := view.item(it, o.AsOf)
		c := it.Outstanding.Currency()
		if !cur.IsZero() && c != cur || len(state) == 1 && j.State != state[0] {
			continue
		}
		out.Items = append(out.Items, j)
		n := slices.IndexFunc(out.Totals, func(t outlookItemsTotalJSON) bool { return t.Currency == c && t.State == j.State })
		if n < 0 {
			out.Totals = append(out.Totals, outlookItemsTotalJSON{Currency: c, State: j.State, Count: 1, Amount: it.Outstanding})
			continue
		}
		out.Totals[n].Count++
		if out.Totals[n].Amount, err = out.Totals[n].Amount.Add(it.Outstanding); err != nil {
			return nil, err
		}
	}
	slices.SortFunc(out.Totals, func(a, b outlookItemsTotalJSON) int {
		return cmp.Or(cmp.Compare(a.Currency.Code(), b.Currency.Code()), cmp.Compare(a.State, b.State))
	})
	return out, nil
}

type monthStretchJSON struct {
	Past bool `json:"past"`
	stretchJSON
	OccurrenceIDs []string `json:"occurrence_ids"`
}

type monthIncomeCurrencyJSON struct {
	Currency   money.Currency     `json:"currency"`
	Expected   money.Money        `json:"expected"`
	Arrived    money.Money        `json:"arrived"`
	ToCome     money.Money        `json:"to_come"`
	Late       money.Money        `json:"late"`
	NotChecked money.Money        `json:"not_checked"`
	Stretches  []monthStretchJSON `json:"stretches"`
}

type monthIncomeJSON struct {
	Notice     string                    `json:"notice"`
	Days       []incomeDayJSON           `json:"days"`
	Currencies []monthIncomeCurrencyJSON `json:"currencies"`
}

// month is the income of a month beside its commitments; nil for a caller
// without income:read.
func (x incomes) month(r *http.Request, sum monthview.Summary, today calendar.Date) (*monthIncomeJSON, error) {
	if x.d.Income == nil || !principalAllows(r, grantIncomeRead) {
		return nil, nil
	}
	ctx := r.Context()
	out := &monthIncomeJSON{Notice: estimate.Notice, Days: []incomeDayJSON{}, Currencies: []monthIncomeCurrencyJSON{}}
	svc, month := x.service(ctx), sum.Month
	from, err := month.First().AddDays(-income.AskDays)
	if err != nil {
		return nil, err
	}
	to, err := month.Last().AddDays(income.AskDays)
	if err != nil {
		return nil, err
	}
	snap, err := svc.Snapshot(ctx, from, to)
	if err != nil || len(snap.Incomes) == 0 {
		return out, err
	}
	see := seesOf(r)
	for _, d := range snap.Days {
		if d.Expected.YearMonth() == month {
			out.Days = append(out.Days, toIncomeDayJSON(snap, d, see))
		}
	}
	var est *estimate.Estimate
	if until, err := estimate.Until(month.Last(), today); err == nil {
		e, err := x.estimate(ctx).Build(ctx, estimate.Request{Until: until, Balances: see.accounts})
		if err != nil {
			return nil, err
		}
		est = &e
	}
	for _, l := range estimate.Month(month, today, sum, snap.Days, snap.State, est) {
		c := monthIncomeCurrencyJSON{Currency: l.Currency, Expected: l.Expected, Arrived: l.Arrived, ToCome: l.ToCome, Late: l.Late, NotChecked: l.NotChecked, Stretches: make([]monthStretchJSON, len(l.Stretches))}
		for i, s := range l.Stretches {
			c.Stretches[i] = monthStretchJSON{Past: s.Past, stretchJSON: toStretchJSON(s.Stretch), OccurrenceIDs: append([]string{}, s.Occurrences...)}
		}
		out.Currencies = append(out.Currencies, c)
	}
	return out, nil
}
