package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/budgets"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
)

type budgetAmountJSON struct {
	FromMonth calendar.YearMonth `json:"from_month"`
	Amount    *money.Money       `json:"amount"`
}

type budgetStandingJSON struct {
	Used       money.Money   `json:"used"`
	Left       money.Money   `json:"left"`
	State      budgets.State `json:"state"`
	DaysPassed int           `json:"days_passed"`
	Days       int           `json:"days"`
}

type budgetJSON struct {
	ID       string             `json:"id"`
	Category *look              `json:"category"`
	Label    *look              `json:"label"`
	Currency money.Currency     `json:"currency"`
	Amounts  []budgetAmountJSON `json:"amounts"`
	Notify   bool               `json:"notify"`
	// Month, Amount and Standing describe the month asked for.
	Month    calendar.YearMonth  `json:"month"`
	Amount   *money.Money        `json:"amount"`
	Standing *budgetStandingJSON `json:"standing"`
	// Average is what was used in an average month of the six before.
	Average   *money.Money `json:"average_used"`
	Version   int64        `json:"version"`
	CreatedAt time.Time    `json:"created_at"`
	UpdatedAt time.Time    `json:"updated_at"`
}

type budgetTotalJSON struct {
	Currency money.Currency `json:"currency"`
	Amount   money.Money    `json:"amount"`
	Used     money.Money    `json:"used"`
	Left     money.Money    `json:"left"`
}

type budgetsJSON struct {
	Month      calendar.YearMonth `json:"month"`
	Items      []budgetJSON       `json:"items"`
	NextCursor *string            `json:"next_cursor"`
	// Totals add up the category budgets that are inside no other budgeted
	// category, so nothing counts twice; labels overlap and are left out.
	Totals []budgetTotalJSON `json:"totals"`
	Notice string            `json:"notice"`
}

// budgetUse is the spending budgets of one month are judged against.
type budgetUse struct {
	month      calendar.YearMonth
	today      calendar.Date
	byCategory spending.Result
	byLabel    spending.Result
}

// averageMonths is how many months before the asked one the average covers.
const averageMonths = 6

func readBudgetUse(ctx context.Context, q spending.Service, m calendar.YearMonth, today calendar.Date) (*budgetUse, error) {
	from, err := m.AddMonths(-averageMonths)
	if err != nil {
		return nil, err
	}
	u := &budgetUse{month: m, today: today}
	if u.byCategory, err = q.Spending(ctx, spending.Query{From: from, To: m, GroupBy: spending.ByCategory}, today); err != nil {
		return nil, err
	}
	u.byLabel, err = q.Spending(ctx, spending.Query{From: from, To: m, GroupBy: spending.ByLabel}, today)
	return u, err
}

// months returns the target's months of spending in a currency, nil when
// nothing was spent or received on it.
func (u *budgetUse) months(t budgets.Target, cur money.Currency) []spending.Month {
	res, key := u.byCategory, t.CategoryID
	if t.LabelID != "" {
		res, key = u.byLabel, t.LabelID
	}
	for _, c := range res.Currencies {
		if c.Currency != cur {
			continue
		}
		for _, l := range c.Lines {
			if l.Key == key {
				return l.Months
			}
		}
	}
	return nil
}

// judge fills in the standing and the average of a budget.
func (u *budgetUse) judge(b budgets.Budget, out *budgetJSON) error {
	digits, ok := b.Currency.MinorUnits()
	if !ok {
		digits = 0
	}
	zero, err := money.Zero(b.Currency, digits)
	if err != nil {
		return err
	}
	months := u.months(b.Target, b.Currency)
	used, sum, n := zero, zero, 0
	for _, m := range months {
		if m.Month == u.month {
			used = m.Net()
		}
	}
	history := u.byCategory.HistoryFrom
	for m := u.byCategory.From; !history.IsZero() && m.Compare(u.month) < 0; {
		if !m.Last().Before(history) {
			n++
			for _, x := range months {
				if x.Month == m {
					if sum, err = sum.Add(x.Net()); err != nil {
						return err
					}
				}
			}
		}
		if m, err = m.AddMonths(1); err != nil {
			return err
		}
	}
	if n > 0 {
		avg := sum.Average(n)
		out.Average = &avg
	}
	amount, ok := b.In(u.month)
	if !ok {
		return nil
	}
	st, err := budgets.Stand(amount, used, u.month, u.today)
	if err != nil {
		return err
	}
	out.Standing = &budgetStandingJSON{Used: st.Used, Left: st.Left, State: st.State, DaysPassed: st.Passed, Days: st.Days}
	return nil
}

type budgetLooks struct {
	categories, labels map[string]organisation.Definition
}

func readBudgetLooks(ctx context.Context, st spending.OrganisationReader) (budgetLooks, error) {
	c, err := definitionLooks(ctx, st, organisation.KindCategory)
	if err != nil {
		return budgetLooks{}, err
	}
	l, err := definitionLooks(ctx, st, organisation.KindLabel)
	return budgetLooks{categories: c, labels: l}, err
}

