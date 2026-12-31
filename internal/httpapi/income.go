package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Expected income (ADR-0126) and the income a commitment is paid from
// (ADR-0127).
const (
	ExpectedIncomesPath      = APIPrefix + "/expected-incomes"
	ExpectedIncomeDaysPath   = APIPrefix + "/expected-income-days"
	ExpectedIncomeOffersPath = APIPrefix + "/expected-income-offers"
)

var (
	grantIncomeRead  = authz.G(authz.ResourceIncome, authz.ActionRead)
	grantIncomeWrite = authz.G(authz.ResourceIncome, authz.ActionWrite)
)

const (
	// incomeRangeDays and incomeMonthsAhead bound a list of days.
	incomeRangeDays   = 366
	incomeMonthsAhead = 12
	// questionDays is how far back a payment still waits for an answer, as
	// long as the estimate lists an income that did not come.
	questionDays = 62
)

// incomes serves the income routes and what the outlook, the month and the
// attention say about income.
type incomes struct {
	d      Deps
	today  today
	ol     outlook.Service
	months monthview.Service
}

// service is the income service for one request, with its reporting day.
func (x incomes) service(ctx context.Context) income.Service {
	svc := *x.d.Income
	svc.Today = func() (calendar.Date, error) { return x.today(ctx) }
	return svc
}

type incomeScheduleJSON struct {
	Kind    income.ScheduleKind `json:"kind"`
	Every   int                 `json:"every"`
	Day     *int                `json:"day"`
	Weekend income.Weekend      `json:"weekend"`
}

// incomeFieldsJSON is what the person writes.
type incomeFieldsJSON struct {
	Name          string             `json:"name"`
	Amount        money.Money        `json:"amount"`
	AmountKind    income.AmountKind  `json:"amount_kind"`
	AccountID     *banking.AccountID `json:"account_id"`
	Schedule      incomeScheduleJSON `json:"schedule"`
	StartDate     calendar.Date      `json:"start_date"`
	EndDate       *calendar.Date     `json:"end_date"`
	PayerKey      *string            `json:"payer_key"`
	StartsStretch bool               `json:"starts_stretch"`
	Notes         *string            `json:"notes"`
}

type incomeAccountJSON struct {
	ID          banking.AccountID `json:"id"`
	Name        string            `json:"name"`
	Institution string            `json:"institution"`
}

type incomeDayRefJSON struct {
	IncomeID  string        `json:"income_id"`
	Scheduled calendar.Date `json:"scheduled_date"`
	Expected  calendar.Date `json:"expected_date"`
}

type incomeJSON struct {
	ID string `json:"id"`
	incomeFieldsJSON
	Account   *incomeAccountJSON  `json:"account"`
	PayerName *string             `json:"payer_name"`
	Next      *incomeDayRefJSON   `json:"next"`
	Version   int64               `json:"version"`
	CreatedAt time.Time           `json:"created_at"`
	UpdatedAt time.Time           `json:"updated_at"`
	Split     *incomeSplitRefJSON `json:"split,omitempty"`
}

type incomeArrivalJSON struct {
	TransactionID *banking.TransactionID `json:"transaction_id"`
	State         income.LinkState       `json:"state"`
	Origin        income.Origin          `json:"origin"`
	Amount        money.Money            `json:"amount"`
	Date          calendar.Date          `json:"date"`
	Text          *string                `json:"text"`
	Counts        bool                   `json:"counts"`
}

type incomeQuestionJSON struct {
	TransactionID banking.TransactionID `json:"transaction_id"`
	Amount        money.Money           `json:"amount"`
	Date          calendar.Date         `json:"date"`
	Text          *string               `json:"text"`
	Pending       bool                  `json:"pending"`
	KnownPayer    bool                  `json:"known_payer"`
}

type incomeDayJSON struct {
	IncomeID   string               `json:"income_id"`
	Name       string               `json:"name"`
	Scheduled  calendar.Date        `json:"scheduled_date"`
	Expected   calendar.Date        `json:"expected_date"`
	Amount     money.Money          `json:"amount"`
	AmountKind income.AmountKind    `json:"amount_kind"`
	AccountID  *banking.AccountID   `json:"account_id"`
	Account    *incomeAccountJSON   `json:"account"`
	State      income.State         `json:"state"`
	DaysLate   int                  `json:"days_late"`
	Decision   *income.Decision     `json:"decision"`
	Arrived    money.Money          `json:"arrived"`
	Remaining  money.Money          `json:"remaining"`
	Difference *money.Money         `json:"difference"`
	Arrivals   []incomeArrivalJSON  `json:"arrivals"`
	Questions  []incomeQuestionJSON `json:"questions"`
	Version    int64                `json:"version"`
	Split      *incomeSplitRefJSON  `json:"split,omitempty"`
}

