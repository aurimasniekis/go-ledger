// Package bankapps is the service behind the bank-application routes
// (ADR-0066 point 8, task S7): it validates a write, seals the private key,
// keeps the stored applications beside the two the configuration can define,
// and tells the adapter registry to rebuild after a commit. Persistence is
// internal/store/bankapps; HTTP is internal/httpapi.
package bankapps

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	dom "github.com/aurimasniekis/go-ledger/internal/domain/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
)

// Source says where an application comes from.
const (
	SourceConfig = "config"
	SourceAPI    = "api"
)

// Key states, as the settings groups report a secret: ok, or unreadable when
// the stored key does not open with the configured key-encryption key.
const (
	KeyOK         = "ok"
	KeyUnreadable = "unreadable"
)

// Apply states and codes of an application in the adapter registry (ADR-0066
// point 17).
const (
	StateApplied = "applied"
	StateFailed  = "failed"

	CodeRebuildFailed    = "adapter_rebuild_failed"
	CodeSecretUnreadable = "secret_unreadable"
	CodeNameConflict     = "name_conflict"
	// CodeAdoptionRefused: the application's name is recorded by bank
	// connections made with another mode or environment, so it is not built
	// and does not take them (C-S7c-shadow).
	CodeAdoptionRefused = "adoption_refused"
)

// maxKeyBytes bounds a private key written through the API: a PEM RSA key is
// a few kilobytes.
const maxKeyBytes = 64 << 10

var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// Errors a write reports besides the settings registry's validation and pin
// errors.
var (
	// ErrConfiguredName: a stored application cannot take the name of one the
	// configuration defines (409 conflict).
	ErrConfiguredName = errors.New("bankapps: this name belongs to an application defined in the configuration")
)

// Configured is an application the configuration defines (one of the two
// slots). It is read-only through the API.
type Configured struct {
	Name        string
	Mode        banking.Mode
	Environment banking.Environment
	// Key is the configuration key of the slot ("banking.enable_banking.app")
	// and Layer the configuration layer that enables it.
	Key, Layer      string
	PublicKeySHA256 string
}

// ApplyState is what an application's adapter is: applied (built, or nothing
// to build while it is disabled) or failed with a code. It never carries a
// value.
type ApplyState struct {
	State string
	Code  string
	At    time.Time
}

// Applier is the adapter registry. Reload rebuilds the adapters from the
// configuration and the stored applications; Status reports one application.
type Applier interface {
	Reload(ctx context.Context) error
	Status(name string) ApplyState
}

// View is an application as the API shows it. Configured ones have no ID,
// version or times and no application id.
type View struct {
	Source          string
	ID              string
	Name            string
	Provider        string
	Mode            banking.Mode
	Environment     banking.Environment
	AppID           string
	BaseURL         string
	Enabled         bool
	PublicKeySHA256 string
	KeySet          bool
	KeySetAt        time.Time
	KeyState        string
	Version         int64
	CreatedAt       time.Time
	UpdatedAt       time.Time
	Capabilities    banking.Capabilities
	Apply           ApplyState
}

// Runtime is an enabled stored application with its opened key, for building
// its adapter. Code is not empty when the key did not open.
type Runtime struct {
	dom.Application
	PrivateKey string
	Code       string
	// Refused is set when bank connections record the name with another mode
	// or environment: the registry must not build the application, which
	// would silently take them over (C-S7c-shadow). It is checked on every
	// rebuild, so an application that was shadowed by a configured slot gets
	// the same adoption check as a created or renamed one once the slot is
	// gone.
	Refused bool
	// Connections is how many bank connections record the name. With the
	// name free of a configured slot, an application that is built takes
	// them over, which the rebuild logs (C-S7d).
	Connections int
}

// Options configure a Service.
type Options struct {
	Store dom.Store
	// KEK is the key-encryption key that seals the private keys.
	KEK string
	// Configured lists the applications the configuration defines.
	Configured []Configured
	// Redact registers an opened or written key with the log redactor.
	Redact func(...string)
	Now    func() time.Time
	NewID  func() string
}

