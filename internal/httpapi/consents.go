package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// DecisionConsentsPath is the collection of decision consents (task S9,
// ADR-0066 point 8).
const DecisionConsentsPath = APIPrefix + "/decision-consents"

// Error codes of the consent routes (both 409).
const (
	// CodeConsentExists: an active consent for the provider and purpose is
	// already recorded; revoke it before granting a new one.
	CodeConsentExists Code = "consent_exists"
	// CodeConsentRevoked: the consent was already revoked; a revocation
	// happens once.
	CodeConsentRevoked Code = "consent_revoked"
)

// ConsentService is what the consent routes need ([decisions.ConsentService]).
type ConsentService interface {
	Grant(ctx context.Context, actor audit.Actor, c decisions.NewConsent) (decisions.Consent, error)
	Revoke(ctx context.Context, actor audit.Actor, id string) (decisions.Consent, error)
	Get(ctx context.Context, id string) (decisions.Consent, error)
	List(ctx context.Context, f decisions.ConsentFilter) ([]decisions.Consent, error)
}

// consentJSON is a decision consent: the person's recorded permission to
// send the listed fields to one provider for one purpose. It holds no secret.
type consentJSON struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
	Purpose  string `json:"purpose"`
	// Terms names the consent text accepted (its version).
	Terms  string   `json:"terms"`
	Fields []string `json:"fields"`
	// Attestations are the person's own statements about the provider's
	// handling, recorded with the consent; Ledger cannot verify them.
	Attestations []string `json:"attestations"`
	// State is active or revoked.
	State     string       `json:"state"`
	GrantedBy deciderJSON  `json:"granted_by"`
	GrantedAt time.Time    `json:"granted_at"`
	RevokedBy *deciderJSON `json:"revoked_by"`
	RevokedAt *time.Time   `json:"revoked_at"`
	Version   int64        `json:"version"`
}

func toConsentJSON(c decisions.Consent) consentJSON {
	out := consentJSON{ID: c.ID, Provider: c.Provider, Purpose: string(c.Purpose), Terms: c.Terms, Fields: make([]string, len(c.Fields)),
		Attestations: make([]string, len(c.Attestations)), State: decisions.ConsentActive,
		GrantedBy: deciderJSON{Kind: c.GrantedBy.Kind, UserID: strPtr(c.GrantedBy.UserID)}, GrantedAt: c.GrantedAt, RevokedAt: c.RevokedAt, Version: c.Version}
	for i, f := range c.Fields {
		out.Fields[i] = string(f)
	}
	for i, a := range c.Attestations {
		out.Attestations[i] = string(a)
	}
	if c.RevokedBy != nil {
		out.State = decisions.ConsentRevoked
		out.RevokedBy = &deciderJSON{Kind: c.RevokedBy.Kind, UserID: strPtr(c.RevokedBy.UserID)}
	}
	return out
}

// consentError maps the consent errors to API errors.
func consentError(err error) error {
	switch {
	case errors.Is(err, decisions.ErrConsentActor):
		return Forbidden(err.Error())
	case errors.Is(err, decisions.ErrConsentExists):
		return &Error{Status: http.StatusConflict, Code: CodeConsentExists, Message: err.Error(), Cause: err}
	case errors.Is(err, decisions.ErrConsentRevoked):
		return &Error{Status: http.StatusConflict, Code: CodeConsentRevoked, Message: err.Error(), Cause: err}
	}
	return organisationError(err)
}

func consentsListSpec() ListSpec {
	oneOf := func(what string, ok func(string) bool) func(string) error {
		return func(v string) error {
			if !ok(v) {
				return errors.New(what)
			}
			return nil
		}
	}
	return ListSpec{Filters: map[string]FilterSpec{
		"provider": {Ops: []FilterOp{OpEq}, Check: oneOf("provider must be openrouter, openai, anthropic or typesafe", func(v string) bool {
			_, ok := decisions.KnownProvider(v)
			return ok
		})},
		"purpose": {Ops: []FilterOp{OpEq}, Check: oneOf("purpose must be categorisation, label_suggestion, alerts or payment_matching", func(v string) bool {
			_, ok := decisions.LookupTask(decisions.TaskName(v))
			return ok
		})},
		"state": {Ops: []FilterOp{OpEq}, Check: oneOf("state must be active or revoked", func(v string) bool {
			return v == decisions.ConsentActive || v == decisions.ConsentRevoked
		})},
	}}
}

