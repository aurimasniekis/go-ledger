package presentation

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// MaxValue is the longest title or branch, in characters.
const MaxValue = 120

// Field is a detail of a transaction.
type Field string

// Fields.
const (
	FieldTitle  Field = "title"  // the readable name: "Fresh Market"
	FieldBranch Field = "branch" // the shop's branch or city: "Riverside, Vilnius"
	FieldKind   Field = "kind"   // what sort of payment it is: a [Kind]
)

// Fields returns every field.
func Fields() []Field { return []Field{FieldTitle, FieldBranch, FieldKind} }

// Valid reports whether f is a field.
func (f Field) Valid() bool { return slices.Contains(Fields(), f) }

// Kind is what sort of payment a transaction is.
type Kind string

// Kinds.
const (
	KindPurchase    Kind = "purchase"
	KindRefund      Kind = "refund"
	KindFee         Kind = "fee"
	KindCash        Kind = "cash"
	KindOwnTransfer Kind = "own_transfer"
	KindTransfer    Kind = "transfer"
	KindIncome      Kind = "income"
	KindInterest    Kind = "interest"
)

// Kinds returns every kind.
func Kinds() []Kind {
	return []Kind{KindPurchase, KindRefund, KindFee, KindCash, KindOwnTransfer, KindTransfer, KindIncome, KindInterest}
}

// Valid reports whether k is a kind.
func (k Kind) Valid() bool { return slices.Contains(Kinds(), k) }

// Detail is one stored detail of a transaction.
type Detail struct {
	Value  string
	Origin organisation.Origin
	// Source names the rule or the run of an automatic origin; empty for a
	// person's.
	Source string
	By     audit.Actor
	At     time.Time
	// Inherited is true when the detail is the one of the pending transaction
	// this one superseded.
	Inherited bool
}

// FeeLink ties a bank fee to the payment it was charged for.
type FeeLink struct {
	// PaymentID is nil when a person said that the fee belongs to no payment.
	PaymentID *string
	Origin    organisation.Origin
	Source    string
	By        audit.Actor
	At        time.Time
	Inherited bool
}

// Details is what is stored about one transaction. A nil member is not known:
// the reader shows a fallback for the title and nothing for the others.
type Details struct {
	Title, Branch, Kind *Detail
	// FeeOf is set when this transaction is a fee somebody or something said
	// something about.
	FeeOf *FeeLink
	// Fees are the fees charged for this transaction, by ID.
	Fees []string
}

// Empty reports whether nothing is stored.
func (d Details) Empty() bool {
	return d.Title == nil && d.Branch == nil && d.Kind == nil && d.FeeOf == nil && len(d.Fees) == 0
}

// Detail returns the stored detail of field f, or nil.
func (d Details) Detail(f Field) *Detail {
	switch f {
	case FieldTitle:
		return d.Title
	case FieldBranch:
		return d.Branch
	case FieldKind:
		return d.Kind
	}
	return nil
}

// NormalizeValue collapses white space and trims the ends.
func NormalizeValue(s string) string { return strings.Join(strings.Fields(s), " ") }

