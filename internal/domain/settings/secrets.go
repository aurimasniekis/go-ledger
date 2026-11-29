package settings

import (
	"context"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// Integration secrets (ADR-0066 point 12). A secret written through the API is
// sealed with the key-encryption key (the ADR-0030 sealer) and kept in the
// integration_secrets table, apart from the stored JSON document of its group.
// Each sealed value is bound to its owner and name, and each owner type has
// its own derived key.

// Owner types of an integration secret.
const (
	// OwnerSettingGroup owns the secrets of a singleton settings group; the
	// owner key is the group name ("oidc").
	OwnerSettingGroup = "setting_group"
	// OwnerDecisionProvider owns a decision provider's API key; the owner key
	// is the provider ("openai").
	OwnerDecisionProvider = "decision_provider"
	// OwnerBankApplication owns a bank application's private key; the owner
	// key is the application's ULID, never its name (task S7).
	OwnerBankApplication = "bank_application"
)

// OwnerTypes lists the owner types, in a stable order.
func OwnerTypes() []string {
	return []string{OwnerSettingGroup, OwnerDecisionProvider, OwnerBankApplication}
}

// Audit actions of an integration secret (ADR-0066 point 20). Details carry
// the owner and the secret's name, never its value.
const (
	ActionSecretSet      = audit.IntegrationSecretSet
	ActionSecretCleared  = audit.IntegrationSecretCleared
	ActionSecretResealed = audit.IntegrationSecretResealed
)

// SecretPurpose is the HKDF info of an owner type's sealing key, following
// auth.TOTPPurpose: a key derived for one owner type never opens another
// owner type's values.
func SecretPurpose(ownerType string) string { return "ledger integration secret v1 " + ownerType }

// SecretRef names one integration secret: its owner and its name.
type SecretRef struct {
	OwnerType, OwnerKey, Name string
}

// String is the reference as owner_type|owner_key|secret_name, which is also
// the sealed value's associated data.
func (r SecretRef) String() string { return r.OwnerType + "|" + r.OwnerKey + "|" + r.Name }

// AAD is the associated data the sealed value is bound to, so a value copied
// to another row or another owner does not open.
func (r SecretRef) AAD() []byte { return []byte(r.String()) }

// SecretOwner returns the owner of the group's secrets: a decision provider
// for the keyed decision_providers objects, else the settings group itself.
func (g Group) SecretOwner() (ownerType, ownerKey string) {
	if p, ok := strings.CutPrefix(g.Name, "decision_providers."); ok {
		return OwnerDecisionProvider, p
	}
	return OwnerSettingGroup, g.Name
}

// SecretRef returns the reference of the group's secret member name.
func (g Group) SecretRef(name string) SecretRef {
	t, k := g.SecretOwner()
	return SecretRef{OwnerType: t, OwnerKey: k, Name: name}
}

// GroupOfSecretOwner returns the settings group that owns secrets of the given
// owner, or false for an owner that is not a settings group (a bank
// application).
func GroupOfSecretOwner(ownerType, ownerKey string) (string, bool) {
	var name string
	switch ownerType {
	case OwnerSettingGroup:
		name = ownerKey
	case OwnerDecisionProvider:
		name = "decision_providers." + ownerKey
	default:
		return "", false
	}
	if _, ok := Lookup(name); !ok {
		return "", false
	}
	return name, true
}

// SealedSecret is one stored secret of a group: the sealed value (never the
// plain one) and when it was written.
type SealedSecret struct {
	Sealed string
	SetAt  time.Time
}

// SealedRow is one row of the integration_secrets table, for a reseal.
type SealedRow struct {
	SecretRef
	Sealed string
}

// SecretStore is what a reseal needs from the store: every sealed value, and
// replacing some of them in one transaction with an audit entry.
type SecretStore interface {
	// Reseal runs decide with every stored secret inside one write
	// transaction. When decide returns updates, their sealed values replace
	// the stored ones (set_at, set_by and the owners' versions stay: the
	// secret did not change) and ev is written in the same transaction. An
	// error from decide changes nothing.
	Reseal(ctx context.Context, decide func(rows []SealedRow) (updates []SealedRow, ev *audit.Event, err error)) error
}

// SecretUnreadableError is a stored secret that does not open with the
// configured key-encryption key (409 secret_unreadable). It names the key,
// never a value.
type SecretUnreadableError struct{ Key string }

// ApplyCode is the apply-state code of a group whose applier failed on this
// error (ADR-0066 point 12), so a live apply that cannot open a stored secret
// shows secret_unreadable, as it does at startup.
func (e *SecretUnreadableError) ApplyCode() string { return "secret_unreadable" }

func (e *SecretUnreadableError) Error() string {
	return "settings: the stored secret " + e.Key + " cannot be opened with the configured key-encryption key; write it again or run ledger settings reseal"
}
