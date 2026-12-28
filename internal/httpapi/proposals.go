package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

type proposalPaymentJSON struct {
	TransactionID banking.TransactionID `json:"transaction_id"`
	AccountID     banking.AccountID     `json:"account_id"`
	Date          calendar.Date         `json:"date"`
	Amount        money.Money           `json:"amount"`
	// Description is the bank's own text.
	Description string `json:"description"`
}

// proposalDraftJSON is the commitment the form is filled in with; nothing is
// saved until the person saves it.
type proposalDraftJSON struct {
	Name      string               `json:"name"`
	Kind      commitments.Kind     `json:"kind"`
	Amount    money.Money          `json:"amount"`
	Schedule  commitments.Schedule `json:"schedule"`
	StartDate *calendar.Date       `json:"start_date"`
}

type proposalJSON struct {
	ID           string                `json:"id"`
	Name         string                `json:"name"`
	Merchant     *look                 `json:"merchant"`
	Amount       money.Money           `json:"amount"`
	EveryMonths  int                   `json:"every_months"`
	Looks        proposals.Looks       `json:"looks_like"`
	Origin       proposals.Origin      `json:"origin"`
	State        proposals.State       `json:"state"`
	CommitmentID *string               `json:"commitment_id"`
	Payments     []proposalPaymentJSON `json:"payments"`
	Draft        proposalDraftJSON     `json:"draft"`
	Version      int64                 `json:"version"`
	CreatedAt    time.Time             `json:"created_at"`
	UpdatedAt    time.Time             `json:"updated_at"`
}

type proposalsJSON struct {
	Items      []proposalJSON `json:"items"`
	NextCursor *string        `json:"next_cursor"`
	Notice     string         `json:"notice"`
}

// draft fills in the commitment a series would be.
func draft(p proposals.Proposal, payments []proposalPaymentJSON) proposalDraftJSON {
	out := proposalDraftJSON{Name: p.Name, Kind: commitments.KindSubscription, Amount: p.Amount}
	if r := []rune(out.Name); len(r) > commitments.MaxName {
		out.Name = string(r[:commitments.MaxName])
	}
	if p.Looks != proposals.LooksSubscription {
		out.Kind = commitments.KindService
	}
	if len(payments) == 0 {
		return out
	}
	last := payments[len(payments)-1].Date
	if p.EveryMonths == 12 {
		out.Schedule = commitments.Annual(last.Month(), last.Day())
	} else {
		out.Schedule = commitments.Monthly(p.EveryMonths, last.Day())
	}
	// It starts with the next payment, so that the ones already made are not
	// shown as missed.
	if next, err := last.YearMonth().AddMonths(p.EveryMonths); err == nil {
		if d, err := calendar.ClampedDate(next.Year(), next.Month(), last.Day()); err == nil {
			out.StartDate = &d
		}
	}
	return out
}

func toProposalJSON(ctx context.Context, p proposals.Proposal, texts map[banking.TransactionID]proposals.Text, ms merchants.Store) (proposalJSON, error) {
	out := proposalJSON{ID: p.ID, Name: p.Name, Amount: p.Amount, EveryMonths: p.EveryMonths, Looks: p.Looks, Origin: p.Origin, State: p.State,
		CommitmentID: strPtr(p.CommitmentID), Payments: []proposalPaymentJSON{}, Version: p.Version, CreatedAt: p.CreatedAt.UTC(), UpdatedAt: p.UpdatedAt.UTC()}
	if p.MerchantID != "" {
		m, err := merchantLook(ctx, ms, p.MerchantID)
		if err != nil {
			return out, err
		}
		out.Merchant = m
	}
	for _, id := range p.TransactionIDs {
		t, ok := texts[id]
		if !ok {
			continue
		}
		out.Payments = append(out.Payments, proposalPaymentJSON{TransactionID: id, AccountID: t.AccountID, Date: t.Date, Amount: t.Amount.Abs(), Description: t.Description})
	}
	out.Draft = draft(p, out.Payments)
	return out, nil
}

func proposalError(err error) error {
	switch {
	case errors.Is(err, proposals.ErrUnknownCommitment):
		return Validation("commitment_id", proposals.ErrUnknownCommitment.Error())
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such proposal")
	case errors.Is(err, proposals.ErrNotOpen):
		return Conflict(proposals.ErrNotOpen.Error())
	}
	return err
}