type incomeDaysJSON struct {
	AsOf  calendar.Date   `json:"as_of"`
	From  calendar.Date   `json:"from"`
	To    calendar.Date   `json:"to"`
	Items []incomeDayJSON `json:"items"`
}

type incomeOfferPaymentJSON struct {
	TransactionID banking.TransactionID `json:"transaction_id"`
	Date          calendar.Date         `json:"date"`
	Amount        money.Money           `json:"amount"`
}

type incomeOfferJSON struct {
	Key       string                   `json:"key"`
	PayerName string                   `json:"payer_name"`
	Account   *incomeAccountJSON       `json:"account"`
	Payments  []incomeOfferPaymentJSON `json:"payments"`
	NextDate  calendar.Date            `json:"next_date"`
	Draft     *incomeFieldsJSON        `json:"draft"`
	Split     *incomeSplitDraftJSON    `json:"split_draft,omitempty"`
}

type incomeOffersJSON struct {
	Items []incomeOfferJSON `json:"items"`
}

type paidFromJSON struct {
	Scope      string         `json:"scope"`
	IncomeID   *string        `json:"income_id"`
	IncomeName *string        `json:"income_name"`
	Pick       *income.Pick   `json:"pick"`
	Scheduled  *calendar.Date `json:"scheduled_date"`
}

func toPaidFromJSON(c income.Choice) *paidFromJSON {
	out := &paidFromJSON{Scope: "every_time", IncomeID: strPtr(c.IncomeID), IncomeName: strPtr(c.IncomeName), Scheduled: datePtr(c.Scheduled)}
	if c.Once {
		out.Scope = "once"
	} else {
		out.Pick = &c.Pick
	}
	return out
}

// sees is what the caller may see beside the income itself.
type sees struct{ accounts, bankText bool }

func seesOf(r *http.Request) sees {
	return sees{accounts: principalAllows(r, grantConnectionsRead), bankText: principalAllows(r, grantBankingRead)}
}

// text returns bank text for a caller that may read it.
func (s sees) text(t string) *string {
	if !s.bankText {
		return nil
	}
	return strPtr(t)
}

// account names an account for a caller that may read accounts.
func (s sees) account(by map[banking.AccountID]income.AccountInfo, id banking.AccountID) *incomeAccountJSON {
	a, ok := by[id]
	if !s.accounts || !ok {
		return nil
	}
	return &incomeAccountJSON{ID: id, Name: a.Name, Institution: a.Institution}
}

func accountPtr(id banking.AccountID) *banking.AccountID {
	if id == "" {
		return nil
	}
	return &id
}

func toIncomeFieldsJSON(f income.Fields) incomeFieldsJSON {
	out := incomeFieldsJSON{Name: f.Name, Amount: f.Amount, AmountKind: f.Kind, AccountID: accountPtr(f.AccountID), StartDate: f.Start, EndDate: datePtr(f.End),
		Schedule: toIncomeScheduleJSON(f.Schedule), PayerKey: strPtr(f.PayerKey), StartsStretch: f.StartsStretch, Notes: strPtr(f.Notes)}
	return out
}

func toIncomeScheduleJSON(s income.Schedule) incomeScheduleJSON {
	out := incomeScheduleJSON{Kind: s.Kind, Every: s.Every, Weekend: s.Weekend}
	if s.Day != 0 {
		out.Day = &s.Day
	}
	return out
}

func toIncomeDayJSON(snap income.Snapshot, d income.Day, see sees) incomeDayJSON {
	out := incomeDayJSON{IncomeID: d.IncomeID, Name: d.Name, Scheduled: d.Scheduled, Expected: d.Expected, Amount: d.Amount, AmountKind: d.Kind,
		AccountID: accountPtr(d.AccountID), Account: see.account(snap.Accounts, d.AccountID), State: snap.State(d), DaysLate: d.DaysLate(snap.Today),
		Arrived: d.Arrived(), Remaining: d.Remaining(), Difference: d.Difference(), Arrivals: make([]incomeArrivalJSON, len(d.Arrivals)), Questions: make([]incomeQuestionJSON, len(d.Questions)), Version: d.Version, Split: toSplitRef(d.Split)}
	if d.Decision != "" {
		out.Decision = &d.Decision
	}
	for i, a := range d.Arrivals {
		out.Arrivals[i] = incomeArrivalJSON{State: a.State, Origin: a.Origin, Amount: a.Amount, Date: a.Date, Text: see.text(a.Text), Counts: a.Counts}
		if a.TransactionID != "" {
			out.Arrivals[i].TransactionID = &a.TransactionID
		}
	}
	for i, q := range d.Questions {
		out.Questions[i] = incomeQuestionJSON{TransactionID: q.ID, Amount: q.Amount, Date: q.Date, Text: see.text(q.Text), Pending: q.Pending, KnownPayer: q.KnownPayer}
	}
	return out
}