// CheckValue checks a normalized value of field f.
func CheckValue(f Field, value string) []commitments.FieldError {
	bad := func(msg string) []commitments.FieldError {
		return []commitments.FieldError{{Field: "value", Message: msg}}
	}
	switch {
	case !f.Valid():
		return []commitments.FieldError{{Field: "field", Message: "field must be title, branch or kind"}}
	case value == "":
		return bad("value is required")
	case f == FieldKind && !Kind(value).Valid():
		return bad("value must be a kind: purchase, refund, fee, cash, own_transfer, transfer, income or interest")
	case !utf8.ValidString(value):
		return bad("value must be valid UTF-8")
	case strings.IndexFunc(value, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0:
		return bad("value must not contain control or invisible formatting characters")
	case utf8.RuneCountInString(value) > MaxValue:
		return bad(fmt.Sprintf("value must be at most %d characters", MaxValue))
	}
	return nil
}

// Automatic is what a rule or a model proposes for one transaction. A nil
// member proposes nothing.
type Automatic struct {
	Origin organisation.Origin
	// Source names the rule or the run: required.
	Source              string
	Title, Branch, Kind *string
	// FeeOf is the payment this transaction is a fee of.
	FeeOf *string
}

// Values returns the proposed details by field, normalized.
func (a Automatic) Values() map[Field]string {
	out := map[Field]string{}
	for f, v := range map[Field]*string{FieldTitle: a.Title, FieldBranch: a.Branch, FieldKind: a.Kind} {
		if v != nil {
			out[f] = NormalizeValue(*v)
		}
	}
	return out
}

// Validate checks the proposal's form.
func (a Automatic) Validate() []commitments.FieldError {
	// Origin and source follow the rules of an automatic category or label.
	errs := organisation.Automatic{Origin: a.Origin, Source: a.Source}.Validate()
	values := a.Values()
	for _, f := range Fields() {
		if v, ok := values[f]; ok {
			for _, e := range CheckValue(f, v) {
				errs = append(errs, commitments.FieldError{Field: string(f), Message: string(f) + strings.TrimPrefix(e.Message, "value")})
			}
		}
	}
	if a.FeeOf != nil && !resource.ValidID(*a.FeeOf) {
		errs = append(errs, commitments.FieldError{Field: "fee_of", Message: "fee_of must be an identifier"})
	}
	return errs
}

// Reading is where the assistant stands with a transaction (ADR-0122).
type Reading struct {
	Outcome banking.TransactionReading
	// Question is the open question to the person, or nil.
	Question *Question
}

// Question is what the assistant asks a person about a transaction, with the
// answers it offers.
type Question struct {
	Text    string
	Options []Option
}

// Option is one offered answer: a category, a label, a kind or a text.
type Option struct {
	CategoryID string `json:"category_id"`
	LabelID    string `json:"label_id"`
	Kind       Kind   `json:"kind"`
	Text       string `json:"text"`
	// Name is the category's or label's name now, filled in on read.
	Name string `json:"-"`
}

// AutomaticResult says what an automatic proposal changed. A proposed field
// that is not in it was left as it is: a person's or a stronger origin's value
// stands, or it had this value already.
type AutomaticResult struct {
	Applied      []Field
	FeeOfApplied bool
}

// Changed reports whether anything was written.
func (r AutomaticResult) Changed() bool { return len(r.Applied) > 0 || r.FeeOfApplied }

// Errors of the presentation store (beyond resource.ErrNotFound for an unknown
// transaction).
var (
	// ErrNothingStored means there is no stored detail to reset.
	ErrNothingStored = errors.New("there is no stored detail to reset")
	// ErrInherited means the detail a reset would remove is the one of the
	// pending transaction this one replaced; reset it there.
	ErrInherited = errors.New("the detail is inherited from the pending transaction it replaces; reset it there")
	// ErrFeeOfFee means a fee cannot be charged for another fee, nor a payment
	// that has fees become one.
	ErrFeeOfFee = errors.New("a fee belongs to a payment, not to another fee")
)

// Store is the persistence of transaction details.
type Store interface {
	// Get returns what is stored about one transaction (resource.ErrNotFound
	// when it does not exist).
	Get(ctx context.Context, transactionID string) (Details, error)
	// Batch returns what is stored about each transaction in ids, by ID, in a
	// fixed number of queries. A transaction with nothing stored is absent.
	Batch(ctx context.Context, ids []string) (map[string]Details, error)
	// Readings returns what the assistant made of each transaction in ids it has
	// answered, in a fixed number of queries.
	Readings(ctx context.Context, ids []string) (map[string]Reading, error)
	// LogoVersions returns the version of the stored logo of each merchant in
	// ids that has one.
	LogoVersions(ctx context.Context, merchantIDs []string) (map[string]string, error)
	// Set records the person's value of a field; Reset forgets the stored
	// value, so that an automatic one may come again.
	Set(ctx context.Context, actor audit.Actor, transactionID string, f Field, value string) (Details, error)
	Reset(ctx context.Context, actor audit.Actor, transactionID string, f Field) (Details, error)
	// SetFeeOf records the person's word that a transaction is a fee of a
	// payment, or with nil of none. ResetFeeOf forgets the link.
	SetFeeOf(ctx context.Context, actor audit.Actor, feeID string, paymentID *string) (Details, error)
	ResetFeeOf(ctx context.Context, actor audit.Actor, feeID string) (Details, error)
	// ApplyAutomatic applies a rule's or a model's proposal, never replacing
	// what [organisation.CanReplace] forbids.
	ApplyAutomatic(ctx context.Context, actor audit.Actor, transactionID string, a Automatic) (AutomaticResult, error)
}
