package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Read endpoints for imported bank data (ADR-0081): accounts with their latest
// balances and freshness, balance snapshots, and transactions. They only read
// bank facts. User decisions about a transaction (payment matches, merchant
// review) stay their own resources and are linked, never merged in.

// BankAccountsPath is the collection of imported bank accounts; transactions
// live under [TransactionsPath].
const BankAccountsPath = APIPrefix + "/bank-accounts"

// bankAccountInstitutionJSON is the bank an account is with.
type bankAccountInstitutionJSON struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Country string `json:"country"`
}

// bankAccountEntryJSON is an account on its own: the account card of a bank
// connection (identifier_hint is only the last four characters) plus where it
// comes from. Freshness is how current its data is; a stale or failed account
// still shows its last stored balances, with obtained_at saying how old they
// are.
type bankAccountEntryJSON struct {
	bankAccountJSON
	ConnectionID     banking.ConnectionID       `json:"connection_id"`
	Provider         string                     `json:"provider"`
	ConnectionStatus banking.ConnectionStatus   `json:"connection_status"`
	Institution      bankAccountInstitutionJSON `json:"institution"`
	FirstSeenAt      time.Time                  `json:"first_seen_at"`
	LastSeenAt       time.Time                  `json:"last_seen_at"`
	// AsOf is when the freshness was judged.
	AsOf time.Time `json:"as_of"`
}

func toBankAccountEntries(v bankconnect.View) []bankAccountEntryJSON {
	card := toBankConnectionJSON(v)
	out := make([]bankAccountEntryJSON, len(v.Accounts))
	for i, a := range v.Accounts {
		out[i] = bankAccountEntryJSON{bankAccountJSON: card.Accounts[i], ConnectionID: a.Account.ConnectionID, Provider: a.Account.Provider,
			ConnectionStatus: v.Connection.Status,
			Institution:      bankAccountInstitutionJSON{ID: card.Institution.ID, Name: card.Institution.Name, Country: card.Institution.Country},
			FirstSeenAt:      a.Account.FirstSeenAt.UTC(), LastSeenAt: a.Account.LastSeenAt.UTC(), AsOf: v.AsOf}
	}
	return out
}

type balanceSnapshotJSON struct {
	ID        string              `json:"id"`
	AccountID banking.AccountID   `json:"account_id"`
	Type      banking.BalanceType `json:"type"`
	// ProviderType is the bank's own balance code (for example CLBD).
	ProviderType  string      `json:"provider_type"`
	Amount        money.Money `json:"amount"`
	ReferenceDate *string     `json:"reference_date"`
	// ObtainedAt is when Ledger fetched the figure, its freshness.
	ObtainedAt time.Time `json:"obtained_at"`
}

type transactionProvenanceJSON struct {
	Provider     string               `json:"provider"`
	ConnectionID banking.ConnectionID `json:"connection_id"`
	AccountID    banking.AccountID    `json:"account_id"`
	// KeyKind is how the import recognises the transaction again:
	// entry_reference (the provider's own reference) or fallback (derived).
	KeyKind               string    `json:"key_kind"`
	EntryReference        *string   `json:"entry_reference"`
	ProviderTransactionID *string   `json:"provider_transaction_id"`
	ImportedAt            time.Time `json:"imported_at"`
}

type transactionFreshnessJSON struct {
	// State and Stale are the account's freshness now; a transaction is only as
	// current as its account's last successful import.
	State banking.FreshnessState `json:"state"`
	Stale bool                   `json:"stale"`
	// AccountLastSuccessAt is the account's last successful import.
	AccountLastSuccessAt *time.Time `json:"account_last_success_at"`
	// LastSeenAt is the latest import that reported this transaction.
	LastSeenAt time.Time `json:"last_seen_at"`
	// Reported is false once an import covering its date stopped returning it;
	// no_longer_reported_at says when. It is kept as a fact, never deleted.
	Reported           bool       `json:"reported"`
	NoLongerReportedAt *time.Time `json:"no_longer_reported_at"`
}

type transactionMatchLinkJSON struct {
	ID           string      `json:"id"`
	OccurrenceID string      `json:"occurrence_id"`
	State        string      `json:"state"`
	Amount       money.Money `json:"amount"`
	// CommitmentID, CommitmentName and DueDate name the occurrence the match
	// links to (ADR-0099).
	CommitmentID   string        `json:"commitment_id"`
	CommitmentName string        `json:"commitment_name"`
	DueDate        calendar.Date `json:"due_date"`
}

// transactionTransferMarkJSON is the person's transfer mark on a list item:
// the transfer-mark resource without the transaction ID it is nested in.
type transactionTransferMarkJSON struct {
	Mark      string      `json:"mark"`
	Version   int64       `json:"version"`
	By        deciderJSON `json:"by"`
	DecidedAt time.Time   `json:"decided_at"`
}

// categoryRefJSON names a category.
type categoryRefJSON struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type transactionLinksJSON struct {
	Self string `json:"self"`
	// PaymentMatches lists the matches of this transaction; Merchant is its
	// merchant annotation (a read of it needs merchants:read).
	PaymentMatches string `json:"payment_matches"`
	Merchant       string `json:"merchant"`
}

