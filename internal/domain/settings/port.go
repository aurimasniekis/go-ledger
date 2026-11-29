package settings

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// Audit actions of a settings write (ADR-0066 point 20). Details carry the
// group and the member names, never a value.
const (
	ActionUpdated = audit.SettingsUpdated
	ActionReset   = audit.SettingsReset
)

// Stored is one group's row as the store keeps it. A group without a row has
// Exists false and the synthesised version 1 (ADR-0066 point 9).
type Stored struct {
	Name      string
	Exists    bool
	Version   int64
	CreatedAt time.Time
	UpdatedAt time.Time
	// Values holds only the members set through the API, by member name, in
	// the canonical JSON form of [config.NormalizeStored].
	Values map[string]json.RawMessage
	// Secrets holds the group's sealed integration secrets, by member name.
	Secrets map[string]SealedSecret
}

// Change is what a write callback decides: the group's next stored values,
// the secrets it sets or clears, and the audit events recording them. No
// events means nothing changes: the row, its version, its secrets and the
// audit log stay as they are.
type Change struct {
	Values map[string]json.RawMessage
	// Secrets maps a secret member to its new sealed value, or to nil to
	// clear it. The store records the actor of the first event as the one
	// who set it.
	Secrets map[string]*string
	// Events are written in order in the write's transaction. The store sets
	// each event's time, and its target (the group) unless the event names
	// one.
	Events []audit.Event
	// CredentialKeys lists the configuration keys of the credential members
	// ([Member.Credential]) the write changes. When it is not empty the store
	// stamps the group with the write's time and these keys, in the write's
	// transaction, so a later check can tell whether a sign-in came after the
	// credentials last changed (ADR-0066 point 19a). The stamp is internal:
	// no representation shows it.
	CredentialKeys []string
}

// CredentialStamp is when a group's credential members last changed through
// the API and which ones. The zero value means they never did.
type CredentialStamp struct {
	At   time.Time
	Keys []string
}

// StampStore is implemented by a [Store] that keeps credential stamps.
type StampStore interface {
	// CredentialStamp returns the group's stamp (zero when none).
	CredentialStamp(ctx context.Context, group string) (CredentialStamp, error)
}

// Store keeps the stored settings layer (the setting_groups table).
type Store interface {
	// Groups returns every stored row.
	Groups(ctx context.Context) ([]Stored, error)
	// Write runs decide with the group's current row (with its sealed
	// secrets) inside one write transaction, after checking that its version
	// is expected (1 when there is no row yet, else a
	// *resource.VersionConflictError). When decide returns events, the store
	// inserts the row with version 2 or updates it with the next version,
	// sets or clears the secrets, sets each event's time (and target, unless
	// it names one) and writes them in the same transaction. It returns the row as it is after
	// the write.
	Write(ctx context.Context, group string, expected int64, decide func(cur Stored) (Change, error)) (Stored, error)
}

// ErrUnknownGroup is a group name the registry does not have.
var ErrUnknownGroup = errors.New("settings: no such settings group")

// FieldError is one problem with one member of a write. Field is the
// configuration key when the member is known, else the member name as sent.
// Message never repeats a secret; like "ledger config check", it may quote an
// ordinary value that was refused (an unknown enum value, a zone name).
type FieldError struct {
	Field   string
	Message string
}

// ValidationError lists every problem a write has (400 validation_failed).
type ValidationError struct{ Fields []FieldError }

func (e *ValidationError) Error() string {
	parts := make([]string, len(e.Fields))
	for i, f := range e.Fields {
		if f.Field == "" {
			parts[i] = f.Message
			continue
		}
		parts[i] = f.Field + ": " + f.Message
	}
	return "settings: invalid write: " + strings.Join(parts, "; ")
}

// RefusalError is a valid write that a guard refuses because of the state it
// would change, with a stable error code of its own (409): for example a
// change of the single-sign-on client credentials while password sign-in is
// disabled (passwords_required_for_credential_change, ADR-0066 point 19a).
// Its message and fields name keys, never a value.
type RefusalError struct {
	Code    string
	Message string
	Fields  []FieldError
}

func (e *RefusalError) Error() string { return "settings: " + e.Message }

// PinnedKey is one key a configuration layer sets.
type PinnedKey struct {
	// Key is the configuration key and Layer the configuration layer that
	// sets it: yaml, environment, dotenv, flag or file.
	Key, Layer string
}

// PinnedError is a write that names pinned keys (409 setting_pinned). It names
// the keys and their layers, never a value.
type PinnedError struct{ Keys []PinnedKey }

func (e *PinnedError) Error() string {
	parts := make([]string, len(e.Keys))
	for i, k := range e.Keys {
		parts[i] = k.Key + " (set by " + k.Layer + ")"
	}
	return "settings: pinned by the configuration: " + strings.Join(parts, ", ")
}

// ReclassificationError is a write that would change the effective reporting
// zone without an explicit reclassification (409 reclassification_required,
// ADR-0066 point 6a). It names the key and the zone in force now and the zone
// the write would put in force; zone names are not secrets.
type ReclassificationError struct {
	Key                string
	Current, Resulting string
}

func (e *ReclassificationError) Error() string {
	return "settings: changing " + e.Key + " from " + zoneText(e.Current) + " to " + zoneText(e.Resulting) +
		" reclassifies due dates and monthly views; repeat the request with reclassify: true to confirm"
}

func zoneText(name string) string {
	if name == "" {
		return "(none)"
	}
	return name
}

// ReclassifyTargetType is the audit target type of a reporting-zone change
// (settings.reporting_timezone_changed); the target ID is the configuration
// key, as for the change made by configuration at startup.
const ReclassifyTargetType = "setting"
