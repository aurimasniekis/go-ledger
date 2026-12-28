package assistant

import (
	"context"
	"errors"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// MaxBatch is the largest number of transactions one session may get.
const MaxBatch = 20

// Field names a value the assistant can give.
type Field string

// Fields of an answer.
const (
	FieldTitle      Field = "title"
	FieldBranch     Field = "branch"
	FieldKind       Field = "kind"
	FieldMerchant   Field = "merchant"
	FieldWebsite    Field = "website"
	FieldCategory   Field = "category"
	FieldLabels     Field = "labels"
	FieldFeeOf      Field = "fee_of"
	FieldCommitment Field = "commitment"
)

// Kind is a kind of payment the assistant may choose, and the directions it
// fits.
type Kind struct {
	Name    string
	In, Out bool
}

func (k Kind) fits(t Transaction) bool {
	if t.Amount.Sign() > 0 {
		return k.In
	}
	return k.Out
}

// Category is a category that is not archived.
type Category struct {
	ID, Name, ParentID string
}

// Label is a label that is not archived.
type Label struct {
	ID, Name string
}

// Merchant is a known merchant. CategoryID is the category its payments
// usually have, empty when there is none.
type Merchant struct {
	ID, Name, CategoryID string
}

// Correction is an earlier choice of the person, as an example.
type Correction struct {
	Text       string
	Amount     money.Money
	CategoryID string
	Merchant   string
	Title      string
}

// Transaction is one transaction to read. ID never leaves Ledger: the session
// calls the transaction by its place in the batch, t1 to t20.
type Transaction struct {
	ID     string
	Text   string
	Amount money.Money
	Date   calendar.Date
	// Counterparty is sent only when it is not empty: the caller leaves it
	// empty unless the person allowed it.
	Counterparty string
	// Fixed holds what a person or a rule set, as readable text. The assistant
	// is told, and any answer for such a field is refused.
	Fixed map[Field]string
	// Refused holds the values the person turned down or undid, by field: the
	// text of a title, branch or kind, else the ID.
	Refused map[Field][]string
}

// Batch is what one session gets.
type Batch struct {
	Transactions []Transaction
	Kinds        []Kind
	Categories   []Category
	Labels       []Label
	Merchants    []Merchant
	Corrections  []Correction
	// NewLabels is how many labels the session may still create.
	NewLabels int
	// Off are the fields the person switched off: no answer is taken for them.
	Off []Field
}

func (b Batch) validate() error {
	if n := len(b.Transactions); n == 0 || n > MaxBatch {
		return errors.New("assistant: a batch has 1 to 20 transactions")
	}
	seen := map[string]bool{}
	for _, t := range b.Transactions {
		if t.ID == "" || seen[t.ID] || !t.Amount.IsValid() {
			return errors.New("assistant: a batch needs distinct transactions with an amount")
		}
		seen[t.ID] = true
	}
	return nil
}

// Similar is an earlier transaction with the same shop or words. SetBy says
// who gave it its category: user, rule or model.
type Similar struct {
	ID         string
	Text       string
	Amount     money.Money
	Date       calendar.Date
	Title      string
	Merchant   string
	CategoryID string
	SetBy      string
}

// Commitment is an open occurrence of a commitment or contract.
type Commitment struct {
	ID     string
	Name   string
	Amount money.Money
	Due    calendar.Date
}

// Answer is what the assistant says about one transaction, checked and with
// Ledger's own IDs. An empty field was not answered.
type Answer struct {
	TransactionID string
	Title         string
	Branch        string
	Kind          string
	// MerchantID is a known merchant; MerchantName is one to find or create.
	// At most one of the two is set.
	MerchantID   string
	MerchantName string
	// Spelling is another way the text writes the merchant with MerchantID.
	Spelling string
	// Website is the plain host name of the merchant.
	Website    string
	CategoryID string
	LabelIDs   []string
	// NewLabels are names of labels to create.
	NewLabels []string
	// FeeOf is the transaction this fee was charged for.
	FeeOf string
	// CommitmentID is the occurrence this probably pays: a suggestion only.
	CommitmentID string
	// Unsure is set when the assistant says it cannot tell.
	Unsure bool
}

// Proposal is a series of payments that looks like a commitment.
type Proposal struct {
	TransactionIDs []string
	Name           string
	// LooksLike is subscription, service or contract.
	LooksLike string
}

// Question is something only the person can decide, with the answers they can
// give at one press.
type Question struct {
	TransactionID string
	Text          string
	Options       []Option
}

// Option is one answer to a [Question]: exactly one of its fields is set. Text
// is an answer that changes nothing.
type Option struct {
	CategoryID string
	LabelID    string
	Kind       string
	Text       string
}

// Refusal says why a value was not taken. Reason is a sentence of Ledger's
// own; it never repeats the value.
type Refusal struct {
	TransactionID string
	Field         Field
	Reason        string
}

// Start is what is recorded about a session before it starts.
type Start struct {
	Model, Version string
	// MaxCostMicroUSD is the most the session may cost. It counts until the
	// real cost is known, also when Ledger ends in between.
	MaxCostMicroUSD int64
}

// Desk is what a session can reach. An implementation must not trust the
// caller: it decides again what may be replaced (organisation.CanReplace) in
// the transaction that writes.
type Desk interface {
	// FindMerchants returns the known merchants that fit a text, best first.
	FindMerchants(ctx context.Context, text string) ([]Merchant, error)
	// Similar returns at most five earlier transactions like the given one.
	Similar(ctx context.Context, transactionID string) ([]Similar, error)
	// OpenCommitments returns the occurrences the transaction may pay: the
	// same currency, near its date.
	OpenCommitments(ctx context.Context, transactionID string) ([]Commitment, error)
	// Save stores the answers in one transaction and returns what it refused.
	Save(ctx context.Context, answers []Answer) ([]Refusal, error)
	// Ask stores a question about one transaction for the person.
	Ask(ctx context.Context, q Question) error
	// Propose stores a proposed commitment.
	Propose(ctx context.Context, p Proposal) error
}
