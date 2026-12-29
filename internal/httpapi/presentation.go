package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// How a transaction is shown (ADR-0121): the readable title, branch, kind,
// merchant, category, labels and fees, beside the bank's own members, which
// stay as they are. Each value says where it came from.

// Error codes of the transaction detail routes.
const (
	// CodeDetailInherited (409): the detail is the one of the pending
	// transaction this one replaced; reset it there.
	CodeDetailInherited Code = "detail_inherited"
	// CodeFeeOfFee (409): a fee belongs to a payment, not to another fee.
	CodeFeeOfFee Code = "fee_of_fee"
)

// originFallback marks a title made on read: nothing is stored.
const originFallback = "fallback"

type shownTextJSON struct {
	Value  string `json:"value"`
	Origin string `json:"origin"`
	// Source names the rule or session of an automatic origin, else "".
	Source string `json:"source"`
	// Inherited says that the value was set on the pending transaction this
	// one replaced.
	Inherited bool `json:"inherited"`
}

type shownMerchantJSON struct {
	// ID is null for a name no merchant record has.
	ID   *string `json:"id"`
	Name string  `json:"name"`
	// LogoURL is Ledger's own address of the stored logo, or null.
	LogoURL *string `json:"logo_url"`
	// Origin is user, model or lookup (a merchant source).
	Origin string `json:"origin"`
	Source string `json:"source"`
}

type shownCategoryJSON struct {
	ID         string              `json:"id"`
	Name       string              `json:"name"`
	ParentName *string             `json:"parent_name"`
	Color      organisation.Color  `json:"color"`
	Icon       *string             `json:"icon"`
	Origin     organisation.Origin `json:"origin"`
	Source     string              `json:"source"`
	Inherited  bool                `json:"inherited"`
}

type shownLabelJSON struct {
	ID        string              `json:"id"`
	Name      string              `json:"name"`
	Color     organisation.Color  `json:"color"`
	Icon      *string             `json:"icon"`
	Origin    organisation.Origin `json:"origin"`
	Source    string              `json:"source"`
	Inherited bool                `json:"inherited"`
}

type feeOfJSON struct {
	// ID is the payment, or null when a person said that there is none.
	ID        *string             `json:"id"`
	Origin    organisation.Origin `json:"origin"`
	Source    string              `json:"source"`
	Inherited bool                `json:"inherited"`
}

type questionOptionJSON struct {
	CategoryID string            `json:"category_id,omitempty"`
	LabelID    string            `json:"label_id,omitempty"`
	Name       string            `json:"name,omitempty"`
	Kind       presentation.Kind `json:"kind,omitempty"`
	Text       string            `json:"text,omitempty"`
}

type questionJSON struct {
	Text    string               `json:"text"`
	Options []questionOptionJSON `json:"options"`
}

// presentationJSON is how a transaction is shown. Title, branch, merchant and
// question derive from bank text: they are null unless the caller holds
// banking:read and merchants:read (Redacted says so). Category and labels are
// null and empty without organisation:read.
type presentationJSON struct {
	Redacted bool                       `json:"redacted"`
	Title    *shownTextJSON             `json:"title"`
	Branch   *shownTextJSON             `json:"branch"`
	Kind     *shownTextJSON             `json:"kind"`
	Merchant *shownMerchantJSON         `json:"merchant"`
	Category *shownCategoryJSON         `json:"category"`
	Labels   []shownLabelJSON           `json:"labels"`
	FeeOf    *feeOfJSON                 `json:"fee_of"`
	Fees     []string                   `json:"fees"`
	Reading  banking.TransactionReading `json:"reading"`
	Question *questionJSON              `json:"question"`
}

// presenter reads what transactions look like, a page at a time, in a fixed
// number of queries.
type presenter struct {
	details   presentation.Store
	org       organisation.Store
	mer       merchants.EntityStore
	assistant func() bool // whether the assistant reads transactions; nil: no
}

func (p presenter) assistantOn() bool { return p.assistant != nil && p.assistant() }

func shownText(d *presentation.Detail) *shownTextJSON {
	if d == nil {
		return nil
	}
	return &shownTextJSON{Value: d.Value, Origin: string(d.Origin), Source: d.Source, Inherited: d.Inherited}
}

// mayReadText reports whether the caller may see what derives from bank text.
func mayReadText(p authz.Principal) bool {
	return p.Allows(grantBankingRead) && p.Allows(grantMerchantsRead)
}

