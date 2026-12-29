package sorting

import (
	"math/big"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// How says how a person came to a category.
type How string

// Ways to choose. Only a corrected value and one set by hand make a rule; an
// accepted one supports a proposal.
const (
	HowAccepted  How = "accepted"
	HowCorrected How = "corrected"
	HowByHand    How = "by_hand"
)

// Choice is the category a person decided for one transaction of a merchant.
type Choice struct {
	TransactionID string
	Amount        money.Money
	// CategoryID is empty when the person chose no category.
	CategoryID string
	How        How
	At         time.Time
}

// Lesson is what a choice teaches. With none of its members set, the choice is
// only an example.
type Lesson struct {
	// Make is a rule that can be made without asking.
	Make *Fields
	// Propose are rules to offer: one, or two that meet at a limit.
	Propose []Fields
	// Limit belongs to two proposed rules.
	Limit *Limit
	// Replaces are the rules that Make or Propose take the place of.
	Replaces []string
}

// Learn says what the choice of a category at a known merchant teaches
// (ADR-0123, point 4). earlier are the person's other choices at the merchant,
// rules all rules.
func Learn(merchantID string, now Choice, earlier []Choice, rules []Rule) Lesson {
	if merchantID == "" || now.CategoryID == "" || now.How == HowAccepted {
		return Lesson{}
	}
	all := []Choice{now}
	for _, c := range earlier {
		if c.TransactionID != now.TransactionID {
			all = append(all, c)
		}
	}
	if settled(merchantID, all, rules) {
		return Lesson{}
	}
	if agree(all) {
		f := plain(merchantID, now.CategoryID)
		other, ok := Conflict("", f, rules)
		if !ok {
			return Lesson{Make: &f}
		}
		// The rule keeps its labels and title; only the category is new.
		f = other.Fields
		f.Set.CategoryID = now.CategoryID
		if other.MadeBy == MadeByLearned {
			return Lesson{Make: &f, Replaces: []string{other.ID}}
		}
		return Lesson{Propose: []Fields{f}, Replaces: []string{other.ID}}
	}
	l, ok := SuggestLimit(all)
	if !ok {
		return Lesson{}
	}
	below, from := plain(merchantID, l.BelowCategory), plain(merchantID, l.FromCategory)
	below.Match.AmountBelow, from.Match.AmountFrom = &l.At, &l.At
	lesson := Lesson{Limit: &l}
	for _, r := range rules {
		if !gives(r, below.Match, l.At.Currency()) {
			continue
		}
		lesson.Replaces = append(lesson.Replaces, r.ID)
		// What else the old rule gave stays with its category.
		for _, f := range []*Fields{&below, &from} {
			if f.Set.CategoryID == r.Set.CategoryID && f.Set.Title == "" && len(f.Set.LabelIDs) == 0 {
				f.Set.Title, f.Set.LabelIDs = r.Set.Title, r.Set.LabelIDs
			}
		}
	}
	lesson.Propose = []Fields{below, from}
	return lesson
}

// gives reports whether two rules that meet at a limit take the place of r: a
// rule for the same merchant and any direction that gives a category by an
// amount in currency c, or a learned one that gives it for every amount.
func gives(r Rule, m Match, c money.Currency) bool {
	return r.Enabled && r.Set.CategoryID != "" && r.Match.MerchantID == m.MerchantID && r.Match.Direction == "" &&
		(r.Match.hasRange() && r.Match.currency() == c || !r.Match.hasRange() && r.MadeBy == MadeByLearned)
}

// Ready returns the rule that a merchant's choices already add up to, for the
// list offered on first use: at least two that agree and none against.
func Ready(merchantID string, choices []Choice, rules []Rule) (Fields, bool) {
	if len(choices) < 2 || choices[0].CategoryID == "" || !agree(choices) || settled(merchantID, choices, rules) {
		return Fields{}, false
	}
	f := plain(merchantID, choices[0].CategoryID)
	_, conflict := Conflict("", f, rules)
	return f, !conflict
}

// Proposal is a rule that earlier choices add up to.
type Proposal struct {
	Fields
	MerchantName string
	// Choices is how many payments the person gave this category.
	Choices int
}

func plain(merchantID, categoryID string) Fields {
	return Fields{Match: Match{MerchantID: merchantID}, Set: Set{CategoryID: categoryID}, Enabled: true}
}

func agree(choices []Choice) bool {
	return !slices.ContainsFunc(choices, func(c Choice) bool { return c.CategoryID != choices[0].CategoryID })
}

// settled reports whether the merchant's own rules already give every choice.
func settled(merchantID string, choices []Choice, rules []Rule) bool {
	own := slices.DeleteFunc(slices.Clone(rules), func(r Rule) bool { return r.Match.MerchantID != merchantID })
	s := NewSorter(own)
	return !slices.ContainsFunc(choices, func(c Choice) bool {
		got := s.Sort(Transaction{Amount: c.Amount, MerchantID: merchantID})
		return got.Category == nil || got.Category.Value != c.CategoryID
	})
}

// Limit is an amount that tells two categories apart: below it one, from it
// on the other.
type Limit struct {
	At            money.Money
	BelowCategory string
	FromCategory  string
	// Rounder is what the nearest rounder limit would get wrong; nil when
	// there is none.
	Rounder *Rounder
}

// Rounder is a rounder limit that does not fit all payments.
type Rounder struct {
	At money.Money
	// Wrong is how many payments it puts on the wrong side, Example the first.
	Wrong   int
	Example Choice
}

// SuggestLimit finds the roundest amount that separates two categories. There
// is none when there are more than two, the amounts overlap or the currencies
// differ.
func SuggestLimit(choices []Choice) (Limit, bool) {
	if len(choices) < 2 {
		return Limit{}, false
	}
	sorted := slices.Clone(choices)
	currency := sorted[0].Amount.Currency()
	scale := int32(0)
	for _, c := range sorted {
		if c.CategoryID == "" || !c.Amount.IsValid() || c.Amount.Currency() != currency {
			return Limit{}, false
		}
		scale = max(scale, c.Amount.Amount().Scale())
	}
	slices.SortStableFunc(sorted, func(a, b Choice) int { return abs(a).Cmp(abs(b)) })
	turn := slices.IndexFunc(sorted, func(c Choice) bool { return c.CategoryID != sorted[0].CategoryID })
	if turn < 0 || !agree(sorted[turn:]) || abs(sorted[turn-1]).Equal(abs(sorted[turn])) {
		return Limit{}, false
	}
	l := Limit{BelowCategory: sorted[0].CategoryID, FromCategory: sorted[turn].CategoryID}
	at, step := roundest(units(abs(sorted[turn-1]), scale), units(abs(sorted[turn]), scale))
	l.At = amount(at, scale, currency)

	// The next rounder limit is a multiple of a larger step on either side.
	for i := 0; i < 4 && l.Rounder == nil; i++ {
		step = nextStep(step)
		down := new(big.Int).Mul(new(big.Int).Div(at, step), step)
		if down.Cmp(at) == 0 {
			continue
		}
		for _, n := range []*big.Int{down, new(big.Int).Add(down, step)} {
			if n.Sign() <= 0 {
				continue
			}
			r := misfits(sorted, l, amount(n, scale, currency))
			if r.Wrong > 0 && (l.Rounder == nil || r.Wrong < l.Rounder.Wrong) {
				l.Rounder = &r
			}
		}
	}
	return l, true
}

func misfits(choices []Choice, l Limit, at money.Money) Rounder {
	r := Rounder{At: at}
	for _, c := range choices {
		want := l.FromCategory
		if abs(c).Cmp(at.Amount()) < 0 {
			want = l.BelowCategory
		}
		if c.CategoryID != want {
			if r.Wrong == 0 {
				r.Example = c
			}
			r.Wrong++
		}
	}
	return r
}

func abs(c Choice) money.Decimal { return c.Amount.Amount().Abs() }

// units is d in the smallest unit of scale.
func units(d money.Decimal, scale int32) *big.Int {
	n := d.Coefficient()
	return n.Mul(n, new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(scale-d.Scale())), nil))
}