var proposalsListSpec = ListSpec{Filters: map[string]FilterSpec{
	"state": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		switch proposals.State(v) {
		case proposals.StateOpen, proposals.StateAccepted, proposals.StateDismissed:
			return nil
		}
		return errors.New("state must be open, accepted or dismissed")
	}},
}}

// registerProposals registers the proposals. They list bank text, so every
// route needs banking:read besides the commitments grant.
func registerProposals(s *Server, d SpendingDeps, ms merchants.Store, todayFn today) {
	one := func(w http.ResponseWriter, r *http.Request, p proposals.Proposal) {
		texts, err := d.Texts.Texts(r.Context())
		if err != nil {
			WriteError(w, r, err)
			return
		}
		out, err := toProposalJSON(r.Context(), p, texts, ms)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		SetVersion(w, p.Version)
		WriteJSON(w, http.StatusOK, out)
	}

	// The route's grant is the narrower one; the commitments grant is checked
	// besides it.
	s.HandleAPI("GET "+ProposalsPath, Requires(grantBankingRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !requireAlso(w, r, grantCommitmentsRead) {
			return
		}
		q, err := ParseList(r, proposalsListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		states := q.Filter("state", OpEq)
		if len(states) == 0 {
			states = []string{string(proposals.StateOpen)}
		}
		t, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		// The first page looks for series again; the later ones read what it
		// recorded.
		var all []proposals.Proposal
		if q.After == "" {
			all, err = d.Proposals.Refresh(r.Context(), t)
		} else {
			all, err = d.Proposals.Store.List(r.Context())
		}
		if err != nil {
			WriteError(w, r, err)
			return
		}
		texts, err := d.Texts.Texts(r.Context())
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var page []proposalJSON
		for _, p := range all { // newest first
			if (q.After != "" && p.ID >= q.After) || len(page) > q.Limit {
				continue
			}
			match := false
			for _, st := range states {
				match = match || string(p.State) == st
			}
			if !match {
				continue
			}
			j, err := toProposalJSON(r.Context(), p, texts, ms)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			page = append(page, j)
		}
		pg := NewPage(page, q, func(p proposalJSON) string { return p.ID })
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, proposalsJSON{Items: pg.Items, NextCursor: pg.NextCursor, Notice: proposals.Notice})
	}))

	decide := func(accept bool) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !requireAlso(w, r, grantBankingRead) {
				return
			}
			var body struct {
				CommitmentID string `json:"commitment_id"`
				Version      *int64 `json:"version"`
			}
			if accept || r.ContentLength != 0 {
				if err := DecodeJSON(r, &body); err != nil {
					WriteError(w, r, err)
					return
				}
			}
			switch {
			case accept && body.CommitmentID == "":
				WriteError(w, r, Validation("commitment_id", "commitment_id is required: save the commitment first"))
				return
			case !accept && body.CommitmentID != "":
				WriteError(w, r, Validation("commitment_id", "dismissing takes no commitment"))
				return
			}
			expected, err := ExpectedVersion(r, body.Version)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			id := r.PathValue("id")
			var p proposals.Proposal
			if accept {
				p, err = d.Proposals.Store.Accept(r.Context(), matchActor(r), id, expected, body.CommitmentID)
			} else {
				p, err = d.Proposals.Store.Dismiss(r.Context(), matchActor(r), id, expected)
			}
			var vc *resource.VersionConflictError
			if errors.As(err, &vc) {
				cur, gerr := d.Proposals.Store.Get(r.Context(), id)
				if gerr != nil {
					WriteError(w, r, proposalError(gerr))
					return
				}
				WriteError(w, r, VersionConflict(cur.Version, map[string]any{"id": cur.ID, "state": cur.State, "version": cur.Version}))
				return
			}
			if err != nil {
				WriteError(w, r, proposalError(err))
				return
			}
			one(w, r, p)
		})
	}
	item := ProposalsPath + "/{id}"
	s.HandleAPI("POST "+item+"/accept", Requires(grantCommitmentsWrite), decide(true))
	s.HandleAPI("POST "+item+"/dismiss", Requires(grantCommitmentsWrite), decide(false))
}
