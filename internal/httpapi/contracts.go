package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/contracts"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

type contractPaymentJSON struct {
	OccurrenceID *string            `json:"occurrence_id"`
	Month        calendar.YearMonth `json:"month"`
	Date         calendar.Date      `json:"date"`
	Amount       money.Money        `json:"amount"`
	Number       int                `json:"number"`
	Status       contracts.Status   `json:"status"`
	Outstanding  money.Money        `json:"outstanding"`
}

type contractFiguresJSON struct {
	Paid                money.Money           `json:"paid"`
	PaidPending         money.Money           `json:"paid_pending"`
	Left                money.Money           `json:"left"`
	Calculated          *money.Money          `json:"calculated_total"`
	Difference          *money.Money          `json:"difference"`
	ProgressPermille    int                   `json:"progress_permille"`
	PaidCount           int                   `json:"paid_count"`
	Count               int                   `json:"count"`
	MonthsLeft          int                   `json:"months_left"`
	DaysLeft            int                   `json:"days_left"`
	Unrecorded          int                   `json:"unrecorded"`
	MarkedWithoutAmount int                   `json:"marked_without_amount"`
	OtherCurrency       int                   `json:"other_currency"`
	Payments            []contractPaymentJSON `json:"payments"`
	Next                *contractPaymentJSON  `json:"next"`
}

type contractJSON struct {
	CommitmentID    string         `json:"commitment_id"`
	Kind            contracts.Kind `json:"kind"`
	SignedOn        *calendar.Date `json:"signed_on"`
	PaidBeforeCount *int           `json:"paid_before_count"`
	Total           *money.Money   `json:"total"`
	Deposit         *money.Money   `json:"deposit"`
	Final           *money.Money   `json:"final"`
	PaidBefore      *money.Money   `json:"paid_before"`
	Version         int64          `json:"version"`
	CreatedAt       time.Time      `json:"created_at"`
	UpdatedAt       time.Time      `json:"updated_at"`
	// Figures is null when the commitment has no end date any more.
	Figures *contractFiguresJSON `json:"figures"`
}

func moneyPtr(m money.Money) *money.Money {
	if !m.IsValid() {
		return nil
	}
	return &m
}

func toContractPaymentJSON(p contracts.Payment) contractPaymentJSON {
	return contractPaymentJSON{OccurrenceID: strPtr(p.OccurrenceID), Month: p.Month, Date: p.Date, Amount: p.Amount, Number: p.Number, Status: p.Status, Outstanding: p.Outstanding}
}

func toContractJSON(c contracts.Contract, f *contracts.Figures) contractJSON {
	out := contractJSON{CommitmentID: c.CommitmentID, Kind: c.Kind, Total: moneyPtr(c.Total), Deposit: moneyPtr(c.Deposit), Final: moneyPtr(c.Final),
		PaidBefore: moneyPtr(c.PaidBefore), Version: c.Version, CreatedAt: c.CreatedAt.UTC(), UpdatedAt: c.UpdatedAt.UTC()}
	if !c.SignedOn.IsZero() {
		out.SignedOn = &c.SignedOn
	}
	if c.PaidBeforeCount > 0 {
		out.PaidBeforeCount = &c.PaidBeforeCount
	}
	if f == nil {
		return out
	}
	fj := &contractFiguresJSON{Paid: f.Paid, PaidPending: f.PaidPending, Left: f.Left, Calculated: moneyPtr(f.Calculated), Difference: moneyPtr(f.Difference),
		ProgressPermille: f.ProgressPermille, PaidCount: f.PaidCount, Count: f.Count, MonthsLeft: f.MonthsLeft, DaysLeft: f.DaysLeft,
		Unrecorded: f.Unrecorded, MarkedWithoutAmount: f.MarkedWithoutAmount, OtherCurrency: f.OtherCurrency, Payments: []contractPaymentJSON{}}
	for _, p := range f.Payments {
		fj.Payments = append(fj.Payments, toContractPaymentJSON(p))
	}
	if f.Next != nil {
		n := toContractPaymentJSON(*f.Next)
		fj.Next = &n
	}
	out.Figures = fj
	return out
}

