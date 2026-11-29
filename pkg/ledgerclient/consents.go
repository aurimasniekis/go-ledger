package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// Decision consents (task S9, ADR-0066 point 8): the person's recorded
// consent to send the listed fields to one provider for one purpose. Reading
// needs the administrator grant integrations:read. Granting and revoking need
// integrations:write and are sensitive writes: from a session, recent
// authentication; from an API token, the root token of the root account (403
// root_token_required); and never through MCP.

// Consent states.
const (
	ConsentActive  = "active"
	ConsentRevoked = "revoked"
)

// DecisionConsent is a consent. It holds no secret; Attestations are the
// person's own statements about the provider's handling, which Ledger cannot
// verify.
type DecisionConsent struct {
	ID           string             `json:"id"`
	Provider     string             `json:"provider"`
	Purpose      string             `json:"purpose"`
	Terms        string             `json:"terms"`
	Fields       []string           `json:"fields"`
	Attestations []string           `json:"attestations"`
	State        string             `json:"state"`
	GrantedBy    OrganisationActor  `json:"granted_by"`
	GrantedAt    string             `json:"granted_at"`
	RevokedBy    *OrganisationActor `json:"revoked_by"`
	RevokedAt    *string            `json:"revoked_at"`
	Version      int64              `json:"version"`
}

// NewDecisionConsent is the body of GrantDecisionConsent.
type NewDecisionConsent struct {
	Provider     string   `json:"provider"`
	Purpose      string   `json:"purpose"`
	Terms        string   `json:"terms"`
	Fields       []string `json:"fields"`
	Attestations []string `json:"attestations,omitempty"`
}

// DecisionConsentFilter filters ListDecisionConsents; empty fields match
// everything.
type DecisionConsentFilter struct {
	ListOptions
	Provider string
	Purpose  string
	// State is "active" or "revoked".
	State string
}

func (f DecisionConsentFilter) query() url.Values {
	q := url.Values{}
	f.apply(q)
	setIf(q, "provider", f.Provider)
	setIf(q, "purpose", f.Purpose)
	setIf(q, "state", f.State)
	return q
}

// ListDecisionConsents returns one page of consents, oldest first.
func (c *Client) ListDecisionConsents(ctx context.Context, f DecisionConsentFilter) (Page[DecisionConsent], error) {
	var p Page[DecisionConsent]
	err := c.do(ctx, request{op: opListDecisionConsents, query: f.query()}, &p)
	return p, err
}

// AllDecisionConsents walks every consent matching f (its Cursor is ignored).
func (c *Client) AllDecisionConsents(ctx context.Context, f DecisionConsentFilter) iter.Seq2[DecisionConsent, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[DecisionConsent], error) {
		f.Cursor = cur
		return c.ListDecisionConsents(ctx, f)
	})
}

// GetDecisionConsent returns one consent.
func (c *Client) GetDecisionConsent(ctx context.Context, id string) (*DecisionConsent, error) {
	var d DecisionConsent
	if err := c.do(ctx, request{op: opGetDecisionConsent, pathID: id}, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

// GrantDecisionConsent records a consent (409 consent_exists while one is
// active for the provider and purpose).
func (c *Client) GrantDecisionConsent(ctx context.Context, in NewDecisionConsent) (*DecisionConsent, error) {
	var d DecisionConsent
	if err := c.do(ctx, request{op: opGrantDecisionConsent, body: in}, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

// RevokeDecisionConsent ends a consent (409 consent_revoked when it already
// ended).
func (c *Client) RevokeDecisionConsent(ctx context.Context, id string) (*DecisionConsent, error) {
	var d DecisionConsent
	if err := c.do(ctx, request{op: opRevokeDecisionConsent, pathID: id, body: struct{}{}}, &d); err != nil {
		return nil, err
	}
	return &d, nil
}
