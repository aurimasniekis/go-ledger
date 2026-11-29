// Package settings runs Ledger's runtime settings (ADR-0066): the immutable
// snapshot of the effective configuration, the write path that validates the
// whole would-be configuration before anything is committed, and the
// subscriptions through which components apply a change without a restart.
// The registry of groups and members and the store port live in
// internal/domain/settings; this package joins them with the configuration
// loader, which finance and store packages may not import.
package settings

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// SourceCaptured is the source of the captured reporting zone in a group's
// representation (ADR-0066 point 6a): neither the configuration nor the API
// sets the zone.
const SourceCaptured = "captured"

// Apply states of a group (ADR-0066 point 17).
const (
	// Applied: every component that consumes the group runs with its
	// current values.
	Applied = "applied"
	// Failed: a component could not rebuild after the last write; the
	// setting stays committed.
	Failed = "failed"
	// RestartRequired: the group was written, but no component applies it
	// live yet, so the new values take effect at the next start.
	RestartRequired = "restart_required"
)

// ApplyState says whether a group's values are in force. Code is a stable
// error code, never a value or an error text.
type ApplyState struct {
	State string
	Code  string
	At    time.Time
}

// ApplyCoder is an error a subscriber returns to name a stable error code for
// [ApplyState] (for example "discovery_failed"). Codes are lower-case words
// joined by underscores; anything else is reported as "apply_failed".
type ApplyCoder interface{ ApplyCode() string }

var codePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

func applyCode(err error) string {
	var c ApplyCoder
	if errors.As(err, &c) && codePattern.MatchString(c.ApplyCode()) {
		return c.ApplyCode()
	}
	return "apply_failed"
}

// Applier rebuilds a component from a new snapshot. It runs after the write
// committed; an error does not roll the setting back (ADR-0066 point 17). An
// applier must not write settings itself.
type Applier func(ctx context.Context, snap *Snapshot) error

// GroupState is one group's stored row in a snapshot.
type GroupState struct {
	Exists    bool
	Version   int64
	UpdatedAt time.Time
	Values    map[string]json.RawMessage
}

// Snapshot is an immutable view of the effective configuration and the stored
// layer. Requests keep the snapshot they started with.
type Snapshot struct {
	config  config.Config
	sources map[string]string
	groups  map[string]GroupState
	// secrets are the stored integration secrets by configuration key,
	// opened; a pinned secret's stored value is kept here but not used.
	secrets map[string]secretState
}

// secretState is one stored integration secret.
type secretState struct {
	setAt      time.Time
	unreadable bool   // the sealed value does not open with the configured KEK
	value      string // empty when unreadable; never leaves this package but through Secret
}

// SecretInfo is what may be said about a secret member (ADR-0066 point 9):
// whether it has a value, when a stored one was written, where the value
// comes from and whether a stored value is unreadable. Never the value.
type SecretInfo struct {
	Set bool
	// SetAt is when the stored value was written; zero for a value from
	// the configuration.
	SetAt time.Time
	// Source is the layer of the value: "api", "environment", "dotenv" or
	// "file"; empty when nothing is set.
	Source string
	// Unreadable: the stored value in force does not open with the
	// configured key-encryption key (ADR-0066 point 12).
	Unreadable bool
}

// SecretInfo returns what may be said about the secret with the given
// configuration key.
func (s *Snapshot) SecretInfo(key string) SecretInfo {
	src := s.sources[key]
	if config.Pinned(src) {
		return SecretInfo{Set: true, Source: config.Layer(src)}
	}
	st, ok := s.secrets[key]
	if !ok {
		return SecretInfo{}
	}
	return SecretInfo{Set: true, SetAt: st.setAt, Source: config.LayerAPI, Unreadable: st.unreadable}
}

// Secret returns the effective value of the secret with the given
// configuration key ("" when none is set). A stored value in force that does
// not open is a *settings.SecretUnreadableError: an operation that needs the
// secret fails with 409 secret_unreadable instead of falling back to another
// source (ADR-0066 point 12).
func (s *Snapshot) Secret(key string) (string, error) {
	if st, ok := s.secrets[key]; ok && st.unreadable && !config.Pinned(s.sources[key]) {
		return "", &reg.SecretUnreadableError{Key: key}
	}
	f, ok := config.FieldByPath(key)
	if !ok || !f.Secret {
		return "", fmt.Errorf("settings: %s is not a secret", key)
	}
	v, _ := f.Value(&s.config).(string)
	return v, nil
}

// Config returns a copy of the effective configuration.
func (s *Snapshot) Config() config.Config { return s.config.Clone() }

// Source returns where the key's effective value comes from, as recorded by
// the configuration loader ("default", "api", "yaml", "env LEDGER_X", ...).
func (s *Snapshot) Source(key string) string { return s.sources[key] }

// Sources returns a copy of every key's source.
func (s *Snapshot) Sources() map[string]string {
	out := make(map[string]string, len(s.sources))
	for k, v := range s.sources {
		out[k] = v
	}
	return out
}