// incomeError maps the income package's errors to API errors.
func incomeError(err error) error {
	var ve *commitments.ValidationError
	switch {
	case errors.As(err, &ve) && len(ve.Errors) > 0:
		return fieldErrors(ve.Errors)
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such expected income")
	case errors.Is(err, income.ErrNoDay):
		return NotFound(income.ErrNoDay.Error())
	case errors.Is(err, income.ErrUnknownAccount):
		return Validation("account_id", income.ErrUnknownAccount.Error())
	case errors.Is(err, income.ErrNotIncome):
		return Validation("transaction_id", income.ErrNotIncome.Error())
	case errors.Is(err, income.ErrOwnTransfer):
		return Validation("transaction_id", income.ErrOwnTransfer.Error())
	case errors.Is(err, income.ErrLinkedElsewhere):
		return Conflict(income.ErrLinkedElsewhere.Error())
	case errors.Is(err, income.ErrPart):
		return Conflict(income.ErrPart.Error())
	}
	return err
}

var incomeMembers = []string{"name", "amount", "amount_kind", "account_id", "schedule", "start_date", "end_date", "payer_key", "starts_stretch", "notes"}

// incomeErrors collects what is wrong with a body.
type incomeErrors struct {
	errs []commitments.FieldError
	bad  map[string]bool
}

func (e *incomeErrors) fail(member, field, msg string) {
	if e.bad == nil {
		e.bad = map[string]bool{}
	}
	e.bad[member] = true
	e.errs = append(e.errs, commitments.FieldError{Field: field, Message: msg})
}

// check adds what a validation found about members that could be read.
func (e *incomeErrors) check(found []commitments.FieldError) []commitments.FieldError {
	for _, f := range found {
		if !e.bad[topMember(f.Field)] {
			e.errs = append(e.errs, f)
		}
	}
	return e.errs
}

// decodeIncome writes the members of doc over f. With create, the required
// ones must be there.
func decodeIncome(doc map[string]json.RawMessage, f income.Fields, create bool) (income.Fields, []commitments.FieldError) {
	var e incomeErrors
	f = decodeTerms(doc, f, create, true, &e)
	return f, e.check(f.Validate())
}

// decodeTerms reads the terms of an income, or without schedule those the parts
// of a salary share.
func decodeTerms(doc map[string]json.RawMessage, f income.Fields, create, schedule bool, e *incomeErrors) income.Fields {
	bad, fail := func(m string) bool { return e.bad[m] }, e.fail
	// value returns a member that is there and not null; null clears an
	// optional one.
	value := func(m string, required bool, clear func()) json.RawMessage {
		raw, ok := doc[m]
		switch {
		case ok && !isJSONNull(raw):
			return raw
		case required && (ok || create):
			fail(m, m, m+" is required")
		case ok:
			clear()
		}
		return nil
	}
	str := func(m string, raw json.RawMessage) string {
		var s string
		if json.Unmarshal(raw, &s) != nil {
			fail(m, m, m+" must be a string")
		}
		return s
	}
	date := func(m string, raw json.RawMessage) calendar.Date {
		d, err := calendar.ParseDate(str(m, raw))
		if err != nil && !bad(m) {
			fail(m, m, m+" must be a date YYYY-MM-DD")
		}
		return d
	}
	if raw := value("name", true, nil); raw != nil {
		f.Name = str("name", raw)
	}
	if raw := value("amount", true, nil); raw != nil {
		f.Amount = decodeMoney("amount", raw, fail)
	}
	if raw := value("amount_kind", true, nil); raw != nil {
		f.Kind = income.AmountKind(str("amount_kind", raw))
	}
	if raw := value("account_id", false, func() { f.AccountID = "" }); raw != nil {
		f.AccountID = banking.AccountID(str("account_id", raw))
	}
	if schedule {
		if raw := value("schedule", true, nil); raw != nil {
			f.Schedule = decodeIncomeSchedule("schedule", raw, fail)
		}
	}
	if raw := value("start_date", true, nil); raw != nil {
		f.Start = date("start_date", raw)
	}
	if raw := value("end_date", false, func() { f.End = calendar.Date{} }); raw != nil {
		f.End = date("end_date", raw)
	}
	if raw := value("payer_key", false, func() { f.PayerKey = "" }); raw != nil {
		f.PayerKey = str("payer_key", raw)
	}
	if raw := value("starts_stretch", false, func() { fail("starts_stretch", "starts_stretch", "starts_stretch must be true or false") }); raw != nil && json.Unmarshal(raw, &f.StartsStretch) != nil {
		fail("starts_stretch", "starts_stretch", "starts_stretch must be true or false")
	}
	if raw := value("notes", false, func() { f.Notes = "" }); raw != nil {
		f.Notes = str("notes", raw)
	}
	return f
}