// Service is the bank-application service.
type Service struct {
	store      dom.Store
	kek        string
	configured []Configured
	redact     func(...string)
	newID      func() string

	mu      sync.Mutex
	sealer  auth.Sealer
	applier Applier
}

// New returns a Service.
func New(o Options) *Service {
	s := &Service{store: o.Store, kek: o.KEK, configured: slices.Clone(o.Configured), redact: o.Redact, newID: o.NewID}
	if s.redact == nil {
		s.redact = func(...string) {}
	}
	if s.newID == nil {
		s.newID = resource.NewID
	}
	return s
}

// SetApplier connects the adapter registry. Without one every application
// shows as applied.
func (s *Service) SetApplier(a Applier) {
	s.mu.Lock()
	s.applier = a
	s.mu.Unlock()
}

func (s *Service) getApplier() Applier {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.applier
}

func (s *Service) sealerFor() (auth.Sealer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sealer == nil {
		sl, err := auth.NewKEKSealer(s.kek, reg.SecretPurpose(reg.OwnerBankApplication))
		if err != nil {
			return nil, err
		}
		s.sealer = sl
	}
	return s.sealer, nil
}

func keyRef(id string) reg.SecretRef {
	return reg.SecretRef{OwnerType: reg.OwnerBankApplication, OwnerKey: id, Name: dom.SecretName}
}

// open opens a stored key; ok is false when it does not open.
func (s *Service) open(id, sealed string) (string, bool) {
	sl, err := s.sealerFor()
	if err != nil {
		return "", false
	}
	pt, err := sl.Open(sealed, keyRef(id).AAD())
	if err != nil {
		return "", false
	}
	s.redactKey(string(pt))
	return string(pt), true
}

// redactKey registers a key with the log redactor, whole and as its base64
// body, so a log line holding either is masked.
func (s *Service) redactKey(pem string) {
	s.redact(pem)
	var body []string
	for _, l := range strings.Split(pem, "\n") {
		if l = strings.TrimSpace(l); l != "" && !strings.HasPrefix(l, "-----") {
			body = append(body, l)
		}
	}
	if len(body) > 0 {
		s.redact(strings.Join(body, ""))
	}
}

func (s *Service) apply(name string) ApplyState {
	if a := s.getApplier(); a != nil {
		return a.Status(name)
	}
	return ApplyState{State: StateApplied}
}

func (s *Service) configuredNamed(name string) (Configured, bool) {
	for _, c := range s.configured {
		if c.Name == name {
			return c, true
		}
	}
	return Configured{}, false
}

func (s *Service) viewOfConfigured(c Configured) View {
	return View{Source: SourceConfig, Name: c.Name, Provider: dom.ProviderEnableBanking, Mode: c.Mode, Environment: c.Environment, Enabled: true,
		PublicKeySHA256: c.PublicKeySHA256, KeySet: true, KeyState: KeyOK,
		Capabilities: enablebanking.CapabilitiesFor(c.Name, c.Mode, c.Environment),
		// The registry's status is keyed by name and describes a stored
		// application; a shadowed one must not make its slot look failed.
		Apply: ApplyState{State: StateApplied}}
}

func (s *Service) viewOf(st dom.Stored) View {
	v := View{Source: SourceAPI, ID: st.ID, Name: st.Name, Provider: st.Provider, Mode: st.Mode, Environment: st.Environment, AppID: st.AppID,
		BaseURL: st.BaseURL, Enabled: st.Enabled, PublicKeySHA256: st.PublicKeySHA256, Version: st.Version, CreatedAt: st.CreatedAt, UpdatedAt: st.UpdatedAt,
		Capabilities: enablebanking.CapabilitiesFor(st.Name, st.Mode, st.Environment), Apply: s.apply(st.Name)}
	if st.SealedKey != "" {
		v.KeySet, v.KeySetAt, v.KeyState = true, st.KeySetAt, KeyOK
		if _, ok := s.open(st.ID, st.SealedKey); !ok {
			v.KeyState = KeyUnreadable
		}
	}
	return v
}

