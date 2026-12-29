package httpapi

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/budgets"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/contracts"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
)

// Paths of the spending routes (task C, ADR-0124).
const (
	SpendingPath       = APIPrefix + "/spending"
	BudgetsPath        = APIPrefix + "/budgets"
	RecurringCostsPath = APIPrefix + "/recurring-costs"
	ContractSuffix     = "/{id}/contract"
	ProposalsPath      = APIPrefix + "/commitment-proposals"
)

// SpendingDeps is what the spending routes need.
type SpendingDeps struct {
	Query     spending.Service
	Budgets   budgets.Store
	Contracts contracts.Store
	Proposals proposals.Service
	// Texts reads the payments a proposal lists.
	Texts proposals.TextReader
}

func registerSpending(s *Server, d Deps, todayFn today) {
	// The routes are registered whatever the dependencies, as the others
	// are, so the API and its description never differ.
	var sd SpendingDeps
	if d.Spending != nil {
		sd = *d.Spending
	}
	registerSpendingQuery(s, sd, d.Banking, d.Merchants, d.Presentation, todayFn)
	registerBudgets(s, sd, todayFn)
	registerRecurringCosts(s, d, todayFn)
	registerContracts(s, sd, d, todayFn)
	registerProposals(s, sd, d.Merchants, todayFn)
}

// principalAllows reports whether the request's principal holds the grant.
func principalAllows(r *http.Request, g authz.Grant) bool {
	p, ok := authz.FromContext(r.Context())
	return ok && p.Allows(g)
}

func requireAlso(w http.ResponseWriter, r *http.Request, g authz.Grant) bool {
	if principalAllows(r, g) {
		return true
	}
	WriteError(w, r, Forbidden("this requires the "+g.String()+" grant"))
	return false
}

// look is how a category, label or merchant is named beside a figure.
type look struct {
	ID    string             `json:"id"`
	Name  string             `json:"name"`
	Color organisation.Color `json:"color,omitempty"`
	Icon  *string            `json:"icon,omitempty"`
	// LogoURL is Ledger's own address of a merchant's stored logo.
	LogoURL *string `json:"logo_url,omitempty"`
}

// definitionLooks reads every definition of a kind by ID.
func definitionLooks(ctx context.Context, st spending.OrganisationReader, k organisation.Kind) (map[string]organisation.Definition, error) {
	out, after := map[string]organisation.Definition{}, ""
	for {
		ds, err := st.ListDefinitions(ctx, k, organisation.ListFilter{After: after, Limit: MaxLimit})
		if err != nil {
			return nil, err
		}
		more := len(ds) > MaxLimit
		if more {
			ds = ds[:MaxLimit]
		}
		for _, d := range ds {
			out[d.ID] = d
		}
		if !more {
			return out, nil
		}
		after = ds[len(ds)-1].ID
	}
}

func lookOf(defs map[string]organisation.Definition, id string) *look {
	d, ok := defs[id]
	if !ok {
		return &look{ID: id, Name: id}
	}
	return &look{ID: id, Name: d.Name, Color: d.Color, Icon: d.Icon}
}

func merchantLook(ctx context.Context, st merchants.Store, id string) (*look, error) {
	es, ok := st.(interface {
		GetEntity(context.Context, string) (merchants.Entity, error)
	})
	if !ok {
		return &look{ID: id, Name: id}, nil
	}
	e, err := es.GetEntity(ctx, id)
	if err != nil {
		return nil, err
	}
	return &look{ID: id, Name: e.DisplayName}, nil
}

type amountsJSON struct {
	MoneyOut  money.Money  `json:"money_out"`
	MoneyBack money.Money  `json:"money_back"`
	Count     int          `json:"count"`
	Payments  int          `json:"payments"`
	Average   *money.Money `json:"average"`
}