func topMember(field string) string {
	for i := range field {
		if field[i] == '.' {
			return field[:i]
		}
	}
	return field
}

// decodeIncomeSchedule reads the schedule named at; the errors belong to the
// member at is part of.
func decodeIncomeSchedule(at string, raw json.RawMessage, fail func(member, field, msg string)) income.Schedule {
	member := topMember(at)
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil || m == nil {
		fail(member, at, at+` must be an object such as {"kind":"last_working_day","every":1,"weekend":"same"}`)
		return income.Schedule{}
	}
	var out income.Schedule
	for k, into := range map[string]any{"kind": &out.Kind, "every": &out.Every, "day": &out.Day, "weekend": &out.Weekend} {
		v, ok := m[k]
		delete(m, k)
		if (!ok || isJSONNull(v)) && k != "day" {
			fail(member, at+"."+k, at+"."+k+" is required")
		} else if ok && json.Unmarshal(v, into) != nil {
			fail(member, at+"."+k, at+"."+k+" has the wrong type")
		}
	}
	for k := range m {
		fail(member, at+"."+k, "unknown field "+at+"."+k)
	}
	return out
}

// next is the first day of each income from today on that is not done.
func nextDays(snap income.Snapshot) map[string]*incomeDayRefJSON {
	out := map[string]*incomeDayRefJSON{}
	for _, d := range snap.Days {
		if out[d.IncomeID] == nil && !d.Expected.Before(snap.Today) && !d.Done() {
			out[d.IncomeID] = &incomeDayRefJSON{IncomeID: d.IncomeID, Scheduled: d.Scheduled, Expected: d.Expected}
		}
	}
	return out
}

// incomeContext is what an answer says about incomes beside their terms.
type incomeContext struct {
	accounts map[banking.AccountID]income.AccountInfo
	next     map[string]*incomeDayRefJSON
	names    map[string]string
	see      sees
}

func (x incomes) context(r *http.Request, svc income.Service, payers []string) (incomeContext, error) {
	t, err := svc.Today()
	if err != nil {
		return incomeContext{}, err
	}
	// The longest schedule is a year.
	last, err := t.AddDays(incomeRangeDays + 2)
	if err != nil {
		return incomeContext{}, err
	}
	snap, err := svc.Snapshot(r.Context(), t, last)
	if err != nil {
		return incomeContext{}, err
	}
	out := incomeContext{accounts: snap.Accounts, next: nextDays(snap), see: seesOf(r)}
	if out.see.bankText {
		payers = slices.DeleteFunc(slices.Clone(payers), func(k string) bool { return k == "" })
		out.names, err = svc.PayerNames(r.Context(), payers)
	}
	return out, err
}

// terms describes the terms of an income: its payer is made of bank text.
func (c incomeContext) terms(f income.Fields) incomeFieldsJSON {
	out := toIncomeFieldsJSON(f)
	if !c.see.bankText {
		out.PayerKey = nil
	}
	return out
}

// show describes incomes for the caller.
func (x incomes) show(r *http.Request, svc income.Service, list []income.Income) ([]incomeJSON, error) {
	out := make([]incomeJSON, 0, len(list))
	if len(list) == 0 {
		return out, nil
	}
	payers := make([]string, len(list))
	for n, i := range list {
		payers[n] = i.PayerKey
	}
	c, err := x.context(r, svc, payers)
	if err != nil {
		return nil, err
	}
	for _, i := range list {
		out = append(out, incomeJSON{ID: i.ID, incomeFieldsJSON: c.terms(i.Fields), Account: c.see.account(c.accounts, i.AccountID), PayerName: strPtr(c.names[i.PayerKey]),
			Next: c.next[i.ID], Version: i.Version, CreatedAt: i.CreatedAt.UTC(), UpdatedAt: i.UpdatedAt.UTC(), Split: toSplitRef(i.Split)})
	}
	return out, nil
}