// transactionJSON is a bank transaction as the provider reported it, kept apart
// from everything the user decided about it. amount is the source amount in
// the bank's currency, signed (negative is money out), never converted.
type transactionJSON struct {
	// BankTextRedacted is true when the caller lacks banking:read and the
	// description and counterparty are null.
	BankTextRedacted bool                  `json:"bank_text_redacted"`
	Source           string                `json:"source"`
	ID               banking.TransactionID `json:"id"`
	AccountID        banking.AccountID     `json:"account_id"`
	ConnectionID     banking.ConnectionID  `json:"connection_id"`
	BookingStatus    banking.BookingStatus `json:"booking_status"`
	ProviderStatus   string                `json:"provider_status"`
	Amount           money.Money           `json:"amount"`
	// InstructedAmount is the original foreign amount, when the bank gave one.
	InstructedAmount *money.Money   `json:"instructed_amount"`
	Date             calendar.Date  `json:"date"`
	BookingDate      *calendar.Date `json:"booking_date"`
	ValueDate        *calendar.Date `json:"value_date"`
	TransactionDate  *calendar.Date `json:"transaction_date"`
	Description      *string        `json:"description"`
	Counterparty     *string        `json:"counterparty"`
	// Countable: booked, still reported and not superseded, so it may count as
	// money moved (ADR-0035).
	Countable bool `json:"countable"`
	// SupersededBy is the booked transaction a pending one became.
	SupersededBy *banking.TransactionID    `json:"superseded_by"`
	Provenance   transactionProvenanceJSON `json:"provenance"`
	Freshness    transactionFreshnessJSON  `json:"freshness"`
	// MatchState is derived from the payment matches: confirmed, suggested or
	// unmatched. It and Matches are null when the caller lacks commitments:read
	// (MatchesRedacted says so): which commitment a transaction paid is a
	// decision the payment-match resource reserves for that grant.
	MatchState      *banking.TransactionMatchState `json:"match_state"`
	Matches         []transactionMatchLinkJSON     `json:"matches"`
	MatchesRedacted bool                           `json:"matches_redacted"`
	// TransferMark is the person's own-transfer mark, null when unmarked;
	// PossibleOwnTransfer says the cash flow's pairing offers it as one side
	// of a possible transfer (a suggestion, never a mark). ADR-0088, ADR-0099.
	TransferMark        *transactionTransferMarkJSON `json:"transfer_mark"`
	PossibleOwnTransfer bool                         `json:"possible_own_transfer"`
	// OwnTransferLeftOut says who left the transaction out of the money
	// figures as a move between own accounts, null when it is not.
	OwnTransferLeftOut *string `json:"own_transfer_left_out"`
	// Category is the effective category (organisation), null when none or
	// when the caller lacks organisation:read (CategoryRedacted says so).
	Category         *categoryRefJSON `json:"category"`
	CategoryRedacted bool             `json:"category_redacted"`
	// Presentation is how the transaction is shown (ADR-0121), kept apart
	// from the bank's members above.
	Presentation presentationJSON     `json:"presentation"`
	Links        transactionLinksJSON `json:"links"`
}

// transactionView is what a caller may see of a transaction besides the
// bank fact: the grants that reveal bank text, matches and categories, and
// how each transaction of the page is shown.
type transactionView struct {
	bankText, matches, categories bool
	shown                         map[banking.TransactionID]presentationJSON
}

func toTransactionJSON(rec banking.TransactionRecord, accounts map[banking.AccountID]bankconnect.AccountView, v transactionView) transactionJSON {
	bankText, matches := v.bankText, v.matches
	t := rec.StoredTransaction
	out := transactionJSON{BankTextRedacted: !bankText, Source: "bank", ID: t.ID, AccountID: t.AccountID, ConnectionID: rec.ConnectionID,
		BookingStatus: t.Status, ProviderStatus: t.ProviderStatus, Amount: t.Amount, Date: t.Date(),
		BookingDate: datePtr(t.BookingDate), ValueDate: datePtr(t.ValueDate), TransactionDate: datePtr(t.TransactionDate),
		Countable: t.Countable(), MatchesRedacted: !matches,
		Provenance: transactionProvenanceJSON{Provider: t.Provider, ConnectionID: rec.ConnectionID, AccountID: t.AccountID, KeyKind: string(t.KeyKind),
			EntryReference: strPtr(t.EntryReference), ProviderTransactionID: strPtr(t.ProviderTransactionID), ImportedAt: t.ImportedAt.UTC()},
		Freshness: transactionFreshnessJSON{LastSeenAt: t.LastSeenAt.UTC(), Reported: t.NoLongerReportedAt.IsZero(), NoLongerReportedAt: timePtr(t.NoLongerReportedAt)},
		Links: transactionLinksJSON{Self: TransactionsPath + "/" + string(t.ID), PaymentMatches: PaymentMatchesPath + "?transaction_id=" + string(t.ID),
			Merchant: TransactionsPath + "/" + string(t.ID) + "/merchant"}}
	if t.InstructedAmount.IsValid() {
		m := t.InstructedAmount
		out.InstructedAmount = &m
	}
	if bankText {
		out.Description, out.Counterparty = &t.Description, &t.Counterparty
	}
	if t.SupersededBy != "" {
		s := t.SupersededBy
		out.SupersededBy = &s
	}
	if a, ok := accounts[t.AccountID]; ok {
		out.Freshness.State, out.Freshness.Stale, out.Freshness.AccountLastSuccessAt = a.Freshness.State, a.Freshness.Stale, timePtr(a.Freshness.LastSuccessAt)
	}
	if matches {
		ms := rec.MatchState
		out.MatchState, out.Matches = &ms, make([]transactionMatchLinkJSON, len(rec.Matches))
		for i, l := range rec.Matches {
			out.Matches[i] = transactionMatchLinkJSON{ID: l.MatchID, OccurrenceID: l.OccurrenceID, State: l.State, Amount: l.Amount,
				CommitmentID: l.CommitmentID, CommitmentName: l.CommitmentName, DueDate: l.DueDate}
		}
	}
	if m := rec.TransferMark; m != nil {
		by := deciderJSON{Kind: m.DecidedKind, UserID: strPtr(m.DecidedUser)}
		if m.DecidedVia != "" {
			via := m.DecidedVia
			by.Via = &via
		}
		out.TransferMark = &transactionTransferMarkJSON{Mark: m.Mark, Version: m.Version, By: by, DecidedAt: m.DecidedAt.UTC()}
	}
	out.PossibleOwnTransfer = rec.PossibleOwnTransfer
	out.OwnTransferLeftOut = strPtr(rec.LeftOutBy)
	out.CategoryRedacted = !v.categories
	out.Presentation = v.shown[t.ID]
	if c := out.Presentation.Category; c != nil {
		out.Category = &categoryRefJSON{ID: c.ID, Name: c.Name}
	}
	return out
}