// contractDues returns a commitment's occurrences from its start to its end:
// the stored ones with their payment state, and beyond what is materialised
// the ones its schedule plans. It writes nothing.
func contractDues(ctx context.Context, d Deps, c commitments.Commitment, today calendar.Date) ([]contracts.Due, error) {
	reader := d.Occurrences
	if ro, ok := reader.(interface{ ReadOnly() occurrences.Reader }); ok {
		reader = ro.ReadOnly()
	}
	end := *c.EndDate
	through := end
	if horizon := occurrences.HorizonLimit(today); end.YearMonth().Compare(horizon) > 0 {
		through = horizon.Last()
	}
	var out []contracts.Due
	if !through.Before(c.StartDate) {
		stored, err := reader.List(ctx, occurrences.ListFilter{CommitmentIDs: []string{c.ID}, From: c.StartDate.YearMonth().First(), To: through, Limit: contracts.MaxPaidBeforeCount})
		if err != nil {
			return nil, err
		}
		ids := make([]string, len(stored))
		for i, o := range stored {
			ids[i] = o.ID
		}
		facts, err := d.Payments.Facts(ctx, ids)
		if err != nil {
			return nil, err
		}
		for _, o := range stored {
			st := payments.Derive(ctx, o, facts[o.ID], today, d.Grace)
			out = append(out, contracts.Due{OccurrenceID: o.ID, Month: o.Month, Date: o.DueDate, Amount: o.Amount, State: &st, Evidence: facts[o.ID].Evidence})
		}
	}
	if through.Before(end) {
		from, err := through.YearMonth().AddMonths(1)
		if err != nil {
			return nil, err
		}
		for _, p := range occurrences.Generate(occurrences.TermsOf(c.Fields), from, end.YearMonth()) {
			out = append(out, contracts.Due{Month: p.Month, Date: p.DueDate, Amount: p.Amount})
		}
	}
	return out, nil
}

var contractMembers = []string{"kind", "signed_on", "paid_before_count", "total", "deposit", "final", "paid_before", "version"}