func (x incomes) one(r *http.Request, svc income.Service, i income.Income) (incomeJSON, error) {
	out, err := x.show(r, svc, []income.Income{i})
	if err != nil {
		return incomeJSON{}, err
	}
	return out[0], nil
}

// questions counts the payments that may be an expected income.
func (x incomes) questions(ctx context.Context) (int, error) {
	svc := x.service(ctx)
	t, err := svc.Today()
	if err != nil {
		return 0, err
	}
	from, err := t.AddDays(-questionDays)
	if err != nil {
		return 0, err
	}
	to, err := t.AddDays(income.AskDays)
	if err != nil {
		return 0, err
	}
	snap, err := svc.Snapshot(ctx, from, to)
	return snap.Questions(), err
}

// optionalVersion reads the version of a day, nil when none is given.
func optionalVersion(r *http.Request, body *int64) (*int64, error) {
	if len(r.Header.Values("If-Match")) == 0 && body == nil {
		return nil, nil
	}
	v, err := ExpectedVersion(r, body)
	return &v, err
}

func registerIncome(s *Server, x incomes) {
	item := ExpectedIncomesPath + "/{id}"
	handle := func(route string, a Access, fn func(w http.ResponseWriter, r *http.Request, svc income.Service) error) {
		s.HandleAPI(route, a, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if x.d.Income == nil {
				WriteError(w, r, Unavailable("expected income is not available", nil))
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			if err := fn(w, r, x.service(r.Context())); err != nil {
				WriteError(w, r, incomeError(err))
			}
		}))
	}
	write := func(w http.ResponseWriter, r *http.Request, svc income.Service, status int, i income.Income) error {
		out, err := x.one(r, svc, i)
		if err != nil {
			return err
		}
		SetVersion(w, i.Version)
		WriteJSON(w, status, out)
		return nil
	}
	// current answers a stale version with the income as it is now.
	current := func(r *http.Request, svc income.Service, err error) error {
		if _, ok := errors.AsType[*resource.VersionConflictError](err); !ok {
			return err
		}
		i, err := svc.Store.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			return err
		}
		out, err := x.one(r, svc, i)
		if err != nil {
			return err
		}
		return VersionConflict(i.Version, out)
	}

	handle("GET "+ExpectedIncomesPath, Requires(grantIncomeRead), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		q, err := ParseList(r, ListSpec{})
		if err != nil {
			return err
		}
		all, err := svc.Store.List(r.Context())
		if err != nil {
			return err
		}
		var page []income.Income
		for _, i := range all { // by ID
			if i.ID > q.After && len(page) <= q.Limit {
				page = append(page, i)
			}
		}
		out, err := x.show(r, svc, page)
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(i incomeJSON) string { return i.ID }))
		return nil
	})

	handle("POST "+ExpectedIncomesPath, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		var doc map[string]json.RawMessage
		if err := DecodeJSON(r, &doc); err != nil {
			return err
		}
		if err := knownMembers(doc, incomeMembers); err != nil {
			return err
		}
		f, errs := decodeIncome(doc, income.Fields{StartsStretch: true}, true)
		if len(errs) > 0 {
			return fieldErrors(errs)
		}
		i, err := svc.Store.Create(r.Context(), matchActor(r), f)
		if err != nil {
			return err
		}
		w.Header().Set("Location", ExpectedIncomesPath+"/"+i.ID)
		return write(w, r, svc, http.StatusCreated, i)
	})

	handle("GET "+item, Requires(grantIncomeRead), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		i, err := svc.Store.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			return err
		}
		return write(w, r, svc, http.StatusOK, i)
	})

	handle("PATCH "+item, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		patch, expected, err := decodeIncomePatch(r, incomeMembers)
		if err != nil {
			return err
		}
		cur, err := svc.Store.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			return err
		}
		if cur.Version != expected {
			return current(r, svc, &resource.VersionConflictError{Expected: expected, Current: cur.Version})
		}
		if len(patch) == 0 {
			return write(w, r, svc, http.StatusOK, cur)
		}
		f, errs := decodeIncome(patch, cur.Fields, false)
		if len(errs) > 0 {
			return fieldErrors(errs)
		}
		i, err := svc.Store.Update(r.Context(), matchActor(r), cur.ID, expected, f)
		if err != nil {
			return current(r, svc, err)
		}
		return write(w, r, svc, http.StatusOK, i)
	})

	handle("DELETE "+item, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			return err
		}
		if err := svc.Store.Delete(r.Context(), matchActor(r), r.PathValue("id"), expected); err != nil {
			return current(r, svc, err)
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})

	registerIncomeDays(x, handle)
	registerIncomeSplits(x, handle)
	registerIncomeOffers(handle)
	registerPaidFrom(handle)
}

