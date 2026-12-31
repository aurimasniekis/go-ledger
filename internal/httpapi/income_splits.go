package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// ExpectedIncomeSplitsPath serves salaries paid in parts (ADR-0126 point 10).
const ExpectedIncomeSplitsPath = APIPrefix + "/expected-income-splits"

// percentForm is the pattern of a percentage in openapi.yaml.
var percentForm = regexp.MustCompile(`^(0|[1-9][0-9]?)(\.[0-9]{1,2})?$`)

// incomeSplitRefJSON is the place of an income in a salary paid in parts.
type incomeSplitRefJSON struct {
	ID    string `json:"id"`
	Part  *int   `json:"part"`
	Parts int    `json:"parts"`
}

func toSplitRef(p *income.PartOf) *incomeSplitRefJSON {
	if p == nil {
		return nil
	}
	out := &incomeSplitRefJSON{ID: p.SplitID, Parts: p.Parts}
	if p.Part != 0 {
		out.Part = &p.Part
	}
	return out
}

// incomeSplitTermsJSON are the terms the parts share.
type incomeSplitTermsJSON struct {
	Name          string             `json:"name"`
	Amount        money.Money        `json:"amount"`
	AmountKind    income.AmountKind  `json:"amount_kind"`
	AccountID     *banking.AccountID `json:"account_id"`
	StartDate     calendar.Date      `json:"start_date"`
	EndDate       *calendar.Date     `json:"end_date"`
	PayerKey      *string            `json:"payer_key"`
	StartsStretch bool               `json:"starts_stretch"`
	Notes         *string            `json:"notes"`
}

func toSplitTerms(f incomeFieldsJSON) incomeSplitTermsJSON {
	return incomeSplitTermsJSON{Name: f.Name, Amount: f.Amount, AmountKind: f.AmountKind, AccountID: f.AccountID, StartDate: f.StartDate, EndDate: f.EndDate,
		PayerKey: f.PayerKey, StartsStretch: f.StartsStretch, Notes: f.Notes}
}

type incomeSplitPartJSON struct {
	IncomeID string             `json:"income_id"`
	Share    income.Share       `json:"share"`
	Amount   money.Money        `json:"amount"`
	Percent  *string            `json:"percent"`
	Schedule incomeScheduleJSON `json:"schedule"`
	Next     *incomeDayRefJSON  `json:"next"`
}

type incomeSplitJSON struct {
	ID string `json:"id"`
	incomeSplitTermsJSON
	Parts     []incomeSplitPartJSON `json:"parts"`
	Former    []string              `json:"former_income_ids"`
	Account   *incomeAccountJSON    `json:"account"`
	PayerName *string               `json:"payer_name"`
	Next      *incomeDayRefJSON     `json:"next"`
	Version   int64                 `json:"version"`
	CreatedAt time.Time             `json:"created_at"`
	UpdatedAt time.Time             `json:"updated_at"`
}

// incomeSplitDraftJSON is a new salary filled in from an offer.
type incomeSplitDraftJSON struct {
	incomeSplitTermsJSON
	Parts []incomeSplitDraftPartJSON `json:"parts"`
}

type incomeSplitDraftPartJSON struct {
	IncomeID *string            `json:"income_id"`
	Share    income.Share       `json:"share"`
	Amount   *money.Money       `json:"amount"`
	Percent  *string            `json:"percent"`
	Schedule incomeScheduleJSON `json:"schedule"`
}

func toSplitDraft(f income.SplitFields) *incomeSplitDraftJSON {
	out := &incomeSplitDraftJSON{incomeSplitTermsJSON: toSplitTerms(toIncomeFieldsJSON(f.Fields)), Parts: make([]incomeSplitDraftPartJSON, len(f.Parts))}
	for i, p := range f.Parts {
		out.Parts[i] = incomeSplitDraftPartJSON{Share: p.Share, Percent: percentOf(p), Schedule: toIncomeScheduleJSON(p.Schedule)}
		if p.Share == income.ShareAmount {
			out.Parts[i].Amount = &p.Amount
		}
	}
	return out
}

func percentOf(p income.Part) *string {
	if p.Share != income.SharePercent {
		return nil
	}
	return strPtr(p.Percent.String())
}

