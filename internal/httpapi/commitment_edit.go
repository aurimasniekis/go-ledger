package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// maxRemovals bounds how many occurrences one edit may name, for removal and
// for the new amount each.
const maxRemovals = 500

// commitmentEdit is a validated commitment patch: the body of PATCH and of
// its preview.
type commitmentEdit struct {
	cur              commitments.Commitment // at the version the patch is based on
	fields           commitments.Fields
	effective, today calendar.Date
	sel              commitments.Selection
	empty            bool // no writable member changes
}

// readCommitmentEdit reads and validates the patch; ok is false when it has
// answered with an error.
func readCommitmentEdit(w http.ResponseWriter, r *http.Request, st commitments.Store, todayFn today) (e commitmentEdit, ok bool) {
	fail := func(err error) (commitmentEdit, bool) {
		WriteError(w, r, err)
		return commitmentEdit{}, false
	}
	patch, err := DecodeMergePatch(r, append([]string{"version", "effective_from", "remove_occurrences", "apply_amount_to_occurrences"}, commitmentMembers...)...)
	if err != nil {
		return fail(err)
	}
	var bodyVersion *int64
	if patch.Has("version") {
		var v int64
		if patch.IsNull("version") || patch.Decode("version", &v) != nil {
			return fail(Validation("version", "version must be a positive integer"))
		}
		bodyVersion = &v
		delete(patch, "version")
	}
	if e.today, err = todayFn(r.Context()); err != nil {
		return fail(Internal(err))
	}
	if e.effective, err = effectiveFrom(patch, e.today); err != nil {
		return fail(err)
	}
	delete(patch, "effective_from")
	for _, m := range []struct {
		name string
		into *[]string
	}{{"remove_occurrences", &e.sel.Remove}, {"apply_amount_to_occurrences", &e.sel.Reprice}} {
		if !patch.Has(m.name) {
			continue
		}
		bad := Validation(m.name, fmt.Sprintf("%s must be a list of up to %d occurrence identifiers", m.name, maxRemovals))
		if patch.IsNull(m.name) || patch.Decode(m.name, m.into) != nil || len(*m.into) > maxRemovals {
			return fail(bad)
		}
		for _, id := range *m.into {
			if !resource.ValidID(id) {
				return fail(bad)
			}
		}
		delete(patch, m.name)
	}
	expected, err := ExpectedVersion(r, bodyVersion)
	if err != nil {
		return fail(err)
	}
	var nulls []commitments.FieldError
	for _, m := range commitmentMembers {
		if requiredCommitmentMembers[m] && patch.IsNull(m) {
			nulls = append(nulls, commitments.FieldError{Field: m, Message: m + " is required and cannot be cleared"})
		}
	}
	if len(nulls) > 0 {
		return fail(fieldErrors(nulls))
	}
	if e.cur, err = st.Get(r.Context(), r.PathValue("id")); err != nil {
		return fail(err)
	}
	if e.cur.Version != expected {
		return fail(VersionConflict(e.cur.Version, toCommitmentJSON(e.cur)))
	}
	if len(patch) == 0 {
		e.fields, e.empty = e.cur.Fields, true
		return e, true
	}
	fields, ferrs, err := applyCommitmentPatch(e.cur, patch)
	if err != nil {
		return fail(err)
	}
	if len(ferrs) > 0 {
		return fail(fieldErrors(ferrs))
	}
	e.fields = fields
	return e, true
}

// writeCommitmentEditError answers a store error of an edit or its preview.
func writeCommitmentEditError(w http.ResponseWriter, r *http.Request, st commitments.Store, id string, err error) {
	var vc *resource.VersionConflictError
	if errors.As(err, &vc) {
		if now, gerr := st.Get(r.Context(), id); gerr == nil {
			WriteError(w, r, VersionConflict(now.Version, toCommitmentJSON(now)))
			return
		}
	}
	WriteError(w, r, commitmentError(err))
}

type dueJSON struct {
	DueDate calendar.Date `json:"due_date"`
	Amount  money.Money   `json:"amount"`
}

func toDueJSON(p *occurrences.Planned) *dueJSON {
	if p == nil {
		return nil
	}
	return &dueJSON{DueDate: p.DueDate, Amount: p.Amount}
}