// List returns every application, configured and stored, disabled ones
// included, ordered by name.
func (s *Service) List(ctx context.Context) ([]View, error) {
	rows, err := s.store.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]View, 0, len(rows)+len(s.configured))
	for _, c := range s.configured {
		out = append(out, s.viewOfConfigured(c))
	}
	for _, r := range rows {
		out = append(out, s.viewOf(r))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// Get returns the application named name, or the stored one with the
// identifier name (the only way to reach a stored row whose name a configured
// slot holds), or [resource.ErrNotFound].
func (s *Service) Get(ctx context.Context, name string) (View, error) {
	if resource.ValidID(name) {
		st, err := s.store.GetByID(ctx, name)
		if err != nil {
			return View{}, err
		}
		return s.viewOf(st), nil
	}
	if c, ok := s.configuredNamed(name); ok {
		return s.viewOfConfigured(c), nil
	}
	st, err := s.store.Get(ctx, name)
	if err != nil {
		return View{}, err
	}
	return s.viewOf(st), nil
}

// Runtime returns the enabled stored applications with their opened keys, for
// the adapter registry. A key that does not open is reported in Code, never
// skipped silently, and never replaced by another source.
func (s *Service) Runtime(ctx context.Context) ([]Runtime, error) {
	rows, err := s.store.List(ctx)
	if err != nil {
		return nil, err
	}
	var out []Runtime
	for _, r := range rows {
		if !r.Enabled {
			continue
		}
		rt := Runtime{Application: r.Application}
		if key, ok := s.open(r.ID, r.SealedKey); ok {
			rt.PrivateKey = key
		} else {
			rt.Code = CodeSecretUnreadable
		}
		n, err := s.store.ConnectionsDiffering(ctx, r.Application)
		if err != nil {
			return nil, err
		}
		rt.Refused = n > 0
		if rt.Connections, err = s.store.ConnectionsRecording(ctx, r.Name); err != nil {
			return nil, err
		}
		out = append(out, rt)
	}
	return out, nil
}

// Create is the input of a new application.
type Create struct {
	Name, Mode, Environment, AppID string
	// BaseURL is optional; empty means the shared address.
	BaseURL string
	// Enabled defaults to true when nil.
	Enabled    *bool
	PrivateKey string
}

func fieldErr(f []reg.FieldError) error {
	if len(f) == 0 {
		return nil
	}
	return &reg.ValidationError{Fields: f}
}

// checkKey parses a private key and returns its fingerprint. Its errors never
// carry key material.
func checkKey(pem string) (string, *reg.FieldError) {
	if len(pem) > maxKeyBytes {
		return "", &reg.FieldError{Field: "private_key", Message: "is too large"}
	}
	k, err := enablebanking.ParsePrivateKey([]byte(pem))
	if err != nil {
		return "", &reg.FieldError{Field: "private_key", Message: "must be a PEM-encoded RSA private key of at least 2048 bits (PKCS#8 or PKCS#1)"}
	}
	return enablebanking.PublicKeySHA256(k), nil
}

func checkName(name string) *reg.FieldError {
	if !namePattern.MatchString(name) {
		return &reg.FieldError{Field: "name", Message: "must be 1 to 64 lower-case letters, digits, '-' or '_'"}
	}
	if resource.ValidID(name) {
		// Get, patch and delete read this form as an identifier (C-S7d).
		return &reg.FieldError{Field: "name", Message: "must not look like an identifier (26 digits starting 0 to 7)"}
	}
	return nil
}

func checkMode(mode string) *reg.FieldError {
	if !banking.Mode(mode).Valid() {
		return &reg.FieldError{Field: "mode", Message: "must be app (an unrestricted production application) or developer (a restricted one); neither is the sandbox"}
	}
	return nil
}

func checkEnvironment(env string) *reg.FieldError {
	if !banking.Environment(env).Valid() {
		return &reg.FieldError{Field: "environment", Message: "must be production or sandbox"}
	}
	return nil
}

func checkAppID(id string) *reg.FieldError {
	if !enablebanking.ValidAppID(id) {
		return &reg.FieldError{Field: "app_id", Message: "must be the application id (a UUID) from the Enable Banking Control Panel"}
	}
	return nil
}

func checkBaseURL(u string) *reg.FieldError {
	if !config.ValidEnableBankingBaseURL(u) {
		return &reg.FieldError{Field: "base_url", Message: config.EnableBankingBaseURLRule}
	}
	return nil
}

func collect(fs ...*reg.FieldError) []reg.FieldError {
	var out []reg.FieldError
	for _, f := range fs {
		if f != nil {
			out = append(out, *f)
		}
	}
	return out
}

func (s *Service) seal(id, pem string) (string, error) {
	sl, err := s.sealerFor()
	if err != nil {
		return "", err
	}
	return sl.Seal([]byte(pem), keyRef(id).AAD())
}

func secretEvent(a audit.Action, by audit.Actor, name string) audit.Event {
	return audit.Event{Action: a, Actor: by, TargetType: dom.TargetType,
		Details: map[string]string{"owner_type": reg.OwnerBankApplication, "owner": name, "secret": dom.SecretName}}
}

// reload tells the adapter registry about a committed change. A failure is
// not a failure of the write (ADR-0066 point 17): the application's apply
// state shows it.
func (s *Service) reload(ctx context.Context) {
	if a := s.getApplier(); a != nil {
		_ = a.Reload(ctx)
	}
}

// Create adds an application. The write is committed before the adapters are
// rebuilt; the returned view's Apply says whether the rebuild worked.
func (s *Service) Create(ctx context.Context, by audit.Actor, in Create) (View, error) {
	if in.Environment == "" {
		in.Environment = string(banking.EnvironmentProduction)
	}
	fs := collect(checkName(in.Name), checkMode(in.Mode), checkEnvironment(in.Environment), checkAppID(in.AppID))
	if in.BaseURL != "" {
		fs = append(fs, collect(checkBaseURL(in.BaseURL))...)
	}
	if in.PrivateKey == "" {
		fs = append(fs, reg.FieldError{Field: "private_key", Message: "is required"})
	}
	var fp string
	if in.PrivateKey != "" {
		var f *reg.FieldError
		if fp, f = checkKey(in.PrivateKey); f != nil {
			fs = append(fs, *f)
		}
	}
	if err := fieldErr(fs); err != nil {
		return View{}, err
	}
	if _, ok := s.configuredNamed(in.Name); ok {
		return View{}, ErrConfiguredName
	}
	app := dom.Application{ID: s.newID(), Name: in.Name, Provider: dom.ProviderEnableBanking, Mode: banking.Mode(in.Mode), Environment: banking.Environment(in.Environment),
		AppID: in.AppID, BaseURL: in.BaseURL, Enabled: in.Enabled == nil || *in.Enabled, PublicKeySHA256: fp}
	sealed, err := s.seal(app.ID, in.PrivateKey)
	if err != nil {
		return View{}, err
	}
	st, err := s.store.Create(ctx, app, sealed, []audit.Event{
		{Action: dom.ActionCreated, Actor: by, TargetType: dom.TargetType, TargetID: app.ID,
			Details: map[string]string{"name": app.Name, "mode": string(app.Mode), "environment": string(app.Environment)}},
		secretEvent(audit.IntegrationSecretSet, by, app.Name),
	})
	if err != nil {
		return View{}, err
	}
	s.redactKey(in.PrivateKey)
	s.reload(ctx)
	return s.viewOf(st), nil
}

// Patch is a merge patch of an application: only the members that are set.
type Patch struct {
	Name, Mode, Environment, AppID *string
	// BaseURL sets the address; ClearBaseURL removes it (null in the patch),
	// so the application uses the shared address again.
	BaseURL      *string
	ClearBaseURL bool
	Enabled      *bool
	PrivateKey   *string
}

// pinned is the error of a write to an application the configuration defines.
func pinned(c Configured) error {
	return &reg.PinnedError{Keys: []reg.PinnedKey{{Key: c.Key, Layer: c.Layer}}}
}

// inUse reports that a connection records the application and field cannot
// change.
func inUse(field string) error {
	return fmt.Errorf("%w: %s cannot change while a connection records this application; disable the application instead", dom.ErrInUse, field)
}

// Update changes the application named name, which must still have version
// expected.
func (s *Service) Update(ctx context.Context, by audit.Actor, name string, expected int64, p Patch) (View, error) {
	if resource.ValidID(name) {
		st, err := s.store.GetByID(ctx, name)
		if err != nil {
			return View{}, err
		}
		if c, ok := s.configuredNamed(st.Name); ok {
			return s.disableShadowed(ctx, by, st, c, expected, p)
		}
		name = st.Name
	} else if c, ok := s.configuredNamed(name); ok {
		return View{}, pinned(c)
	}
	var fs []*reg.FieldError
	if p.Name != nil {
		fs = append(fs, checkName(*p.Name))
	}
	if p.Mode != nil {
		fs = append(fs, checkMode(*p.Mode))
	}
	if p.Environment != nil {
		fs = append(fs, checkEnvironment(*p.Environment))
	}
	if p.AppID != nil {
		fs = append(fs, checkAppID(*p.AppID))
	}
	if p.BaseURL != nil {
		fs = append(fs, checkBaseURL(*p.BaseURL))
	}
	var fp string
	if p.PrivateKey != nil {
		var f *reg.FieldError
		if fp, f = checkKey(*p.PrivateKey); f != nil {
			fs = append(fs, f)
		}
	}
	if err := fieldErr(collect(fs...)); err != nil {
		return View{}, err
	}
	if p.Name != nil {
		if _, ok := s.configuredNamed(*p.Name); ok {
			return View{}, ErrConfiguredName
		}
	}
	var newSealed *string
	st, err := s.store.Update(ctx, name, expected, func(cur dom.Stored, connections int) (dom.Change, error) {
		next := cur.Application
		var fields []string
		set := func(field string, changed bool, apply func()) error {
			if !changed {
				return nil
			}
			if connections > 0 && (field == "name" || field == "mode" || field == "environment" || field == "app_id") {
				return inUse(field)
			}
			apply()
			fields = append(fields, field)
			return nil
		}
		steps := []func() error{
			func() error {
				return set("name", p.Name != nil && *p.Name != cur.Name, func() { next.Name = *p.Name })
			},
			func() error {
				return set("mode", p.Mode != nil && banking.Mode(*p.Mode) != cur.Mode, func() { next.Mode = banking.Mode(*p.Mode) })
			},
			func() error {
				return set("environment", p.Environment != nil && banking.Environment(*p.Environment) != cur.Environment, func() { next.Environment = banking.Environment(*p.Environment) })
			},
			func() error {
				return set("app_id", p.AppID != nil && *p.AppID != cur.AppID, func() { next.AppID = *p.AppID })
			},
			func() error {
				return set("base_url", p.BaseURL != nil && *p.BaseURL != cur.BaseURL || p.ClearBaseURL && cur.BaseURL != "", func() {
					next.BaseURL = ""
					if p.BaseURL != nil {
						next.BaseURL = *p.BaseURL
					}
				})
			},
			func() error {
				return set("enabled", p.Enabled != nil && *p.Enabled != cur.Enabled, func() { next.Enabled = *p.Enabled })
			},
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return dom.Change{}, err
			}
		}
		keyChanged := p.PrivateKey != nil
		if keyChanged {
			sealed, err := s.seal(cur.ID, *p.PrivateKey)
			if err != nil {
				return dom.Change{}, err
			}
			newSealed = &sealed
			next.PublicKeySHA256 = fp
			fields = append(fields, "private_key")
		}
		if len(fields) == 0 {
			return dom.Change{}, nil
		}
		details := map[string]string{"name": next.Name, "mode": string(next.Mode), "fields": strings.Join(fields, ",")}
		if next.Name != cur.Name {
			details["previous_name"] = cur.Name
		}
		events := []audit.Event{{Action: dom.ActionUpdated, Actor: by, TargetType: dom.TargetType, TargetID: cur.ID, Details: details}}
		if keyChanged {
			events = append(events, secretEvent(audit.IntegrationSecretSet, by, next.Name))
		}
		return dom.Change{Application: next, SealedKey: newSealed, Events: events}, nil
	})
	if err != nil {
		return View{}, err
	}
	if p.PrivateKey != nil {
		s.redactKey(*p.PrivateKey)
	}
	s.reload(ctx)
	return s.viewOf(st), nil
}