// present returns the presentation of each transaction in ts, by ID, with what
// the caller may see of it.
func (p presenter) present(ctx context.Context, who authz.Principal, ts []banking.Transaction, txIDs []banking.TransactionID) (map[banking.TransactionID]presentationJSON, error) {
	out := make(map[banking.TransactionID]presentationJSON, len(txIDs))
	if len(txIDs) == 0 {
		return out, nil
	}
	ids := make([]string, len(txIDs))
	for i, id := range txIDs {
		ids[i] = string(id)
	}
	text := mayReadText(who)
	var (
		details  map[string]presentation.Details
		readings map[string]presentation.Reading
		assigned map[string]organisation.Assignments
		mers     map[banking.TransactionID]merchants.Merchant
		logos    map[string]string
		err      error
	)
	if p.details != nil {
		if details, err = p.details.Batch(ctx, ids); err != nil {
			return nil, err
		}
		if readings, err = p.details.Readings(ctx, ids); err != nil {
			return nil, err
		}
	}
	if p.org != nil && who.Allows(grantOrganisationRead) {
		if assigned, err = p.org.Assigned(ctx, organisation.ObjectTransaction, ids); err != nil {
			return nil, err
		}
	}
	if p.mer != nil && text {
		if mers, err = p.mer.Resolved(ctx, txIDs); err != nil {
			return nil, err
		}
		var mids []string
		for _, m := range mers {
			if m.MerchantID != "" {
				mids = append(mids, m.MerchantID)
			}
		}
		if p.details != nil {
			if logos, err = p.details.LogoVersions(ctx, mids); err != nil {
				return nil, err
			}
		}
	}
	waits := p.assistantOn()
	for i, id := range txIDs {
		d, a := details[string(id)], assigned[string(id)]
		v := presentationJSON{Redacted: !text, Kind: shownText(d.Kind), Labels: []shownLabelJSON{}, Fees: append([]string{}, d.Fees...), Reading: banking.ReadingOff}
		if waits {
			v.Reading = banking.ReadingWaiting
		}
		r, read := readings[string(id)]
		if read {
			v.Reading = r.Outcome
		}
		if l := d.FeeOf; l != nil {
			v.FeeOf = &feeOfJSON{ID: l.PaymentID, Origin: l.Origin, Source: l.Source, Inherited: l.Inherited}
		}
		if c := a.Category; c != nil && c.Category != nil {
			v.Category = &shownCategoryJSON{ID: c.Category.ID, Name: c.Category.Name, ParentName: strPtr(c.Category.ParentName), Color: c.Category.Color,
				Icon: c.Category.Icon, Origin: c.Origin, Source: c.Source, Inherited: c.Inherited}
		}
		for _, l := range a.Labels {
			v.Labels = append(v.Labels, shownLabelJSON{ID: l.Label.ID, Name: l.Label.Name, Color: l.Label.Color, Icon: l.Label.Icon, Origin: l.Origin, Source: l.Source, Inherited: l.Inherited})
		}
		if text {
			v.Title, v.Branch = shownText(d.Title), shownText(d.Branch)
			if v.Title == nil {
				if s := presentation.Fallback(ts[i]); s != "" {
					v.Title = &shownTextJSON{Value: s, Origin: originFallback}
				}
			}
			if m, ok := mers[id]; ok {
				v.Merchant = shownMerchant(m, logos)
			}
			if q := r.Question; q != nil {
				v.Question = &questionJSON{Text: q.Text, Options: []questionOptionJSON{}}
				for _, o := range q.Options {
					if !who.Allows(grantOrganisationRead) {
						o.Name = ""
					}
					v.Question.Options = append(v.Question.Options, questionOptionJSON{CategoryID: o.CategoryID, LabelID: o.LabelID, Name: o.Name, Kind: o.Kind, Text: o.Text})
				}
			}
		}
		out[id] = v
	}
	return out, nil
}

func logoURL(id, version string) *string {
	if version == "" {
		return nil
	}
	u := MerchantsPath + "/" + id + "/logo?v=" + version
	return &u
}

func shownMerchant(m merchants.Merchant, logos map[string]string) *shownMerchantJSON {
	out := &shownMerchantJSON{ID: strPtr(m.MerchantID), Name: m.Name, LogoURL: logoURL(m.MerchantID, logos[m.MerchantID]), Origin: "lookup", Source: m.IdentitySource}
	switch m.IdentitySource {
	case "user":
		out.Origin, out.Source = "user", ""
	case "assistant":
		out.Origin = "model"
	}
	return out
}

