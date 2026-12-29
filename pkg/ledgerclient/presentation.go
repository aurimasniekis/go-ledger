package ledgerclient

import "context"

// How a bank transaction is shown (ADR-0121): a title, a branch, a kind, a
// category, labels and which payment a fee belongs to, each with where it came
// from. The bank's own members never change.

// Fields of a transaction a person can set with [Client.SetTransactionDetail].
const (
	DetailTitle  = "title"
	DetailBranch = "branch"
	DetailKind   = "kind"
)

// Kinds of a transaction (the values of [DetailKind]).
const (
	TransactionPurchase    = "purchase"
	TransactionRefund      = "refund"
	TransactionFee         = "fee"
	TransactionCash        = "cash"
	TransactionOwnTransfer = "own_transfer"
	TransactionTransfer    = "transfer"
	TransactionIncome      = "income"
	TransactionInterest    = "interest"
)

// ShownText is a shown value and who gave it: Origin is user, rule, model or,
// for a title made from the bank's text on read, fallback. Inherited says it
// was set on the pending transaction this one replaced.
type ShownText struct {
	Value     string `json:"value"`
	Origin    string `json:"origin"`
	Source    string `json:"source"`
	Inherited bool   `json:"inherited"`
}

// ShownMerchant is the merchant of a transaction. ID is nil for a name no
// merchant record has; LogoURL is Ledger's own address of the stored logo.
type ShownMerchant struct {
	ID      *string `json:"id"`
	Name    string  `json:"name"`
	LogoURL *string `json:"logo_url"`
	Origin  string  `json:"origin"`
	Source  string  `json:"source"`
}

// ShownLabel is a label on a transaction.
type ShownLabel struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Color     string  `json:"color"`
	Icon      *string `json:"icon"`
	Origin    string  `json:"origin"`
	Source    string  `json:"source"`
	Inherited bool    `json:"inherited"`
}

// ShownCategory is the category of a transaction.
type ShownCategory struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	ParentName *string `json:"parent_name"`
	Color      string  `json:"color"`
	Icon       *string `json:"icon"`
	Origin     string  `json:"origin"`
	Source     string  `json:"source"`
	Inherited  bool    `json:"inherited"`
}

// FeeLink says which payment a transaction is a fee of; ID is nil when a
// person said it belongs to none.
type FeeLink struct {
	ID        *string `json:"id"`
	Origin    string  `json:"origin"`
	Source    string  `json:"source"`
	Inherited bool    `json:"inherited"`
}

// AssistantQuestionOption is one offered answer: a category, a label, a kind
// or a text.
type AssistantQuestionOption struct {
	CategoryID string `json:"category_id,omitempty"`
	LabelID    string `json:"label_id,omitempty"`
	Name       string `json:"name,omitempty"`
	Kind       string `json:"kind,omitempty"`
	Text       string `json:"text,omitempty"`
}

// AssistantQuestion is the assistant's open question about a transaction.
type AssistantQuestion struct {
	Text    string                    `json:"text"`
	Options []AssistantQuestionOption `json:"options"`
}

// TransactionPresentation is how a transaction is shown. Title, Branch,
// Merchant and Question are nil without banking:read and merchants:read
// (Redacted says so); Category is nil and Labels empty without
// organisation:read. Reading is waiting, read, asked, unsure, failed or off.
type TransactionPresentation struct {
	Redacted bool               `json:"redacted"`
	Title    *ShownText         `json:"title"`
	Branch   *ShownText         `json:"branch"`
	Kind     *ShownText         `json:"kind"`
	Merchant *ShownMerchant     `json:"merchant"`
	Category *ShownCategory     `json:"category"`
	Labels   []ShownLabel       `json:"labels"`
	FeeOf    *FeeLink           `json:"fee_of"`
	Fees     []string           `json:"fees"`
	Reading  string             `json:"reading"`
	Question *AssistantQuestion `json:"question"`
}

// TransactionPresented is the answer of a change to how a transaction is shown.
type TransactionPresented struct {
	TransactionID string                  `json:"transaction_id"`
	Presentation  TransactionPresentation `json:"presentation"`
}

func (c *Client) presented(ctx context.Context, req request) (*TransactionPresented, error) {
	var p TransactionPresented
	if err := c.do(ctx, req, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

// SetTransactionDetail records the person's title, branch or kind of a
// transaction ([DetailTitle], [DetailBranch], [DetailKind]; needs
// organisation:write and banking:read). No rule or assistant replaces it.
func (c *Client) SetTransactionDetail(ctx context.Context, transactionID, field, value string) (*TransactionPresented, error) {
	return c.presented(ctx, request{op: opSetTransactionDetail, pathID: transactionID, params: map[string]string{"field": field}, body: map[string]string{"value": value}})
}

// ResetTransactionDetail takes the stored value away; the last automatic one
// comes back if there is one.
func (c *Client) ResetTransactionDetail(ctx context.Context, transactionID, field string) (*TransactionPresented, error) {
	return c.presented(ctx, request{op: opResetTransactionDetail, pathID: transactionID, params: map[string]string{"field": field}})
}

// SetTransactionFeeOf records that a transaction is a fee charged for the
// payment paymentID, or with nil that it belongs to none.
func (c *Client) SetTransactionFeeOf(ctx context.Context, transactionID string, paymentID *string) (*TransactionPresented, error) {
	return c.presented(ctx, request{op: opSetTransactionFeeOf, pathID: transactionID, body: map[string]*string{"payment_id": paymentID}})
}

// ResetTransactionFeeOf takes the link of a fee away, as
// [Client.ResetTransactionDetail] does a value.
func (c *Client) ResetTransactionFeeOf(ctx context.Context, transactionID string) (*TransactionPresented, error) {
	return c.presented(ctx, request{op: opResetTransactionFeeOf, pathID: transactionID})
}

// MerchantLogo is what a look for a merchant's logo found: Status is stored,
// none, failed or removed.
type MerchantLogo struct {
	MerchantID string  `json:"merchant_id"`
	Status     string  `json:"status"`
	Domain     string  `json:"domain"`
	Source     string  `json:"source"`
	LogoURL    *string `json:"logo_url"`
	CheckedAt  string  `json:"checked_at"`
}

// GetMerchantLogo returns a merchant's stored logo, a PNG (404 without one).
func (c *Client) GetMerchantLogo(ctx context.Context, merchantID string) ([]byte, error) {
	var png []byte
	if err := c.do(ctx, request{op: opGetMerchantLogo, pathID: merchantID}, &png); err != nil {
		return nil, err
	}
	return png, nil
}

// DeleteMerchantLogo removes a merchant's logo; it is not looked up again
// unless the website changes or a person asks.
func (c *Client) DeleteMerchantLogo(ctx context.Context, merchantID string) error {
	return c.do(ctx, request{op: opDeleteMerchantLogo, pathID: merchantID}, nil)
}

// RefreshMerchantLogo looks for a merchant's logo now (merchants:write). It is
// refused with logos_off, logos_paused or merchant_no_domain.
func (c *Client) RefreshMerchantLogo(ctx context.Context, merchantID string) (*MerchantLogo, error) {
	var l MerchantLogo
	if err := c.do(ctx, request{op: opRefreshMerchantLogo, pathID: merchantID}, &l); err != nil {
		return nil, err
	}
	return &l, nil
}