func amount(n *big.Int, scale int32, c money.Currency) money.Money {
	d := money.MustParseDecimal(n.String()).Mul(money.NewDecimal(1, scale))
	m, err := money.New(d, c)
	if err != nil {
		panic(err) // the currency comes from a valid amount
	}
	return m
}

// roundest returns the multiple of the largest step 1, 5, 10, 50, … that lies
// above low and not above high, nearest to their middle, and the step.
func roundest(low, high *big.Int) (at, step *big.Int) {
	step = big.NewInt(1)
	for s := nextStep(step); s.Cmp(high) <= 0; s = nextStep(s) {
		if last := multiple(high, s); last.Cmp(low) > 0 {
			step = s
		}
	}
	at = multiple(high, step)
	double := new(big.Int).Add(low, high) // twice the middle
	// There are at most four such multiples, or a larger step would fit too.
	for {
		down := new(big.Int).Sub(at, step)
		if down.Cmp(low) <= 0 || new(big.Int).Add(at, down).Cmp(double) < 0 {
			return at, step
		}
		at = down
	}
}

func multiple(n, step *big.Int) *big.Int {
	return new(big.Int).Mul(new(big.Int).Div(n, step), step)
}

func nextStep(s *big.Int) *big.Int {
	if s.String()[0] == '1' {
		return new(big.Int).Mul(s, big.NewInt(5))
	}
	return new(big.Int).Mul(s, big.NewInt(2))
}