type occurrenceChangeJSON struct {
	OccurrenceID *string             `json:"occurrence_id"`
	Month        calendar.YearMonth  `json:"month"`
	Outcome      occurrences.Outcome `json:"outcome"`
	Before       *dueJSON            `json:"before"`
	After        *dueJSON            `json:"after"`
	LeftOver     bool                `json:"left_over"`
	LeftOverFrom *calendar.Date      `json:"left_over_from"`
	// KeptAmount is set for a stored date that the edit leaves expecting
	// another amount than the commitment's; null otherwise.
	KeptAmount *keptAmountJSON `json:"kept_amount"`
}

// keptAmountJSON says what naming a kept date in apply_amount_to_occurrences
// would do to it (ADR-0129). Nothing is done to its payments.
type keptAmountJSON struct {
	NewAmount    money.Money     `json:"new_amount"`
	PaidAmount   money.Money     `json:"paid_amount"`
	StatusBefore payments.Status `json:"status_before"`
	StatusAfter  payments.Status `json:"status_after"`
	// PaidMatchesNewAmount is true when the counted payments come to exactly
	// the new amount: a client may offer it already chosen.
	PaidMatchesNewAmount bool `json:"paid_matches_new_amount"`
	ThisDateOnly         bool `json:"this_date_only"`
}

// keptAmounts fills the KeptAmount of the preview's changes: amount is the
// commitment's after the edit.
func keptAmounts(ctx context.Context, out *editPreviewJSON, p occurrences.Preview, amount money.Money, occ occurrences.Reader, pay payments.Store, t calendar.Date) error {
	var ids []string
	var at []int
	for i, c := range p.Changes {
		if c.ID == "" || c.After == nil || c.After.Amount.Currency() != amount.Currency() {
			continue
		}
		if cmp, err := c.After.Amount.Cmp(amount); err != nil || cmp == 0 {
			continue
		}
		ids, at = append(ids, c.ID), append(at, i)
	}
	if len(ids) == 0 {
		return nil
	}
	facts, err := pay.Facts(ctx, ids)
	if err != nil {
		return err
	}
	for k, id := range ids {
		o, err := occ.Get(ctx, id)
		if err != nil {
			return err
		}
		before := payments.Derive(ctx, o, facts[id], t, nil)
		o.Amount = amount
		after := payments.Derive(ctx, o, facts[id], t, nil)
		matches, err := before.Paid.Cmp(amount)
		if err != nil {
			return err
		}
		unpaid := before.Override != nil && before.Override.Status == payments.OverrideUnpaid && before.OverrideApplied
		out.Occurrences[at[k]].KeptAmount = &keptAmountJSON{NewAmount: amount, PaidAmount: before.Paid, StatusBefore: before.Status,
			StatusAfter: after.Status, PaidMatchesNewAmount: matches == 0 && !unpaid, ThisDateOnly: o.OwnAmount()}
	}
	return nil
}

type editPreviewJSON struct {
	CommitmentID     string                 `json:"commitment_id"`
	Version          int64                  `json:"version"`
	EffectiveFrom    calendar.Date          `json:"effective_from"`
	GeneratedThrough *calendar.YearMonth    `json:"generated_through"`
	NextAfter        *dueJSON               `json:"next_after_generated"`
	Occurrences      []occurrenceChangeJSON `json:"occurrences"`
}

func toEditPreviewJSON(commitmentID string, p occurrences.Preview) editPreviewJSON {
	out := editPreviewJSON{CommitmentID: commitmentID, Version: p.Version, EffectiveFrom: p.Effective,
		NextAfter: toDueJSON(p.Next), Occurrences: make([]occurrenceChangeJSON, len(p.Changes))}
	if p.HasThrough {
		out.GeneratedThrough = &p.Through
	}
	for i, c := range p.Changes {
		j := occurrenceChangeJSON{Month: c.Month, Outcome: c.Outcome, Before: toDueJSON(c.Before), After: toDueJSON(c.After), LeftOver: c.LeftOver, LeftOverFrom: c.LeftOverFrom}
		if c.ID != "" {
			j.OccurrenceID = &c.ID
		}
		out.Occurrences[i] = j
	}
	return out
}
