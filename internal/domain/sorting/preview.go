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
	// Source names the rule or the session of an automatic value.
	Source string
	// Inherited is true for the value of the pending transaction this one
	// replaced.
	Inherited bool
}

// open reports whether a rule or the assistant (origin o) may write value.
func (h Held) open(value string, o organisation.Origin) bool {
	return h.Value != value && (h.Origin == "" || organisation.CanReplace(h.Origin, o))
}

// Stored is a stored transaction with what it has now.
type Stored struct {
	// Commitment is the category of the commitment this payment was confirmed
	// for, nil without one.
	Commitment *Held
	ID         string
	Date       calendar.Date
	Transaction
	MerchantName string
	Category     Held
	Title        Held
	Branch       Held
	Kind         Held
	// FeeOf is the payment this fee was charged for.
	FeeOf  Held
	Labels []Held
	// RemovedLabels are labels the person took off.
	RemovedLabels []string
	// Turned are the values by field that the person turned down or undid. No
	// rule and no session gives them again.
	Turned map[Field][]string
}

// Of returns what a field holds, of labels nothing.
func (s Stored) Of(f Field) Held {
	switch f {
	case FieldTitle:
		return s.Title
	case FieldBranch:
		return s.Branch
	case FieldKind:
		return s.Kind
	case FieldMerchant:
		return Held{Value: s.MerchantID, Origin: s.MerchantOrigin}
	case FieldCategory:
		return s.Category
	case FieldFeeOf:
		return s.FeeOf
	}
	return Held{}
}

// Label returns what holds for a label: the person's removal is a value of
// theirs without the label.
func (s Stored) Label(id string) Held {
	if i := slices.IndexFunc(s.Labels, func(h Held) bool { return h.Value == id }); i >= 0 {
		return s.Labels[i]
	}
	if slices.Contains(s.RemovedLabels, id) {
		return Held{Origin: organisation.OriginUser}
	}
	return Held{}
}

// Takes reports whether a value of origin o may be written: it is not there
// already, it was not turned down, and what holds may be replaced.
func (s Stored) Takes(f Field, value string, o organisation.Origin) bool {
	if value == "" || slices.Contains(s.Turned[f], value) {
		return false
	}
	if f == FieldLabels {
		return s.Label(value).open(value, o)
	}
	return s.Of(f).open(value, o)
}

// Verdict says what saving rules would do to one transaction.
type Verdict string

// Verdicts.
const (
	VerdictChanges Verdict = "changes"
	VerdictFits    Verdict = "fits"
	// VerdictKept: the person set another value or turned this one down.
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
	look := func(f Field, own, all *Decision) {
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
		held := st.Of(f)
		if f == FieldLabels {
			held = st.Label(all.Value)
		}
		switch {
		case held.Value == all.Value:
		case st.Takes(f, all.Value, organisation.OriginRule):
			out.Verdict = VerdictChanges
		default:
			kept = true
		}
	}
	look(FieldCategory, own.Category, res.Category)
	look(FieldTitle, own.Title, res.Title)
	look(FieldMerchant, own.Merchant, res.Merchant)
	for _, l := range own.Labels {
		mine := l // labels of all rules are added together, so a tried one always counts
		look(FieldLabels, &mine, &mine)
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