// showSplits describes salaries for the caller.
func (x incomes) showSplits(r *http.Request, svc income.Service, list []income.Split) ([]incomeSplitJSON, error) {
	out := make([]incomeSplitJSON, 0, len(list))
	if len(list) == 0 {
		return out, nil
	}
	payers := make([]string, len(list))
	for n, s := range list {
		payers[n] = s.PayerKey
	}
	c, err := x.context(r, svc, payers)
	if err != nil {
		return nil, err
	}
	for _, s := range list {
		j := incomeSplitJSON{ID: s.ID, incomeSplitTermsJSON: toSplitTerms(c.terms(s.Fields)), Parts: make([]incomeSplitPartJSON, len(s.Parts)), Former: append([]string{}, s.Former...),
			Account: c.see.account(c.accounts, s.AccountID), PayerName: strPtr(c.names[s.PayerKey]), Version: s.Version, CreatedAt: s.CreatedAt.UTC(), UpdatedAt: s.UpdatedAt.UTC()}
		for i, p := range s.Parts {
			next := c.next[p.IncomeID]
			j.Parts[i] = incomeSplitPartJSON{IncomeID: p.IncomeID, Share: p.Share, Amount: p.Amount, Percent: percentOf(p), Schedule: toIncomeScheduleJSON(p.Schedule), Next: next}
			if next != nil && (j.Next == nil || next.Expected.Before(j.Next.Expected)) {
				j.Next = next
			}
		}
		out = append(out, j)
	}
	return out, nil
}

var incomeSplitMembers = []string{"name", "amount", "amount_kind", "account_id", "start_date", "end_date", "payer_key", "starts_stretch", "notes", "parts"}

// decodeSplit writes the members of doc over f. With create, the required ones
// must be there.
func decodeSplit(doc map[string]json.RawMessage, f income.SplitFields, create bool) (income.SplitFields, error) {
	var e incomeErrors
	f.Fields = decodeTerms(doc, f.Fields, create, false, &e)
	if raw, ok := doc["parts"]; ok || create {
		f.Parts = decodeParts(raw, true, &e)
	}
	if errs := e.check(f.Validate()); len(errs) > 0 {
		return f, fieldErrors(errs)
	}
	return f, nil
}

// decodeParts reads the parts of a salary, or without terms only what each is
// of the whole.
func decodeParts(raw json.RawMessage, terms bool, e *incomeErrors) []income.Part {
	var list []map[string]json.RawMessage
	if len(raw) == 0 || isJSONNull(raw) || json.Unmarshal(raw, &list) != nil {
		e.fail("parts", "parts", `parts must be a list such as [{"share":"percent","percent":"40"},{"share":"rest"}], each with its schedule`)
		return nil
	}
	known := []string{"share", "amount", "percent"}
	if terms {
		known = append(known, "income_id", "schedule")
	}
	out := make([]income.Part, len(list))
	for i, m := range list {
		at := fmt.Sprintf("parts[%d]", i)
		wrong := func(field, msg string) { e.fail(at, at+"."+field, field+" "+msg) }
		if err := knownMembers(m, known); err != nil {
			e.fail(at, at, fmt.Sprintf("a part has only %s", strings.Join(known, ", ")))
			continue
		}
		p := &out[i]
		given := func(k string) bool { return m[k] != nil && !isJSONNull(m[k]) }
		if !given("share") || json.Unmarshal(m["share"], &p.Share) != nil {
			wrong("share", "must be amount, percent or rest")
		}
		switch {
		case p.Share == income.ShareAmount && !given("amount"), p.Share == income.SharePercent && !given("percent"):
			wrong(string(p.Share), "is required with share "+string(p.Share))
		case p.Share != income.ShareAmount && given("amount"):
			wrong("amount", "is calculated by Ledger; give it only with share amount")
		case p.Share != income.SharePercent && given("percent"):
			wrong("percent", "is only for share percent")
		case given("amount"):
			p.Amount = decodeMoney(at+".amount", m["amount"], func(_, field, msg string) { e.fail(at, field, msg) })
		case given("percent"):
			var v string
			if json.Unmarshal(m["percent"], &v) != nil || !percentForm.MatchString(v) || json.Unmarshal(m["percent"], &p.Percent) != nil {
				wrong("percent", `must be a decimal string such as "40" or "33.33"`)
			}
		}
		if given("income_id") && (json.Unmarshal(m["income_id"], &p.IncomeID) != nil || !resource.ValidID(p.IncomeID)) {
			wrong("income_id", "must be an identifier")
		}
		if !terms {
			continue
		}
		if !given("schedule") {
			wrong("schedule", "is required")
			continue
		}
		p.Schedule = decodeIncomeSchedule(at+".schedule", m["schedule"], func(_, field, msg string) { e.fail(at, field, msg) })
	}
	return out
}