// transactionCursorKey is the cursor key of a transaction in a date order:
// its placing date and ID ("<date>~<id>"), the pair the list pages by.
func transactionCursorKey(t transactionJSON) string { return t.Date.String() + "~" + string(t.ID) }

// transactionAmountCursorKey is the cursor key in an amount order: currency,
// exact source amount and ID ("<currency>~<amount>~<id>").
func transactionAmountCursorKey(t transactionJSON) string {
	return t.Amount.Currency().Code() + "~" + t.Amount.Amount().String() + "~" + string(t.ID)
}

func splitTransactionCursorKey(key string) (calendar.Date, banking.TransactionID, bool) {
	ds, id, ok := strings.Cut(key, "~")
	if !ok || !resource.ValidID(id) {
		return calendar.Date{}, "", false
	}
	d, err := calendar.ParseDate(ds)
	return d, banking.TransactionID(id), err == nil
}

func splitTransactionAmountCursorKey(key string) (money.Money, banking.TransactionID, bool) {
	parts := strings.Split(key, "~")
	if len(parts) != 3 || !resource.ValidID(parts[2]) {
		return money.Money{}, "", false
	}
	m, err := money.Parse(parts[1], parts[0])
	return m, banking.TransactionID(parts[2]), err == nil
}

func checkDate(v string) error {
	if _, err := calendar.ParseDate(v); err != nil {
		return errors.New("must be a date, YYYY-MM-DD")
	}
	return nil
}

func checkInstant(v string) error {
	if _, err := time.Parse(time.RFC3339, v); err != nil {
		return errors.New("must be an RFC 3339 time")
	}
	return nil
}

var (
	bankAccountsListSpec = ListSpec{Filters: map[string]FilterSpec{
		"connection_id": {Ops: []FilterOp{OpEq}, Check: checkID("connection_id must be a bank connection identifier")},
		"provider":      {Ops: []FilterOp{OpEq}},
		"currency":      {Ops: []FilterOp{OpEq}, Check: func(v string) error { _, err := money.ParseCurrency(v); return err }},
		"purpose": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !banking.AccountPurpose(v).Valid() {
				return errors.New("purpose must be one of " + purposeList)
			}
			return nil
		}},
		"no_longer_reported": {Ops: []FilterOp{OpEq}, Check: checkBool("no_longer_reported")},
	}}
	balancesListSpec = ListSpec{
		Orders: []string{"newest", "oldest"},
		Filters: map[string]FilterSpec{
			"type": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
				if !slices.Contains([]string{"booked", "available", "expected", "other"}, v) {
					return errors.New("type must be booked, available, expected or other")
				}
				return nil
			}},
			"obtained_at": {Ops: []FilterOp{OpGte, OpLt}, Check: checkInstant},
		}}
	transactionsListSpec = ListSpec{
		Orders: []string{string(banking.NewestFirst), string(banking.OldestFirst), string(banking.AmountAscending), string(banking.AmountDescending)},
		// The cursor is bound to the order, so each form only meets its own.
		CursorKey: func(key string) bool {
			_, _, date := splitTransactionCursorKey(key)
			_, _, amount := splitTransactionAmountCursorKey(key)
			return date || amount
		},
		Filters: transactionFilterSpecs,
	}
	// transactionFilterSpecs are the filters of the transaction list and its
	// counts (ADR-0081, ADR-0099).
	transactionFilterSpecs = map[string]FilterSpec{
		"account_id": {Ops: []FilterOp{OpEq}, Check: checkID("account_id must be a bank account identifier")},
		"date":       {Ops: []FilterOp{OpGte, OpLte}, Check: checkDate},
		"status": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !banking.BookingStatus(v).Valid() {
				return errors.New("status must be booked, pending, cancelled or other")
			}
			return nil
		}},
		"reported":  {Ops: []FilterOp{OpEq}, Check: checkBool("reported")},
		"countable": {Ops: []FilterOp{OpEq}, Check: checkBool("countable")},
		"direction": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !banking.TransactionDirection(v).Valid() {
				return errors.New("direction must be in or out")
			}
			return nil
		}},
		"match_state": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !banking.TransactionMatchState(v).Valid() {
				return errors.New("match_state must be confirmed, suggested or unmatched")
			}
			return nil
		}},
		"transfer": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if !banking.TransferFilter(v).Valid() {
				return errors.New("transfer must be own_transfer, not_own_transfer or possible")
			}
			return nil
		}},
		"category_id": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if v != "none" && !resource.ValidID(v) {
				return errors.New("category_id must be a category identifier, or none for transactions without one")
			}
			return nil
		}},
		"label_id":    orgFilterSpecs["label_id"],
		"kind":        presentationFilterSpecs["kind"],
		"reading":     presentationFilterSpecs["reading"],
		"origin":      presentationFilterSpecs["origin"],
		"counted":     presentationFilterSpecs["counted"],
		"set_apart":   presentationFilterSpecs["set_apart"],
		"currency":    presentationFilterSpecs["currency"],
		"merchant_id": {Ops: []FilterOp{OpEq}, Check: checkID("merchant_id must be a merchant identifier")},
		// The search text is bank text: messages never repeat it.
		"q": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
			if len(v) > banking.MaxSearchLength {
				return fmt.Errorf("q must be at most %d bytes", banking.MaxSearchLength)
			}
			if banking.SearchKey(v) == "" {
				return errors.New("q must contain more than white space")
			}
			return nil
		}},
	}
)