func presentationError(err error) error {
	var ve *commitments.ValidationError
	switch {
	case errors.As(err, &ve) && len(ve.Errors) > 0:
		return fieldErrors(ve.Errors)
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such transaction")
	case errors.Is(err, presentation.ErrNothingStored):
		return NotFound(err.Error())
	case errors.Is(err, presentation.ErrInherited):
		return &Error{Status: http.StatusConflict, Code: CodeDetailInherited, Message: err.Error(), Cause: err}
	case errors.Is(err, presentation.ErrFeeOfFee):
		return &Error{Status: http.StatusConflict, Code: CodeFeeOfFee, Message: err.Error(), Cause: err}
	}
	return err
}

// registerPresentation registers the routes that set and reset how a
// transaction is shown. They change no bank fact. A title or branch is written
// from bank text the caller must be able to read, so the routes need
// organisation:write and banking:read.
func registerPresentation(s *Server, p presenter, facts banking.Reader) {
	item := TransactionsPath + "/{id}"
	allowed := func(w http.ResponseWriter, r *http.Request) bool {
		who, _ := authz.FromContext(r.Context())
		if !who.Allows(grantBankingRead) {
			WriteError(w, r, Forbidden("changing how a transaction is shown needs the "+grantBankingRead.String()+" grant"))
			return false
		}
		if !resource.ValidID(r.PathValue("id")) {
			WriteError(w, r, NotFound("no such transaction"))
			return false
		}
		return true
	}
	// respond answers with the transaction as it is shown now.
	respond := func(w http.ResponseWriter, r *http.Request, err error) {
		if err != nil {
			WriteError(w, r, presentationError(err))
			return
		}
		id := banking.TransactionID(r.PathValue("id"))
		rec, err := facts.TransactionRecord(r.Context(), id)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		who, _ := authz.FromContext(r.Context())
		all, err := p.present(r.Context(), who, []banking.Transaction{rec.Transaction}, []banking.TransactionID{id})
		if err != nil {
			WriteError(w, r, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"transaction_id": id, "presentation": all[id]})
	}
	field := func(w http.ResponseWriter, r *http.Request) (presentation.Field, bool) {
		f := presentation.Field(r.PathValue("field"))
		if !f.Valid() {
			WriteError(w, r, NotFound("no such detail; the details are title, branch and kind"))
			return "", false
		}
		return f, true
	}
	s.HandleAPI("PUT "+item+"/details/{field}", Requires(grantOrganisationWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowed(w, r) {
			return
		}
		f, ok := field(w, r)
		if !ok {
			return
		}
		doc, errs, err := decodeStrictObject(r, "value")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		value, ferrs := stringMember(doc, "value")
		if errs = append(errs, ferrs...); len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		_, err = p.details.Set(r.Context(), matchActor(r), r.PathValue("id"), f, value)
		respond(w, r, err)
	}))
	s.HandleAPI("DELETE "+item+"/details/{field}", Requires(grantOrganisationWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowed(w, r) {
			return
		}
		if f, ok := field(w, r); ok {
			_, err := p.details.Reset(r.Context(), matchActor(r), r.PathValue("id"), f)
			respond(w, r, err)
		}
	}))
	s.HandleAPI("PUT "+item+"/fee-of", Requires(grantOrganisationWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowed(w, r) {
			return
		}
		doc, errs, err := decodeStrictObject(r, "payment_id")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var payment *string
		if raw, ok := doc["payment_id"]; !ok {
			errs = append(errs, commitments.FieldError{Field: "payment_id", Message: "payment_id is required: a transaction, or null when the fee belongs to no payment"})
		} else if json.Unmarshal(raw, &payment) != nil || (payment != nil && !resource.ValidID(*payment)) {
			errs = append(errs, commitments.FieldError{Field: "payment_id", Message: "payment_id must be a transaction identifier or null"})
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		_, err = p.details.SetFeeOf(r.Context(), matchActor(r), r.PathValue("id"), payment)
		respond(w, r, err)
	}))
	s.HandleAPI("DELETE "+item+"/fee-of", Requires(grantOrganisationWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowed(w, r) {
			return
		}
		_, err := p.details.ResetFeeOf(r.Context(), matchActor(r), r.PathValue("id"))
		respond(w, r, err)
	}))
}

