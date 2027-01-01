package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// grantBankingRead lets a caller see the bank's own text (descriptions,
// counterparty names) in match responses.
var grantBankingRead = authz.G(authz.ResourceBanking, authz.ActionRead)

// PaymentMatchesPath is the payment match collection (task X1, ADR-0035).
const PaymentMatchesPath = APIPrefix + "/payment-matches"

// Error codes of payment matches (ADR-0035). All are 409 conflicts with the
// stored data.
const (
	CodeTransactionNotCountable Code = "transaction_not_countable"  // the transaction is no longer reported, superseded, or neither booked nor pending
	CodeTransactionNotDebit     Code = "transaction_not_debit"      // an incoming transaction cannot pay an occurrence
	CodeOverAllocated           Code = "transaction_over_allocated" // confirmed allocations would exceed the transaction's amount
	CodeOverpaid                Code = "occurrence_overpaid"        // the occurrence would be paid past its amount without allow_overpayment
	CodeDuplicateMatch          Code = "duplicate_match"            // the pair already has an open match
	CodeMatchState              Code = "invalid_match_state"        // the match's state does not allow the change
	// CodeUndoNotDecider (403): only the person who confirmed a match may
	// unconfirm it (ADR-0045), and only the person who rejected a suggestion
	// may unreject it (decision D-REJECT-UNDO).
	CodeUndoNotDecider Code = "match_undo_not_decider"
	// CodeUndoWindowClosed (409): the undo window of a confirmation has
	// closed, unmatch instead (ADR-0045); or that of a rejection, which is
	// final then (decision D-REJECT-UNDO).
	CodeUndoWindowClosed Code = "match_undo_window_closed"
	// CodeMatchGroup (409): the matches named are not one group: they are of
	// different occurrences, or not exactly the matches that were rejected
	// together (ADR-0045 second amendment).
	CodeMatchGroup Code = "match_group_mismatch"
	// CodeManualPaymentOtherOccurrence (409): a manual payment to replace
	// belongs to another occurrence than the match (ADR-0049).
	CodeManualPaymentOtherOccurrence Code = "manual_payment_other_occurrence"
	// CodeManualPaymentNotReplaceable (409): a manual payment to replace was
	// deleted or another match already replaces it (ADR-0049).
	CodeManualPaymentNotReplaceable Code = "manual_payment_not_replaceable"
)

type deciderJSON struct {
	Kind   audit.ActorKind `json:"kind"`
	UserID *string         `json:"user_id"`
	// Via is how the change came: session, token, mcp or system; null for
	// changes recorded before provenance was (decision D42 3a).
	Via *audit.Via `json:"via"`
}

func toDeciderJSON(d matches.Decider) deciderJSON {
	out := deciderJSON{Kind: d.Kind}
	if d.Via != "" {
		v := d.Via
		out.Via = &v
	}
	if d.UserID != "" {
		id := d.UserID
		out.UserID = &id
	}
	return out
}

// bankTransactionJSON is the bank fact a match refers to, as the provider
// reported it (ADR-0013). source is always "bank".
type bankTransactionJSON struct {
	Source             string                 `json:"source"`
	ID                 banking.TransactionID  `json:"id"`
	AccountID          banking.AccountID      `json:"account_id"`
	Provider           string                 `json:"provider"`
	BookingStatus      banking.BookingStatus  `json:"booking_status"`
	Amount             money.Money            `json:"amount"`
	Date               calendar.Date          `json:"date"`
	BookingDate        *calendar.Date         `json:"booking_date"`
	ValueDate          *calendar.Date         `json:"value_date"`
	Description        *string                `json:"description"`
	Counterparty       *string                `json:"counterparty"`
	NoLongerReportedAt *time.Time             `json:"no_longer_reported_at"`
	SupersededBy       *banking.TransactionID `json:"superseded_by"`
	Countable          bool                   `json:"countable"`
}

