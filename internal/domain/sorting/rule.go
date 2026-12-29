package sorting

import (
	"cmp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// Limits on what a rule holds.
const (
	MinWords  = 3
	MaxWords  = 200
	MaxTitle  = 120
	MaxLabels = 20
)

// Direction is the way the money went.
type Direction string

// Directions. The zero value matches both.
const (
	DirectionIn  Direction = "in"
	DirectionOut Direction = "out"
)

// MadeBy says how a rule came to be.
type MadeBy string

// Makers of rules.
const (
	MadeByPerson  MadeBy = "person"
	MadeByLearned MadeBy = "learned"
)

// Match is when a rule applies: a merchant or words, and all else that is set.
type Match struct {
	MerchantID string
	// Words are matched as whole words of the bank's text, in this order,
	// whatever their case.
	Words     string
	Direction Direction
	// AmountFrom is included, AmountBelow is not, so two rules meet at a limit
	// without a gap or an overlap. Both have the same currency.
	AmountFrom  *money.Money
	AmountBelow *money.Money
}

// Set is what a rule gives a transaction. Empty members are left alone.
type Set struct {
	CategoryID string
	LabelIDs   []string
	Title      string
	// MerchantID is for a rule of words only.
	MerchantID string
}

// Fields are the writable members of a rule.
type Fields struct {
	Match   Match
	Set     Set
	Enabled bool
}

// Rule is a stored rule.
type Rule struct {
	ID string
	Fields
	MadeBy    MadeBy
	CreatedAt time.Time
	UpdatedAt time.Time
	Version   int64
	// MerchantName and SetMerchantName are the names of the merchants, filled
	// in on read.
	MerchantName    string
	SetMerchantName string
}

// Transaction is what rules look at.
type Transaction struct {
	// Text is the bank's text as it is, Counterparty the bank's name of the
	// other party. Words may be in either.
	Text         string
	Counterparty string
	Amount       money.Money
	MerchantID   string
	// MerchantOrigin is where the merchant comes from; empty when automatic
	// lookup or nothing gave it.
	MerchantOrigin organisation.Origin
}

// key is what words are looked for in. The separator is in no word.
func (t Transaction) key() string { return WordsKey(t.Text) + " | " + WordsKey(t.Counterparty) }

// WordsKey is the form words are stored and compared in: NFC, lower case,
// single spaces.
func WordsKey(s string) string {
	s = strings.ToLower(norm.NFC.String(strings.ToValidUTF8(s, " ")))
	return norm.NFC.String(strings.Join(strings.Fields(s), " "))
}

// Normalized returns the fields in the form they are stored in.
func (f Fields) Normalized() Fields {
	f.Match.Words = WordsKey(f.Match.Words)
	f.Set.Title = strings.Join(strings.Fields(norm.NFC.String(f.Set.Title)), " ")
	f.Set.LabelIDs = slices.Compact(slices.Sorted(slices.Values(f.Set.LabelIDs)))
	return f
}

// Validate checks normalized fields. Whether the IDs exist is the store's
// question.
func (f Fields) Validate() []commitments.FieldError {
	var errs []commitments.FieldError
	bad := func(field, message string) {
		errs = append(errs, commitments.FieldError{Field: field, Message: message})
	}
	m, s := f.Match, f.Set
	switch {
	case (m.MerchantID == "") == (m.Words == ""):
		bad("match", "needs a merchant or words of the bank's text, not both")
	case m.Words != "":
		if n := utf8.RuneCountInString(m.Words); n < MinWords || n > MaxWords {
			bad("match.words", "must have 3 to 200 characters")
		} else if !strings.ContainsFunc(m.Words, wordRune) || strings.ContainsFunc(m.Words, hidden) {
			bad("match.words", "must be visible text with a letter or a digit")
		}
	}
	if m.Direction != "" && m.Direction != DirectionIn && m.Direction != DirectionOut {
		bad("match.direction", "must be in or out")
	}
	if m.AmountFrom != nil && (!m.AmountFrom.IsValid() || m.AmountFrom.Sign() < 0) {
		bad("match.amount_from", "must be an amount of zero or more; the direction says which way")
	}
	if m.AmountBelow != nil && (!m.AmountBelow.IsValid() || m.AmountBelow.Sign() <= 0) {
		bad("match.amount_below", "must be an amount above zero; the direction says which way")
	}
	if m.AmountFrom != nil && m.AmountBelow != nil && len(errs) == 0 {
		if c, err := m.AmountFrom.Cmp(*m.AmountBelow); err != nil {
			bad("match.amount_below", "must be in the currency of amount_from")
		} else if c >= 0 {
			bad("match.amount_below", "must be more than amount_from")
		}
	}
	if s.CategoryID == "" && len(s.LabelIDs) == 0 && s.Title == "" && s.MerchantID == "" {
		bad("set", "needs a category, a label, a title or a merchant")
	}
	if s.MerchantID != "" && m.Words == "" {
		bad("set.merchant_id", "can be set by a rule of words only")
	}
	if len(s.LabelIDs) > MaxLabels {
		bad("set.label_ids", "holds more than 20 labels")
	}
	if utf8.RuneCountInString(s.Title) > MaxTitle || strings.ContainsFunc(s.Title, hidden) {
		bad("set.title", "must be visible text of at most 120 characters")
	}
	return errs
}

func hidden(r rune) bool {
	return r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Co, r)
}

func wordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) }

// hasRange reports whether the rule looks at the amount.
func (m Match) hasRange() bool { return m.AmountFrom != nil || m.AmountBelow != nil }

// currency is the currency of the range, the zero value without one.
func (m Match) currency() money.Currency {
	switch {
	case m.AmountFrom != nil:
		return m.AmountFrom.Currency()
	case m.AmountBelow != nil:
		return m.AmountBelow.Currency()
	}
	return money.Currency{}
}

// Matches reports whether the condition holds for t.
func (m Match) Matches(t Transaction) bool {
	return m.matches(t, t.key(), t.MerchantID)
}

func (m Match) matches(t Transaction, text, merchantID string) bool {
	if m.Words != "" {
		if !containsWords(text, m.Words) {
			return false
		}
	} else if m.MerchantID == "" || m.MerchantID != merchantID {
		return false
	}
	if m.Direction != "" && m.Direction != directionOf(t.Amount) {
		return false
	}
	return m.inRange(t.Amount.Abs())
}

func (m Match) inRange(amount money.Money) bool {
	if m.AmountFrom != nil {
		if c, err := amount.Cmp(*m.AmountFrom); err != nil || c < 0 {
			return false
		}
	}
	if m.AmountBelow != nil {
		if c, err := amount.Cmp(*m.AmountBelow); err != nil || c >= 0 {
			return false
		}
	}
	return true
}

func directionOf(m money.Money) Direction {
	if m.Sign() > 0 {
		return DirectionIn
	}
	return DirectionOut
}

// ContainsWords reports whether words stand in text as whole words, whatever
// their case.
func ContainsWords(text, words string) bool {
	k := WordsKey(words)
	return k != "" && containsWords(WordsKey(text), k)
}

// containsWords reports whether words is in text and does not start or end in
// the middle of a word there. Both are keys ([WordsKey]).
func containsWords(text, words string) bool {
	first, _ := utf8.DecodeRuneInString(words)
	last, _ := utf8.DecodeLastRuneInString(words)
	for from := 0; ; {
		i := strings.Index(text[from:], words)
		if i < 0 {
			return false
		}
		i += from
		before, _ := utf8.DecodeLastRuneInString(text[:i])
		after, _ := utf8.DecodeRuneInString(text[i+len(words):])
		if (i == 0 || !wordRune(first) || !wordRune(before)) &&
			(i+len(words) == len(text) || !wordRune(last) || !wordRune(after)) {
			return true
		}
		from = i + utf8.RuneLen(first)
	}
}

// Compare orders rules by who decides, the more specific one first: words
// before a merchant, with an amount range before without, with a direction
// before without, then the longer words, then the older rule.
func Compare(a, b Rule) int {
	return cmp.Or(
		yesFirst(a.Match.Words != "", b.Match.Words != ""),
		yesFirst(a.Match.hasRange(), b.Match.hasRange()),
		yesFirst(a.Match.Direction != "", b.Match.Direction != ""),
		cmp.Compare(utf8.RuneCountInString(b.Match.Words), utf8.RuneCountInString(a.Match.Words)),
		a.CreatedAt.Compare(b.CreatedAt),
		cmp.Compare(a.ID, b.ID),
	)
}

func yesFirst(a, b bool) int {
	switch {
	case a == b:
		return 0
	case a:
		return -1
	}
	return 1
}

