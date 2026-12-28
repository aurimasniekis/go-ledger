package sorting

import (
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// Held is the value a transaction has in one field now.
type Held struct {
	Value string
	// Origin is empty when nothing is recorded; Value may be empty when the
	// person chose none.
	Origin organisation.Origin
}

// Stored is a stored transaction with what it has now.
type Stored struct {
	ID   string
	Date calendar.Date
	Transaction
	Category Held
	Title    Held
	Labels   []Held
	// RemovedLabels are labels the person took off.
	RemovedLabels []string
}

// Verdict says what saving rules would do to one transaction.
type Verdict string

// Verdicts.
const (
	VerdictChanges Verdict = "changes"
	VerdictFits    Verdict = "fits"
	// VerdictKept: the person set another value, which stays.
	VerdictKept Verdict = "kept"
	// VerdictOther: a more specific rule decides.
	VerdictOther Verdict = "other_rule"
)

// Tried is one matching transaction of a preview.
type Tried struct {
	Stored  Stored
	Verdict Verdict
	// RuleID is the tried rule that matched first.
	RuleID string
	// Result is what all rules together say.
	Result Result
	// Differs marks a category the person set differently from the rule: a
	// sign that the limit or the rule is wrong.
	Differs bool
}

// Preview counts what the tried rules would do to stored transactions.
type Preview struct {
	Changes, Fits, Kept, Other int
	// Items are the matching transactions by amount, without their sign.
	Items []Tried
}

// Try applies the tried rules together with the others. tried replace others
// with the same ID; replaced are left out.
func Try(tried, others []Rule, replaced []string, stored []Stored) Preview {
	ids := map[string]bool{}
	all := slices.Clone(tried)
	for _, r := range tried {
		ids[r.ID] = true
	}
	for _, r := range others {
		if !ids[r.ID] && !slices.Contains(replaced, r.ID) {
			all = append(all, r)
		}
	}
	mine, every := NewSorter(tried), NewSorter(all)
	var p Preview
	for _, st := range stored {
		if t, ok := try(mine, every, ids, st); ok {
			switch t.Verdict {
			case VerdictChanges:
				p.Changes++
			case VerdictFits:
				p.Fits++
			case VerdictKept:
				p.Kept++
			case VerdictOther:
				p.Other++
			}
			p.Items = append(p.Items, t)
		}
	}
	slices.SortStableFunc(p.Items, func(a, b Tried) int {
		return a.Stored.Amount.Amount().Abs().Cmp(b.Stored.Amount.Amount().Abs())
	})
	return p
}

func try(mine, every Sorter, ids map[string]bool, st Stored) (Tried, bool) {
	res := every.Sort(st.Transaction)
	// A merchant given by any rule counts for the tried rules as well.
	t := st.Transaction
	if res.Merchant != nil && t.MerchantOrigin != organisation.OriginUser {
		t.MerchantID = res.Merchant.Value
	}
	own := mine.Sort(t)
	if own.Category == nil && own.Title == nil && own.Merchant == nil && len(own.Labels) == 0 {
		return Tried{}, false
	}
	out := Tried{Stored: st, Result: res, Verdict: VerdictFits}
	kept, decides, wanted := false, false, false
	look := func(own, all *Decision, held Held) {
		if own == nil {
			return
		}
		if out.RuleID == "" {
			out.RuleID = own.RuleID
		}
		if all == nil || !ids[all.RuleID] {
			wanted = true
			return
		}
		decides = true
		switch {
		case held.Origin != "" && held.Value == all.Value:
		case held.Origin != "" && !organisation.CanReplace(held.Origin, organisation.OriginRule):
			kept = true
		default:
			out.Verdict = VerdictChanges
		}
	}
	look(own.Category, res.Category, st.Category)
	look(own.Title, res.Title, st.Title)
	look(own.Merchant, res.Merchant, Held{Value: st.MerchantID, Origin: st.MerchantOrigin})
	for _, l := range own.Labels {
		held := Held{}
		if i := slices.IndexFunc(st.Labels, func(h Held) bool { return h.Value == l.Value }); i >= 0 {
			held = st.Labels[i]
		} else if slices.Contains(st.RemovedLabels, l.Value) {
			held = Held{Origin: organisation.OriginUser}
		}
		mine := l // labels of all rules are added together, so a tried one always counts
		look(&mine, &mine, held)
	}
	out.Differs = own.Category != nil && st.Category.Origin == organisation.OriginUser && st.Category.Value != own.Category.Value
	if out.Verdict != VerdictChanges {
		switch {
		case kept:
			out.Verdict = VerdictKept
		case !decides && wanted:
			out.Verdict = VerdictOther
		}
	}
	return out, true
}
