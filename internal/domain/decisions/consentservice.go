package decisions

import (
	"context"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// ConsentFilter selects consents for a list, oldest first (granted_at, then
// the order they were written in). Empty fields match everything.
type ConsentFilter struct {
	Provider string
	Purpose  TaskName
	// State is "active", "revoked" or "".
	State string
	// After is the ID of the last consent of the previous page.
	After string
	// Limit bounds the result; zero means no bound.
	Limit int
}

// Consent states of [ConsentFilter].
const (
	ConsentActive  = "active"
	ConsentRevoked = "revoked"
)

// ConsentStore persists consents (internal/store/decisions).
type ConsentStore interface {
	GrantConsent(ctx context.Context, actor audit.Actor, c NewConsent) (Consent, error)
	RevokeConsent(ctx context.Context, actor audit.Actor, id string) (Consent, error)
	Consent(ctx context.Context, id string) (Consent, error)
	ListConsents(ctx context.Context, f ConsentFilter) ([]Consent, error)
}

// ConsentService records and ends consents on behalf of the Management API
// (ADR-0066 point 8). It enforces what the schema does not: a consent is
// granted by a person, never by the system (ADR-0060 N5).
type ConsentService struct{ store ConsentStore }

// NewConsentService returns a service over store.
func NewConsentService(store ConsentStore) *ConsentService {
	if store == nil {
		panic("decisions.NewConsentService: a store is required")
	}
	return &ConsentService{store: store}
}

// IsPerson reports whether actor is a person, or a token acting as its owner:
// it names a user. The system actor, an actor of another kind and a user
// actor without an identifier are not.
func IsPerson(a audit.Actor) bool {
	return (a.Kind == audit.ActorUser || a.Kind == audit.ActorToken) && strings.TrimSpace(a.UserID) != ""
}

// Grant records a consent ([ErrConsentActor] unless actor is a person,
// [ErrConsentExists] while one is active for the pair, a validation error for
// bad input).
func (s *ConsentService) Grant(ctx context.Context, actor audit.Actor, c NewConsent) (Consent, error) {
	if !IsPerson(actor) {
		return Consent{}, ErrConsentActor
	}
	return s.store.GrantConsent(ctx, actor, c)
}

// Revoke ends a consent ([ErrConsentRevoked] when it already ended,
// resource.ErrNotFound when it does not exist).
func (s *ConsentService) Revoke(ctx context.Context, actor audit.Actor, id string) (Consent, error) {
	return s.store.RevokeConsent(ctx, actor, id)
}

// Get returns one consent.
func (s *ConsentService) Get(ctx context.Context, id string) (Consent, error) {
	return s.store.Consent(ctx, id)
}

// List returns consents matching f.
func (s *ConsentService) List(ctx context.Context, f ConsentFilter) ([]Consent, error) {
	return s.store.ListConsents(ctx, f)
}