// Group returns the stored state of a group (version 1 and Exists false when
// it has no row yet).
func (s *Snapshot) Group(name string) GroupState {
	g, ok := s.groups[name]
	if !ok {
		return GroupState{Version: 1}
	}
	// Deep copy: a caller may change the raw bytes it gets back without
	// touching the snapshot that other requests share.
	values := make(map[string]json.RawMessage, len(g.Values))
	for k, v := range g.Values {
		values[k] = bytes.Clone(v)
	}
	g.Values = values
	return g
}

// Service owns the settings snapshot and serialises writes.
type Service struct {
	base   *config.Result
	store  reg.Store
	now    func() time.Time
	kek    string
	redact func(...string)
	check  func(group string, cfg config.Config) []config.Problem

	sealMu  sync.Mutex
	sealers map[string]auth.Sealer // by owner type

	snap atomic.Pointer[Snapshot]

	captured map[string]json.RawMessage

	mu    sync.Mutex // serialises writes and their notifications
	subMu sync.Mutex
	subs  map[string][]*subscription
	apply map[string]ApplyState
	// guards check writes before they commit, by group ([Service.Guard]).
	guards map[string][]*guardEntry
}

type subscription struct{ fn Applier }

// Options carries what tests replace, and the captured layer.
type Options struct {
	// Now defaults to time.Now.
	Now func() time.Time
	// KEK is the configured key-encryption key (kek.value): integration
	// secrets are sealed with keys derived from it (ADR-0066 point 12).
	// Without it no secret opens and none can be written.
	KEK string
	// Redact registers secret values with the log and error redactor
	// (redact.Default().Add in ledger serve). Every secret opened at start or
	// written through the API passes through it before anything else.
	Redact func(...string)
	// Captured is the layer under the built-in default of a member that
	// reclassifies (ADR-0066 point 6a): the reporting zone captured at the
	// first start, by configuration key, as the JSON of the value. A member
	// whose effective configuration value is empty shows it, with source
	// "captured", and a write is judged against it.
	Captured map[string]json.RawMessage
	// CheckWrite is an extra check of the would-be configuration of a write,
	// for what only the host knows (the decision adapters built into this
	// binary). It runs for writes only, never for the stored layer at Open: a
	// stored row an older or different build accepted must not stop startup.
	// Its problems are 400 validation_failed errors, one per configuration key.
	CheckWrite func(group string, cfg config.Config) []config.Problem
}

// WriteOptions are the write-only members of a write request: never stored.
type WriteOptions struct {
	// Reclassify confirms a write that changes the effective value of a
	// member that reclassifies (the reporting zone, ADR-0066 point 6a).
	// Without it such a write is a *reg.ReclassificationError.
	Reclassify bool
	// Principal is who asks for the write, for the guards ([Service.Guard]):
	// the API passes the request's principal. Nil names nobody.
	Principal *authz.Principal
}

func writeOptions(opts []WriteOptions) WriteOptions {
	var o WriteOptions
	for _, x := range opts {
		o.Reclassify = o.Reclassify || x.Reclassify
		if x.Principal != nil {
			o.Principal = x.Principal
		}
	}
	return o
}

// maxSecretBytes bounds a secret written through the API: an Enable Banking
// private key in PEM is a few kilobytes.
const maxSecretBytes = 64 << 10

func (s *Service) sealer(ownerType string) (auth.Sealer, error) {
	s.sealMu.Lock()
	defer s.sealMu.Unlock()
	if sl, ok := s.sealers[ownerType]; ok {
		return sl, nil
	}
	sl, err := auth.NewKEKSealer(s.kek, reg.SecretPurpose(ownerType))
	if err != nil {
		return nil, err
	}
	s.sealers[ownerType] = sl
	return sl, nil
}

// open opens a sealed value; ok is false when it does not open (a different
// key-encryption key, a value bound to another row, corruption) or when no
// key-encryption key is configured.
func (s *Service) open(ref reg.SecretRef, sealed string) (string, bool) {
	sl, err := s.sealer(ref.OwnerType)
	if err != nil {
		return "", false
	}
	pt, err := sl.Open(sealed, ref.AAD())
	if err != nil {
		return "", false
	}
	return string(pt), true
}

// secretLayer is the loader's view of the stored secrets.
func secretLayer(secrets map[string]secretState) config.StoredSecrets {
	out := config.StoredSecrets{Values: map[string]string{}}
	for _, key := range sortedNames(secrets) {
		if st := secrets[key]; st.unreadable {
			out.Unreadable = append(out.Unreadable, key)
		} else {
			out.Values[key] = st.value
		}
	}
	return out
}