// Decision is a value a rule gives, and the rule.
type Decision struct {
	Value  string
	RuleID string
}

// Result is what the rules say about one transaction. Nil members: no rule
// says anything.
type Result struct {
	Category *Decision
	Title    *Decision
	Merchant *Decision
	// Labels of all matching rules, each once with the first rule that gives it.
	Labels []Decision
}

// Sorter applies a set of rules in their order.
type Sorter struct{ rules []Rule }

// NewSorter takes the enabled rules.
func NewSorter(rules []Rule) Sorter {
	enabled := slices.DeleteFunc(slices.Clone(rules), func(r Rule) bool { return !r.Enabled })
	slices.SortFunc(enabled, Compare)
	return Sorter{rules: enabled}
}

// Sort returns what the rules say about t. A merchant that a rule of words
// gives counts for the rules of that merchant too, unless the person chose the
// merchant.
func (s Sorter) Sort(t Transaction) Result {
	var res Result
	text, merchantID := t.key(), t.MerchantID
	matched := make([]bool, len(s.rules))
	for i, r := range s.rules {
		if matched[i] = r.Match.Words != "" && r.Match.matches(t, text, ""); matched[i] && res.Merchant == nil && r.Set.MerchantID != "" {
			res.Merchant = &Decision{Value: r.Set.MerchantID, RuleID: r.ID}
		}
	}
	if res.Merchant != nil && t.MerchantOrigin != organisation.OriginUser {
		merchantID = res.Merchant.Value
	}
	for i, r := range s.rules {
		if !matched[i] && (r.Match.Words != "" || !r.Match.matches(t, text, merchantID)) {
			continue
		}
		if res.Category == nil && r.Set.CategoryID != "" {
			res.Category = &Decision{Value: r.Set.CategoryID, RuleID: r.ID}
		}
		if res.Title == nil && r.Set.Title != "" {
			res.Title = &Decision{Value: r.Set.Title, RuleID: r.ID}
		}
		for _, id := range r.Set.LabelIDs {
			if !slices.ContainsFunc(res.Labels, func(d Decision) bool { return d.Value == id }) {
				res.Labels = append(res.Labels, Decision{Value: id, RuleID: r.ID})
			}
		}
	}
	return res
}

// Conflict finds an enabled rule that contradicts f: it is as specific, can
// match the same payment and sets another value for the same field. Two rules
// with different words never conflict; [Compare] decides between them. id is
// the rule f belongs to, empty for a new one.
func Conflict(id string, f Fields, rules []Rule) (Rule, bool) {
	if !f.Enabled {
		return Rule{}, false
	}
	for _, r := range rules {
		if r.ID != id && r.Enabled && contradict(f, r.Fields) {
			return r, true
		}
	}
	return Rule{}, false
}

// Same reports whether two rules say the same: when, what and whether they are
// on.
func Same(a, b Fields) bool {
	amount := func(x, y *money.Money) bool { return x == nil && y == nil || x != nil && y != nil && x.Equal(*y) }
	x, y := a.Match, b.Match
	return a.Enabled == b.Enabled && x.MerchantID == y.MerchantID && x.Words == y.Words && x.Direction == y.Direction &&
		amount(x.AmountFrom, y.AmountFrom) && amount(x.AmountBelow, y.AmountBelow) &&
		a.Set.CategoryID == b.Set.CategoryID && a.Set.Title == b.Set.Title && a.Set.MerchantID == b.Set.MerchantID && slices.Equal(a.Set.LabelIDs, b.Set.LabelIDs)
}

func contradict(a, b Fields) bool {
	differ := func(x, y string) bool { return x != "" && y != "" && x != y }
	if !differ(a.Set.CategoryID, b.Set.CategoryID) && !differ(a.Set.Title, b.Set.Title) && !differ(a.Set.MerchantID, b.Set.MerchantID) {
		return false
	}
	x, y := a.Match, b.Match
	return x.MerchantID == y.MerchantID && x.Words == y.Words && x.Direction == y.Direction &&
		x.hasRange() == y.hasRange() && x.currency() == y.currency() && startsBelow(x, y) && startsBelow(y, x)
}

// startsBelow reports whether x starts below the end of y. The currencies are
// the same.
func startsBelow(x, y Match) bool {
	if x.AmountFrom == nil || y.AmountBelow == nil {
		return true
	}
	c, err := x.AmountFrom.Cmp(*y.AmountBelow)
	return err == nil && c < 0
}