func toAmountsJSON(a spending.Amounts) amountsJSON {
	return amountsJSON{MoneyOut: a.Out, MoneyBack: a.Back, Count: a.Count, Payments: a.Payments, Average: a.Average()}
}

type spendingMonthJSON struct {
	Month calendar.YearMonth `json:"month"`
	amountsJSON
}

func toMonthsJSON(ms []spending.Month) []spendingMonthJSON {
	out := make([]spendingMonthJSON, len(ms))
	for i, m := range ms {
		out[i] = spendingMonthJSON{Month: m.Month, amountsJSON: toAmountsJSON(m.Amounts)}
	}
	return out
}

type changeJSON struct {
	Direction string      `json:"direction"`
	Amount    money.Money `json:"amount"`
}

type spendingLineJSON struct {
	Category *look   `json:"category,omitempty"`
	Label    *look   `json:"label,omitempty"`
	Merchant *look   `json:"merchant,omitempty"`
	Kind     string  `json:"kind,omitempty"`
	ParentID *string `json:"parent_id"`
	amountsJSON
	Months []spendingMonthJSON `json:"months"`
	Usual  *money.Money        `json:"usual"`
	Change *changeJSON         `json:"change"`
}

func toLineJSON(l spending.Line) spendingLineJSON {
	out := spendingLineJSON{ParentID: strPtr(l.ParentID), amountsJSON: toAmountsJSON(l.Amounts), Months: toMonthsJSON(l.Months), Usual: l.Usual}
	if c := l.AgainstUsual; c != nil {
		out.Change = &changeJSON{Direction: c.Direction, Amount: c.Amount}
	}
	return out
}

type spendingDayJSON struct {
	Date     calendar.Date `json:"date"`
	MoneyOut money.Money   `json:"money_out"`
	Total    money.Money   `json:"total"`
}

func toDaysJSON(ds []spending.Day) []spendingDayJSON {
	out := make([]spendingDayJSON, len(ds))
	for i, d := range ds {
		out[i] = spendingDayJSON{Date: d.Date, MoneyOut: d.Out, Total: d.Total}
	}
	return out
}

type spendingPreviousJSON struct {
	Month     calendar.YearMonth `json:"month"`
	MoneyOut  money.Money        `json:"money_out"`
	ToSameDay money.Money        `json:"to_same_day"`
	Change    changeJSON         `json:"change"`
	Days      []spendingDayJSON  `json:"days"`
}

// spendingOwnJSON is what was left out as own transfers, with the part of it
// the assistant's kind left out.
type spendingOwnJSON struct {
	spendingLeftJSON
	ByAssistant spendingLeftJSON `json:"by_assistant"`
}

type spendingLeftJSON struct {
	MoneyOut  money.Money `json:"money_out"`
	MoneyBack money.Money `json:"money_back"`
	Count     int         `json:"count"`
}

func toLeftJSON(a spending.Amounts) spendingLeftJSON {
	return spendingLeftJSON{MoneyOut: a.Out, MoneyBack: a.Back, Count: a.Count}
}

type spendingCurrencyJSON struct {
	Currency money.Currency `json:"currency"`
	amountsJSON
	Months               []spendingMonthJSON   `json:"months"`
	Lines                []spendingLineJSON    `json:"lines"`
	Uncategorised        spendingLineJSON      `json:"uncategorised"`
	SetApart             []spendingLineJSON    `json:"set_apart"`
	PossibleOwnTransfers int                   `json:"possible_own_transfers"`
	OwnTransfersLeftOut  spendingOwnJSON       `json:"own_transfers_left_out"`
	Days                 []spendingDayJSON     `json:"days,omitempty"`
	Previous             *spendingPreviousJSON `json:"previous,omitempty"`
}

type spendingCoverageJSON struct {
	HistoryFrom              *calendar.Date `json:"history_from"`
	Accounts                 int            `json:"accounts"`
	StaleAccounts            int            `json:"stale_accounts"`
	AccountsWithShortHistory int            `json:"accounts_with_short_history"`
}