// Open reads the stored layer and builds the first snapshot over base, the
// configuration loaded without a stored layer. An invalid stored layer is an
// error (*config.Error, naming the stored keys), which stops startup.
func Open(ctx context.Context, base *config.Result, st reg.Store, opts Options) (*Service, error) {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	rows, err := st.Groups(ctx)
	if err != nil {
		return nil, err
	}
	if opts.Redact == nil {
		opts.Redact = func(...string) {}
	}
	s := &Service{base: base, store: st, now: opts.Now, kek: opts.KEK, redact: opts.Redact, check: opts.CheckWrite, sealers: map[string]auth.Sealer{},
		subs: map[string][]*subscription{}, apply: map[string]ApplyState{}}
	groups := map[string]GroupState{}
	secrets := map[string]secretState{}
	var problems []config.Problem
	for _, r := range rows {
		groups[r.Name] = GroupState{Exists: true, Version: r.Version, UpdatedAt: r.UpdatedAt, Values: r.Values}
		g, ok := reg.Lookup(r.Name)
		if !ok {
			continue // flatten reports it
		}
		for _, name := range sortedNames(r.Secrets) {
			m, ok := g.Member(name)
			if !ok || !m.Secret {
				problems = append(problems, config.Problem{Source: config.LayerAPI, Key: r.Name + "." + name, Msg: "stored secret is not a secret of its group"})
				continue
			}
			ss := secretState{setAt: r.Secrets[name].SetAt}
			if v, ok := s.open(g.SecretRef(name), r.Secrets[name].Sealed); ok {
				s.redact(v)
				ss.value = v
			} else {
				ss.unreadable = true
			}
			secrets[m.Key] = ss
		}
	}
	flat, err := flatten(groups)
	if err != nil {
		return nil, err
	}
	if len(problems) > 0 {
		return nil, &config.Error{Problems: problems}
	}
	res, err := base.WithStoredLayer(flat, secretLayer(secrets))
	if err != nil {
		return nil, err
	}
	captured := make(map[string]json.RawMessage, len(opts.Captured))
	for k, v := range opts.Captured {
		if len(v) > 0 {
			captured[k] = bytes.Clone(v)
		}
	}
	s.captured = captured
	snap := &Snapshot{config: res.Config, sources: res.Sources, groups: groups, secrets: secrets}
	s.snap.Store(snap)
	// An unreadable secret in force does not stop startup (the person can
	// replace it through the API), but its group reports it.
	for _, key := range sortedNames(secrets) {
		if g, _, ok := reg.GroupOfKey(key); ok && snap.SecretInfo(key).Unreadable {
			s.apply[g.Name] = ApplyState{State: Failed, Code: CodeSecretUnreadable, At: s.now().UTC()}
		}
	}
	return s, nil
}

func groupStates(rows []reg.Stored) map[string]GroupState {
	groups := map[string]GroupState{}
	for _, r := range rows {
		groups[r.Name] = GroupState{Exists: true, Version: r.Version, UpdatedAt: r.UpdatedAt, Values: r.Values}
	}
	return groups
}

// Effective returns the configuration that results from applying the stored
// rows over base, validated like startup (an invalid stored layer is a
// *config.Error naming the stored keys). It reads nothing and changes
// nothing: the host commands and "ledger config check" use it to judge a
// stored layer without opening a service. Stored secrets are opened with the
// configured key-encryption key, as startup does.
func Effective(base *config.Result, rows []reg.Stored) (*config.Result, error) {
	flat, err := flatten(groupStates(rows))
	if err != nil {
		return nil, err
	}
	return base.WithStoredLayer(flat, secretLayer(openStored(base, rows)))
}

// CodeSecretUnreadable is the apply-state code of a group whose stored secret
// does not open with the configured key-encryption key.
const CodeSecretUnreadable = "secret_unreadable"

// flatten turns the stored rows into the loader's stored layer, keyed by
// configuration key. A row or member the registry does not know is an error.
func flatten(groups map[string]GroupState) (map[string]json.RawMessage, error) {
	flat := map[string]json.RawMessage{}
	var problems []config.Problem
	for _, name := range sortedNames(groups) {
		g, ok := reg.Lookup(name)
		if !ok && len(groups[name].Values) == 0 {
			continue // a reset left an empty row of a group this build no longer has
		}
		if !ok {
			problems = append(problems, config.Problem{Source: config.LayerAPI, Key: name, Msg: "stored settings group is unknown"})
			continue
		}
		for _, member := range sortedNames(groups[name].Values) {
			m, ok := g.Member(member)
			if !ok || m.Secret {
				problems = append(problems, config.Problem{Source: config.LayerAPI, Key: name + "." + member, Msg: "stored setting is not a member of its group"})
				continue
			}
			flat[m.Key] = groups[name].Values[member]
		}
	}
	if len(problems) > 0 {
		return nil, &config.Error{Problems: problems}
	}
	return flat, nil
}