// decodeIncomePatch reads a merge patch and the version it is based on.
func decodeIncomePatch(r *http.Request, members []string) (MergePatch, int64, error) {
	patch, err := DecodeMergePatch(r, append([]string{"version"}, members...)...)
	if err != nil {
		return nil, 0, err
	}
	var version *int64
	if patch.Has("version") {
		if patch.IsNull("version") || patch.Decode("version", &version) != nil {
			return nil, 0, Validation("version", "version must be a positive integer")
		}
		delete(patch, "version")
	}
	expected, err := ExpectedVersion(r, version)
	return patch, expected, err
}

func knownMembers(doc map[string]json.RawMessage, known []string) error {
	in := map[string]bool{}
	for _, m := range known {
		in[m] = true
	}
	for k := range doc {
		if !in[k] {
			return Validation(k, "unknown field "+k)
		}
	}
	return nil
}

type incomeHandle func(route string, a Access, fn func(w http.ResponseWriter, r *http.Request, svc income.Service) error)

// queryDate reads an optional date parameter given at most once.
func queryDate(r *http.Request, name string) (calendar.Date, error) {
	raw, ok := r.URL.Query()[name]
	if !ok {
		return calendar.Date{}, nil
	}
	d, err := calendar.ParseDate(raw[0])
	if err != nil || len(raw) != 1 {
		return d, Validation(name, name+" must be given once, as a date YYYY-MM-DD")
	}
	return d, nil
}

func onlyParameters(r *http.Request, known ...string) error {
	for k := range r.URL.Query() {
		ok := false
		for _, n := range known {
			ok = ok || k == n
		}
		if !ok {
			return Validation(k, "unknown parameter "+k)
		}
	}
	return nil
}

