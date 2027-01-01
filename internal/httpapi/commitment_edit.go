package httpapi

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// maxRemovals bounds how many occurrences one edit may name for removal.
const maxRemovals = 500

// commitmentEdit is a validated commitment patch: the body of PATCH and of
// its preview.
type commitmentEdit struct {
	cur              commitments.Commitment // at the version the patch is based on
	fields           commitments.Fields
	effective, today calendar.Date
	remove           []string
	empty            bool // no writable member changes
}

// readCommitmentEdit reads and validates the patch; ok is false when it has
// answered with an error.
func readCommitmentEdit(w http.ResponseWriter, r *http.Request, st commitments.Store, todayFn today) (e commitmentEdit, ok bool) {
	fail := func(err error) (commitmentEdit, bool) {
		WriteError(w, r, err)
		return commitmentEdit{}, false
	}
	patch, err := DecodeMergePatch(r, append([]string{"version", "effective_from", "remove_occurrences"}, commitmentMembers...)...)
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
	if patch.Has("remove_occurrences") {
		bad := Validation("remove_occurrences", fmt.Sprintf("remove_occurrences must be a list of up to %d occurrence identifiers", maxRemovals))
		if patch.IsNull("remove_occurrences") || patch.Decode("remove_occurrences", &e.remove) != nil || len(e.remove) > maxRemovals {
			return fail(bad)
		}
		for _, id := range e.remove {
			if !resource.ValidID(id) {
				return fail(bad)
			}
		}
		delete(patch, "remove_occurrences")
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