func toBudgetJSON(b budgets.Budget, looks budgetLooks, m calendar.YearMonth, use *budgetUse) (budgetJSON, error) {
	out := budgetJSON{ID: b.ID, Currency: b.Currency, Notify: b.Notify, Month: m, Amounts: []budgetAmountJSON{}, Version: b.Version, CreatedAt: b.CreatedAt.UTC(), UpdatedAt: b.UpdatedAt.UTC()}
	if b.CategoryID != "" {
		out.Category = lookOf(looks.categories, b.CategoryID)
	} else {
		out.Label = lookOf(looks.labels, b.LabelID)
	}
	for _, a := range b.Amounts {
		aj := budgetAmountJSON{FromMonth: a.From}
		if a.Amount.IsValid() {
			aj.Amount = &a.Amount
		}
		out.Amounts = append(out.Amounts, aj)
	}
	if a, ok := b.In(m); ok {
		out.Amount = &a
	}
	if use == nil {
		return out, nil
	}
	return out, use.judge(b, &out)
}

func budgetTotals(items []budgets.Budget, looks budgetLooks, use *budgetUse) ([]budgetTotalJSON, error) {
	out := []budgetTotalJSON{}
	if use == nil {
		return out, nil
	}
	budgeted := map[string]bool{}
	for _, b := range items {
		if _, ok := b.In(use.month); ok && b.CategoryID != "" {
			budgeted[b.Currency.Code()+b.CategoryID] = true
		}
	}
	inside := func(b budgets.Budget) bool {
		seen := map[string]bool{}
		for d := looks.categories[b.CategoryID]; d.ParentID != nil && !seen[*d.ParentID]; d = looks.categories[*d.ParentID] {
			if budgeted[b.Currency.Code()+*d.ParentID] {
				return true
			}
			seen[*d.ParentID] = true
		}
		return false
	}
	index := map[money.Currency]int{}
	for _, b := range items {
		if b.CategoryID == "" || inside(b) {
			continue
		}
		var j budgetJSON
		if err := use.judge(b, &j); err != nil {
			return nil, err
		}
		if j.Standing == nil {
			continue
		}
		amount, _ := b.In(use.month)
		i, ok := index[b.Currency]
		if !ok {
			index[b.Currency] = len(out)
			out = append(out, budgetTotalJSON{Currency: b.Currency, Amount: amount, Used: j.Standing.Used, Left: j.Standing.Left})
			continue
		}
		t := &out[i]
		var err error
		if t.Amount, err = t.Amount.Add(amount); err != nil {
			return nil, err
		}
		if t.Used, err = t.Used.Add(j.Standing.Used); err != nil {
			return nil, err
		}
		if t.Left, err = t.Left.Add(j.Standing.Left); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func budgetError(err error) error {
	var ve *commitments.ValidationError
	switch {
	case errors.As(err, &ve) && len(ve.Errors) > 0:
		return fieldErrors(ve.Errors)
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such budget")
	case errors.Is(err, budgets.ErrExists):
		return Conflict(budgets.ErrExists.Error())
	case errors.Is(err, budgets.ErrUnknownTarget):
		return Validation("category_id", budgets.ErrUnknownTarget.Error())
	case errors.Is(err, budgets.ErrCurrency):
		return Validation("amount.currency", budgets.ErrCurrency.Error())
	}
	return err
}

var budgetsListSpec = ListSpec{Filters: map[string]FilterSpec{
	"month": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if _, err := calendar.ParseYearMonth(v); err != nil {
			return errors.New("month must be a month such as 2026-11")
		}
		return nil
	}},
}}

// budgetBody is what a create or a change may carry.
type budgetBody struct {
	CategoryID *string         `json:"category_id"`
	LabelID    *string         `json:"label_id"`
	FromMonth  *string         `json:"from_month"`
	Amount     json.RawMessage `json:"amount"`
	Version    *int64          `json:"version"`
	Notify     *bool           `json:"notify"`
}