type spendingJSON struct {
	From        calendar.YearMonth     `json:"from"`
	To          calendar.YearMonth     `json:"to"`
	Through     calendar.Date          `json:"through"`
	GroupBy     spending.GroupBy       `json:"group_by"`
	Overlapping bool                   `json:"overlapping"`
	Currencies  []spendingCurrencyJSON `json:"currencies"`
	Coverage    spendingCoverageJSON   `json:"coverage"`
	Notice      string                 `json:"notice"`
}

// parseSpendingQuery reads the parameters of GET /spending.
func parseSpendingQuery(r *http.Request, today calendar.Date) (spending.Query, error) {
	q := spending.Query{From: today.YearMonth(), To: today.YearMonth(), GroupBy: spending.ByCategory}
	values := r.URL.Query()
	for k, v := range values {
		if !slices.Contains([]string{"from", "to", "group_by", "account_id", "currency", "category_id", "label_id", "merchant_id"}, k) {
			return q, Validation(k, "unknown parameter "+k+"; spending takes from, to, group_by, account_id, currency, category_id, label_id and merchant_id")
		}
		if k != "account_id" && len(v) != 1 {
			return q, Validation(k, k+" may be given once")
		}
	}
	month := func(name string, dst *calendar.YearMonth) error {
		if !values.Has(name) {
			return nil
		}
		m, err := calendar.ParseYearMonth(values.Get(name))
		if err != nil {
			return Validation(name, name+" must be a month such as 2026-11")
		}
		*dst = m
		return nil
	}
	if err := month("to", &q.To); err != nil {
		return q, err
	}
	q.From = q.To
	if err := month("from", &q.From); err != nil {
		return q, err
	}
	if values.Has("group_by") {
		if q.GroupBy = spending.GroupBy(values.Get("group_by")); !q.GroupBy.Valid() {
			return q, Validation("group_by", "group_by must be category, label or merchant")
		}
	}
	for _, id := range values["account_id"] {
		if !resource.ValidID(id) {
			return q, Validation("account_id", "account_id must be an identifier")
		}
		q.AccountIDs = append(q.AccountIDs, banking.AccountID(id))
	}
	for name, dst := range map[string]*string{"category_id": &q.CategoryID, "label_id": &q.LabelID, "merchant_id": &q.MerchantID} {
		if !values.Has(name) {
			continue
		}
		if v := values.Get(name); v != spending.Without && !resource.ValidID(v) {
			return q, Validation(name, name+" must be an identifier or none")
		}
		*dst = values.Get(name)
	}
	if values.Has("currency") {
		c, err := money.ParseCurrency(values.Get("currency"))
		if err != nil {
			return q, Validation("currency", "currency must be three upper-case letters")
		}
		q.Currency = c
	}
	switch err := q.Check(today); {
	case errors.Is(err, spending.ErrFutureMonth):
		return q, Validation("to", "to must not be after the current month, "+today.YearMonth().String())
	case err != nil:
		return q, Validation("from", spending.ErrSpan.Error())
	}
	return q, nil
}

func registerSpendingQuery(s *Server, d SpendingDeps, banks *bankconnect.Service, ms merchants.Store, pres presentation.Store, todayFn today) {
	s.HandleAPI("GET "+SpendingPath, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !requireAlso(w, r, grantOrganisationRead) {
			return
		}
		t, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		q, err := parseSpendingQuery(r, t)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if (q.GroupBy == spending.ByMerchant || q.MerchantID != "") && !requireAlso(w, r, grantMerchantsRead) {
			return
		}
		out, err := spendingBody(r.Context(), d.Query, banks, ms, q, t)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if q.GroupBy == spending.ByMerchant && pres != nil {
			if err := merchantLogos(r.Context(), pres, out); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, out)
	}))
}