// decodeConsent reads the body of a grant: provider, purpose, terms and
// fields are required; attestations is optional. Unknown members are refused.
func decodeConsent(doc map[string]json.RawMessage) (decisions.NewConsent, []commitments.FieldError) {
	var nc decisions.NewConsent
	var errs []commitments.FieldError
	bad := func(field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	for _, k := range slices.Sorted(mapKeys(doc)) {
		if !slices.Contains([]string{"provider", "purpose", "terms", "fields", "attestations"}, k) {
			bad(k, "unknown member "+k)
		}
	}
	str := func(key string, dst *string) {
		raw, ok := doc[key]
		if !ok || isJSONNull(raw) {
			bad(key, key+" is required")
		} else if json.Unmarshal(raw, dst) != nil {
			bad(key, key+" must be a string")
		}
	}
	var purpose string
	str("provider", &nc.Provider)
	str("purpose", &purpose)
	str("terms", &nc.Terms)
	nc.Purpose = decisions.TaskName(purpose)
	list := func(key string, required bool) []string {
		raw, ok := doc[key]
		if !ok || isJSONNull(raw) {
			if required {
				bad(key, key+" is required")
			}
			return nil
		}
		var v []string
		if json.Unmarshal(raw, &v) != nil {
			bad(key, key+" must be a list of strings")
			return nil
		}
		return v
	}
	for _, f := range list("fields", true) {
		nc.Fields = append(nc.Fields, decisions.Field(f))
	}
	for _, a := range list("attestations", false) {
		nc.Attestations = append(nc.Attestations, decisions.Attestation(a))
	}
	return nc, errs
}

func mapKeys[V any](m map[string]V) func(func(string) bool) {
	return func(yield func(string) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// registerDecisionConsents registers the consent routes (task S9, ADR-0066
// point 8). A consent is the person's permission to send data to a provider:
// granting and revoking are sensitive writes (point 19: recent sign-in from a
// session, the root token from a token, never MCP), and a consent is never
// edited. A nil service answers 503 like the settings routes.
func registerDecisionConsents(s *Server, svc ConsentService) {
	item := DecisionConsentsPath + "/{id}"
	unavailable := func(w http.ResponseWriter, r *http.Request) bool {
		if svc == nil {
			WriteError(w, r, Unavailable("decision consents are not available", nil))
			return true
		}
		return false
	}
	respond := func(w http.ResponseWriter, status int, c decisions.Consent) {
		SetVersion(w, c.Version)
		WriteJSON(w, status, toConsentJSON(c))
	}

	s.HandleAPI("GET "+DecisionConsentsPath, Requires(grantIntegrationsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if unavailable(w, r) {
			return
		}
		q, err := ParseList(r, consentsListSpec())
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f := decisions.ConsentFilter{After: q.After, Limit: q.Limit + 1}
		var purpose string
		if f.Provider, err = single(q, "provider"); err == nil {
			if purpose, err = single(q, "purpose"); err == nil {
				f.State, err = single(q, "state")
			}
		}
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f.Purpose = decisions.TaskName(purpose)
		items, err := svc.List(r.Context(), f)
		if errors.Is(err, resource.ErrNotFound) {
			err = Validation("cursor", "the cursor does not name a consent")
		}
		if err != nil {
			WriteError(w, r, consentError(err))
			return
		}
		out := make([]consentJSON, len(items))
		for i, c := range items {
			out[i] = toConsentJSON(c)
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(c consentJSON) string { return c.ID }))
	}))

	s.HandleAPI("POST "+DecisionConsentsPath, Requires(grantIntegrationsWrite).WithRecentAuth().WithRootToken(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if unavailable(w, r) {
			return
		}
		doc, err := decodeObject(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		nc, errs := decodeConsent(doc)
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		c, err := svc.Grant(r.Context(), matchActor(r), nc)
		if err != nil {
			WriteError(w, r, consentError(err))
			return
		}
		w.Header().Set("Location", DecisionConsentsPath+"/"+c.ID)
		respond(w, http.StatusCreated, c)
	}))

	s.HandleAPI("GET "+item, Requires(grantIntegrationsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if unavailable(w, r) {
			return
		}
		c, err := svc.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, consentError(err))
			return
		}
		respond(w, http.StatusOK, c)
	}))

	s.HandleAPI("POST "+item+"/revoke", Requires(grantIntegrationsWrite).WithRecentAuth().WithRootToken(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if unavailable(w, r) {
			return
		}
		c, err := svc.Revoke(r.Context(), matchActor(r), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, consentError(err))
			return
		}
		respond(w, http.StatusOK, c)
	}))
}
