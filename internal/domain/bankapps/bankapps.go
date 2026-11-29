// Package bankapps holds the Enable Banking applications written through the
// Management API (ADR-0066 point 8, task S7): the type, the persistence port
// and the errors. The two applications the configuration can still define are
// not rows; the service in internal/bankapps lists them next to these.
package bankapps

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// Audit actions of a bank application (ADR-0066 point 20). The target is the
// application's ULID; details carry the name, the mode and field names, never
// a value.
const (
	ActionCreated = audit.BankApplicationCreated
	ActionUpdated = audit.BankApplicationUpdated
	ActionDeleted = audit.BankApplicationDeleted
	// ActionAdopted: a new or renamed application took a name that bank
	// connections already record (C-S7-name-adoption).
	ActionAdopted = audit.BankApplicationAdopted
)

// TargetType is the audit target type of a bank application.
const TargetType = "bank_application"

// ProviderEnableBanking is the only provider with applications today.
const ProviderEnableBanking = "enablebanking"

// SecretName is the integration secret that holds an application's private
// key; its owner type is the settings registry's OwnerBankApplication and its
// owner key the application's ULID, never its name.
const SecretName = "private_key"

// Application is one stored application. The private key is not part of it.
type Application struct {
	// ID is the stable ULID key of the row and of its sealed key.
	ID string
	// Name addresses the application and is recorded on every connection.
	Name        string
	Provider    string
	Mode        banking.Mode
	Environment banking.Environment
	// AppID is the application id of the Enable Banking Control Panel (a UUID).
	AppID string
	// BaseURL is the application's own API address; empty means the shared
	// banking.enable_banking.base_url.
	BaseURL string
	Enabled bool
	// PublicKeySHA256 is the SHA-256 (lower-case hex) of the DER-encoded
	// public key of the private key, so a person can compare it without the
	// key leaving.
	PublicKeySHA256 string
	Version         int64
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// Stored is a row with its sealed private key (never the plain one).
type Stored struct {
	Application
	SealedKey string
	KeySetAt  time.Time
}

// Errors the store reports.
var (
	// ErrNameTaken: another stored application has the name.
	ErrNameTaken = errors.New("bankapps: an application with this name already exists")
	// ErrInUse: a bank connection records the application, so it cannot be
	// renamed, deleted or have its identity (mode, environment, application
	// id) changed.
	ErrInUse = errors.New("bankapps: a bank connection was made with this application")
)

// ErrNameInUse: bank connections already record this name and the
// application's mode or environment differs from theirs, so taking the name
// would silently re-point them at another kind of application.
var ErrNameInUse = errors.New("bankapps: bank connections already record an application with this name and a different mode or environment")

// AdoptedEvent is the audit event of an application that took a name its
// connections already record. Details: name, mode, environment and the count
// of connections; never an address, an application id or a key.
func AdoptedEvent(by audit.Actor, app Application, connections int) audit.Event {
	return audit.Event{Action: ActionAdopted, Actor: by, TargetType: TargetType, TargetID: app.ID,
		Details: map[string]string{"name": app.Name, "mode": string(app.Mode), "environment": string(app.Environment), "connections": strconv.Itoa(connections)}}
}

// Change is what an update decides: the new row, optionally a new sealed
// private key, and the audit events recording it. No events means nothing
// changes.
type Change struct {
	Application
	// SealedKey, when not nil, replaces the stored sealed key.
	SealedKey *string
	// Events are written in order in the transaction. A new sealed key is
	// recorded as set by the first event's actor.
	Events []audit.Event
}

// Store keeps the applications (the bank_applications table of migration 0037)
// and their sealed keys (integration_secrets).
type Store interface {
	// List returns every row, ordered by name.
	List(ctx context.Context) ([]Stored, error)
	// Get returns the row named name, or [resource.ErrNotFound].
	Get(ctx context.Context, name string) (Stored, error)
	// Create inserts the row (its ID, version 1 and times are set by the
	// service and the store), its sealed key and the events in one
	// transaction. ErrNameTaken when the name exists.
	Create(ctx context.Context, app Application, sealedKey string, events []audit.Event) (Stored, error)
	// GetByID returns the row with the identifier id, or [resource.ErrNotFound].
	GetByID(ctx context.Context, id string) (Stored, error)
	// ConnectionsDiffering counts the bank connections that record the
	// application's name with another mode or environment than the
	// application's (the adoption check of C-S7-name-adoption).
	ConnectionsDiffering(ctx context.Context, app Application) (int, error)
	// ConnectionsRecording counts the bank connections that record the name.
	ConnectionsRecording(ctx context.Context, name string) (int, error)
	// DeleteByID is Delete addressed by identifier, for a row whose name a
	// configured slot holds (with the slot's mode and environment). The
	// connections of that name belong to the slot, except those that record
	// the row's mode and environment and not the slot's: they are the row's
	// own and refuse the delete (ErrInUse). When the row and the slot share
	// mode and environment, ownership is ambiguous and the delete goes
	// through. decide must confirm the row is still shadowed.
	DeleteByID(ctx context.Context, id string, expected int64, slotMode banking.Mode, slotEnv banking.Environment, decide func(cur Stored) ([]audit.Event, error)) error
	// Update runs decide with the current row inside one write transaction,
	// after checking that its version is expected (a
	// *resource.VersionConflictError otherwise). connections is how many bank
	// connections record the application. decide returns the change; the
	// store applies it, bumps the version and writes the events in the same
	// transaction.
	Update(ctx context.Context, name string, expected int64, decide func(cur Stored, connections int) (Change, error)) (Stored, error)
	// Delete removes the row and its sealed key, and writes the events, when
	// no connection records the application (ErrInUse) and the version is
	// expected. decide may refuse; its events are written.
	Delete(ctx context.Context, name string, expected int64, decide func(cur Stored) ([]audit.Event, error)) error
}