// disableShadowed is the only change a stored application whose name a
// configured slot holds accepts (C-S7c-shadow): disabling it, addressed by its
// identifier, so it cannot be built when the slot goes. It is audited like any
// update (the field name "enabled"). Everything else stays pinned.
func (s *Service) disableShadowed(ctx context.Context, by audit.Actor, st dom.Stored, c Configured, expected int64, p Patch) (View, error) {
	only := p.Enabled != nil && !*p.Enabled && p.Name == nil && p.Mode == nil && p.Environment == nil && p.AppID == nil &&
		p.BaseURL == nil && !p.ClearBaseURL && p.PrivateKey == nil
	if !only {
		return View{}, pinned(c)
	}
	out, err := s.store.Update(ctx, st.Name, expected, func(cur dom.Stored, _ int) (dom.Change, error) {
		if cur.ID != st.ID {
			return dom.Change{}, resource.ErrNotFound
		}
		if _, ok := s.configuredNamed(cur.Name); !ok {
			return dom.Change{}, ErrChangedMeanwhile
		}
		if !cur.Enabled {
			return dom.Change{}, nil
		}
		next := cur.Application
		next.Enabled = false
		return dom.Change{Application: next, Events: []audit.Event{{Action: dom.ActionUpdated, Actor: by, TargetType: dom.TargetType, TargetID: cur.ID,
			Details: map[string]string{"name": cur.Name, "mode": string(cur.Mode), "fields": "enabled"}}}}, nil
	})
	if err != nil {
		return View{}, err
	}
	s.reload(ctx)
	return s.viewOf(out), nil
}