func sortedNames[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Snapshot returns the current snapshot.
func (s *Service) Snapshot() *Snapshot { return s.snap.Load() }

// Subscribe registers fn for changes of the named groups. It returns a
// function that removes the subscription. fn runs after a write to one of the
// groups commits, with the new snapshot, one write at a time.
func (s *Service) Subscribe(fn Applier, groups ...string) (cancel func()) {
	sub := &subscription{fn: fn}
	s.subMu.Lock()
	defer s.subMu.Unlock()
	for _, g := range groups {
		if _, ok := reg.Lookup(g); !ok {
			panic("settings: Subscribe to unknown group " + g)
		}
		s.subs[g] = append(s.subs[g], sub)
	}
	return func() {
		s.subMu.Lock()
		defer s.subMu.Unlock()
		for _, g := range groups {
			s.subs[g] = slices.DeleteFunc(s.subs[g], func(x *subscription) bool { return x == sub })
		}
	}
}

// ApplyState returns a group's apply state. A group nobody wrote since the
// start is applied: every component was built from it.
func (s *Service) ApplyState(group string) ApplyState {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	if st, ok := s.apply[group]; ok {
		return st
	}
	return ApplyState{State: Applied}
}

// MarkFailed records that a component could not be built from a group at
// startup (the group's stored value is kept), so its apply state reads failed
// with code until the next write to the group. It carries no value.
func (s *Service) MarkFailed(group, code string) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	s.apply[group] = ApplyState{State: Failed, Code: code, At: s.now().UTC()}
}

// Update applies a merge patch to a group: each member is set to its value, or
// removed from the stored layer with JSON null (falling back to the
// configuration or the default). expected is the version the caller read
// (If-Match). The whole would-be configuration is validated before anything
// is committed; an empty patch, or one that changes nothing, keeps the
// version and records nothing. A write that changes the effective reporting
// zone needs [WriteOptions.Reclassify] (ADR-0066 point 6a).
func (s *Service) Update(ctx context.Context, actor audit.Actor, group string, expected int64, patch map[string]json.RawMessage, opts ...WriteOptions) (*Snapshot, error) {
	g, ok := reg.Lookup(group)
	if !ok {
		return nil, reg.ErrUnknownGroup
	}
	snap := s.Snapshot()
	normal := map[string]json.RawMessage{}
	secrets := map[string]*string{}
	var fes []reg.FieldError
	var pinned []reg.PinnedKey
	for _, name := range sortedNames(patch) {
		m, ok := g.Member(name)
		if !ok {
			fes = append(fes, reg.FieldError{Field: name, Message: "no such setting in group " + g.Name})
			continue
		}
		raw := bytes.TrimSpace(patch[name])
		switch {
		case m.Secret && string(raw) == "null":
			secrets[name] = nil
		case m.Secret:
			v, msg := secretValue(raw)
			if msg != "" {
				fes = append(fes, reg.FieldError{Field: m.Key, Message: msg})
				continue
			}
			s.redact(v) // before anything could log or echo it
			secrets[name] = &v
		case string(raw) == "null":
			normal[name] = nil
		default:
			v, err := config.NormalizeStored(m.Key, raw)
			if err != nil {
				fes = append(fes, reg.FieldError{Field: m.Key, Message: err.Error()})
				continue
			}
			normal[name] = v
		}
		if src := snap.Source(m.Key); config.Pinned(src) {
			pinned = append(pinned, reg.PinnedKey{Key: m.Key, Layer: config.Layer(src)})
		}
	}
	if len(fes) > 0 {
		return nil, &reg.ValidationError{Fields: fes}
	}
	if len(pinned) > 0 {
		return nil, &reg.PinnedError{Keys: pinned}
	}
	return s.write(ctx, actor, g, expected, updateAction(g), writeOptions(opts), func(cur reg.Stored) (map[string]json.RawMessage, map[string]*string, error) {
		next := cloneValues(cur.Values)
		for name, v := range normal {
			if v == nil {
				delete(next, name)
			} else {
				next[name] = v
			}
		}
		return next, secrets, nil
	})
}

// secretValue reads a secret from a patch: a non-empty JSON string. The
// message never repeats what was sent.
func secretValue(raw json.RawMessage) (string, string) {
	var v string
	if err := json.Unmarshal(raw, &v); err != nil {
		return "", "expected a string (the secret) or null to clear it"
	}
	switch {
	case v == "":
		return "", "must not be empty; write null to clear the stored secret"
	case len(v) > maxSecretBytes:
		return "", "is longer than 64 KiB"
	}
	return v, ""
}

// Reset removes every unpinned member and every unpinned stored secret from
// the stored layer, so each falls back to its default (the DELETE of a
// settings resource). Stored values of pinned members are kept (ADR-0066 point
// 6). A group without a row changes nothing and keeps version 1. A reset
// that removes an API reporting zone differing from the captured one needs
// [WriteOptions.Reclassify].
func (s *Service) Reset(ctx context.Context, actor audit.Actor, group string, expected int64, opts ...WriteOptions) (*Snapshot, error) {
	return s.ResetChecked(ctx, actor, group, expected, nil, opts...)
}

