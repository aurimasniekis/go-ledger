package decisions

import (
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// Attestation is a statement the person makes when granting a consent about
// how the provider handles what is sent (ADR-0066 point 8 and 23). It is
// recorded with the consent, frozen like the rest of it, and shown with it. It
// is the person's own statement: Ledger cannot verify it, and nothing here
// treats it as proof about the provider.
type Attestation string

// The attestation vocabulary. Each code belongs to the provider named beside
// it; a provider with no entry has no attestation defined yet.
const (
	// AttestZDROnly: the person uses OpenRouter with zero-data-retention
	// routing only (the adapter always asks for it, docs/research/openrouter-api.md;
	// the person attests that the account side agrees).
	AttestZDROnly Attestation = "zdr_only"
	// AttestNoDataCollection: the person uses OpenRouter with data collection
	// denied for the account and requests.
	AttestNoDataCollection Attestation = "no_data_collection"
)

// attestationsByProvider is the vocabulary per provider.
var attestationsByProvider = map[string][]Attestation{
	"openrouter": {AttestNoDataCollection, AttestZDROnly},
}

// AttestationsFor returns the attestations defined for a provider, sorted;
// nil when it has none.
func AttestationsFor(provider string) []Attestation {
	return slices.Clone(attestationsByProvider[provider])
}

// NormalizeAttestations returns attestations sorted, and the field errors
// when one is not defined for the provider or is repeated. Order never
// matters to a consent, so the stored form is the sorted one.
func NormalizeAttestations(provider string, in []Attestation) ([]Attestation, []commitments.FieldError) {
	out := slices.Clone(in)
	slices.Sort(out)
	if len(out) == 0 {
		return []Attestation{}, nil
	}
	allowed := attestationsByProvider[provider]
	var errs []commitments.FieldError
	for i, a := range out {
		switch {
		case i > 0 && out[i-1] == a:
			errs = append(errs, commitments.FieldError{Field: "attestations", Message: "attestations must be distinct"})
		case !slices.Contains(allowed, a):
			msg := "attestations: " + string(a) + " is not defined for provider " + provider
			if len(allowed) == 0 {
				msg = "attestations: none is defined for provider " + provider
			} else {
				msg += "; defined: " + joinAttestations(allowed)
			}
			errs = append(errs, commitments.FieldError{Field: "attestations", Message: msg})
		}
	}
	if len(errs) > 1 {
		errs = errs[:1]
	}
	return out, errs
}

func joinAttestations(as []Attestation) string {
	s := make([]string, len(as))
	for i, a := range as {
		s[i] = string(a)
	}
	return strings.Join(s, ", ")
}