type matchEventJSON struct {
	Action matches.Action `json:"action"`
	State  matches.State  `json:"state"`
	Amount money.Money    `json:"amount"`
	By     deciderJSON    `json:"by"`
	Reason *string        `json:"reason"`
	At     time.Time      `json:"at"`
	// ReplacedManualPaymentIDs are the manual payments a confirmation "as
	// the payment I recorded" marked replaced; RestoredManualPaymentIDs those
	// an unconfirm or unmatch made count again (ADR-0049). Omitted when none.
	ReplacedManualPaymentIDs []string `json:"replaced_manual_payment_ids,omitempty"`
	RestoredManualPaymentIDs []string `json:"restored_manual_payment_ids,omitempty"`
}

// paymentMatchJSON is the API representation of a payment match. It keeps
// apart the bank fact (transaction), who proposed the match (origin), the
// decision (state, decided_by, decided_at) and whether it is payment evidence
// now (counts_as_evidence).
type paymentMatchJSON struct {
	// BankTextRedacted is true when the caller lacks banking:read and the
	// transaction's description and counterparty are null.
	BankTextRedacted bool           `json:"bank_text_redacted"`
	ID               string         `json:"id"`
	OccurrenceID     string         `json:"occurrence_id"`
	TransactionID    *string        `json:"transaction_id"`
	Amount           money.Money    `json:"amount"`
	Origin           matches.Origin `json:"origin"`
	State            matches.State  `json:"state"`
	CountsAsEvidence bool           `json:"counts_as_evidence"`
	// Pending is true while the match counts and the bank has not booked the
	// payment yet (ADR-0128).
	Pending     bool `json:"pending"`
	NeedsReview bool `json:"needs_review"`
	// ReviewReason says why it needs review, null when it does not.
	// SuggestedInstead are the occurrence's open suggestions, when the bank
	// dropped the payment this match was confirmed on.
	ReviewReason     *matches.ReviewReason `json:"review_reason"`
	SuggestedInstead []string              `json:"suggested_instead"`
	CreatedBy        deciderJSON           `json:"created_by"`
	DecidedBy        *deciderJSON          `json:"decided_by"`
	DecidedAt        *time.Time            `json:"decided_at"`
	Reason           *string               `json:"reason"`
	Transaction      *bankTransactionJSON  `json:"transaction"`
	// PurgedEvidence is the evidence snapshot of a match whose bank
	// transaction was purged (ADR-0082); transaction_id and transaction are
	// then null. Null otherwise.
	PurgedEvidence *purgedEvidenceJSON `json:"purged_evidence"`
	History        []matchEventJSON    `json:"history"`
	// Undo is the undo the server would accept from this caller now, by the
	// check the action itself runs; UndoMatches are the matches rejected
	// together, with their versions, for unreject_group (null otherwise). They
	// can change while Version does not.
	Undo        matches.UndoKind `json:"undo"`
	UndoMatches []matchRefJSON   `json:"undo_matches"`
	Version     int64            `json:"version"`
	// OccurrenceVersion is the occurrence's new version, set on create and
	// action responses so a client can send its next If-Match without a refetch.
	OccurrenceVersion *int64    `json:"occurrence_version,omitempty"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
}

// matchRefJSON names a match and its version.
type matchRefJSON struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

// matchGroupJSON is the answer to a group decision: every match after it, in
// the order they were named, and the occurrence's new version.
type matchGroupJSON struct {
	OccurrenceID      string             `json:"occurrence_id"`
	OccurrenceVersion int64              `json:"occurrence_version"`
	Matches           []paymentMatchJSON `json:"matches"`
}

// purgedEvidenceJSON is a purged transaction's evidence snapshot: the signed
// source amount, booking date, provider, whether it counted as money moved at
// the purge and when the bank evidence was purged. No bank text.
type purgedEvidenceJSON struct {
	Amount      money.Money   `json:"amount"`
	BookingDate calendar.Date `json:"booking_date"`
	Provider    string        `json:"provider"`
	Counted     bool          `json:"counted"`
	PurgedAt    time.Time     `json:"purged_at"`
	// WhilePending is true when the bank had not booked the payment at the
	// purge: nobody will any more (ADR-0128).
	WhilePending bool `json:"purged_while_pending"`
}

func datePtr(d calendar.Date) *calendar.Date {
	if d.IsZero() {
		return nil
	}
	return &d
}

// matchViewer is what a match's representation depends on besides the match:
// whether the caller may read the bank's text (banking:read) and who may use
// an undo (the actor, when they hold commitments:write).
type matchViewer struct {
	bankText bool
	mayWrite bool
	actor    audit.Actor
}

func viewerOf(r *http.Request) matchViewer {
	p, _ := authz.FromContext(r.Context())
	return matchViewer{bankText: p.Allows(grantBankingRead), mayWrite: p.Allows(grantCommitmentsWrite), actor: matchActor(r)}
}

// undo is the undo the server would accept from the caller for m now.
func (v matchViewer) undo(m matches.Match) (matches.UndoKind, []matchRefJSON) {
	if !v.mayWrite {
		return matches.UndoNone, nil
	}
	u := m.UndoFor(v.actor)
	var refs []matchRefJSON
	for _, r := range u.Matches {
		refs = append(refs, matchRefJSON(r))
	}
	return u.Kind, refs
}

// toPaymentMatchJSON converts a match for the caller. Without the
// banking:read grant the bank's description and counterparty are null.
func toPaymentMatchJSON(m matches.Match, by matchViewer) paymentMatchJSON {
	bankText := by.bankText
	out := paymentMatchJSON{BankTextRedacted: !bankText, ID: m.ID, OccurrenceID: m.OccurrenceID, Amount: m.Amount, Origin: m.Origin, State: m.State,
		CountsAsEvidence: m.CountsAsEvidence(), Pending: m.Pending(), NeedsReview: m.NeedsReview(), SuggestedInstead: append([]string{}, m.SuggestedInstead...),
		CreatedBy: toDeciderJSON(m.CreatedBy), DecidedAt: m.DecidedAt, Reason: m.Reason,
		History: make([]matchEventJSON, len(m.History)), Version: m.Version, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt}
	if p := m.Purged; p != nil {
		out.PurgedEvidence = &purgedEvidenceJSON{Amount: p.Amount, BookingDate: p.BookingDate, Provider: p.Provider, Counted: p.Counted, PurgedAt: p.PurgedAt, WhilePending: p.Pending}
	} else {
		id := string(m.TransactionID)
		out.TransactionID, out.Transaction = &id, toMatchedTransactionJSON(m.Transaction, bankText)
	}
	if r := m.ReviewReason(); r != "" {
		out.ReviewReason = &r
	}
	out.Undo, out.UndoMatches = by.undo(m)
	if m.DecidedBy != nil {
		d := toDeciderJSON(*m.DecidedBy)
		out.DecidedBy = &d
	}
	for i, e := range m.History {
		out.History[i] = matchEventJSON{Action: e.Action, State: e.State, Amount: e.Amount, By: toDeciderJSON(e.By), Reason: e.Reason, At: e.At,
			ReplacedManualPaymentIDs: e.Replaced, RestoredManualPaymentIDs: e.Restored}
	}
	return out
}

// toMatchedTransactionJSON is the bank fact of a match. Without bankText
// the bank's description and counterparty are null.
func toMatchedTransactionJSON(t matches.Transaction, bankText bool) *bankTransactionJSON {
	tj := bankTransactionJSON{Source: "bank", ID: t.ID, AccountID: t.AccountID, Provider: t.Provider, BookingStatus: t.Status, Amount: t.Amount,
		Date: t.Date, BookingDate: datePtr(t.BookingDate), ValueDate: datePtr(t.ValueDate), Countable: t.Countable()}
	if bankText {
		tj.Description, tj.Counterparty = &t.Description, &t.Counterparty
	}
	if !t.NoLongerReportedAt.IsZero() {
		at := t.NoLongerReportedAt
		tj.NoLongerReportedAt = &at
	}
	if t.SupersededBy != "" {
		s := t.SupersededBy
		tj.SupersededBy = &s
	}
	return &tj
}

// matchError maps the match rules' errors to API errors.
func matchError(err error) error {
	var ve *commitments.ValidationError
	conflict := func(code Code, field string) error {
		return &Error{Status: http.StatusConflict, Code: code, Field: field, Message: err.Error(), Cause: err}
	}
	switch {
	case errors.As(err, &ve) && len(ve.Errors) > 0:
		return fieldErrors(ve.Errors)
	case errors.Is(err, matches.ErrTransactionNotFound):
		return Validation("transaction_id", err.Error())
	case errors.Is(err, occurrences.ErrCancelled):
		return conflict(CodeOccurrenceCancelled, "occurrence_id")
	case errors.Is(err, matches.ErrOccurrenceNotFound):
		return Validation("occurrence_id", err.Error())
	case errors.Is(err, matches.ErrCurrency):
		return Validation("amount.currency", err.Error())
	case errors.Is(err, matches.ErrScale):
		return Validation("amount", err.Error())
	case errors.Is(err, matches.ErrNotCountable):
		return conflict(CodeTransactionNotCountable, "transaction_id")
	case errors.Is(err, matches.ErrNotDebit):
		return conflict(CodeTransactionNotDebit, "transaction_id")
	case errors.Is(err, matches.ErrOverAllocated):
		return conflict(CodeOverAllocated, "amount")
	case errors.Is(err, matches.ErrOverpaid):
		return conflict(CodeOverpaid, "amount")
	case errors.Is(err, matches.ErrDuplicate):
		return conflict(CodeDuplicateMatch, "")
	case errors.Is(err, matches.ErrTransition):
		return conflict(CodeMatchState, "")
	case errors.Is(err, matches.ErrUndoNotDecider), errors.Is(err, matches.ErrUnrejectNotDecider):
		return &Error{Status: http.StatusForbidden, Code: CodeUndoNotDecider, Message: err.Error(), Cause: err}
	case errors.Is(err, matches.ErrUndoWindow), errors.Is(err, matches.ErrUnrejectWindow):
		return conflict(CodeUndoWindowClosed, "")
	case errors.Is(err, matches.ErrUnrejectGroup):
		return &Error{Status: http.StatusConflict, Code: CodeMatchGroup, Cause: err,
			Message: err.Error() + ": POST " + PaymentMatchesPath + "/unreject-group with this match's undo_matches as matches"}
	case errors.Is(err, matches.ErrGroupIncomplete), errors.Is(err, matches.ErrGroupOccurrence):
		return conflict(CodeMatchGroup, "")
	case errors.Is(err, matches.ErrReplaceNotFound), errors.Is(err, matches.ErrReplaceCurrency):
		return Validation("manual_payment_ids", err.Error())
	case errors.Is(err, matches.ErrReplaceOtherOccurrence):
		return conflict(CodeManualPaymentOtherOccurrence, "manual_payment_ids")
	case errors.Is(err, matches.ErrReplaceUnavailable):
		return conflict(CodeManualPaymentNotReplaceable, "manual_payment_ids")
	}
	return err
}

// matchCursorLayout is how a match's update time is written in a cursor of the
// updated orders: nine fraction digits, so equal instants compare equal.
const matchCursorLayout = "2006-01-02T15:04:05.000000000Z"

// matchCursorKey is the cursor key of m: its ID, or for the updated orders the
// update time and the ID ("<time>~<id>"), the pair those orders page by.
func matchCursorKey(order matches.ListOrder, m paymentMatchJSON) string {
	if order == matches.OrderID {
		return m.ID
	}
	return m.UpdatedAt.UTC().Format(matchCursorLayout) + "~" + m.ID
}

// splitMatchCursorKey splits a cursor key into the update time (zero for a
// plain ID) and the ID; ok is false for a key of neither form.
func splitMatchCursorKey(key string) (at time.Time, id string, ok bool) {
	ts, id, found := strings.Cut(key, "~")
	if !found {
		return time.Time{}, key, resource.ValidID(key)
	}
	at, err := time.Parse(matchCursorLayout, ts)
	return at, id, err == nil && resource.ValidID(id)
}

var matchesListSpec = withOrgFilters(ListSpec{
	Orders:    []string{"id", string(matches.OrderUpdatedAsc), string(matches.OrderUpdatedDesc)},
	CursorKey: func(key string) bool { _, _, ok := splitMatchCursorKey(key); return ok },
	Filters: map[string]FilterSpec{
		"transaction_id": {Ops: []FilterOp{OpEq}, Check: checkID("transaction_id must be a transaction identifier")},
		"occurrence_id":  {Ops: []FilterOp{OpEq}, Check: checkID("occurrence_id must be an occurrence identifier")},
		"state": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !matches.State(v).Valid() {
				return errors.New("state must be suggested, confirmed, rejected or reversed")
			}
			return nil
		}},
		"needs_review": {Ops: []FilterOp{OpEq}, Check: checkBool("needs_review")},
		"origin": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !matches.Origin(v).Valid() {
				return errors.New("origin must be auto_rule, model_suggestion or user")
			}
			return nil
		}},
	}})

func checkID(msg string) func(string) error {
	return func(v string) error {
		if !resource.ValidID(v) {
			return errors.New(msg)
		}
		return nil
	}
}

// decodeObject reads an optional JSON object body: an empty body is an empty
// object.
func decodeObject(r *http.Request) (map[string]json.RawMessage, error) {
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return nil, tooLarge(maxErr.Limit)
		}
		return nil, Validation("", "the request body could not be read")
	}
	doc := map[string]json.RawMessage{}
	if len(bytes.TrimSpace(raw)) == 0 {
		return doc, nil
	}
	if !bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) || json.Unmarshal(raw, &doc) != nil {
		return nil, Validation("", "the body must be a JSON object")
	}
	return doc, nil
}

// matchBody is a decoded match request body.
type matchBody struct {
	transactionID, occurrenceID string
	amount                      money.Money
	allowOverpayment            bool
	reason                      *string
	version                     *int64
	manualPaymentIDs            []string
}

// decodeMatchBody decodes the members allowed (and required) for one
// request, reporting every problem.
func decodeMatchBody(doc map[string]json.RawMessage, allowed, required []string) (matchBody, []commitments.FieldError) {
	var b matchBody
	var errs []commitments.FieldError
	fail := func(_, field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	has := func(list []string, k string) bool { return slices.Contains(list, k) }
	for _, k := range slices.Sorted(maps.Keys(doc)) {
		if !has(allowed, k) {
			fail(k, k, "unknown field "+k)
		}
	}
	for _, k := range required {
		if raw, ok := doc[k]; !ok || isJSONNull(raw) {
			fail(k, k, k+" is required")
		}
	}
	str := func(k string) string {
		raw, ok := doc[k]
		if !ok || isJSONNull(raw) {
			return ""
		}
		var s string
		if json.Unmarshal(raw, &s) != nil || !resource.ValidID(s) {
			fail(k, k, k+" must be an identifier")
			return ""
		}
		return s
	}
	if has(allowed, "transaction_id") {
		b.transactionID = str("transaction_id")
	}
	if has(allowed, "occurrence_id") {
		b.occurrenceID = str("occurrence_id")
	}
	if raw, ok := doc["amount"]; ok && !isJSONNull(raw) && has(allowed, "amount") {
		b.amount = decodeAmount(raw, fail)
	}
	if raw, ok := doc["allow_overpayment"]; ok && !isJSONNull(raw) && has(allowed, "allow_overpayment") {
		if json.Unmarshal(raw, &b.allowOverpayment) != nil {
			fail("allow_overpayment", "allow_overpayment", "allow_overpayment must be true or false")
		}
	}
	if raw, ok := doc["reason"]; ok && !isJSONNull(raw) && has(allowed, "reason") {
		var s string
		if json.Unmarshal(raw, &s) != nil {
			fail("reason", "reason", "reason must be a string")
		} else {
			b.reason = &s
		}
	}
	if raw, ok := doc["manual_payment_ids"]; ok && !isJSONNull(raw) && has(allowed, "manual_payment_ids") {
		var ids []string
		if json.Unmarshal(raw, &ids) != nil || slices.ContainsFunc(ids, func(id string) bool { return !resource.ValidID(id) }) {
			fail("manual_payment_ids", "manual_payment_ids", "manual_payment_ids must be an array of manual payment identifiers")
		} else {
			b.manualPaymentIDs = ids
		}
	}
	if raw, ok := doc["version"]; ok && !isJSONNull(raw) && has(allowed, "version") {
		var v int64
		if json.Unmarshal(raw, &v) != nil || v < 1 {
			fail("version", "version", "version must be a positive integer")
		} else {
			b.version = &v
		}
	}
	return b, errs
}

// paymentMatchCountsJSON is GET /payment-matches/counts (decision
// C-UI-S6-1): to_review counts every suggested match and every confirmed match
// that needs review, each once; confirmed counts every confirmed match (one
// that needs review is in to_review too); closed counts the rejected and
// reversed matches.
type paymentMatchCountsJSON struct {
	ToReview  int `json:"to_review"`
	Confirmed int `json:"confirmed"`
	Closed    int `json:"closed"`
}

// registerMatches registers the payment match routes (task X1, ADR-0035).
// Matches are decisions about commitment occurrences, like manual payments
// (ADR-0031 point 9), so they need the commitments grants.
func registerMatches(s *Server, st matches.Store, org organisation.Store) {
	item := PaymentMatchesPath + "/{id}"
	writeMatch := func(w http.ResponseWriter, r *http.Request, status int, m matches.Match) {
		SetVersion(w, m.Version)
		WriteJSON(w, status, toPaymentMatchJSON(m, viewerOf(r)))
	}
	writeChange := func(w http.ResponseWriter, r *http.Request, status int, ch matches.Change) {
		SetVersion(w, ch.Match.Version)
		out := toPaymentMatchJSON(ch.Match, viewerOf(r))
		v := ch.Result.Occurrence.Version
		out.OccurrenceVersion = &v
		WriteJSON(w, status, out)
	}

	s.HandleAPI("GET "+PaymentMatchesPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, matchesListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f := matches.ListFilter{TransactionIDs: q.Filter("transaction_id", OpEq), OccurrenceIDs: q.Filter("occurrence_id", OpEq), Order: matches.ListOrder(q.Order), Limit: q.Limit + 1}
		if q.After != "" {
			f.AfterUpdatedAt, f.After, _ = splitMatchCursorKey(q.After) // the key was checked by the list spec
		}
		for _, v := range q.Filter("state", OpEq) {
			f.States = append(f.States, matches.State(v))
		}
		for _, v := range q.Filter("origin", OpEq) {
			f.Origins = append(f.Origins, matches.Origin(v))
		}
		review, err := boolFilter(q, "needs_review")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f.NeedsReview = review
		// The category and label filters are those of the transaction.
		if ids, active, err := selectOrganised(r, org, organisation.ObjectTransaction, q.Filter("category_id", OpEq), q.Filter("label_id", OpEq)); err != nil {
			WriteError(w, r, err)
			return
		} else if active {
			if len(f.TransactionIDs) > 0 {
				ids = intersectIDs(f.TransactionIDs, ids)
			}
			if len(ids) == 0 {
				w.Header().Set("Cache-Control", "no-store")
				WriteJSON(w, http.StatusOK, NewPage([]paymentMatchJSON{}, q, func(m paymentMatchJSON) string { return matchCursorKey(f.Order, m) }))
				return
			}
			f.TransactionIDs = ids
		}
		items, err := st.List(r.Context(), f)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		out := make([]paymentMatchJSON, len(items))
		for i, m := range items {
			out[i] = toPaymentMatchJSON(m, viewerOf(r))
		}
		w.Header().Set("Cache-Control", "no-store") // undo depends on the caller and on now
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(m paymentMatchJSON) string { return matchCursorKey(f.Order, m) }))
	}))

	// GET /payment-matches/counts: the exact counts of the review segments
	// (decision C-UI-S6-1), gated like the list.
	s.HandleAPI("GET "+PaymentMatchesPath+"/counts", Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.URL.Query()) > 0 {
			WriteError(w, r, Validation("query", "payment match counts take no parameters"))
			return
		}
		c, err := st.Counts(r.Context())
		if err != nil {
			WriteError(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, paymentMatchCountsJSON{ToReview: c.ToReview, Confirmed: c.Confirmed, Closed: c.Closed})
	}))

	s.HandleAPI("POST "+PaymentMatchesPath, Requires(grantCommitmentsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, err := decodeObject(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		b, errs := decodeMatchBody(doc, []string{"transaction_id", "occurrence_id", "amount", "allow_overpayment", "reason"}, []string{"transaction_id", "occurrence_id", "amount"})
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		ch, err := st.Create(r.Context(), matchActor(r), matches.New{TransactionID: banking.TransactionID(b.transactionID), OccurrenceID: b.occurrenceID, Amount: b.amount,
			Origin: matches.OriginUser, State: matches.StateConfirmed, AllowOverpayment: b.allowOverpayment, Reason: b.reason})
		if err != nil {
			WriteError(w, r, matchError(err))
			return
		}
		w.Header().Set("Location", PaymentMatchesPath+"/"+ch.Match.ID)
		writeChange(w, r, http.StatusCreated, ch)
	}))

	s.HandleAPI("GET "+item, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m, err := st.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeMatch(w, r, http.StatusOK, m)
	}))

	// action registers POST /payment-matches/{id}/<name>: decode the body,
	// check the version (If-Match or body), run it and answer with the match.
	action := func(name string, allowed, required []string, run func(r *http.Request, id string, expected int64, b matchBody) (matches.Change, error)) {
		s.HandleAPI("POST "+item+"/"+name, Requires(grantCommitmentsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			doc, err := decodeObject(r)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			b, errs := decodeMatchBody(doc, append([]string{"version", "reason"}, allowed...), required)
			if len(errs) > 0 {
				WriteError(w, r, fieldErrors(errs))
				return
			}
			expected, err := ExpectedVersion(r, b.version)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			id := r.PathValue("id")
			ch, err := run(r, id, expected, b)
			if err != nil {
				var vc *resource.VersionConflictError
				if errors.As(err, &vc) {
					if m, gerr := st.Get(r.Context(), id); gerr == nil {
						WriteError(w, r, VersionConflict(m.Version, toPaymentMatchJSON(m, viewerOf(r))))
						return
					}
				}
				WriteError(w, r, matchError(err))
				return
			}
			writeChange(w, r, http.StatusOK, ch)
		}))
	}
	action("confirm", []string{"allow_overpayment"}, nil, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Confirm(r.Context(), matchActor(r), id, v, b.allowOverpayment, b.reason)
	})
	action("reject", nil, nil, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Reject(r.Context(), matchActor(r), id, v, b.reason)
	})
	action("unmatch", nil, nil, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Unmatch(r.Context(), matchActor(r), id, v, b.reason)
	})
	action("correct", []string{"amount", "allow_overpayment"}, []string{"amount"}, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Correct(r.Context(), matchActor(r), id, v, b.amount, b.allowOverpayment, b.reason)
	})
	action("reverse", nil, nil, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Reverse(r.Context(), matchActor(r), id, v, b.reason)
	})
	action("unconfirm", nil, nil, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Unconfirm(r.Context(), matchActor(r), id, v, b.reason)
	})
	// Undo of a rejection (decision D-REJECT-UNDO, ADR-0045 amendment).
	action("unreject", nil, nil, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.Unreject(r.Context(), matchActor(r), id, v, b.reason)
	})
	// Several suggestions of one occurrence rejected as one decision, and that
	// decision taken back (ADR-0045 second amendment).
	group := func(name string, run func(ctx context.Context, a audit.Actor, refs []matches.Ref, reason *string) (matches.GroupChange, error)) {
		s.HandleAPI("POST "+PaymentMatchesPath+"/"+name, Requires(grantCommitmentsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			refs, reason, err := decodeMatchGroup(r)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			ch, err := run(r.Context(), matchActor(r), refs, reason)
			if err != nil {
				WriteError(w, r, matchGroupError(r, st, err))
				return
			}
			o := ch.Result.Occurrence
			out := matchGroupJSON{OccurrenceID: o.ID, OccurrenceVersion: o.Version, Matches: make([]paymentMatchJSON, len(ch.Matches))}
			for i, m := range ch.Matches {
				out.Matches[i] = toPaymentMatchJSON(m, viewerOf(r))
				out.Matches[i].OccurrenceVersion = &out.OccurrenceVersion
			}
			WriteJSON(w, http.StatusOK, out)
		}))
	}
	group("reject-group", func(ctx context.Context, a audit.Actor, refs []matches.Ref, reason *string) (matches.GroupChange, error) {
		return st.RejectGroup(ctx, a, refs, reason)
	})
	group("unreject-group", func(ctx context.Context, a audit.Actor, refs []matches.Ref, reason *string) (matches.GroupChange, error) {
		return st.UnrejectGroup(ctx, a, refs, reason)
	})
	// Confirm "as the payment I recorded" (decision D45, ADR-0049).
	action("confirm-replacing", []string{"manual_payment_ids", "allow_overpayment"}, []string{"manual_payment_ids"}, func(r *http.Request, id string, v int64, b matchBody) (matches.Change, error) {
		return st.ConfirmReplacing(r.Context(), matchActor(r), id, v, matches.Replacement{ManualPaymentIDs: b.manualPaymentIDs, AllowOverpayment: b.allowOverpayment, Reason: b.reason})
	})
}

// decodeMatchGroup decodes the body of a group decision: matches (each an id
// and the version it is based on) and an optional reason. A match without a
// version is a 428, as for a change of one match.
func decodeMatchGroup(r *http.Request) ([]matches.Ref, *string, error) {
	doc, err := decodeObject(r)
	if err != nil {
		return nil, nil, err
	}
	b, errs := decodeMatchBody(doc, []string{"matches", "reason"}, []string{"matches"})
	if len(errs) > 0 {
		return nil, nil, fieldErrors(errs)
	}
	var items []struct {
		ID      string `json:"id"`
		Version *int64 `json:"version"`
	}
	dec := json.NewDecoder(bytes.NewReader(doc["matches"]))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&items); err != nil {
		return nil, nil, Validation("matches", "matches must be an array of objects with an id and a version")
	}
	refs := make([]matches.Ref, len(items))
	for i, it := range items {
		if it.Version == nil {
			return nil, nil, &Error{Status: http.StatusPreconditionRequired, Code: CodePrecondition, Field: fmt.Sprintf("matches[%d].version", i),
				Message: "every match must name the version the change is based on"}
		}
		refs[i] = matches.Ref{ID: it.ID, Version: *it.Version}
	}
	return refs, b.reason, nil
}

// matchGroupError maps the error of a group decision. One about a single
// match names it in field (matches[i]), and a stale version carries that
// match's current representation.
func matchGroupError(r *http.Request, st matches.Store, err error) error {
	var ge *matches.GroupError
	if !errors.As(err, &ge) {
		return matchError(err)
	}
	field := fmt.Sprintf("matches[%d]", ge.Index)
	if errors.Is(err, resource.ErrNotFound) {
		return Validation(field+".id", "no payment match has this identifier")
	}
	var out *Error
	var vc *resource.VersionConflictError
	if errors.As(err, &vc) {
		m, gerr := st.Get(r.Context(), ge.ID)
		if gerr != nil {
			return gerr
		}
		out = VersionConflict(m.Version, toPaymentMatchJSON(m, viewerOf(r)))
	} else if !errors.As(matchError(err), &out) {
		return err
	}
	out.Field = field
	return out
}

// matchActor is the actor of a match change with how it came (decision D42
// 3a): a session, an API token, or an API token through the MCP server.
func matchActor(r *http.Request) audit.Actor {
	a := actor(r)
	a.Via = viaOf(r)
	return a
}

type mcpCallKey struct{}

// WithMCPCall marks ctx as carrying an API call the in-process MCP server
// makes for one of its tools, so the change records that it came through
// MCP. Only code in this process can set it.
func WithMCPCall(ctx context.Context) context.Context {
	return context.WithValue(ctx, mcpCallKey{}, true)
}

// viaOf says how a request came. A token's call came through MCP when the
// in-process MCP server made it (WithMCPCall) or when 'ledger mcp stdio' named
// its tool in MCPToolHeader; that header is asserted by the client, like the
// tool name in the audit log, and a token acts as its owner either way.
func viaOf(r *http.Request) audit.Via {
	p, _ := authz.FromContext(r.Context())
	if p.Kind != authz.PrincipalToken {
		return audit.ViaSession
	}
	if mcp, _ := r.Context().Value(mcpCallKey{}).(bool); mcp {
		return audit.ViaMCP
	}
	if tool := r.Header.Get(MCPToolHeader); tool != "" && mcpToolName.MatchString(tool) {
		return audit.ViaMCP
	}
	return audit.ViaToken
}