// terms decodes the amount (the zero Money for null) and the month it applies
// from, which defaults to the current one.
func (b budgetBody) terms(today calendar.Date) (calendar.YearMonth, money.Money, []commitments.FieldError) {
	var errs []commitments.FieldError
	fail := func(_, field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	from := today.YearMonth()
	if b.FromMonth != nil {
		m, err := calendar.ParseYearMonth(*b.FromMonth)
		if err != nil {
			fail("", "from_month", "from_month must be a month such as 2026-11")
		}
		from = m
	}
	var amount money.Money
	switch {
	case b.Amount == nil:
		fail("", "amount", "amount is required")
	case !isJSONNull(b.Amount):
		amount = decodeMoney("amount", b.Amount, fail)
	}
	return from, amount, errs
}

func registerBudgets(s *Server, d SpendingDeps, todayFn today) {
	item := BudgetsPath + "/{id}"
	// view builds a budget as the current month sees it; use is left out
	// without the grant to read the bank's transactions.
	view := func(r *http.Request, b budgets.Budget, m calendar.YearMonth, t calendar.Date) (budgetJSON, error) {
		looks, err := readBudgetLooks(r.Context(), d.Query.Organisation)
		if err != nil {
			return budgetJSON{}, err
		}
		var use *budgetUse
		if principalAllows(r, grantConnectionsRead) && m.Compare(t.YearMonth()) <= 0 {
			if use, err = readBudgetUse(r.Context(), d.Query, m, t); err != nil {
				return budgetJSON{}, err
			}
		}
		return toBudgetJSON(b, looks, m, use)
	}
	write := func(w http.ResponseWriter, r *http.Request, status int, b budgets.Budget, t calendar.Date) {
		out, err := view(r, b, t.YearMonth(), t)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		SetVersion(w, b.Version)
		WriteJSON(w, status, out)
	}
	// current answers a stale version with the budget as it is now.
	current := func(w http.ResponseWriter, r *http.Request, id string, t calendar.Date, err error) {
		var vc *resource.VersionConflictError
		if !errors.As(err, &vc) {
			WriteError(w, r, budgetError(err))
			return
		}
		b, err := d.Budgets.Get(r.Context(), id)
		if err != nil {
			WriteError(w, r, budgetError(err))
			return
		}
		out, err := view(r, b, t.YearMonth(), t)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		WriteError(w, r, VersionConflict(b.Version, out))
	}
	withToday := func(fn func(http.ResponseWriter, *http.Request, calendar.Date)) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t, err := todayFn(r.Context())
			if err != nil {
				WriteError(w, r, Internal(err))
				return
			}
			fn(w, r, t)
		})
	}

	s.HandleAPI("GET "+BudgetsPath, Requires(grantOrganisationRead), withToday(func(w http.ResponseWriter, r *http.Request, t calendar.Date) {
		q, err := ParseList(r, budgetsListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		m := t.YearMonth()
		if v := q.Filter("month", OpEq); len(v) == 1 {
			m, _ = calendar.ParseYearMonth(v[0]) // checked by the spec
		}
		all, err := d.Budgets.List(r.Context())
		if err != nil {
			WriteError(w, r, err)
			return
		}
		looks, err := readBudgetLooks(r.Context(), d.Query.Organisation)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var use *budgetUse
		if principalAllows(r, grantConnectionsRead) && m.Compare(t.YearMonth()) <= 0 {
			if use, err = readBudgetUse(r.Context(), d.Query, m, t); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		var page []budgetJSON
		for _, b := range all {
			if b.ID <= q.After || len(page) > q.Limit {
				continue
			}
			j, err := toBudgetJSON(b, looks, m, use)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			page = append(page, j)
		}
		totals, err := budgetTotals(all, looks, use)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		p := NewPage(page, q, func(b budgetJSON) string { return b.ID })
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, budgetsJSON{Month: m, Items: p.Items, NextCursor: p.NextCursor, Totals: totals, Notice: budgets.Notice})
	}))

	s.HandleAPI("POST "+BudgetsPath, Requires(grantOrganisationWrite), withToday(func(w http.ResponseWriter, r *http.Request, t calendar.Date) {
		var body budgetBody
		if err := DecodeJSON(r, &body); err != nil {
			WriteError(w, r, err)
			return
		}
		from, amount, errs := body.terms(t)
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		n := budgets.New{From: from, Amount: amount, Notify: body.Notify}
		if body.CategoryID != nil {
			n.CategoryID = *body.CategoryID
		}
		if body.LabelID != nil {
			n.LabelID = *body.LabelID
		}
		b, err := d.Budgets.Create(r.Context(), matchActor(r), n)
		if err != nil {
			WriteError(w, r, budgetError(err))
			return
		}
		w.Header().Set("Location", BudgetsPath+"/"+b.ID)
		write(w, r, http.StatusCreated, b, t)
	}))

	s.HandleAPI("GET "+item, Requires(grantOrganisationRead), withToday(func(w http.ResponseWriter, r *http.Request, t calendar.Date) {
		b, err := d.Budgets.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, budgetError(err))
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		write(w, r, http.StatusOK, b, t)
	}))

	s.HandleAPI("PATCH "+item, Requires(grantOrganisationWrite), withToday(func(w http.ResponseWriter, r *http.Request, t calendar.Date) {
		var body budgetBody
		if err := DecodeJSON(r, &body); err != nil {
			WriteError(w, r, err)
			return
		}
		if body.CategoryID != nil || body.LabelID != nil {
			WriteError(w, r, Validation("category_id", "what a budget is for cannot change; make another budget"))
			return
		}
		from, amount, errs := body.terms(t)
		if len(errs) == 0 && amount.IsValid() {
			errs = budgets.ValidateAmount(amount, amount.Currency())
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		expected, err := ExpectedVersion(r, body.Version)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		b, err := d.Budgets.SetAmount(r.Context(), matchActor(r), r.PathValue("id"), expected, from, amount, body.Notify)
		if err != nil {
			current(w, r, r.PathValue("id"), t, err)
			return
		}
		write(w, r, http.StatusOK, b, t)
	}))

	s.HandleAPI("DELETE "+item, Requires(grantOrganisationWrite), withToday(func(w http.ResponseWriter, r *http.Request, t calendar.Date) {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if err := d.Budgets.Delete(r.Context(), matchActor(r), r.PathValue("id"), expected); err != nil {
			current(w, r, r.PathValue("id"), t, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