// ResetChecked is [Service.Reset] that first calls check, inside the write
// transaction, with the members the reset would remove from the stored state
// as it is then. An error from check refuses the reset with nothing changed.
// The API uses it for the sensitive-write gate (ADR-0066 point 19): a reset
// that removes a stored sensitive member or secret is a sensitive write.
func (s *Service) ResetChecked(ctx context.Context, actor audit.Actor, group string, expected int64, check func(removed []reg.Member) error, opts ...WriteOptions) (*Snapshot, error) {
	g, ok := reg.Lookup(group)
	if !ok {
		return nil, reg.ErrUnknownGroup
	}
	snap := s.Snapshot()
	return s.write(ctx, actor, g, expected, reg.ActionReset, writeOptions(opts), func(cur reg.Stored) (map[string]json.RawMessage, map[string]*string, error) {
		next := map[string]json.RawMessage{}
		var removed []reg.Member
		for _, name := range sortedNames(cur.Values) {
			m, ok := g.Member(name)
			if ok && config.Pinned(snap.Source(m.Key)) {
				next[name] = cur.Values[name]
				continue
			}
			if ok {
				removed = append(removed, m)
			}
		}
		drop := map[string]*string{}
		for _, name := range sortedNames(cur.Secrets) {
			if m, ok := g.Member(name); ok && !config.Pinned(snap.Source(m.Key)) {
				drop[name] = nil
				removed = append(removed, m)
			}
		}
		if check != nil && len(removed) > 0 {
			if err := check(removed); err != nil {
				return nil, nil, err
			}
		}
		return next, drop, nil
	})
}

