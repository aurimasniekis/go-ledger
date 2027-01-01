package ledgerclient

import (
	"context"
	"net/url"
)

// Payment evidence kinds (ADR-0096).
const (
	EvidenceManualPayment   = "manual_payment"
	EvidenceBankTransaction = "bank_transaction"
)

// MonthSummaryOptions are the optional parameters of GetMonthSummary.
type MonthSummaryOptions struct {
	// Month is the reporting month (YYYY-MM); "" for the current month in
	// the reporting time zone.
	Month string
	// CategoryIDs and LabelIDs restrict the month to the commitments in any
	// of those categories with any of those labels; the totals then cover
	// only those commitments. They need the organisation:read grant too.
	CategoryIDs []string
	LabelIDs    []string
}

// MonthSummary is the monthly view (ADR-0034, ADR-0096): every occurrence of
// the month with its payment state, and exact totals per currency, never
// summed across currencies. It describes recorded commitments and recorded
// payments only, never money that is safe to spend.
type MonthSummary struct {
	Month     string             `json:"month"`
	AsOf      string             `json:"as_of"`
	Items     []MonthSummaryItem `json:"items"`
	CarriedIn []MonthSummaryItem `json:"carried_in"`
	Totals    []MonthTotals      `json:"totals"`
	Freshness MonthFreshness     `json:"freshness"`
	// Filter is nil for the whole month; set when categories or labels
	// restricted it.
	Filter *MonthFilter `json:"filter"`
	// Income is nil without income:read and for a filtered month.
	Income *MonthIncome `json:"income"`
}

// MonthSummaryItem is one occurrence of the monthly view.
type MonthSummaryItem struct {
	ListedOccurrence
	// CommitmentKind is the commitment's kind; nil when unknown.
	CommitmentKind *string `json:"commitment_kind"`
	// Evidence is every piece of payment evidence, oldest first.
	Evidence []PaymentEvidence `json:"evidence"`
	// Paid is set only when Payment.Status is "paid".
	Paid *MonthPaid `json:"paid"`
}

// PaymentEvidence is one piece of payment evidence: a manual payment (the
// person's record) or a confirmed bank match. Amount is what is allocated to
// the occurrence; Bank holds the bank's own facts of a bank match and is nil
// for a manual payment.
type PaymentEvidence struct {
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	Amount  Money  `json:"amount"`
	Date    string `json:"date"`
	Counted bool   `json:"counted"`
	// Pending is true while the bank has not booked a payment the person
	// confirmed; PurgedWhilePending when its bank data was purged before it did.
	Pending            bool                 `json:"pending"`
	PurgedWhilePending bool                 `json:"purged_while_pending"`
	Bank               *PaymentEvidenceBank `json:"bank"`
}

// PaymentEvidenceBank is the bank transaction behind a bank match, as the
// bank reported it. Description is nil whenever no bank text is shown: without
// banking:read, once the transaction was purged (PurgedAt is then set), or when
// no bank facts were loaded. BankTextRedacted is then true, so on the month
// summary it is true exactly when Description is nil (ADR-0096 point 3).
type PaymentEvidenceBank struct {
	Source           string  `json:"source"`
	TransactionID    *string `json:"transaction_id"`
	BookingDate      *string `json:"booking_date"`
	Description      *string `json:"description"`
	BankTextRedacted bool    `json:"bank_text_redacted"`
	PurgedAt         *string `json:"purged_at"`
}

// MonthPaid says when a paid occurrence was paid, and on which evidence.
type MonthPaid struct {
	Date       string `json:"date"`
	Kind       string `json:"kind"`
	EvidenceID string `json:"evidence_id"`
	ByOverride bool   `json:"by_override"`
}

// MonthTotals are the exact totals of one currency. Upcoming + Overdue =
// Outstanding.
type MonthTotals struct {
	Currency                 string `json:"currency"`
	Due                      Money  `json:"due"`
	Paid                     Money  `json:"paid"`
	PaidPending              Money  `json:"paid_pending"`
	Outstanding              Money  `json:"outstanding"`
	Overdue                  Money  `json:"overdue"`
	Overpaid                 Money  `json:"overpaid"`
	Upcoming                 Money  `json:"upcoming"`
	OccurrenceCount          int    `json:"occurrence_count"`
	OverdueCount             int    `json:"overdue_count"`
	UpcomingCount            int    `json:"upcoming_count"`
	UnconvertedEvidenceCount int    `json:"unconverted_evidence_count"`
	Planned                  Money  `json:"planned"`
	DeferredOut              Money  `json:"deferred_out"`
	CarriedIn                Money  `json:"carried_in"`
	Adjustments              Money  `json:"adjustments"`
}

// MonthFreshness says how current the monthly view is.
type MonthFreshness struct {
	ComputedAt           string    `json:"computed_at"`
	OccurrencesChangedAt *string   `json:"occurrences_changed_at"`
	Bank                 MonthBank `json:"bank"`
}

// MonthBank is what the monthly view knows about bank data. Reading is what
// the web UI says about the banks as a whole (ADR-0119); State is the same in
// fewer values and is fresh only when Reading is. LastSuccessAt is the newest
// fetch of any account, OldestSuccessAt the oldest over the banks counted.
type MonthBank struct {
	Available       bool    `json:"available"`
	Connections     int     `json:"connections"`
	State           string  `json:"state"`
	LastSuccessAt   *string `json:"last_success_at"`
	Note            string  `json:"note"`
	Reading         string  `json:"reading"`
	Banks           int     `json:"banks"`
	BanksAffected   int     `json:"banks_affected"`
	Accounts        int     `json:"accounts"`
	BankDate        *string `json:"bank_date"`
	OldestSuccessAt *string `json:"oldest_success_at"`
}

// MonthFilter echoes the category and label filters of a restricted month.
type MonthFilter struct {
	CategoryIDs []string `json:"category_ids"`
	LabelIDs    []string `json:"label_ids"`
	Note        string   `json:"note"`
}

// GetMonthSummary returns the monthly view.
func (c *Client) GetMonthSummary(ctx context.Context, o MonthSummaryOptions) (*MonthSummary, error) {
	q := url.Values{}
	addAll(q, "category_id", o.CategoryIDs)
	addAll(q, "label_id", o.LabelIDs)
	setIf(q, "month", o.Month)
	var out MonthSummary
	if err := c.do(ctx, request{op: opGetMonthSummary, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
