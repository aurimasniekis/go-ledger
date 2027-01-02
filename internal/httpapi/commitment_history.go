package httpapi

import (
	"errors"
	"net/http"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// historyItemJSON is an occurrence of a commitment's history: the monthly
// view's item, plus whether a change of schedule left it over (ADR-0027).
type historyItemJSON struct {
	monthSummaryItemJSON
	LeftOver     bool           `json:"left_over"`
	LeftOverFrom *calendar.Date `json:"left_over_from"`
}

type historyJSON struct {
	Page[historyItemJSON]
	// LastPaid is the occurrence paid most recently, wherever it is in the
	// list; null when none is paid.
	LastPaid *historyItemJSON `json:"last_paid"`
}

// registerCommitmentHistory serves a commitment's stored occurrences of all
// months, newest first. It never materialises.
func registerCommitmentHistory(s *Server, st occurrences.Reader, pay payments.Store, cs commitments.Store, plans deferrals.Reader, todayFn today, grace payments.GraceFunc) {
	s.HandleAPI("GET "+CommitmentsPath+"/{id}/occurrences", Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fail := func(err error) { WriteError(w, r, err) }
		hist, ok := st.(occurrences.HistoryReader)
		if !ok || cs == nil || pay == nil {
			fail(Internal(errors.New("commitments: the history cannot be read")))
			return
		}
		id := r.PathValue("id")
		q, err := ParseList(r, ListSpec{Scope: id})
		if err != nil {
			fail(err)
			return
		}
		c, err := cs.Get(r.Context(), id)
		if err != nil {
			fail(err)
			return
		}
		t, err := todayFn(r.Context())
		if err != nil {
			fail(Internal(err))
			return
		}
		all, pending, err := hist.History(r.Context(), id)
		if err != nil {
			fail(err)
			return
		}
		ids := make([]string, len(all))
		for i, e := range all {
			ids[i] = e.ID
		}
		facts := map[string]payments.Facts{}
		active := map[string]deferrals.Plan{}
		if len(ids) > 0 {
			if facts, err = pay.Facts(r.Context(), ids); err != nil {
				fail(err)
				return
			}
			if plans != nil {
				if active, err = plans.Active(r.Context(), ids); err != nil {
					fail(err)
					return
				}
			}
		}
		p, _ := authz.FromContext(r.Context())
		bankText := p.Allows(grantBankingRead)
		terms := occurrences.TermsOf(c.Fields)
		items := make([]historyItemJSON, len(all))
		var lastPaid *historyItemJSON
		var lastRow *monthview.Paid
		for i, e := range all {
			st := payments.Derive(r.Context(), e.Occurrence, facts[e.ID], t, grace)
			row := monthview.Row{Occurrence: e.Occurrence, State: st, CommitmentName: c.Name, CommitmentKind: c.Kind,
				Evidence: facts[e.ID].Evidence, Paid: monthview.PaidOf(e.Occurrence, st, facts[e.ID].Evidence),
				CommitmentAmount: monthview.NewerAmount(e.Occurrence, st, c.Amount, t)}
			if pl, ok := active[e.ID]; ok {
				row.Deferral = &pl
			}
			items[i] = historyItemJSON{monthSummaryItemJSON: toSummaryItemJSON(row, t, bankText)}
			items[i].LeftOver, items[i].LeftOverFrom = terms.LeftOver(e, t, pending)
			// Newest due date first, so of two paid on one day the later due date stays.
			if row.Paid != nil && (lastRow == nil || row.Paid.Date.After(lastRow.Date)) {
				lastRow, lastPaid = row.Paid, &items[i]
			}
		}
		if q.After != "" {
			k := slices.IndexFunc(items, func(it historyItemJSON) bool { return it.ID == q.After })
			if k < 0 {
				fail(Validation("cursor", "cursor is not valid; start again from the first page"))
				return
			}
			items = items[k+1:]
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, historyJSON{Page: NewPage(items, q, func(it historyItemJSON) string { return it.ID }), LastPaid: lastPaid})
	}))
}