// merchantLogos puts the stored logos on the merchant lines, in one read.
func merchantLogos(ctx context.Context, pres presentation.Store, out spendingJSON) error {
	var lines []*look
	var ids []string
	for _, c := range out.Currencies {
		for _, l := range c.Lines {
			if l.Merchant != nil {
				lines, ids = append(lines, l.Merchant), append(ids, l.Merchant.ID)
			}
		}
	}
	versions, err := pres.LogoVersions(ctx, ids)
	if err != nil {
		return err
	}
	for _, l := range lines {
		l.LogoURL = logoURL(l.ID, versions[l.ID])
	}
	return nil
}

func spendingBody(ctx context.Context, query spending.Service, banks *bankconnect.Service, ms merchants.Store, q spending.Query, t calendar.Date) (spendingJSON, error) {
	res, err := query.Spending(ctx, q, t)
	if err != nil {
		return spendingJSON{}, err
	}
	out := spendingJSON{From: res.From, To: res.To, Through: res.Through, GroupBy: res.GroupBy, Overlapping: res.Overlapping,
		Currencies: []spendingCurrencyJSON{}, Coverage: spendingCoverageJSON{AccountsWithShortHistory: res.ShortHistory}, Notice: spending.Notice}
	if !res.HistoryFrom.IsZero() {
		out.Coverage.HistoryFrom = &res.HistoryFrom
	}
	if banks != nil {
		views, err := banks.List(ctx)
		if err != nil {
			return spendingJSON{}, err
		}
		for _, v := range views {
			for _, a := range v.Accounts {
				if len(q.AccountIDs) > 0 && !slices.Contains(q.AccountIDs, a.Account.ID) {
					continue
				}
				out.Coverage.Accounts++
				if a.Freshness.Stale {
					out.Coverage.StaleAccounts++
				}
			}
		}
	}
	var defs map[string]organisation.Definition
	if q.GroupBy != spending.ByMerchant {
		kind := organisation.KindCategory
		if q.GroupBy == spending.ByLabel {
			kind = organisation.KindLabel
		}
		if defs, err = definitionLooks(ctx, query.Organisation, kind); err != nil {
			return spendingJSON{}, err
		}
	}
	for _, c := range res.Currencies {
		cj := spendingCurrencyJSON{Currency: c.Currency, amountsJSON: toAmountsJSON(c.Total), Months: toMonthsJSON(c.Months),
			Lines: make([]spendingLineJSON, len(c.Lines)), Uncategorised: toLineJSON(c.None), SetApart: []spendingLineJSON{},
			PossibleOwnTransfers: c.PossibleOwnTransfers,
			OwnTransfersLeftOut:  spendingOwnJSON{spendingLeftJSON: toLeftJSON(c.LeftOut), ByAssistant: toLeftJSON(c.LeftOutByAssistant)}}
		for i, l := range c.Lines {
			lj := toLineJSON(l)
			switch q.GroupBy {
			case spending.ByCategory:
				lj.Category = lookOf(defs, l.Key)
			case spending.ByLabel:
				lj.Label = lookOf(defs, l.Key)
			default:
				if lj.Merchant, err = merchantLook(ctx, ms, l.Key); err != nil {
					return spendingJSON{}, err
				}
			}
			cj.Lines[i] = lj
		}
		for _, l := range c.SetApart {
			lj := toLineJSON(l)
			lj.Kind = l.Key
			cj.SetApart = append(cj.SetApart, lj)
		}
		if c.Previous != nil {
			cj.Days = toDaysJSON(c.Days)
			cj.Previous = &spendingPreviousJSON{Month: c.Previous.Month, MoneyOut: c.Previous.Out, ToSameDay: c.Previous.ToSameDay, Change: changeJSON{Direction: c.Previous.Change.Direction, Amount: c.Previous.Change.Amount}, Days: toDaysJSON(c.Previous.Days)}
		}
		out.Currencies = append(out.Currencies, cj)
	}
	return out, nil
}