func registerIncomeSplits(x incomes, handle incomeHandle) {
	item := ExpectedIncomeSplitsPath + "/{id}"
	missing := func(err error) error {
		if errors.Is(err, resource.ErrNotFound) {
			return NotFound("no such split salary")
		}
		return err
	}
	write := func(w http.ResponseWriter, r *http.Request, svc income.Service, status int, s income.Split) error {
		out, err := x.showSplits(r, svc, []income.Split{s})
		if err != nil {
			return err
		}
		SetVersion(w, s.Version)
		WriteJSON(w, status, out[0])
		return nil
	}
	// current answers a stale version with the salary as it is now.
	current := func(r *http.Request, svc income.Service, err error) error {
		if _, ok := errors.AsType[*resource.VersionConflictError](err); !ok {
			return missing(err)
		}
		s, err := svc.Store.Split(r.Context(), r.PathValue("id"))
		if err != nil {
			return missing(err)
		}
		out, err := x.showSplits(r, svc, []income.Split{s})
		if err != nil {
			return err
		}
		return VersionConflict(s.Version, out[0])
	}

	handle("GET "+ExpectedIncomeSplitsPath, Requires(grantIncomeRead), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		q, err := ParseList(r, ListSpec{})
		if err != nil {
			return err
		}
		all, err := svc.Store.Splits(r.Context())
		if err != nil {
			return err
		}
		var page []income.Split
		for _, s := range all { // by ID
			if s.ID > q.After && len(page) <= q.Limit {
				page = append(page, s)
			}
		}
		out, err := x.showSplits(r, svc, page)
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(s incomeSplitJSON) string { return s.ID }))
		return nil
	})

	handle("POST "+ExpectedIncomeSplitsPath, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		var doc map[string]json.RawMessage
		if err := DecodeJSON(r, &doc); err != nil {
			return err
		}
		if err := knownMembers(doc, incomeSplitMembers); err != nil {
			return err
		}
		f, err := decodeSplit(doc, income.SplitFields{Fields: income.Fields{StartsStretch: true}}, true)
		if err != nil {
			return err
		}
		s, err := svc.Store.CreateSplit(r.Context(), matchActor(r), f)
		if err != nil {
			return err
		}
		w.Header().Set("Location", ExpectedIncomeSplitsPath+"/"+s.ID)
		return write(w, r, svc, http.StatusCreated, s)
	})

	handle("POST "+ExpectedIncomeSplitsPath+"/amounts", Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, _ income.Service) error {
		var doc map[string]json.RawMessage
		if err := DecodeJSON(r, &doc); err != nil {
			return err
		}
		if err := knownMembers(doc, []string{"amount", "parts"}); err != nil {
			return err
		}
		var e incomeErrors
		var whole money.Money
		if raw := doc["amount"]; raw == nil || isJSONNull(raw) {
			e.fail("amount", "amount", "amount is required")
		} else {
			whole = decodeMoney("amount", raw, e.fail)
		}
		amounts, wrong := income.Divide(whole, decodeParts(doc["parts"], false, &e))
		if errs := e.check(wrong); len(errs) > 0 {
			return fieldErrors(errs)
		}
		WriteJSON(w, http.StatusOK, struct {
			Amounts []money.Money `json:"amounts"`
		}{amounts})
		return nil
	})

	handle("GET "+item, Requires(grantIncomeRead), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		s, err := svc.Store.Split(r.Context(), r.PathValue("id"))
		if err != nil {
			return missing(err)
		}
		return write(w, r, svc, http.StatusOK, s)
	})

	handle("PATCH "+item, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		patch, expected, err := decodeIncomePatch(r, incomeSplitMembers)
		if err != nil {
			return err
		}
		cur, err := svc.Store.Split(r.Context(), r.PathValue("id"))
		if err != nil {
			return missing(err)
		}
		if cur.Version != expected {
			return current(r, svc, &resource.VersionConflictError{Expected: expected, Current: cur.Version})
		}
		if len(patch) == 0 {
			return write(w, r, svc, http.StatusOK, cur)
		}
		f, err := decodeSplit(patch, cur.SplitFields, false)
		if err != nil {
			return err
		}
		s, err := svc.Store.UpdateSplit(r.Context(), matchActor(r), cur.ID, expected, f)
		if err != nil {
			return current(r, svc, err)
		}
		return write(w, r, svc, http.StatusOK, s)
	})

	handle("DELETE "+item, Requires(grantIncomeWrite), func(w http.ResponseWriter, r *http.Request, svc income.Service) error {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			return err
		}
		if err := svc.Store.DeleteSplit(r.Context(), matchActor(r), r.PathValue("id"), expected); err != nil {
			return current(r, svc, err)
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
}