func registerIncomeDays(x incomes, handle incomeHandle) {
	handle("GET "+ExpectedIncomeDaysPath, Requires(grantIncomeRead), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		if err := onlyParameters(r, "from", "to", "income_id"); err != nil {
			return err
		}
		t, err := svc.Today()
		if err != nil {
			return Internal(err)
		}
		from, err := queryDate(r, "from")
		if err != nil {
			return err
		}
		to, err := queryDate(r, "to")
		if err != nil {
			return err
		}
		if from.IsZero() {
			from = t.YearMonth().First()
		}
		if to.IsZero() {
			next, err := t.YearMonth().AddMonths(1)
			if err != nil {
				return err
			}
			to = next.Last()
		}
		most, err := t.YearMonth().AddMonths(incomeMonthsAhead)
		if err != nil {
			return err
		}
		switch {
		case to.Before(from):
			return Validation("to", "to must not be before from")
		case from.DaysUntil(to) >= incomeRangeDays:
			return Validation("to", "the range must span at most 366 days")
		case to.After(most.Last()):
			return Validation("to", "to must be at most 12 months after this month")
		}
		ids := r.URL.Query()["income_id"]
		if len(ids) > 1 || len(ids) == 1 && !resource.ValidID(ids[0]) {
			return Validation("income_id", "income_id must be given once, as an identifier")
		}
		snap, err := svc.Snapshot(r.Context(), from, to)
		if err != nil {
			return err
		}
		out := incomeDaysJSON{AsOf: snap.Today, From: from, To: to, Items: []incomeDayJSON{}}
		see := seesOf(r)
		for _, d := range snap.Days {
			if len(ids) == 0 || d.IncomeID == ids[0] {
				out.Items = append(out.Items, toIncomeDayJSON(snap, d, see))
			}
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})

	day := ExpectedIncomesPath + "/{id}/days/{scheduled_date}"
	// change runs a write to a day and answers with the day as it is then.
	change := func(w http.ResponseWriter, r *http.Request, svc income.Service, do func(ctx context.Context, id string, on calendar.Date) error) error {
		id := r.PathValue("id")
		on, err := calendar.ParseDate(r.PathValue("scheduled_date"))
		if err != nil {
			return NotFound(income.ErrNoDay.Error())
		}
		werr := do(r.Context(), id, on)
		if errors.Is(werr, income.ErrVersionRequired) {
			_, err := ExpectedVersion(r, nil)
			return err
		}
		if _, stale := errors.AsType[*resource.VersionConflictError](werr); werr != nil && !stale {
			return werr
		}
		snap, d, err := svc.Day(r.Context(), id, on)
		if err != nil {
			return err
		}
		out := toIncomeDayJSON(snap, d, seesOf(r))
		if werr != nil {
			return VersionConflict(d.Version, out)
		}
		SetVersion(w, d.Version)
		WriteJSON(w, http.StatusOK, out)
		return nil
	}

	handle("PUT "+day+"/decision", Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		var body struct {
			Decision income.Decision `json:"decision"`
			Version  *int64          `json:"version"`
		}
		if err := DecodeJSON(r, &body); err != nil {
			return err
		}
		v, err := optionalVersion(r, body.Version)
		if err != nil {
			return err
		}
		return change(w, r, svc, func(ctx context.Context, id string, on calendar.Date) error {
			return svc.Store.Decide(ctx, matchActor(r), id, on, v, body.Decision)
		})
	})
	handle("DELETE "+day+"/decision", Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		v, err := ExpectedVersion(r, nil)
		if err != nil {
			return err
		}
		return change(w, r, svc, func(ctx context.Context, id string, on calendar.Date) error {
			return svc.Store.Reopen(ctx, matchActor(r), id, on, v)
		})
	})
	handle("PUT "+day+"/arrivals/{transaction_id}", Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		var body struct {
			State   income.LinkState `json:"state"`
			Version *int64           `json:"version"`
		}
		if err := DecodeJSON(r, &body); err != nil {
			return err
		}
		v, err := optionalVersion(r, body.Version)
		if err != nil {
			return err
		}
		tx := banking.TransactionID(r.PathValue("transaction_id"))
		return change(w, r, svc, func(ctx context.Context, id string, on calendar.Date) error {
			payer := ""
			if body.State == income.Confirmed {
				if payer, err = svc.Payer(ctx, tx); err != nil {
					return err
				}
			}
			return svc.Store.SetArrival(ctx, matchActor(r), id, on, v, tx, body.State, payer)
		})
	})
	handle("DELETE "+day+"/arrivals/{transaction_id}", Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		v, err := ExpectedVersion(r, nil)
		if err != nil {
			return err
		}
		return change(w, r, svc, func(ctx context.Context, id string, on calendar.Date) error {
			return svc.Store.ClearArrival(ctx, matchActor(r), id, on, v, banking.TransactionID(r.PathValue("transaction_id")))
		})
	})
}