// Filters of the transaction list by how a transaction is shown.
var presentationFilterSpecs = map[string]FilterSpec{
	"kind": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if !presentation.Kind(v).Valid() {
			return errors.New("kind must be purchase, refund, fee, cash, own_transfer, transfer, income or interest")
		}
		return nil
	}},
	"reading": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if !banking.TransactionReading(v).Valid() {
			return errors.New("reading must be waiting, read, asked, unsure, failed or off")
		}
		return nil
	}},
	"origin": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if !organisation.Origin(v).Valid() {
			return errors.New("origin must be user, rule or model")
		}
		return nil
	}},
	"counted":   {Ops: []FilterOp{OpEq}, Check: checkBool("counted")},
	"set_apart": {Ops: []FilterOp{OpEq}, Check: checkBool("set_apart")},
	"currency": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if _, err := money.ParseCurrency(v); err != nil {
			return errors.New("currency must be an ISO 4217 code")
		}
		return nil
	}},
}

// filters reads the filters above into tq. none is true when
// nothing can match.
func (p presenter) filters(r *http.Request, q ListQuery, tq *banking.TransactionListQuery) (none bool, err error) {
	tq.Kinds = q.Filter("kind", OpEq)
	if tq.Origins = q.Filter("origin", OpEq); len(tq.Origins) > 0 {
		who, _ := authz.FromContext(r.Context())
		if !who.Allows(grantOrganisationRead) {
			return false, Forbidden("filtering by origin needs the " + grantOrganisationRead.String() + " grant")
		}
	}
	if tq.Counted, err = boolFilter(q, "counted"); err != nil {
		return false, err
	}
	if tq.SetApart, err = boolFilter(q, "set_apart"); err != nil {
		return false, err
	}
	if v := q.Filter("currency", OpEq); len(v) > 1 {
		return false, Validation("currency", "currency must be given once")
	} else if len(v) == 1 {
		tq.Currency = v[0]
	}
	readings := q.Filter("reading", OpEq)
	for _, v := range readings {
		rd := banking.TransactionReading(v)
		switch {
		case rd != banking.ReadingWaiting && rd != banking.ReadingOff:
			tq.Readings = append(tq.Readings, rd)
		case (rd == banking.ReadingWaiting) == p.assistantOn():
			// Both mean "no answer"; which one it is called depends on the
			// assistant.
			tq.Readings = append(tq.Readings, banking.ReadingWaiting)
		}
	}
	return len(readings) > 0 && len(tq.Readings) == 0, nil
}

// search lets the text search find a transaction by its merchant's name too.
func (p presenter) search(r *http.Request, tq *banking.TransactionListQuery) error {
	who, _ := authz.FromContext(r.Context())
	if tq.Search == "" || p.mer == nil || !mayReadText(who) {
		return nil
	}
	named, err := p.mer.Named(r.Context(), tq.Search)
	if err != nil || len(named) == 0 {
		return err
	}
	tq.SearchIDs, err = p.mer.TransactionIDs(r.Context(), named)
	return err
}

// categorised returns the transactions that have a category, without those in
// the categories of keep.
func categorised(r *http.Request, org organisation.Store, keep []string) ([]banking.TransactionID, error) {
	kept, _, err := selectOrganised(r, org, organisation.ObjectTransaction, keep, nil)
	if err != nil {
		return nil, err
	}
	who, _ := authz.FromContext(r.Context())
	if !who.Allows(grantOrganisationRead) {
		return nil, Forbidden("filtering by category requires the " + grantOrganisationRead.String() + " grant")
	}
	all, err := org.WithCategory(r.Context(), organisation.ObjectTransaction)
	if err != nil {
		return nil, err
	}
	stays := make(map[string]bool, len(kept))
	for _, id := range kept {
		stays[id] = true
	}
	var out []banking.TransactionID
	for _, id := range all {
		if !stays[id] {
			out = append(out, banking.TransactionID(id))
		}
	}
	return out, nil
}

// splitCategoryNone separates "none" from the category identifiers.
func splitCategoryNone(categories []string) (ids []string, none bool) {
	none = slices.Contains(categories, "none")
	return slices.DeleteFunc(slices.Clone(categories), func(v string) bool { return v == "none" }), none
}
