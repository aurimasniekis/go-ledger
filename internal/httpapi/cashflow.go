package httpapi

import (
	"errors"
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// CashFlowPath is money in and money out per currency for a month (task B6a,
// ADR-0088).
const CashFlowPath = APIPrefix + "/cash-flow"

// CodeTransactionNotBooked (409): only a booked transaction counts as money
// moved, so only a booked one can be marked as an own transfer (ADR-0088).
const CodeTransactionNotBooked Code = "transaction_not_booked"

type cashFlowSpanJSON struct {
	From calendar.Date `json:"from"`
	To   calendar.Date `json:"to"`
}

type cashFlowFlowJSON struct {
	Count   int         `json:"count"`
	MoneyIn money.Money `json:"money_in"`
	// MoneyOut is a positive amount.
	MoneyOut money.Money `json:"money_out"`
}

// cashFlowOwnJSON is what was left out as own transfers, with the part of it
// no mark or choice of the person left out.
type cashFlowOwnJSON struct {
	cashFlowFlowJSON
	ByAssistant cashFlowFlowJSON `json:"by_assistant"`
}

type cashFlowPairSideJSON struct {
	TransactionID banking.TransactionID `json:"transaction_id"`
	AccountID     banking.AccountID     `json:"account_id"`
	Date          calendar.Date         `json:"date"`
}

type cashFlowPairJSON struct {
	Amount money.Money          `json:"amount"`
	Out    cashFlowPairSideJSON `json:"out"`
	In     cashFlowPairSideJSON `json:"in"`
}

type cashFlowPossibleJSON struct {
	cashFlowFlowJSON
	Pairs []cashFlowPairJSON `json:"pairs"`
}

type cashFlowExcludedJSON struct {
	Pending          int `json:"pending"`
	Cancelled        int `json:"cancelled"`
	Other            int `json:"other"`
	Superseded       int `json:"superseded"`
	NoLongerReported int `json:"no_longer_reported"`
}

type cashFlowCoverageJSON struct {
	Accounts                       int `json:"accounts"`
	StaleAccounts                  int `json:"stale_accounts"`
	AccountsWithoutCounterpartyIDs int `json:"accounts_without_counterparty_ids"`
	HistoryStartsAfterMonthStart   int `json:"history_starts_after_month_start"`
	HistoryStartsAfterCompareStart int `json:"history_starts_after_compare_start"`
}

// cashFlowWeekJSON is one Monday-start week of a span, cut at the span's ends.
type cashFlowWeekJSON struct {
	From calendar.Date `json:"from"`
	To   calendar.Date `json:"to"`
	cashFlowFlowJSON
}

type cashFlowLineJSON struct {
	Currency                 money.Currency       `json:"currency"`
	MoneyIn                  money.Money          `json:"money_in"`
	MoneyOut                 money.Money          `json:"money_out"`
	TransactionCount         int                  `json:"transaction_count"`
	PreviousMoneyIn          money.Money          `json:"previous_money_in"`
	PreviousMoneyOut         money.Money          `json:"previous_money_out"`
	PreviousTransactionCount int                  `json:"previous_transaction_count"`
	Weekly                   []cashFlowWeekJSON   `json:"weekly"`
	PreviousWeekly           []cashFlowWeekJSON   `json:"previous_weekly"`
	OwnTransfersExcluded     cashFlowOwnJSON      `json:"own_transfers_excluded"`
	PossibleOwnTransfers     cashFlowPossibleJSON `json:"possible_own_transfers"`
	Excluded                 cashFlowExcludedJSON `json:"excluded"`
	Coverage                 cashFlowCoverageJSON `json:"coverage"`
}

type cashFlowDetectionJSON struct {
	// Automatic is whether own transfers can be left out without a mark:
	// true, when the kind of payment and the pairing agree (ADR-0088).
	Automatic bool   `json:"automatic"`
	Note      string `json:"note"`
}

type cashFlowJSON struct {
	Month             calendar.YearMonth    `json:"month"`
	AsOf              calendar.Date         `json:"as_of"`
	PartialMonth      bool                  `json:"partial_month"`
	Period            cashFlowSpanJSON      `json:"period"`
	CompareTo         cashFlowSpanJSON      `json:"compare_to"`
	TransferDetection cashFlowDetectionJSON `json:"transfer_detection"`
	Currencies        []cashFlowLineJSON    `json:"currencies"`
	Notice            string                `json:"notice"`
}

func toFlowJSON(f cashflow.Flow) cashFlowFlowJSON {
	return cashFlowFlowJSON{Count: f.Count, MoneyIn: f.In, MoneyOut: f.Out}
}

func toWeeksJSON(ws []cashflow.Week) []cashFlowWeekJSON {
	out := make([]cashFlowWeekJSON, len(ws))
	for i, w := range ws {
		out[i] = cashFlowWeekJSON{From: w.From, To: w.To, cashFlowFlowJSON: toFlowJSON(w.Flow)}
	}
	return out
}

func toCashFlowJSON(r cashflow.Result) cashFlowJSON {
	out := cashFlowJSON{Month: r.Month, AsOf: r.AsOf, PartialMonth: r.Partial,
		Period: cashFlowSpanJSON{From: r.Period.From, To: r.Period.To}, CompareTo: cashFlowSpanJSON{From: r.Compare.From, To: r.Compare.To},
		TransferDetection: cashFlowDetectionJSON{Automatic: true, Note: cashflow.DetectionNote},
		Currencies:        make([]cashFlowLineJSON, len(r.Lines)), Notice: cashflow.Notice}
	for i, l := range r.Lines {
		lj := cashFlowLineJSON{Currency: l.Currency, MoneyIn: l.Counted.In, MoneyOut: l.Counted.Out, TransactionCount: l.Counted.Count,
			Weekly: toWeeksJSON(l.Weeks), PreviousWeekly: toWeeksJSON(l.PreviousWeeks),
			PreviousMoneyIn: l.Previous.In, PreviousMoneyOut: l.Previous.Out, PreviousTransactionCount: l.Previous.Count,
			OwnTransfersExcluded: cashFlowOwnJSON{cashFlowFlowJSON: toFlowJSON(l.OwnTransfers), ByAssistant: toFlowJSON(l.ByAssistant)},
			PossibleOwnTransfers: cashFlowPossibleJSON{cashFlowFlowJSON: toFlowJSON(l.Possible), Pairs: make([]cashFlowPairJSON, len(l.Pairs))},
			Excluded: cashFlowExcludedJSON{Pending: l.Excluded.Pending, Cancelled: l.Excluded.Cancelled, Other: l.Excluded.Other,
				Superseded: l.Excluded.Superseded, NoLongerReported: l.Excluded.NoLongerReported},
			Coverage: cashFlowCoverageJSON{Accounts: l.Coverage.Accounts, StaleAccounts: l.Coverage.Stale, AccountsWithoutCounterpartyIDs: l.Coverage.WithoutCounterpartyIDs,
				HistoryStartsAfterMonthStart: l.Coverage.HistoryStartsAfterPeriodStart, HistoryStartsAfterCompareStart: l.Coverage.HistoryStartsAfterCompareStart}}
		for j, p := range l.Pairs {
			lj.PossibleOwnTransfers.Pairs[j] = cashFlowPairJSON{Amount: p.Amount,
				Out: cashFlowPairSideJSON{TransactionID: p.Out.TransactionID, AccountID: p.Out.AccountID, Date: p.Out.Date},
				In:  cashFlowPairSideJSON{TransactionID: p.In.TransactionID, AccountID: p.In.AccountID, Date: p.In.Date}}
		}
		out.Currencies[i] = lj
	}
	return out
}

// transferMarkJSON is the person's transfer mark of a bank transaction.
type transferMarkJSON struct {
	TransactionID banking.TransactionID `json:"transaction_id"`
	Mark          cashflow.Mark         `json:"mark"`
	By            deciderJSON           `json:"by"`
	DecidedAt     time.Time             `json:"decided_at"`
	Version       int64                 `json:"version"`
}

func toTransferMarkJSON(m cashflow.TransferMark) transferMarkJSON {
	by := deciderJSON{Kind: m.DecidedKind, UserID: strPtr(m.DecidedUser)}
	if m.DecidedVia != "" {
		v := m.DecidedVia
		by.Via = &v
	}
	return transferMarkJSON{TransactionID: m.TransactionID, Mark: m.Mark, By: by, DecidedAt: m.DecidedAt.UTC(), Version: m.Version}
}

func transferMarkError(err error) error {
	switch {
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such transaction")
	case errors.Is(err, cashflow.ErrNoMark):
		return NotFound(cashflow.ErrNoMark.Error())
	case errors.Is(err, cashflow.ErrNotBooked):
		return &Error{Status: http.StatusConflict, Code: CodeTransactionNotBooked, Message: cashflow.ErrNotBooked.Error(), Cause: err}
	}
	return err
}

// registerCashFlow registers GET /cash-flow and the transfer-mark routes
// (task B6a, ADR-0088). The cash flow reads bank facts, so it needs
// connections:read like the transaction list; a mark is the person's
// correction of how a bank fact counts, so changing one needs
// connections:write.
func registerCashFlow(s *Server, svc *bankconnect.Service, st cashflow.Store, todayFn today) {
	s.HandleAPI("GET "+CashFlowPath, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		for k := range q {
			if k != "month" {
				WriteError(w, r, Validation(k, "unknown parameter "+k+"; the cash flow takes month"))
				return
			}
		}
		t, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		m := t.YearMonth()
		if raw, ok := q["month"]; ok {
			if len(raw) != 1 {
				WriteError(w, r, Validation("month", "month may be given once, such as month=2026-11"))
				return
			}
			if m, err = calendar.ParseYearMonth(raw[0]); err != nil {
				WriteError(w, r, Validation("month", "month must be a month such as 2026-11"))
				return
			}
		}
		period, compare, _, err := cashflow.Spans(m, t)
		if errors.Is(err, cashflow.ErrFutureMonth) {
			WriteError(w, r, Validation("month", "month must not be after the current month, "+t.YearMonth().String()))
			return
		}
		if err != nil {
			WriteError(w, r, Validation("month", "month is out of range"))
			return
		}
		win, err := cashflow.Window(period, compare)
		if err != nil {
			WriteError(w, r, Validation("month", "month is out of range"))
			return
		}
		facts, err := st.Facts(r.Context(), win.From, win.To)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		views, err := svc.List(r.Context())
		if err != nil {
			WriteError(w, r, bankError(w, err))
			return
		}
		var accounts []cashflow.Account
		for _, v := range views {
			for _, a := range v.Accounts {
				accounts = append(accounts, cashflow.Account{ID: a.Account.ID, Currency: a.Account.Currency, Stale: a.Freshness.Stale})
			}
		}
		res, err := cashflow.Compute(m, t, facts, accounts)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, toCashFlowJSON(res))
	}))

	item := TransactionsPath + "/{id}/transfer-mark"
	txID := func(r *http.Request) (banking.TransactionID, bool) {
		id := r.PathValue("id")
		return banking.TransactionID(id), resource.ValidID(id)
	}
	// conflict answers a stale version with the mark as it is now.
	conflict := func(w http.ResponseWriter, r *http.Request, id banking.TransactionID, vc *resource.VersionConflictError) {
		if vc.Expected == 0 {
			// A mark exists and the request named no version.
			_, err := ExpectedVersion(r, nil)
			WriteError(w, r, err)
			return
		}
		cur, err := st.Mark(r.Context(), id)
		if err != nil {
			WriteError(w, r, transferMarkError(err))
			return
		}
		WriteError(w, r, VersionConflict(cur.Version, toTransferMarkJSON(cur)))
	}

	s.HandleAPI("GET "+item, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := txID(r)
		if !ok {
			WriteError(w, r, NotFound("no such transaction"))
			return
		}
		m, err := st.Mark(r.Context(), id)
		if err != nil {
			WriteError(w, r, transferMarkError(err))
			return
		}
		SetVersion(w, m.Version)
		WriteJSON(w, http.StatusOK, toTransferMarkJSON(m))
	}))

	s.HandleAPI("PUT "+item, Requires(grantConnectionsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := txID(r)
		if !ok {
			WriteError(w, r, NotFound("no such transaction"))
			return
		}
		var body struct {
			Mark    *cashflow.Mark `json:"mark"`
			Version *int64         `json:"version"`
		}
		if err := DecodeJSON(r, &body); err != nil {
			WriteError(w, r, err)
			return
		}
		switch {
		case body.Mark == nil:
			WriteError(w, r, fieldErrors([]commitments.FieldError{{Field: "mark", Message: "mark is required: own_transfer or not_own_transfer"}}))
			return
		case !body.Mark.Valid():
			WriteError(w, r, fieldErrors([]commitments.FieldError{{Field: "mark", Message: "mark must be own_transfer or not_own_transfer"}}))
			return
		}
		// A new mark needs no version; replacing one needs its version.
		var expected int64
		if len(r.Header.Values("If-Match")) > 0 || body.Version != nil {
			v, err := ExpectedVersion(r, body.Version)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			expected = v
		}
		removed, err := removedVersion(r, len(r.Header.Values("If-Match")) > 0 || body.Version != nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var m cashflow.TransferMark
		if removed != 0 {
			m, err = st.RestoreMark(r.Context(), matchActor(r), id, *body.Mark, removed)
		} else {
			m, err = st.SetMark(r.Context(), matchActor(r), id, *body.Mark, expected)
		}
		var vc *resource.VersionConflictError
		var superseded *resource.RemovalSupersededError
		switch {
		case errors.As(err, &superseded):
			const msg = "the transfer mark was set or removed again since this removal, so it was not restored"
			if superseded.Current == 0 {
				WriteError(w, r, removalSuperseded(msg, 0, nil))
				return
			}
			cur, err := st.Mark(r.Context(), id)
			if err != nil {
				WriteError(w, r, transferMarkError(err))
				return
			}
			WriteError(w, r, removalSuperseded(msg, cur.Version, toTransferMarkJSON(cur)))
			return
		case errors.As(err, &vc) && vc.Current == 0:
			WriteError(w, r, NotFound("the transaction has no transfer mark to replace; set one without a version"))
			return
		case errors.As(err, &vc):
			conflict(w, r, id, vc)
			return
		case err != nil:
			WriteError(w, r, transferMarkError(err))
			return
		}
		SetVersion(w, m.Version)
		WriteJSON(w, http.StatusOK, toTransferMarkJSON(m))
	}))

	s.HandleAPI("DELETE "+item, Requires(grantConnectionsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := txID(r)
		if !ok {
			WriteError(w, r, NotFound("no such transaction"))
			return
		}
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		err = st.ClearMark(r.Context(), matchActor(r), id, expected)
		var vc *resource.VersionConflictError
		switch {
		case errors.As(err, &vc):
			conflict(w, r, id, vc)
			return
		case err != nil:
			WriteError(w, r, transferMarkError(err))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