func registerIncomeOffers(handle incomeHandle) {
	handle("GET "+ExpectedIncomeOffersPath, Requires(grantIncomeRead), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		if !requireAlso(w, r, grantBankingRead) {
			return nil
		}
		if err := onlyParameters(r); err != nil {
			return err
		}
		found, err := svc.Offers(r.Context())
		if err != nil {
			return err
		}
		out, see := incomeOffersJSON{Items: []incomeOfferJSON{}}, seesOf(r)
		var accounts map[banking.AccountID]income.AccountInfo
		if see.accounts && len(found) > 0 {
			if accounts, err = svc.Accounts(r.Context()); err != nil {
				return err
			}
		}
		for _, o := range found {
			j := incomeOfferJSON{Key: o.Key, PayerName: o.PayerName, Account: see.account(accounts, o.Draft.AccountID), NextDate: o.Next.Expected, Payments: []incomeOfferPaymentJSON{}}
			if o.Split != nil {
				j.Split = toSplitDraft(*o.Split)
				j.Account = see.account(accounts, o.Split.AccountID)
			} else {
				draft := toIncomeFieldsJSON(o.Draft)
				j.Draft = &draft
			}
			for _, p := range o.Payments {
				j.Payments = append(j.Payments, incomeOfferPaymentJSON{TransactionID: p.ID, Date: p.Date, Amount: p.Amount})
			}
			out.Items = append(out.Items, j)
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})
	dismissal := ExpectedIncomeOffersPath + "/{key}/dismissal"
	handle("PUT "+dismissal, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		if !income.ValidKey(r.PathValue("key")) {
			return NotFound("no such offer")
		}
		if err := svc.Store.Dismiss(r.Context(), matchActor(r), r.PathValue("key")); err != nil {
			return err
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
	handle("DELETE "+dismissal, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		err := svc.Store.Restore(r.Context(), matchActor(r), r.PathValue("key"))
		if errors.Is(err, resource.ErrNotFound) {
			return NotFound("this offer is not dismissed")
		}
		if err != nil {
			return err
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
}

// paidFromError maps the errors of a choice: what is missing is the commitment
// or the occurrence.
func paidFromError(err error, missing string) error {
	switch {
	case errors.Is(err, resource.ErrNotFound):
		return NotFound(missing)
	case errors.Is(err, income.ErrUnknownIncome):
		return Validation("income_id", income.ErrUnknownIncome.Error())
	case errors.Is(err, income.ErrCurrency):
		return Validation("income_id", income.ErrCurrency.Error())
	case errors.Is(err, income.ErrNoDay):
		return Validation("scheduled_date", income.ErrNoDay.Error())
	}
	return err
}

func registerPaidFrom(handle incomeHandle) {
	every := CommitmentsPath + "/{id}/paid-from"
	once := OccurrencesPath + "/{id}/paid-from"
	const noCommitment, noOccurrence, none = "no such commitment", "no such occurrence", "no salary is chosen"
	// also wraps a route that needs a second grant beside its own.
	also := func(g authz.Grant, fn func(w http.ResponseWriter, r *http.Request, svc income.Service) error) func(http.ResponseWriter, *http.Request, income.Service) error {
		return func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
			if !requireAlso(w, r, g) {
				return nil
			}
			return fn(w, r, svc)
		}
	}
	handle("GET "+every, Requires(grantIncomeRead), also(grantCommitmentsRead, func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		all, err := svc.Store.Choices(r.Context())
		if err != nil {
			return err
		}
		c, ok := all.Commitments[r.PathValue("id")]
		if !ok {
			return NotFound(none)
		}
		WriteJSON(w, http.StatusOK, toPaidFromJSON(c))
		return nil
	}))
	handle("PUT "+every, Requires(grantCommitmentsWrite), also(grantIncomeRead, func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		var body struct {
			IncomeID string      `json:"income_id"`
			Pick     income.Pick `json:"pick"`
		}
		if err := DecodeJSON(r, &body); err != nil {
			return err
		}
		if !resource.ValidID(body.IncomeID) {
			return Validation("income_id", "income_id must be the identifier of an expected income")
		}
		if !body.Pick.Valid() {
			return Validation("pick", "pick must be on_or_before or after")
		}
		c, err := svc.Store.ChooseForCommitment(r.Context(), matchActor(r), r.PathValue("id"), body.IncomeID, body.Pick)
		if err != nil {
			return paidFromError(err, noCommitment)
		}
		WriteJSON(w, http.StatusOK, toPaidFromJSON(c))
		return nil
	}))
	handle("DELETE "+every, Requires(grantCommitmentsWrite), also(grantIncomeRead, func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		if err := svc.Store.ClearCommitment(r.Context(), matchActor(r), r.PathValue("id")); err != nil {
			return paidFromError(err, none)
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	}))
	handle("PUT "+once, Requires(grantCommitmentsWrite), also(grantIncomeRead, func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		var doc map[string]json.RawMessage
		if err := DecodeJSON(r, &doc); err != nil {
			return err
		}
		if err := knownMembers(doc, []string{"income_id", "scheduled_date"}); err != nil {
			return err
		}
		var id, day *string
		for m, into := range map[string]**string{"income_id": &id, "scheduled_date": &day} {
			raw, ok := doc[m]
			if !ok || json.Unmarshal(raw, into) != nil {
				return Validation(m, m+" is required: a value, or null for by its date")
			}
		}
		if (id == nil) != (day == nil) {
			return Validation("scheduled_date", "income_id and scheduled_date go together: both, or null for both")
		}
		var on calendar.Date
		incomeID := ""
		if id != nil {
			var err error
			if on, err = calendar.ParseDate(*day); err != nil {
				return Validation("scheduled_date", "scheduled_date must be a date YYYY-MM-DD")
			}
			if incomeID = *id; !resource.ValidID(incomeID) {
				return Validation("income_id", "income_id must be the identifier of an expected income")
			}
		}
		c, err := svc.Store.ChooseForOccurrence(r.Context(), matchActor(r), r.PathValue("id"), incomeID, on)
		if err != nil {
			return paidFromError(err, noOccurrence)
		}
		WriteJSON(w, http.StatusOK, toPaidFromJSON(c))
		return nil
	}))
	handle("DELETE "+once, Requires(grantCommitmentsWrite), also(grantIncomeRead, func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		if err := svc.Store.ClearOccurrence(r.Context(), matchActor(r), r.PathValue("id")); err != nil {
			return paidFromError(err, none)
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	}))
}