// boolFilter reads a bool filter: nil when absent, and an error when repeated
// with both values (which could only mean "everything").
func boolFilter(q ListQuery, field string) (*bool, error) {
	vals := q.Filter(field, OpEq)
	switch len(vals) {
	case 0:
		return nil, nil
	case 1:
		b := vals[0] == "true"
		return &b, nil
	}
	return nil, Validation(field, field+" must be given once")
}

func parseInstant(vals []string) time.Time {
	if len(vals) == 0 {
		return time.Time{}
	}
	t, _ := time.Parse(time.RFC3339, vals[0]) // checked by the list spec
	return t.UTC()
}

func parseDateFilter(vals []string) calendar.Date {
	if len(vals) == 0 {
		return calendar.Date{}
	}
	d, _ := calendar.ParseDate(vals[0]) // checked by the list spec
	return d
}

// registerBankData registers the bank-data read routes (ADR-0081). They need
// connections:read, like the connection cards they extend; banking:read adds
// the bank's own text, as in the match responses (ADR-0043).
// purposeList names the purposes in validation messages.
var purposeList = func() string {
	var names []string
	for _, p := range banking.AccountPurposes() {
		names = append(names, string(p))
	}
	return strings.Join(names, ", ")
}()

type purposeSettingJSON struct {
	Purpose             banking.AccountPurpose `json:"purpose"`
	CountsTowardBalance bool                   `json:"counts_toward_balance"`
	// Owed marks credit cards and loans: never counted, whatever the setting (ADR-0093).
	Owed bool `json:"owed"`
	// Default is true while the person has not set it.
	Default bool       `json:"default"`
	SetAt   *time.Time `json:"set_at"`
	// Version is quoted in If-Match to replace or reset the setting; null while Default.
	Version *int64 `json:"version"`
}

func toPurposeSettingJSON(s banking.PurposeSetting) purposeSettingJSON {
	return purposeSettingJSON{Purpose: s.Purpose, CountsTowardBalance: s.CountsTowardBalance && !s.Purpose.Owed(), Owed: s.Purpose.Owed(), Default: s.Default, SetAt: timePtr(s.SetAt), Version: versionPtr(s.Version)}
}

// BankAccountPurposesPath lists the account purposes with their counting settings.
const BankAccountPurposesPath = APIPrefix + "/bank-account-purposes"

type accountPurposeJSON struct {
	AccountID           banking.AccountID      `json:"account_id"`
	Purpose             banking.AccountPurpose `json:"purpose"`
	PurposeSource       banking.PurposeSource  `json:"purpose_source"`
	DefaultPurpose      banking.AccountPurpose `json:"default_purpose"`
	ProviderAccountType *string                `json:"provider_account_type"`
	// Version is the person's choice's version, null without one.
	Version *int64 `json:"version"`
	// SetAt is when the person made the choice (UTC), null without one.
	SetAt *time.Time `json:"set_at"`
}

func versionPtr(v int64) *int64 {
	if v == 0 {
		return nil
	}
	return &v
}