// decodeContract turns the body into fields; what is left out or null is not
// known.
func decodeContract(doc map[string]json.RawMessage) (contracts.Fields, *int64, []commitments.FieldError) {
	var f contracts.Fields
	var version *int64
	var errs []commitments.FieldError
	fail := func(_, field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	for k := range doc {
		if !slices.Contains(contractMembers, k) {
			fail(k, k, "unknown field "+k)
		}
	}
	slices.SortFunc(errs, func(a, b commitments.FieldError) int {
		if a.Field < b.Field {
			return -1
		}
		return 1
	})
	for _, k := range contractMembers {
		raw, ok := doc[k]
		if !ok || isJSONNull(raw) {
			continue
		}
		switch k {
		case "kind":
			if json.Unmarshal(raw, &f.Kind) != nil {
				fail(k, k, "kind must be a string")
			}
		case "signed_on":
			var s string
			d, err := calendar.Date{}, json.Unmarshal(raw, &s)
			if err == nil {
				d, err = calendar.ParseDate(s)
			}
			if err != nil {
				fail(k, k, "signed_on must be a date YYYY-MM-DD")
			}
			f.SignedOn = d
		case "paid_before_count":
			if json.Unmarshal(raw, &f.PaidBeforeCount) != nil || f.PaidBeforeCount < 1 {
				fail(k, k, "paid_before_count must be between 1 and 10000, or null")
			}
		case "version":
			if json.Unmarshal(raw, &version) != nil {
				fail(k, k, "version must be a positive integer")
			}
		case "total":
			f.Total = decodeMoney(k, raw, fail)
		case "deposit":
			f.Deposit = decodeMoney(k, raw, fail)
		case "final":
			f.Final = decodeMoney(k, raw, fail)
		case "paid_before":
			f.PaidBefore = decodeMoney(k, raw, fail)
		}
	}
	return f, version, errs
}

func contractError(err error) error {
	if errors.Is(err, resource.ErrNotFound) {
		return NotFound("this commitment has no contract")
	}
	return err
}

func registerContracts(s *Server, sd SpendingDeps, d Deps, todayFn today) {
	item := CommitmentsPath + ContractSuffix
	commitment := func(w http.ResponseWriter, r *http.Request) (commitments.Commitment, bool) {
		c, err := d.Commitments.Get(r.Context(), r.PathValue("id"))
		if errors.Is(err, resource.ErrNotFound) {
			WriteError(w, r, NotFound("no such commitment"))
			return c, false
		}
		if err != nil {
			WriteError(w, r, err)
			return c, false
		}
		return c, true
	}
	view := func(ctx context.Context, c commitments.Commitment, k contracts.Contract) (contractJSON, error) {
		if c.EndDate == nil {
			return toContractJSON(k, nil), nil
		}
		t, err := todayFn(ctx)
		if err != nil {
			return contractJSON{}, Internal(err)
		}
		dues, err := contractDues(ctx, d, c, t)
		if err != nil {
			return contractJSON{}, err
		}
		f, err := contracts.Compute(k.Fields, c.Fields, dues, t)
		if err != nil {
			return contractJSON{}, err
		}
		return toContractJSON(k, &f), nil
	}
	write := func(w http.ResponseWriter, r *http.Request, c commitments.Commitment, k contracts.Contract) {
		out, err := view(r.Context(), c, k)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		SetVersion(w, k.Version)
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, out)
	}
	// conflict answers a stale version with the contract as it is now.
	conflict := func(w http.ResponseWriter, r *http.Request, c commitments.Commitment, err error) {
		var vc *resource.VersionConflictError
		if !errors.As(err, &vc) {
			WriteError(w, r, contractError(err))
			return
		}
		if vc.Expected == 0 {
			// A contract exists and the request named no version.
			_, err := ExpectedVersion(r, nil)
			WriteError(w, r, err)
			return
		}
		cur, err := sd.Contracts.Get(r.Context(), c.ID)
		if err != nil {
			WriteError(w, r, contractError(err))
			return
		}
		out, err := view(r.Context(), c, cur)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		WriteError(w, r, VersionConflict(cur.Version, out))
	}

	s.HandleAPI("GET "+item, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, ok := commitment(w, r)
		if !ok {
			return
		}
		k, err := sd.Contracts.Get(r.Context(), c.ID)
		if err != nil {
			WriteError(w, r, contractError(err))
			return
		}
		write(w, r, c, k)
	}))

	s.HandleAPI("PUT "+item, Requires(grantCommitmentsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, ok := commitment(w, r)
		if !ok {
			return
		}
		var doc map[string]json.RawMessage
		if err := DecodeJSON(r, &doc); err != nil {
			WriteError(w, r, err)
			return
		}
		f, version, errs := decodeContract(doc)
		if len(errs) == 0 {
			errs = f.Validate(c.Fields)
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		var expected int64
		if len(r.Header.Values("If-Match")) > 0 || version != nil {
			v, err := ExpectedVersion(r, version)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			expected = v
		}
		k, err := sd.Contracts.Set(r.Context(), matchActor(r), c.ID, expected, f)
		if err != nil {
			conflict(w, r, c, err)
			return
		}
		write(w, r, c, k)
	}))

	s.HandleAPI("DELETE "+item, Requires(grantCommitmentsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, ok := commitment(w, r)
		if !ok {
			return
		}
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if err := sd.Contracts.Delete(r.Context(), matchActor(r), c.ID, expected); err != nil {
			conflict(w, r, c, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
