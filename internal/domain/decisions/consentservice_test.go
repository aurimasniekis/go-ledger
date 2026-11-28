package decisions_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
)

type recordingConsentStore struct {
	granted []audit.Actor
	revoked []audit.Actor
}

func (s *recordingConsentStore) GrantConsent(_ context.Context, a audit.Actor, _ decisions.NewConsent) (decisions.Consent, error) {
	s.granted = append(s.granted, a)
	return decisions.Consent{}, nil
}
func (s *recordingConsentStore) RevokeConsent(_ context.Context, a audit.Actor, _ string) (decisions.Consent, error) {
	s.revoked = append(s.revoked, a)
	return decisions.Consent{}, nil
}
func (s *recordingConsentStore) Consent(context.Context, string) (decisions.Consent, error) {
	return decisions.Consent{}, nil
}
func (s *recordingConsentStore) ListConsents(context.Context, decisions.ConsentFilter) ([]decisions.Consent, error) {
	return nil, nil
}

// A consent is granted by a person, or a token acting as one, never by the
// system (ADR-0060 N5, ADR-0066 point 8): the schema allows 'system', so the
// service is where the rule lives.
func TestOnlyAPersonGrantsAConsent(t *testing.T) {
	const owner = "01JD3Y4C8V9M2Q7W5R6T0XZBNA"
	cases := []struct {
		name  string
		actor audit.Actor
		ok    bool
	}{
		{"a user", audit.Actor{Kind: audit.ActorUser, UserID: owner}, true},
		{"a token acting as its owner", audit.Actor{Kind: audit.ActorToken, UserID: owner, TokenID: "01JD3Y4C8V9M2Q7W5R6T0XZBNT"}, true},
		{"a token through MCP", audit.Actor{Kind: audit.ActorToken, UserID: owner, TokenID: "T", Via: audit.ViaMCP}, true},
		{"the system", audit.System, false},
		{"the system with a user ID", audit.Actor{Kind: audit.ActorSystem, UserID: owner}, false},
		{"anonymous", audit.Actor{Kind: audit.ActorAnonymous}, false},
		{"a user without an identifier", audit.Actor{Kind: audit.ActorUser}, false},
		{"a token without an owner", audit.Actor{Kind: audit.ActorToken, TokenID: "T"}, false},
		{"the zero actor", audit.Actor{}, false},
	}
	for _, c := range cases {
		st := &recordingConsentStore{}
		_, err := decisions.NewConsentService(st).Grant(context.Background(), c.actor, decisions.NewConsent{})
		if c.ok && (err != nil || len(st.granted) != 1) {
			t.Errorf("%s: err %v, grants %d", c.name, err, len(st.granted))
		}
		if !c.ok && (!errors.Is(err, decisions.ErrConsentActor) || len(st.granted) != 0) {
			t.Errorf("%s: err %v, grants %d, want ErrConsentActor and nothing recorded", c.name, err, len(st.granted))
		}
		if decisions.IsPerson(c.actor) != c.ok {
			t.Errorf("%s: IsPerson = %v", c.name, !c.ok)
		}
	}
	// Ending a consent is the safe direction: whoever may call it may revoke.
	st := &recordingConsentStore{}
	if _, err := decisions.NewConsentService(st).Revoke(context.Background(), audit.System, "id"); err != nil || len(st.revoked) != 1 {
		t.Errorf("revoke by the system: %v %d", err, len(st.revoked))
	}
}

func TestAttestationVocabulary(t *testing.T) {
	norm := func(provider string, in ...decisions.Attestation) ([]decisions.Attestation, int) {
		out, errs := decisions.NormalizeAttestations(provider, in)
		return out, len(errs)
	}
	if out, n := norm("openrouter"); n != 0 || out == nil || len(out) != 0 {
		t.Errorf("none: %v %d (want an empty, non-nil list)", out, n)
	}
	if out, n := norm("openrouter", decisions.AttestZDROnly, decisions.AttestNoDataCollection); n != 0 || !slices.Equal(out, []decisions.Attestation{"no_data_collection", "zdr_only"}) {
		t.Errorf("both: %v %d (stored sorted)", out, n)
	}
	for name, c := range map[string]struct {
		provider string
		in       []decisions.Attestation
	}{
		"repeated":                {"openrouter", []decisions.Attestation{"zdr_only", "zdr_only"}},
		"unknown code":            {"openrouter", []decisions.Attestation{"safe"}},
		"a provider without any":  {"openai", []decisions.Attestation{"zdr_only"}},
		"another provider's code": {"anthropic", []decisions.Attestation{"no_data_collection"}},
		"empty code":              {"openrouter", []decisions.Attestation{""}},
	} {
		if _, n := norm(c.provider, c.in...); n == 0 {
			t.Errorf("%s: accepted", name)
		}
	}
	if got := decisions.AttestationsFor("openrouter"); !slices.Equal(got, []decisions.Attestation{"no_data_collection", "zdr_only"}) {
		t.Errorf("openrouter vocabulary %v", got)
	}
	for _, p := range []string{"openai", "anthropic", "typesafe", "mystery"} {
		if got := decisions.AttestationsFor(p); len(got) != 0 {
			t.Errorf("%s has attestations %v: define them with a decision, not by accident", p, got)
		}
	}
	// Attestations take part in the consent's validation.
	fields := decisions.Permitted()
	if errs := decisions.ValidateConsent("openrouter", decisions.TaskCategorisation, "v1", fields, []decisions.Attestation{"zdr_only"}); len(errs) != 0 {
		t.Errorf("valid consent refused: %v", errs)
	}
	if errs := decisions.ValidateConsent("openai", decisions.TaskCategorisation, "v1", fields, []decisions.Attestation{"zdr_only"}); len(errs) != 1 || errs[0].Field != "attestations" {
		t.Errorf("attestation of a provider without any: %v", errs)
	}
}