func registerBankData(s *Server, svc *bankconnect.Service, facts banking.Reader, org organisation.Store, mer merchants.EntityStore, show presenter, now func() time.Time) {
	purposes, _ := facts.(banking.AccountPurposeStore)
	if now == nil {
		now = time.Now
	}
	bankText := func(r *http.Request) bool {
		p, _ := authz.FromContext(r.Context())
		return p.Allows(grantBankingRead)
	}
	matchesVisible := func(r *http.Request) bool {
		p, _ := authz.FromContext(r.Context())
		return p.Allows(grantCommitmentsRead)
	}
	// accounts is every account with its freshness, in ID order.
	accounts := func(ctx context.Context) ([]bankAccountEntryJSON, map[banking.AccountID]bankconnect.AccountView, error) {
		views, err := svc.List(ctx)
		if err != nil {
			return nil, nil, err
		}
		var out []bankAccountEntryJSON
		byID := map[banking.AccountID]bankconnect.AccountView{}
		for _, v := range views {
			out = append(out, toBankAccountEntries(v)...)
			for _, a := range v.Accounts {
				byID[a.Account.ID] = a
			}
		}
		slices.SortFunc(out, func(a, b bankAccountEntryJSON) int { return strings.Compare(string(a.ID), string(b.ID)) })
		return out, byID, nil
	}
	notFound := func(what string) error { return NotFound("no such " + what) }
	factsError := func(what string, err error) error {
		if errors.Is(err, banking.ErrNotFound) {
			return notFound(what)
		}
		return err
	}

	s.HandleAPI("GET "+BankAccountsPath, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, bankAccountsListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		gone, err := boolFilter(q, "no_longer_reported")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		all, _, err := accounts(r.Context())
		if err != nil {
			WriteError(w, r, bankError(w, err))
			return
		}
		conns, provs, curs, purposeFilter := q.Filter("connection_id", OpEq), q.Filter("provider", OpEq), q.Filter("currency", OpEq), q.Filter("purpose", OpEq)
		out := []bankAccountEntryJSON{}
		for _, a := range all {
			switch {
			case q.After != "" && string(a.ID) <= q.After,
				len(conns) > 0 && !slices.Contains(conns, string(a.ConnectionID)),
				len(provs) > 0 && !slices.Contains(provs, a.Provider),
				len(curs) > 0 && !slices.Contains(curs, a.Currency),
				len(purposeFilter) > 0 && !slices.Contains(purposeFilter, string(a.Purpose)),
				gone != nil && a.NoLongerReported != *gone:
				continue
			}
			out = append(out, a)
			if len(out) > q.Limit {
				break
			}
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(a bankAccountEntryJSON) string { return string(a.ID) }))
	}))

	s.HandleAPI("GET "+BankAccountsPath+"/{id}", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		all, _, err := accounts(r.Context())
		if err != nil {
			WriteError(w, r, bankError(w, err))
			return
		}
		for _, a := range all {
			if string(a.ID) == id {
				WriteJSON(w, http.StatusOK, a)
				return
			}
		}
		WriteError(w, r, notFound("bank account"))
	}))

	// The person's choice of an account's purpose and the per-purpose counting
	// settings (task B8a). The bank's fact (provider_account_type) is never
	// changed by them. Both are versioned like the own-transfer mark (ADR-0088):
	// a new choice takes no version, replacing or removing one needs its version
	// (If-Match or the version member) and a stale one is a 409 with the current
	// state; the audit log keeps the history. The account's purpose is changed
	// under connections:write, the counting settings under settings:write.
	accountEntry := func(ctx context.Context, id string) (bankAccountEntryJSON, bool, error) {
		all, _, err := accounts(ctx)
		if err != nil {
			return bankAccountEntryJSON{}, false, err
		}
		for _, a := range all {
			if string(a.ID) == id {
				return a, true, nil
			}
		}
		return bankAccountEntryJSON{}, false, nil
	}
	// writeVersionError answers a failed versioned write: a 428 when the object
	// exists and the request named no version, a 404 when it names one and the
	// object does not exist, else the 409 with current (a func, read only then).
	writeVersionError := func(w http.ResponseWriter, r *http.Request, vc *resource.VersionConflictError, missing string, current func() (int64, any, error)) {
		switch {
		case vc.Expected == 0:
			if _, err := ExpectedVersion(r, nil); err != nil {
				WriteError(w, r, err)
				return
			}
			WriteError(w, r, VersionConflict(vc.Current, nil))
		case vc.Current == 0:
			WriteError(w, r, NotFound(missing))
		default:
			v, cur, err := current()
			if err != nil {
				WriteError(w, r, err)
				return
			}
			WriteError(w, r, VersionConflict(v, cur))
		}
	}
	// putVersion is the version a PUT names, 0 when it names none (a new choice).
	putVersion := func(r *http.Request, doc map[string]json.RawMessage) (int64, error) {
		v, errs := bodyVersion(doc)
		if len(errs) > 0 {
			return 0, fieldErrors(errs)
		}
		if len(r.Header.Values("If-Match")) == 0 && v == nil {
			return 0, nil
		}
		return ExpectedVersion(r, v)
	}
	// deleteVersion is the version a DELETE names in If-Match, 0 when it names
	// none: with nothing to reset the store then answers 404, and with
	// something to reset the conflict becomes the 428 (writeVersionError).
	deleteVersion := func(r *http.Request) (int64, error) {
		if len(r.Header.Values("If-Match")) == 0 {
			return 0, nil
		}
		return ExpectedVersion(r, nil)
	}
	accountVersion := func(e bankAccountEntryJSON) int64 {
		if e.PurposeVersion == nil {
			return 0
		}
		return *e.PurposeVersion
	}
	purposeConflict := func(w http.ResponseWriter, r *http.Request, id string, vc *resource.VersionConflictError) {
		writeVersionError(w, r, vc, "the account has no purpose choice to replace; set one without a version", func() (int64, any, error) {
			e, ok, err := accountEntry(r.Context(), id)
			switch {
			case err != nil:
				// A read failure stays what it is: never a 404.
				return 0, nil, bankError(w, err)
			case !ok:
				return 0, nil, notFound("bank account")
			}
			return accountVersion(e), e, nil
		})
	}
	writeAccount := func(w http.ResponseWriter, r *http.Request, id string, status int) {
		e, ok, err := accountEntry(r.Context(), id)
		switch {
		case err != nil:
			WriteError(w, r, bankError(w, err))
		case !ok:
			WriteError(w, r, notFound("bank account"))
		default:
			if v := accountVersion(e); v != 0 {
				SetVersion(w, v)
			}
			WriteJSON(w, status, e)
		}
	}
	purposeID := func(w http.ResponseWriter, r *http.Request) (string, bool) {
		id := r.PathValue("id")
		if !resource.ValidID(id) {
			WriteError(w, r, notFound("bank account"))
			return "", false
		}
		if purposes == nil {
			WriteError(w, r, Unavailable("account purposes cannot be changed on this server", nil))
			return "", false
		}
		return id, true
	}
	s.HandleAPI("GET "+BankAccountsPath+"/{id}/purpose", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e, ok, err := accountEntry(r.Context(), r.PathValue("id"))
		switch {
		case err != nil:
			WriteError(w, r, bankError(w, err))
		case !ok:
			WriteError(w, r, notFound("bank account"))
		default:
			if v := accountVersion(e); v != 0 {
				SetVersion(w, v)
			}
			WriteJSON(w, http.StatusOK, accountPurposeJSON{AccountID: e.ID, Purpose: e.Purpose, PurposeSource: e.PurposeSource, DefaultPurpose: e.DefaultPurpose,
				ProviderAccountType: e.ProviderAccountType, Version: e.PurposeVersion, SetAt: e.PurposeSetAt})
		}
	}))
	s.HandleAPI("PUT "+BankAccountsPath+"/{id}/purpose", Requires(grantConnectionsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := purposeID(w, r)
		if !ok {
			return
		}
		doc, errs, err := decodeStrictObject(r, "purpose", "version")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		name, ferrs := stringMember(doc, "purpose")
		if errs = append(errs, ferrs...); len(errs) == 0 && !banking.AccountPurpose(name).Valid() {
			errs = append(errs, commitments.FieldError{Field: "purpose", Message: "purpose must be one of " + purposeList})
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		expected, err := putVersion(r, doc)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		// "version": null names no version, as it does for the mark (a create).
		raw, present := doc["version"]
		removed, err := removedVersion(r, len(r.Header.Values("If-Match")) > 0 || (present && !isJSONNull(raw)))
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if removed != 0 {
			err = purposes.RestoreAccountPurpose(r.Context(), matchActor(r), banking.AccountID(id), banking.AccountPurpose(name), now().UTC(), removed)
		} else {
			err = purposes.SetAccountPurpose(r.Context(), matchActor(r), banking.AccountID(id), banking.AccountPurpose(name), now().UTC(), expected)
		}
		var vc *resource.VersionConflictError
		var superseded *resource.RemovalSupersededError
		switch {
		case errors.As(err, &superseded):
			const msg = "the account's purpose was chosen or reset again since this removal, so it was not restored"
			if superseded.Current == 0 {
				WriteError(w, r, removalSuperseded(msg, 0, nil))
				return
			}
			e, ok, err := accountEntry(r.Context(), id)
			switch {
			case err != nil:
				WriteError(w, r, bankError(w, err))
			case !ok:
				WriteError(w, r, notFound("bank account"))
			default:
				WriteError(w, r, removalSuperseded(msg, superseded.Current, e))
			}
		case errors.As(err, &vc):
			purposeConflict(w, r, id, vc)
		case err != nil:
			WriteError(w, r, factsError("bank account", err))
		default:
			writeAccount(w, r, id, http.StatusOK)
		}
	}))
	s.HandleAPI("DELETE "+BankAccountsPath+"/{id}/purpose", Requires(grantConnectionsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := purposeID(w, r)
		if !ok {
			return
		}
		expected, err := deleteVersion(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		err = purposes.ResetAccountPurpose(r.Context(), matchActor(r), banking.AccountID(id), now().UTC(), expected)
		var vc *resource.VersionConflictError
		switch {
		case errors.As(err, &vc):
			purposeConflict(w, r, id, vc)
		case errors.Is(err, banking.ErrNoChoice):
			WriteError(w, r, NotFound("the account has no purpose choice to reset"))
		case err != nil:
			WriteError(w, r, factsError("bank account", err))
		default:
			writeAccount(w, r, id, http.StatusOK)
		}
	}))

	s.HandleAPI("GET "+BankAccountPurposesPath, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if purposes == nil {
			WriteError(w, r, Unavailable("account purposes are not available on this server", nil))
			return
		}
		list, err := purposes.PurposeSettings(r.Context())
		if err != nil {
			WriteError(w, r, err)
			return
		}
		out := make([]purposeSettingJSON, len(list))
		for i, p := range list {
			out[i] = toPurposeSettingJSON(p)
		}
		WriteJSON(w, http.StatusOK, map[string]any{"items": out})
	}))
	// setting is the purpose's counting setting as it is now.
	setting := func(ctx context.Context, p banking.AccountPurpose) (banking.PurposeSetting, error) {
		list, err := purposes.PurposeSettings(ctx)
		if err != nil {
			return banking.PurposeSetting{}, err
		}
		for _, s := range list {
			if s.Purpose == p {
				return s, nil
			}
		}
		return banking.PurposeSetting{}, errors.New("purpose setting missing from the list")
	}
	settingConflict := func(w http.ResponseWriter, r *http.Request, p banking.AccountPurpose, vc *resource.VersionConflictError) {
		writeVersionError(w, r, vc, "the purpose has no counting setting to replace; set one without a version", func() (int64, any, error) {
			cur, err := setting(r.Context(), p)
			return cur.Version, toPurposeSettingJSON(cur), err
		})
	}
	settingPurpose := func(w http.ResponseWriter, r *http.Request) (banking.AccountPurpose, bool) {
		p := banking.AccountPurpose(r.PathValue("purpose"))
		if !p.Valid() {
			WriteError(w, r, notFound("account purpose"))
			return "", false
		}
		if purposes == nil {
			WriteError(w, r, Unavailable("account purposes are not available on this server", nil))
			return "", false
		}
		return p, true
	}
	writeSetting := func(w http.ResponseWriter, r *http.Request, p banking.AccountPurpose) {
		cur, err := setting(r.Context(), p)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if cur.Version != 0 {
			SetVersion(w, cur.Version)
		}
		WriteJSON(w, http.StatusOK, toPurposeSettingJSON(cur))
	}
	s.HandleAPI("PUT "+BankAccountPurposesPath+"/{purpose}", Requires(grantSettingsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := settingPurpose(w, r)
		if !ok {
			return
		}
		doc, errs, err := decodeStrictObject(r, "counts_toward_balance", "version")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var counts bool
		if raw, ok := doc["counts_toward_balance"]; !ok || json.Unmarshal(raw, &counts) != nil || isJSONNull(raw) {
			errs = append(errs, commitments.FieldError{Field: "counts_toward_balance", Message: "counts_toward_balance is required and must be true or false"})
		} else if counts && p.Owed() {
			// Credit cards and loans are owed money: never in the balance (ADR-0093).
			errs = append(errs, commitments.FieldError{Field: "counts_toward_balance", Message: string(p) + " accounts hold money owed and never count toward the balance"})
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		expected, err := putVersion(r, doc)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		err = purposes.SetPurposeCounting(r.Context(), matchActor(r), p, counts, now().UTC(), expected)
		var vc *resource.VersionConflictError
		switch {
		case errors.As(err, &vc):
			settingConflict(w, r, p, vc)
		case err != nil:
			WriteError(w, r, err)
		default:
			writeSetting(w, r, p)
		}
	}))
	s.HandleAPI("DELETE "+BankAccountPurposesPath+"/{purpose}", Requires(grantSettingsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := settingPurpose(w, r)
		if !ok {
			return
		}
		expected, err := deleteVersion(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		err = purposes.ResetPurposeCounting(r.Context(), matchActor(r), p, now().UTC(), expected)
		var vc *resource.VersionConflictError
		switch {
		case errors.As(err, &vc):
			settingConflict(w, r, p, vc)
		case errors.Is(err, banking.ErrNoChoice):
			WriteError(w, r, NotFound("the purpose has no counting setting to reset"))
		case err != nil:
			WriteError(w, r, err)
		default:
			writeSetting(w, r, p)
		}
	}))

	s.HandleAPI("GET "+BankAccountsPath+"/{id}/balances", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The cursor is bound to this account, so one from another is refused.
		spec := balancesListSpec
		spec.Scope = r.PathValue("id")
		q, err := ParseList(r, spec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		bq := banking.BalanceQuery{AccountID: banking.AccountID(r.PathValue("id")), After: q.After, Limit: q.Limit + 1, Oldest: q.Order == "oldest",
			From: parseInstant(q.Filter("obtained_at", OpGte)), To: parseInstant(q.Filter("obtained_at", OpLt))}
		for _, v := range q.Filter("type", OpEq) {
			bq.Types = append(bq.Types, banking.BalanceType(v))
		}
		if !resource.ValidID(string(bq.AccountID)) {
			WriteError(w, r, notFound("bank account"))
			return
		}
		snaps, err := facts.ListBalanceSnapshots(r.Context(), bq)
		if err != nil {
			WriteError(w, r, factsError("bank account", err))
			return
		}
		out := make([]balanceSnapshotJSON, len(snaps))
		for i, b := range snaps {
			out[i] = balanceSnapshotJSON{ID: b.ID, AccountID: b.AccountID, Type: b.Type, ProviderType: b.ProviderType, Amount: b.Amount, ObtainedAt: b.ObtainedAt.UTC()}
			if !b.ReferenceDate.IsZero() {
				d := b.ReferenceDate.String()
				out[i].ReferenceDate = &d
			}
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(b balanceSnapshotJSON) string { return b.ID }))
	}))

	// transactionQuery reads the list filters into a store query. none is true
	// when a category filter matches no transaction, so nothing can match.
	transactionQuery := func(r *http.Request, q ListQuery) (tq banking.TransactionListQuery, none bool, err error) {
		reported, err := boolFilter(q, "reported")
		if err != nil {
			return tq, false, err
		}
		// Filtering by match state would reveal it through the result set,
		// and searching would reveal the bank text.
		if len(q.Filter("match_state", OpEq)) > 0 && !matchesVisible(r) {
			return tq, false, Forbidden("filtering by match_state needs the commitments:read grant")
		}
		if len(q.Filter("q", OpEq)) > 0 && !bankText(r) {
			return tq, false, Forbidden("searching the bank's text (q) needs the " + grantBankingRead.String() + " grant")
		}
		tq = banking.TransactionListQuery{From: parseDateFilter(q.Filter("date", OpGte)), To: parseDateFilter(q.Filter("date", OpLte)),
			Order: banking.TransactionOrder(q.Order)}
		if !tq.From.IsZero() && !tq.To.IsZero() && tq.To.Before(tq.From) {
			return tq, false, Validation("date[lte]", "date[lte] must not be before date[gte]")
		}
		if tq.Order == "" {
			tq.Order = banking.NewestFirst
		}
		if reported != nil {
			gone := !*reported
			tq.NoLongerReported = &gone
		}
		for _, v := range q.Filter("account_id", OpEq) {
			tq.AccountIDs = append(tq.AccountIDs, banking.AccountID(v))
		}
		for _, v := range q.Filter("status", OpEq) {
			tq.Statuses = append(tq.Statuses, banking.BookingStatus(v))
		}
		if dirs := q.Filter("direction", OpEq); len(dirs) > 1 {
			return tq, false, Validation("direction", "direction must be given once")
		} else if len(dirs) == 1 {
			tq.Direction = banking.TransactionDirection(dirs[0])
		}
		for _, v := range q.Filter("match_state", OpEq) {
			tq.MatchStates = append(tq.MatchStates, banking.TransactionMatchState(v))
		}
		for _, v := range q.Filter("transfer", OpEq) {
			tq.Transfers = append(tq.Transfers, banking.TransferFilter(v))
		}
		if texts := q.Filter("q", OpEq); len(texts) > 1 {
			return tq, false, Validation("q", "q must be given once")
		} else if len(texts) == 1 {
			tq.Search = texts[0]
		}
		countable, err := boolFilter(q, "countable")
		if err != nil {
			return tq, false, err
		}
		tq.Countable = countable
		// merchant_id keeps the transactions whose resolved merchant is one of
		// the given records (ADR-0105). Which merchant a transaction is is
		// merchant data, so filtering by it needs merchants:read, like the
		// transaction's merchant read. The grant and the cap are checked before
		// the category filter can answer an empty page.
		mids := q.Filter("merchant_id", OpEq)
		if len(mids) > 0 {
			p, _ := authz.FromContext(r.Context())
			if !p.Allows(grantMerchantsRead) {
				return tq, false, Forbidden("filtering by merchant_id needs the " + grantMerchantsRead.String() + " grant")
			}
			if len(mids) > organisation.MaxSelected {
				return tq, false, Validation("merchant_id", fmt.Sprintf("merchant_id names more than %d merchants: narrow it", organisation.MaxSelected))
			}
			if mer == nil {
				return tq, false, Internal(errors.New("httpapi: the merchant_id filter has no merchant store"))
			}
		}
		if none, err := show.filters(r, q, &tq); err != nil || none {
			return tq, none, err
		}
		if err := show.search(r, &tq); err != nil {
			return tq, false, err
		}
		categories, without := splitCategoryNone(q.Filter("category_id", OpEq))
		labels := q.Filter("label_id", OpEq)
		if without {
			// "none" is what has a category taken away from everything; with
			// categories beside it, theirs stay in.
			if tq.NotIDs, err = categorised(r, org, categories); err != nil {
				return tq, false, err
			}
			categories = nil
		}
		ids, active, err := selectOrganised(r, org, organisation.ObjectTransaction, categories, labels)
		if err != nil {
			return tq, false, err
		}
		if active {
			if len(ids) == 0 {
				return tq, true, nil
			}
			for _, id := range ids {
				tq.IDs = append(tq.IDs, banking.TransactionID(id))
			}
		}
		if len(mids) > 0 {
			byMerchant, err := mer.TransactionIDs(r.Context(), mids)
			if err != nil {
				return tq, false, err
			}
			if active {
				// Both filters apply: keep the transactions in both sets.
				in := make(map[banking.TransactionID]bool, len(byMerchant))
				for _, id := range byMerchant {
					in[id] = true
				}
				tq.IDs = slices.DeleteFunc(tq.IDs, func(id banking.TransactionID) bool { return !in[id] })
			} else {
				tq.IDs = byMerchant
			}
			if len(tq.IDs) == 0 {
				return tq, true, nil
			}
		}
		return tq, false, nil
	}
	// view reads what the caller may see besides the bank facts of recs.
	view := func(r *http.Request, recs []banking.TransactionRecord) (transactionView, error) {
		v := transactionView{bankText: bankText(r), matches: matchesVisible(r)}
		p, _ := authz.FromContext(r.Context())
		v.categories = p.Allows(grantOrganisationRead)
		ts, ids := make([]banking.Transaction, len(recs)), make([]banking.TransactionID, len(recs))
		for i, rec := range recs {
			ts[i], ids[i] = rec.Transaction, rec.ID
		}
		var err error
		v.shown, err = show.present(r.Context(), p, ts, ids)
		return v, err
	}

	s.HandleAPI("GET "+TransactionsPath, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, transactionsListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		tq, none, err := transactionQuery(r, q)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		cursorKey := transactionCursorKey
		if tq.Order.ByAmount() {
			cursorKey = transactionAmountCursorKey
		}
		if none {
			WriteJSON(w, http.StatusOK, NewPage([]transactionJSON{}, q, cursorKey))
			return
		}
		tq.Limit = q.Limit + 1
		if q.After != "" {
			// The key was checked by the list spec and the cursor is bound to
			// the order, so it has this order's form.
			var ok bool
			if tq.Order.ByAmount() {
				tq.AfterAmount, tq.AfterID, ok = splitTransactionAmountCursorKey(q.After)
			} else {
				tq.AfterDate, tq.AfterID, ok = splitTransactionCursorKey(q.After)
			}
			if !ok {
				WriteError(w, r, Validation("cursor", "the cursor does not belong to this order"))
				return
			}
		}
		recs, err := facts.ListTransactions(r.Context(), tq)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		_, byID, err := accounts(r.Context())
		if err != nil {
			WriteError(w, r, bankError(w, err))
			return
		}
		// The lookahead row only says that a next page exists: it is neither
		// viewed (no categories are read for it) nor rendered.
		shown := recs
		if len(shown) > q.Limit {
			shown = shown[:q.Limit]
		}
		v, err := view(r, shown)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		out := make([]transactionJSON, len(shown))
		for i, rec := range shown {
			out[i] = toTransactionJSON(rec, byID, v)
		}
		page := NewPage(out, q, cursorKey)
		if len(recs) > q.Limit {
			c := q.Cursor(cursorKey(out[len(out)-1]))
			page.NextCursor = &c
		}
		WriteJSON(w, http.StatusOK, page)
	}))

	// The counts take the list's filters and nothing else: no order, cursor
	// or limit.
	s.HandleAPI("GET "+TransactionsPath+"/counts", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for k := range r.URL.Query() {
			if k == "order" || k == "cursor" || k == "limit" {
				WriteError(w, r, Validation(k, "unknown query parameter; the counts take the list's filters only"))
				return
			}
		}
		q, err := ParseList(r, ListSpec{Filters: transactionFilterSpecs})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		tq, none, err := transactionQuery(r, q)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var c banking.TransactionCounts
		if !none {
			if c, err = facts.CountTransactions(r.Context(), tq); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		WriteJSON(w, http.StatusOK, toTransactionCountsJSON(c, matchesVisible(r)))
	}))

	s.HandleAPI("GET "+TransactionsPath+"/{id}", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !resource.ValidID(id) {
			WriteError(w, r, notFound("transaction"))
			return
		}
		rec, err := facts.TransactionRecord(r.Context(), banking.TransactionID(id))
		if err != nil {
			WriteError(w, r, factsError("transaction", err))
			return
		}
		_, byID, err := accounts(r.Context())
		if err != nil {
			WriteError(w, r, bankError(w, err))
			return
		}
		v, err := view(r, []banking.TransactionRecord{rec})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		WriteJSON(w, http.StatusOK, toTransactionJSON(rec, byID, v))
	}))
}

// transactionCountsJSON counts the transactions a set of list filters selects
// (ADR-0099). suggested and unmatched are null without commitments:read
// (matches_redacted), as match_state is on the items.
type transactionCountsJSON struct {
	Total               int  `json:"total"`
	Pending             int  `json:"pending"`
	Suggested           *int `json:"suggested"`
	Unmatched           *int `json:"unmatched"`
	MatchesRedacted     bool `json:"matches_redacted"`
	OwnTransfer         int  `json:"own_transfer"`
	PossibleOwnTransfer int  `json:"possible_own_transfer"`
	OwnTransferLeftOut  int  `json:"own_transfer_left_out"`
}

func toTransactionCountsJSON(c banking.TransactionCounts, matches bool) transactionCountsJSON {
	out := transactionCountsJSON{Total: c.Total, Pending: c.Pending, MatchesRedacted: !matches, OwnTransfer: c.OwnTransfer, PossibleOwnTransfer: c.PossibleOwnTransfer, OwnTransferLeftOut: c.LeftOut}
	if matches {
		out.Suggested, out.Unmatched = &c.Suggested, &c.Unmatched
	}
	return out
}