// ErrChangedMeanwhile: the row was renamed between the lookup and the write,
// so it is no longer shadowed; the caller reads it again (409 conflict).
var ErrChangedMeanwhile = errors.New("bankapps: the application changed while it was being written; read it again")

// Delete removes the application named name, which must still have version
// expected and be recorded by no connection. A stored application shadowed by
// a configured slot is deleted by its identifier (C-S7c-shadow); the
// connections of its name belong to the slot, so they do not block it, except
// those recording the row's mode and environment and not the slot's (the
// row's own: ErrInUse). When both share mode and environment, ownership is
// ambiguous and the delete is allowed (C-S7d).
func (s *Service) Delete(ctx context.Context, by audit.Actor, name string, expected int64) error {
	events := func(cur dom.Stored) []audit.Event {
		return []audit.Event{
			{Action: dom.ActionDeleted, Actor: by, TargetType: dom.TargetType, TargetID: cur.ID, Details: map[string]string{"name": cur.Name, "mode": string(cur.Mode)}},
			secretEvent(audit.IntegrationSecretCleared, by, cur.Name),
		}
	}
	var err error
	switch {
	case resource.ValidID(name):
		st, gerr := s.store.GetByID(ctx, name)
		if gerr != nil {
			return gerr
		}
		if slot, shadowed := s.configuredNamed(st.Name); shadowed {
			err = s.store.DeleteByID(ctx, st.ID, expected, slot.Mode, slot.Environment, func(cur dom.Stored) ([]audit.Event, error) {
				if _, ok := s.configuredNamed(cur.Name); !ok {
					return nil, ErrChangedMeanwhile
				}
				return events(cur), nil
			})
			if errors.Is(err, dom.ErrInUse) {
				// Connections record the row's mode and environment and not the slot's: they are the row's own.
				err = fmt.Errorf("%w: %w", dom.ErrNameInUse, err)
			}
		} else {
			err = s.store.Delete(ctx, st.Name, expected, func(cur dom.Stored) ([]audit.Event, error) { return events(cur), nil })
		}
	default:
		if c, ok := s.configuredNamed(name); ok {
			return pinned(c)
		}
		err = s.store.Delete(ctx, name, expected, func(cur dom.Stored) ([]audit.Event, error) { return events(cur), nil })
	}
	if err != nil {
		return err
	}
	s.reload(ctx)
	return nil
}
