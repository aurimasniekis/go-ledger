package sorting

import (
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

func eur(s string) *money.Money { m := money.MustParse(s, "EUR"); return &m }

var day = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

func rule(id string, m Match, s Set) Rule {
	return Rule{ID: id, Fields: Fields{Match: m, Set: s, Enabled: true}, MadeBy: MadeByPerson, CreatedAt: day}
}

func TestMatches(t *testing.T) {
	shop := Transaction{Text: "CARD Voltra  Riverside", Amount: *eur("-15.00"), MerchantID: "m1"}
	for name, c := range map[string]struct {
		m    Match
		t    Transaction
		want bool
	}{
		"merchant":            {Match{MerchantID: "m1"}, shop, true},
		"other merchant":      {Match{MerchantID: "m2"}, shop, false},
		"no merchant":         {Match{MerchantID: "m1"}, Transaction{Amount: *eur("-1")}, false},
		"nothing asked":       {Match{}, Transaction{Amount: *eur("-1")}, false},
		"below, at the limit": {Match{MerchantID: "m1", AmountBelow: eur("15")}, shop, false},
		"from, at the limit":  {Match{MerchantID: "m1", AmountFrom: eur("15")}, shop, true},
		"below by a cent":     {Match{MerchantID: "m1", AmountBelow: eur("15.01")}, shop, true},
		"another currency":    {Match{MerchantID: "m1", AmountBelow: func() *money.Money { m := money.MustParse("99", "USD"); return &m }()}, shop, false},
		"in, but it went out": {Match{MerchantID: "m1", Direction: DirectionIn}, shop, false},
		"incoming, no sign":   {Match{MerchantID: "m1", Direction: DirectionIn, AmountFrom: eur("10")}, Transaction{Amount: *eur("12"), MerchantID: "m1"}, true},
		"words":               {Match{Words: "voltra riverside"}, shop, true},
		"half a word":         {Match{Words: "volt"}, shop, false},
		"end of a word":       {Match{Words: "side"}, shop, false},
		"words, wrong amount": {Match{Words: "voltra", AmountFrom: eur("20")}, shop, false},
	} {
		if got := c.m.Matches(c.t); got != c.want {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
	for text, want := range map[string]bool{
		"paytap *noodleyard.example": true, "NOODLEYARD": true, "xnoodleyard noodleyard": true, "noodleyards": false,
		"noodleyard2": false, "": false,
	} {
		if got := containsWords(WordsKey(text), "noodleyard"); got != want {
			t.Errorf("%q: %v, want %v", text, got, want)
		}
	}
}

func TestOrder(t *testing.T) {
	later := func(r Rule) Rule { r.CreatedAt = day.Add(time.Hour); return r }
	want := []Rule{
		rule("long words, range", Match{Words: "voltra riverside", AmountFrom: eur("1")}, Set{}),
		rule("words, range", Match{Words: "voltra", AmountFrom: eur("1")}, Set{}),
		rule("words, direction", Match{Words: "voltra", Direction: DirectionOut}, Set{}),
		rule("long words", Match{Words: "voltra riverside"}, Set{}),
		rule("words", Match{Words: "voltra"}, Set{}),
		rule("merchant, range, direction", Match{MerchantID: "m1", AmountBelow: eur("9"), Direction: DirectionOut}, Set{}),
		rule("merchant, range", Match{MerchantID: "m1", AmountBelow: eur("9")}, Set{}),
		rule("merchant, direction", Match{MerchantID: "m1", Direction: DirectionOut}, Set{}),
		rule("merchant", Match{MerchantID: "m1"}, Set{}),
		later(rule("a later merchant", Match{MerchantID: "m1"}, Set{})),
	}
	got := slices.Clone(want)
	slices.Reverse(got)
	slices.SortFunc(got, Compare)
	for i := range want {
		if got[i].ID != want[i].ID {
			t.Errorf("place %d: %s, want %s", i, got[i].ID, want[i].ID)
		}
	}
}

func TestSort(t *testing.T) {
	off := rule("off", Match{MerchantID: "m1", AmountFrom: eur("1")}, Set{CategoryID: "never"})
	off.Enabled = false
	s := NewSorter([]Rule{
		rule("shop", Match{MerchantID: "m1"}, Set{CategoryID: "fuel", LabelIDs: []string{"car", "trip"}, Title: "Voltra"}),
		rule("small", Match{MerchantID: "m1", AmountBelow: eur("15")}, Set{CategoryID: "snacks", LabelIDs: []string{"trip"}}),
		rule("words", Match{Words: "voltra"}, Set{MerchantID: "m1"}),
		off,
	})
	res := s.Sort(Transaction{Text: "Voltra 7", Amount: *eur("-14.99")})
	if res.Merchant == nil || res.Merchant.Value != "m1" || res.Category == nil || *res.Category != (Decision{"snacks", "small"}) ||
		res.Title == nil || res.Title.RuleID != "shop" {
		t.Errorf("%+v", res)
	}
	if want := []Decision{{"trip", "small"}, {"car", "shop"}}; !slices.Equal(res.Labels, want) {
		t.Errorf("labels %v, want %v", res.Labels, want)
	}
	// The person's merchant stands, so the rules of the other one do not apply.
	res = s.Sort(Transaction{Text: "Voltra 7", Amount: *eur("-1"), MerchantID: "m2", MerchantOrigin: organisation.OriginUser})
	if res.Category != nil || len(res.Labels) != 0 {
		t.Errorf("%+v", res)
	}
}

func TestConflict(t *testing.T) {
	small := rule("small", Match{MerchantID: "m1", AmountBelow: eur("15")}, Set{CategoryID: "snacks"})
	for name, c := range map[string]struct {
		m    Match
		s    Set
		want bool
	}{
		"meets at the limit":    {Match{MerchantID: "m1", AmountFrom: eur("15.00")}, Set{CategoryID: "fuel"}, false},
		"overlaps by a cent":    {Match{MerchantID: "m1", AmountFrom: eur("14.99")}, Set{CategoryID: "fuel"}, true},
		"inside":                {Match{MerchantID: "m1", AmountFrom: eur("1"), AmountBelow: eur("2")}, Set{CategoryID: "fuel"}, true},
		"same value":            {Match{MerchantID: "m1", AmountBelow: eur("20")}, Set{CategoryID: "snacks"}, false},
		"another field":         {Match{MerchantID: "m1", AmountBelow: eur("20")}, Set{Title: "Voltra"}, false},
		"less specific":         {Match{MerchantID: "m1"}, Set{CategoryID: "fuel"}, false},
		"more specific":         {Match{MerchantID: "m1", AmountBelow: eur("20"), Direction: DirectionOut}, Set{CategoryID: "fuel"}, false},
		"another merchant":      {Match{MerchantID: "m2", AmountBelow: eur("20")}, Set{CategoryID: "fuel"}, false},
		"another currency":      {Match{MerchantID: "m1", AmountBelow: func() *money.Money { m := money.MustParse("20", "USD"); return &m }()}, Set{CategoryID: "fuel"}, false},
		"words, not a merchant": {Match{Words: "voltra", AmountBelow: eur("20")}, Set{CategoryID: "fuel"}, false},
	} {
		if _, got := Conflict("", Fields{Match: c.m, Set: c.s, Enabled: true}, []Rule{small}); got != c.want {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
	f := small.Fields
	f.Set.CategoryID = "fuel"
	if _, got := Conflict("small", f, []Rule{small}); got {
		t.Error("a rule conflicts with itself")
	}
	f.Enabled = false
	if _, got := Conflict("", f, []Rule{small}); got {
		t.Error("a rule that is off conflicts")
	}
}

func TestValidate(t *testing.T) {
	cat := Set{CategoryID: "c"}
	usd := money.MustParse("20", "USD")
	for name, c := range map[string]struct {
		f    Fields
		want string
	}{
		"good":                  {Fields{Match: Match{Words: " Fresh  MARKET ", AmountFrom: eur("0"), AmountBelow: eur("5")}, Set: cat}, ""},
		"nothing to match":      {Fields{Set: cat}, "match"},
		"both":                  {Fields{Match: Match{MerchantID: "m", Words: "abc"}, Set: cat}, "match"},
		"short words":           {Fields{Match: Match{Words: "ab"}, Set: cat}, "match.words"},
		"no letters":            {Fields{Match: Match{Words: "***"}, Set: cat}, "match.words"},
		"direction":             {Fields{Match: Match{MerchantID: "m", Direction: "up"}, Set: cat}, "match.direction"},
		"negative":              {Fields{Match: Match{MerchantID: "m", AmountFrom: eur("-1")}, Set: cat}, "match.amount_from"},
		"below zero":            {Fields{Match: Match{MerchantID: "m", AmountBelow: eur("0")}, Set: cat}, "match.amount_below"},
		"empty range":           {Fields{Match: Match{MerchantID: "m", AmountFrom: eur("5"), AmountBelow: eur("5.00")}, Set: cat}, "match.amount_below"},
		"two currencies":        {Fields{Match: Match{MerchantID: "m", AmountFrom: eur("5"), AmountBelow: &usd}, Set: cat}, "match.amount_below"},
		"sets nothing":          {Fields{Match: Match{MerchantID: "m"}}, "set"},
		"a merchant's merchant": {Fields{Match: Match{MerchantID: "m"}, Set: Set{MerchantID: "n"}}, "set.merchant_id"},
	} {
		errs := c.f.Normalized().Validate()
		if c.want == "" && len(errs) > 0 || c.want != "" && (len(errs) != 1 || errs[0].Field != c.want) {
			t.Errorf("%s: %v, want %q", name, errs, c.want)
		}
	}
}

func choices(cat string, amounts ...string) []Choice {
	var out []Choice
	for _, a := range amounts {
		out = append(out, Choice{TransactionID: cat + a, Amount: *eur("-" + a), CategoryID: cat, How: HowByHand})
	}
	return out
}

func TestSuggestLimit(t *testing.T) {
	small := choices("snacks", "3.10", "12.60", "14.20")
	l, ok := SuggestLimit(append(choices("fuel", "70.15", "18.90", "39.80"), small...))
	if !ok || l.At.String() != "15.00 EUR" || l.BelowCategory != "snacks" || l.FromCategory != "fuel" {
		t.Fatalf("%+v, %v", l, ok)
	}
	if r := l.Rounder; r == nil || r.At.String() != "20.00 EUR" || r.Wrong != 1 || r.Example.TransactionID != "fuel18.90" {
		t.Errorf("rounder %+v", l.Rounder)
	}
	for _, c := range [][3]string{
		{"14.20", "39.00", "30.00"}, {"0.10", "0.11", "0.11"}, {"1", "2", "2"}, {"99.99", "100.00", "100.00"},
		{"0.0004", "7", "5.0000"}, {"120", "480", "100"}, {"9", "11", "10"},
	} {
		l, ok := SuggestLimit(append(choices("a", c[0]), choices("b", c[1])...))
		want := c[2]
		if c[0] == "120" {
			want = "300" // steps of 100 fit; 300 is in the middle
		}
		if !ok || l.At.Amount().String() != want {
			t.Errorf("between %s and %s: %v %v, want %s", c[0], c[1], l.At, ok, want)
		}
	}
	usd := Choice{Amount: money.MustParse("-50", "USD"), CategoryID: "fuel"}
	for name, cs := range map[string][]Choice{
		"overlap":        append(choices("a", "1", "10"), choices("b", "5")...),
		"the same":       append(choices("a", "5"), choices("b", "5.00")...),
		"three":          slices.Concat(choices("a", "1"), choices("b", "5"), choices("c", "9")),
		"one":            choices("a", "1", "2"),
		"two currencies": append(choices("a", "1"), usd),
		"none chosen":    append(choices("a", "1"), choices("", "5")...),
	} {
		if l, ok := SuggestLimit(cs); ok {
			t.Errorf("%s: %+v", name, l)
		}
	}
}

func TestLearn(t *testing.T) {
	now := func(cat, amount string, how How) Choice {
		return Choice{TransactionID: "now", Amount: *eur("-" + amount), CategoryID: cat, How: how}
	}
	learned := rule("r", Match{MerchantID: "m1"}, Set{CategoryID: "fuel", Title: "Voltra"})
	learned.MadeBy = MadeByLearned
	own := rule("r", Match{MerchantID: "m1"}, Set{CategoryID: "fuel"})

	if l := Learn("m1", now("fuel", "40", HowCorrected), nil, nil); l.Make == nil || l.Make.Match.MerchantID != "m1" || l.Make.Set.CategoryID != "fuel" {
		t.Errorf("first correction: %+v", l)
	}
	for name, l := range map[string]Lesson{
		"accepted":            Learn("m1", now("fuel", "40", HowAccepted), nil, nil),
		"cleared":             Learn("m1", now("", "40", HowByHand), nil, nil),
		"unknown merchant":    Learn("", now("fuel", "40", HowByHand), nil, nil),
		"a rule says so":      Learn("m1", now("fuel", "40", HowByHand), nil, []Rule{learned}),
		"amounts overlap":     Learn("m1", now("fuel", "10", HowByHand), choices("snacks", "5", "15"), nil),
		"accepted against it": Learn("m1", now("fuel", "10", HowByHand), []Choice{{Amount: *eur("-10"), CategoryID: "snacks", How: HowAccepted}}, nil),
	} {
		if l.Make != nil || l.Propose != nil {
			t.Errorf("%s: %+v", name, l)
		}
	}
	// The person changes their mind about the only payment.
	l := Learn("m1", now("snacks", "4", HowByHand), []Choice{now("fuel", "4", HowByHand)}, []Rule{learned})
	if l.Make == nil || l.Make.Set.CategoryID != "snacks" || l.Make.Set.Title != "Voltra" || !slices.Equal(l.Replaces, []string{"r"}) {
		t.Errorf("changed mind: %+v", l)
	}
	if l := Learn("m1", now("snacks", "4", HowByHand), nil, []Rule{own}); l.Make != nil || len(l.Propose) != 1 {
		t.Errorf("against the person's own rule: %+v", l)
	}
	l = Learn("m1", now("snacks", "8.40", HowCorrected), choices("fuel", "58.20", "40"), []Rule{learned})
	if l.Make != nil || len(l.Propose) != 2 || l.Limit == nil || !l.Propose[0].Match.AmountBelow.Equal(*l.Propose[1].Match.AmountFrom) ||
		l.Propose[1].Set.Title != "Voltra" || !slices.Equal(l.Replaces, []string{"r"}) {
		t.Fatalf("depends on the amount: %+v", l)
	}
	if _, bad := Conflict("", l.Propose[1], []Rule{{ID: "x", Fields: l.Propose[0]}}); bad {
		t.Error("the two proposed rules contradict each other")
	}
	// A limit that turns out wrong is moved.
	limited := []Rule{{ID: "a", Fields: l.Propose[0]}, {ID: "b", Fields: l.Propose[1]}}
	l = Learn("m1", now("snacks", "35", HowCorrected), choices("fuel", "58.20", "40"), limited)
	if len(l.Propose) != 2 || !slices.Equal(l.Replaces, []string{"a", "b"}) {
		t.Errorf("moved limit: %+v", l)
	}
}

func TestReady(t *testing.T) {
	if f, ok := Ready("m1", choices("fuel", "1", "2"), nil); !ok || f.Set.CategoryID != "fuel" {
		t.Error("two choices that agree are not ready")
	}
	if _, ok := Ready("m1", choices("fuel", "1"), nil); ok {
		t.Error("one choice is ready")
	}
	if _, ok := Ready("m1", append(choices("fuel", "1", "2"), choices("snacks", "3")...), nil); ok {
		t.Error("ready although one is against")
	}
	if _, ok := Ready("m1", choices("fuel", "1", "2"), []Rule{rule("r", Match{MerchantID: "m1"}, Set{CategoryID: "fuel"})}); ok {
		t.Error("ready although there is a rule")
	}
}

func TestTry(t *testing.T) {
	stored := func(id, amount string, cat Held) Stored {
		return Stored{ID: id, Transaction: Transaction{Amount: *eur(amount), MerchantID: "m1"}, Category: cat}
	}
	user, ruled, model := organisation.OriginUser, organisation.OriginRule, organisation.OriginModel
	tried := []Rule{
		rule("below", Match{MerchantID: "m1", AmountBelow: eur("15")}, Set{CategoryID: "snacks"}),
		rule("from", Match{MerchantID: "m1", AmountFrom: eur("15")}, Set{CategoryID: "fuel"}),
	}
	others := []Rule{
		rule("old", Match{MerchantID: "m1"}, Set{CategoryID: "fuel"}),
		rule("words", Match{Words: "car wash"}, Set{CategoryID: "car"}),
	}
	wash := stored("wash", "-9", Held{Value: "car", Origin: ruled})
	wash.Text = "Voltra car wash"
	p := Try(tried, others, []string{"old"}, []Stored{
		stored("tank", "-58.20", Held{Value: "fuel", Origin: model}),
		stored("limit", "-15.00", Held{}),
		stored("snack", "-8.40", Held{Value: "fuel", Origin: ruled}),
		stored("mine", "-5", Held{Value: "fuel", Origin: user}),
		stored("mine too", "-4", Held{Value: "snacks", Origin: user}),
		stored("none", "-3", Held{Value: "", Origin: user}),
		wash,
		{ID: "elsewhere", Transaction: Transaction{Amount: *eur("-1"), MerchantID: "m2"}},
	})
	if p.Changes != 2 || p.Fits != 2 || p.Kept != 2 || p.Other != 1 {
		t.Errorf("%+v", p)
	}
	var ids []string
	for _, i := range p.Items {
		ids = append(ids, i.Stored.ID)
		if want := i.Stored.ID == "mine" || i.Stored.ID == "none"; i.Differs != want {
			t.Errorf("%s: differs %v", i.Stored.ID, i.Differs)
		}
	}
	if want := []string{"none", "mine too", "mine", "snack", "wash", "limit", "tank"}; !slices.Equal(ids, want) {
		t.Errorf("%v, want %v", ids, want)
	}

	label := []Rule{rule("l", Match{MerchantID: "m1"}, Set{LabelIDs: []string{"trip"}})}
	has, removed := stored("has", "-1", Held{}), stored("removed", "-2", Held{})
	has.Labels, removed.RemovedLabels = []Held{{Value: "trip", Origin: model}}, []string{"trip"}
	if p := Try(label, nil, nil, []Stored{has, removed, stored("new", "-3", Held{})}); p.Changes != 1 || p.Fits != 1 || p.Kept != 1 {
		t.Errorf("labels: %+v", p)
	}
}