func cloneValues(m map[string]json.RawMessage) map[string]json.RawMessage {
	out := make(map[string]json.RawMessage, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// changedMembers lists, sorted, the members whose stored value differs.
func changedMembers(a, b map[string]json.RawMessage) []string {
	var out []string
	for k, v := range a {
		if w, ok := b[k]; !ok || !bytes.Equal(v, w) {
			out = append(out, k)
		}
	}
	for k := range b {
		if _, ok := a[k]; !ok {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

// plan decides a write from the group's current stored state: its next stored
// values, and the secrets to set (a value) or clear (nil).
type plan func(cur reg.Stored) (map[string]json.RawMessage, map[string]*string, error)

// WriteContext is what a write guard sees ([Service.Guard]): the group, who
// asked, and the effective configuration before and after the write. The
// configurations hold secret values: a guard must never log, return or echo
// them.
type WriteContext struct {
	Group string
	Actor audit.Actor
	// Principal is who asked for the write ([WriteOptions.Principal]); the
	// zero principal when the caller named none.
	Principal authz.Principal
	// Before is the configuration in force, After the one the write would put
	// in force.
	Before, After *config.Config
	// Unreadable lists the secret keys whose stored value does not open:
	// After has no value for them.
	Unreadable []string
	// Changed lists the configuration keys of the members the write changes in
	// the stored layer, secrets included (setting a secret is always a
	// change). A pinned member can be in it without changing After.
	Changed []string
	// InTx is false for the first call, before the write transaction opens,
	// and true for the second, inside it, just before the commit: a guard
	// re-checks there whatever another writer could have changed in between
	// (it must not wait on the network then: SQLite's single writer waits
	// with it). Both calls see the same configurations.
	InTx bool
}

// Guard is a check a write must pass before it commits, beyond validation:
// for example that a write leaving password sign-in disabled leaves a usable
// single sign-on (ADR-0066 point 19a). It runs only for a write that changes
// something, with the service's writes held: once before the write
// transaction opens (it may take a network round trip), and once more inside
// it (WriteContext.InTx). An error refuses the write with nothing stored; a
// *settings.ValidationError is a 400, a *settings.RefusalError a 409 with its
// own code.
type Guard func(ctx context.Context, w WriteContext) error

type guardEntry struct{ fn Guard }

// Guard registers fn for writes to the named groups. It returns a function
// that removes it.
func (s *Service) Guard(fn Guard, groups ...string) (cancel func()) {
	e := &guardEntry{fn: fn}
	s.subMu.Lock()
	defer s.subMu.Unlock()
	if s.guards == nil {
		s.guards = map[string][]*guardEntry{}
	}
	for _, g := range groups {
		if _, ok := reg.Lookup(g); !ok {
			panic("settings: Guard for unknown group " + g)
		}
		s.guards[g] = append(s.guards[g], e)
	}
	return func() {
		s.subMu.Lock()
		defer s.subMu.Unlock()
		for _, g := range groups {
			s.guards[g] = slices.DeleteFunc(s.guards[g], func(x *guardEntry) bool { return x == e })
		}
	}
}

// Exclusive runs fn with the service's writes held and the snapshot in
// force, so no settings write (its guards, commit and appliers included)
// runs at the same time. Something that must agree with a setting at the
// moment it commits (unlinking a single-sign-on identity while password
// sign-in may be turned off, ADR-0066 point 19a) runs inside it. fn must not
// write settings itself.
func (s *Service) Exclusive(fn func(snap *Snapshot) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return fn(s.Snapshot())
}

// CredentialStamp returns when the group's client credentials last changed
// through the API and which ones (the zero value when they never did): the
// usable-OIDC check asks for a sign-in after it. A store that keeps no stamps
// reports none.
func (s *Service) CredentialStamp(ctx context.Context, group string) (reg.CredentialStamp, error) {
	if st, ok := s.store.(reg.StampStore); ok {
		return st.CredentialStamp(ctx, group)
	}
	return reg.CredentialStamp{}, nil
}

func (s *Service) guardsOf(group string) []*guardEntry {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	return slices.Clone(s.guards[group])
}

// storedRow is the group's stored row as the snapshot knows it, for a dry run
// of a write: its values and which secrets are stored (not their sealed
// form, which a write never reads).
func (s *Snapshot) storedRow(g reg.Group) reg.Stored {
	st := s.Group(g.Name)
	row := reg.Stored{Name: g.Name, Exists: st.Exists, Version: st.Version, UpdatedAt: st.UpdatedAt, Values: st.Values, Secrets: map[string]reg.SealedSecret{}}
	for _, m := range g.Members {
		if ss, ok := s.secrets[m.Key]; ok && m.Secret {
			row.Secrets[m.Name] = reg.SealedSecret{SetAt: ss.setAt}
		}
	}
	return row
}

// prepared is a write decided from a group's stored state: the change for
// the store and, when anything changes, the resulting configuration and the
// stored secrets after it. result is nil when nothing changes.
type prepared struct {
	change  reg.Change
	result  *config.Result
	secrets map[string]secretState
	touched bool     // a secret was set or cleared
	keys    []string // configuration keys of the changed members and secrets
}

// prepare decides a write from the group's current stored state cur: it
// builds the would-be configuration, validates it, and seals the secrets the
// write sets.
func (s *Service) prepare(g reg.Group, before *Snapshot, cur reg.Stored, actor audit.Actor, action audit.Action, opts WriteOptions, decide plan) (prepared, error) {
	values, wanted, err := decide(cur)
	if err != nil {
		return prepared{}, err
	}
	changed := changedMembers(cur.Values, values)
	// A secret is never compared: setting one is always a change;
	// clearing one is a change only when one is stored.
	changes := map[string]*string{}
	for name, v := range wanted {
		if _, stored := cur.Secrets[name]; v != nil || stored {
			changes[name] = v
		}
	}
	if len(changed) == 0 && len(changes) == 0 {
		return prepared{change: reg.Change{Values: cur.Values}}, nil
	}
	groups := make(map[string]GroupState, len(before.groups)+1)
	for k, v := range before.groups {
		groups[k] = v
	}
	groups[g.Name] = GroupState{Values: values}
	secrets := make(map[string]secretState, len(before.secrets)+len(changes))
	for k, v := range before.secrets {
		secrets[k] = v
	}
	for name, v := range changes {
		m, _ := g.Member(name)
		if v == nil {
			delete(secrets, m.Key)
		} else {
			secrets[m.Key] = secretState{value: *v}
		}
	}
	var result *config.Result
	flat, err := flatten(groups)
	if err == nil {
		result, err = s.base.WithStoredLayer(flat, secretLayer(secrets))
	}
	if err != nil {
		return prepared{}, validationFrom(err)
	}
	if s.check != nil {
		if ps := s.check(g.Name, result.Config); len(ps) > 0 {
			return prepared{}, validationFrom(&config.Error{Problems: ps})
		}
	}
	// A write to a group whose effective configuration needs one of its
	// stored secrets that does not open cannot be applied (point 12).
	for _, p := range result.Unreadable {
		if _, ok := g.MemberByKey(p.Key); ok {
			return prepared{}, &reg.SecretUnreadableError{Key: p.Key}
		}
	}
	ch := reg.Change{Values: values}
	if len(changed) > 0 {
		ch.Events = append(ch.Events, audit.Event{Action: action, Actor: actor,
			Details: map[string]string{"group": g.Name, "fields": strings.Join(changed, ",")}})
	}
	if len(changes) > 0 {
		ch.Secrets = map[string]*string{}
	}
	for _, name := range sortedNames(changes) {
		m, _ := g.Member(name)
		ref := g.SecretRef(name)
		ev := audit.Event{Action: reg.ActionSecretCleared, Actor: actor,
			Details: map[string]string{"owner_type": ref.OwnerType, "owner": ref.OwnerKey, "secret": name}}
		if v := changes[name]; v != nil {
			sl, err := s.sealer(ref.OwnerType)
			if err != nil {
				return prepared{}, &reg.ValidationError{Fields: []reg.FieldError{{Field: m.Key,
					Message: "cannot be stored: no key-encryption key is configured (kek.value or kek.file)"}}}
			}
			sealed, err := sl.Seal([]byte(*v), ref.AAD())
			if err != nil {
				return prepared{}, err
			}
			ch.Secrets[name] = &sealed
			ev.Action = reg.ActionSecretSet
		} else {
			ch.Secrets[name] = nil
		}
		ch.Events = append(ch.Events, ev)
	}
	zoneEvents, err := s.reclassifications(g, &before.config, &result.Config, actor, opts)
	if err != nil {
		return prepared{}, err
	}
	ch.Events = append(ch.Events, zoneEvents...)
	var keys []string
	for _, name := range changed {
		if m, ok := g.Member(name); ok {
			keys = append(keys, m.Key)
		}
	}
	for _, name := range sortedNames(changes) {
		m, _ := g.Member(name)
		keys = append(keys, m.Key)
	}
	for _, k := range keys {
		if m, ok := g.MemberByKey(k); ok && m.Credential {
			ch.CredentialKeys = append(ch.CredentialKeys, k)
		}
	}
	return prepared{change: ch, result: result, secrets: secrets, touched: len(changes) > 0, keys: keys}, nil
}

func (s *Service) write(ctx context.Context, actor audit.Actor, g reg.Group, expected int64, action audit.Action, opts WriteOptions, decide plan) (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	before := s.Snapshot()
	// Guards run on a dry run from the snapshot, before the write transaction
	// opens: a guard may wait on the network, and the single writer must not
	// wait with it. Writes are serialised here, so the stored state the
	// transaction sees is the snapshot's; the transaction still checks that
	// it decides the same configuration and refuses the write otherwise.
	var checked *config.Config
	var wc WriteContext
	guards := s.guardsOf(g.Name)
	if len(guards) > 0 {
		row := before.storedRow(g)
		if row.Version != expected {
			return nil, &resource.VersionConflictError{Expected: expected, Current: row.Version}
		}
		dry, err := s.prepare(g, before, row, actor, action, opts, decide)
		if err != nil {
			return nil, err
		}
		if dry.result != nil {
			wc = WriteContext{Group: g.Name, Actor: actor, Before: &before.config, After: &dry.result.Config, Changed: dry.keys}
			if opts.Principal != nil {
				wc.Principal = *opts.Principal
			}
			for _, p := range dry.result.Unreadable {
				wc.Unreadable = append(wc.Unreadable, p.Key)
			}
			for _, e := range guards {
				if err := e.fn(ctx, wc); err != nil {
					return nil, err
				}
			}
			checked = &dry.result.Config
		}
	}
	var p prepared
	row, err := s.store.Write(ctx, g.Name, expected, func(cur reg.Stored) (reg.Change, error) {
		var err error
		if p, err = s.prepare(g, before, cur, actor, action, opts, decide); err != nil {
			return reg.Change{}, err
		}
		if checked != nil && (p.result == nil || !reflect.DeepEqual(*checked, p.result.Config)) {
			return reg.Change{}, &resource.VersionConflictError{Expected: expected, Current: cur.Version}
		}
		if checked != nil {
			// Again inside the transaction: what the guards read outside it
			// (for example a single-sign-on link) may have changed while
			// they waited on the network.
			wc.InTx = true
			for _, e := range guards {
				if err := e.fn(ctx, wc); err != nil {
					return reg.Change{}, err
				}
			}
		}
		return p.change, nil
	})
	if err != nil {
		return nil, err
	}
	result, secrets := p.result, p.secrets
	if result == nil { // nothing changed
		return before, nil
	}
	groups := make(map[string]GroupState, len(before.groups)+1)
	for k, v := range before.groups {
		groups[k] = v
	}
	groups[g.Name] = GroupState{Exists: row.Exists, Version: row.Version, UpdatedAt: row.UpdatedAt, Values: row.Values}
	for name, ss := range row.Secrets {
		if m, ok := g.Member(name); ok {
			if st, ok := secrets[m.Key]; ok {
				st.setAt = ss.SetAt
				secrets[m.Key] = st
			}
		}
	}
	after := &Snapshot{config: result.Config, sources: result.Sources, groups: groups, secrets: secrets}
	s.snap.Store(after)
	forced := map[string]bool{}
	if p.touched {
		forced[g.Name] = true
	}
	s.notify(context.WithoutCancel(ctx), before, after, forced)
	return after, nil
}

// effective returns the effective value of a member as JSON: the
// configuration's, or the captured value when the configuration's is empty
// and something is captured (ADR-0066 point 6a). captured reports the latter.
func (s *Service) effective(m reg.Member, cfg *config.Config) (raw json.RawMessage, captured bool, err error) {
	f, ok := config.FieldByPath(m.Key)
	if !ok {
		return nil, false, fmt.Errorf("settings: member %s names no configuration key", m.Key)
	}
	raw, err = config.StoredValue(f, cfg)
	if err != nil {
		return nil, false, err
	}
	if c, ok := s.captured[m.Key]; ok && string(raw) == `""` {
		return c, true, nil
	}
	return raw, false, nil
}

// reclassifications checks every member of g that reclassifies (the reporting
// zone): a write that changes its effective value needs opts.Reclassify, and
// is then audited as settings.reporting_timezone_changed (from, to) with the
// actor, in the write's transaction (ADR-0066 point 6a).
func (s *Service) reclassifications(g reg.Group, before, after *config.Config, actor audit.Actor, opts WriteOptions) ([]audit.Event, error) {
	var events []audit.Event
	for _, m := range g.Members {
		if !m.Reclassifies {
			continue
		}
		a, _, err := s.effective(m, before)
		if err != nil {
			return nil, err
		}
		b, _, err := s.effective(m, after)
		if err != nil {
			return nil, err
		}
		if bytes.Equal(a, b) {
			continue
		}
		var from, to string
		_ = json.Unmarshal(a, &from)
		_ = json.Unmarshal(b, &to)
		if !opts.Reclassify {
			return nil, &reg.ReclassificationError{Key: m.Key, Current: from, Resulting: to}
		}
		events = append(events, audit.Event{Action: audit.ReportingTimezoneChanged, Actor: actor, TargetType: reg.ReclassifyTargetType, TargetID: m.Key,
			Details: map[string]string{"from": from, "to": to}})
	}
	return events, nil
}

// validationFrom turns the loader's problems into per-field errors named by
// configuration key. The loader never puts a secret into a message.
func validationFrom(err error) error {
	var ce *config.Error
	if !errors.As(err, &ce) {
		return err
	}
	fes := make([]reg.FieldError, len(ce.Problems))
	for i, p := range ce.Problems {
		fes[i] = reg.FieldError{Field: p.Key, Message: p.Msg}
	}
	return &reg.ValidationError{Fields: fes}
}

// updateAction is the audit action of a patch of g: the keyed decision
// objects have actions of their own (ADR-0066 point 20).
func updateAction(g reg.Group) audit.Action {
	switch {
	case strings.HasPrefix(g.Name, "decision_providers."):
		return audit.DecisionProviderUpdated
	case strings.HasPrefix(g.Name, "decision_tasks."):
		return audit.DecisionTaskUpdated
	}
	return reg.ActionUpdated
}

// notify runs the appliers of every group whose effective values or sources
// changed, and records each group's apply state.
func (s *Service) notify(ctx context.Context, before, after *Snapshot, forced map[string]bool) {
	for _, g := range reg.Groups() {
		if !forced[g.Name] && !groupChanged(g, before, after) {
			continue
		}
		s.subMu.Lock()
		subs := slices.Clone(s.subs[g.Name])
		s.subMu.Unlock()
		state := ApplyState{State: Applied, At: s.now().UTC()}
		if len(subs) == 0 {
			state.State = RestartRequired
		}
		for _, sub := range subs {
			if err := sub.fn(ctx, after); err != nil {
				state = ApplyState{State: Failed, Code: applyCode(err), At: s.now().UTC()}
			}
		}
		s.subMu.Lock()
		s.apply[g.Name] = state
		s.subMu.Unlock()
	}
}

func groupChanged(g reg.Group, before, after *Snapshot) bool {
	for _, m := range g.Members {
		if before.sources[m.Key] != after.sources[m.Key] {
			return true
		}
		if m.Secret {
			continue
		}
		f, ok := config.FieldByPath(m.Key)
		if !ok {
			continue
		}
		a, errA := config.StoredValue(f, &before.config)
		b, errB := config.StoredValue(f, &after.config)
		if errA != nil || errB != nil || !bytes.Equal(a, b) {
			return true
		}
	}
	return false
}

// View is one group's representation (ADR-0066 point 9): the effective value
// of every member except secrets, with its source layer.
type View struct {
	Group     string
	Version   int64
	UpdatedAt time.Time // zero while the group has no row
	Values    map[string]any
	Sources   map[string]string
	Pinned    []string
	Apply     ApplyState
}

// View returns a group's representation from snap (the current snapshot when
// nil). A secret's value is never part of it: a secret member has a source
// and may be pinned, but no value (its companions come from
// [Snapshot.SecretInfo]).
func (s *Service) View(group string, snap *Snapshot) (View, error) {
	g, ok := reg.Lookup(group)
	if !ok {
		return View{}, reg.ErrUnknownGroup
	}
	if snap == nil {
		snap = s.Snapshot()
	}
	st := snap.Group(g.Name)
	v := View{Group: g.Name, Version: st.Version, UpdatedAt: st.UpdatedAt, Values: map[string]any{}, Sources: map[string]string{}, Apply: s.ApplyState(g.Name)}
	for _, m := range g.Members {
		if m.Secret {
			src := snap.Source(m.Key)
			v.Sources[m.Name] = config.Layer(src)
			if config.Pinned(src) {
				v.Pinned = append(v.Pinned, m.Name)
			}
			continue
		}
		f, ok := config.FieldByPath(m.Key)
		if !ok {
			return View{}, fmt.Errorf("settings: member %s names no configuration key", m.Key)
		}
		raw, err := config.StoredValue(f, &snap.config)
		if err != nil {
			return View{}, err
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber() // integers stay exact
		var val any
		if err := dec.Decode(&val); err != nil {
			return View{}, err
		}
		src := snap.Source(m.Key)
		v.Values[m.Name] = val
		v.Sources[m.Name] = config.Layer(src)
		if m.Reclassifies {
			// The captured zone is the layer under the default (point 6a).
			if c, captured, err := s.effective(m, &snap.config); err == nil && captured {
				var cv any
				if json.Unmarshal(c, &cv) == nil {
					v.Values[m.Name], v.Sources[m.Name] = cv, SourceCaptured
				}
			}
		}
		if config.Pinned(src) {
			v.Pinned = append(v.Pinned, m.Name)
		}
	}
	return v, nil
}
