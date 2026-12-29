package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

// Runtime settings routes (task S1, ADR-0066).
const (
	SettingsPath           = APIPrefix + "/settings"
	SettingsDeploymentPath = APIPrefix + "/settings/deployment"
	SettingsGroupPath      = APIPrefix + "/settings/{group}"
)

var (
	grantSettingsRead      = authz.G(authz.ResourceSettings, authz.ActionRead)
	grantSettingsWrite     = authz.G(authz.ResourceSettings, authz.ActionWrite)
	grantIntegrationsRead  = authz.G(authz.ResourceIntegrations, authz.ActionRead)
	grantIntegrationsWrite = authz.G(authz.ResourceIntegrations, authz.ActionWrite)
)

// settingsReadAccess and settingsWriteAccess guard the group routes: a caller
// needs one of the two grants to reach them, and the handler then checks the
// group's own grant (settings or integrations, ADR-0066 points 8 and 18), so
// an integrations-only token reaches pulse but not auth. Writes carry the
// sensitive-write gate by member (point 19).
var (
	settingsReadAccess  = RequiresAny(grantSettingsRead, grantIntegrationsRead)
	settingsWriteAccess = RequiresAny(grantSettingsWrite, grantIntegrationsWrite).WithSensitiveMembers(SettingsSensitiveMembers())
)

// SettingsSensitiveMembers returns, for every singleton group that has any,
// the members whose writes are sensitive (ADR-0066 point 19): the registry's
// sensitive members and every secret. The OpenAPI document lists the same map
// as x-ledger-sensitive-members of PATCH and DELETE /settings/{group}.
func SettingsSensitiveMembers() map[string][]string {
	out := map[string][]string{}
	for _, g := range reg.Groups() {
		if !g.ByName() {
			continue
		}
		for _, m := range g.Members {
			if m.Sensitive || m.Secret {
				out[g.Name] = append(out[g.Name], m.Name)
			}
		}
	}
	return out
}

// Error codes of the settings routes (ADR-0066).
const (
	// CodeSettingPinned: 409, a write names a key that a configuration layer
	// (flag, environment, .env file, YAML or a secret file) sets. The answer
	// names the keys and the layers, never a value.
	CodeSettingPinned Code = "setting_pinned"
	// CodeSecretUnreadable: 409, an integration secret stored in the database
	// does not open with the current key-encryption key, so an operation that
	// needs it cannot run (ADR-0066 point 12; raised by the sealed-secret task S2).
	CodeSecretUnreadable Code = "secret_unreadable"
	// CodeReclassificationRequired: 409, a change of the reporting time zone
	// would reclassify due dates and monthly views and the request did not
	// carry reclassify: true (ADR-0066 point 6a; raised by the reporting-group
	// task S3).
	CodeReclassificationRequired Code = "reclassification_required"
	// CodePasswordsRequiredForCredentialChange: 409, a write changes the
	// single-sign-on client credentials (client_id, client_secret,
	// redirect_url or scopes) while password sign-in is disabled: enable
	// password sign-in first. The provider cannot confirm the credentials
	// before the commit, so a wrong one could lock everyone out (ADR-0066
	// point 19a).
	CodePasswordsRequiredForCredentialChange Code = "passwords_required_for_credential_change"
)

// SettingsService is what the settings routes need from the runtime settings
// service. *settings.Service implements it. A nil service answers every route
// with 503.
type SettingsService interface {
	Snapshot() *settings.Snapshot
	View(group string, snap *settings.Snapshot) (settings.View, error)
	Update(ctx context.Context, actor audit.Actor, group string, expected int64, patch map[string]json.RawMessage, opts ...settings.WriteOptions) (*settings.Snapshot, error)
	Reset(ctx context.Context, actor audit.Actor, group string, expected int64, opts ...settings.WriteOptions) (*settings.Snapshot, error)
	ResetChecked(ctx context.Context, actor audit.Actor, group string, expected int64, check func(removed []reg.Member) error, opts ...settings.WriteOptions) (*settings.Snapshot, error)
}

// reclassifyMember is the write-only request member that confirms a change of
// the reporting zone (ADR-0066 point 6a). It is never stored and never part
// of a representation.
const reclassifyMember = "reclassify"

// reclassifies reports whether a group has a member whose change needs it.
func reclassifies(g reg.Group) bool {
	for _, m := range g.Members {
		if m.Reclassifies {
			return true
		}
	}
	return false
}

type applyStateJSON struct {
	State string     `json:"state"`
	Code  string     `json:"code,omitempty"`
	At    *time.Time `json:"at,omitempty"`
}

func toApplyStateJSON(a settings.ApplyState) applyStateJSON {
	return applyStateJSON{State: a.State, Code: a.Code, At: timePtr(a.At)}
}

type settingsListItemJSON struct {
	Group      string         `json:"group"`
	Grant      string         `json:"grant"`
	Version    int64          `json:"version"`
	UpdatedAt  *time.Time     `json:"updated_at"`
	Pinned     bool           `json:"pinned"`
	ApplyState applyStateJSON `json:"apply_state"`
}

// readOnlySettingMembers are the members every group representation carries
// besides its settings. A patch naming one is a 400.
var readOnlySettingMembers = []string{"version", "updated_at", "sources", "pinned", "apply_state"}

// effectiveFieldsMember is a decision task's read-only member: the exact fields
// that would be sent for its current provider and settings (S8f, R210). It is
// computed on every read and never stored; effective_fields_by_route adds the
// fallback routes.
const (
	effectiveFieldsMember        = "effective_fields"
	effectiveFieldsByRouteMember = "effective_fields_by_route"
	decisionTaskPrefix           = "decision_tasks."
)

// routeFieldsJSON is one route's entry of effective_fields_by_route.
type routeFieldsJSON struct {
	Route  string   `json:"route"`
	Fields []string `json:"fields"`
}

// effectiveFields computes a decision task's effective_fields (the main
// route's list) and effective_fields_by_route (the main route, then each
// fallback) from the effective configuration with decisions.SentFields, the
// function the runner builds its requests with. With no provider there is no
// route: nothing would be sent, except that explicit fields are still shown.
func effectiveFields(cfg decisions.Config, name string) ([]string, []routeFieldsJSON) {
	task := decisions.TaskName(strings.TrimPrefix(name, decisionTaskPrefix))
	tc := cfg.Tasks[task]
	strs := func(fs []decisions.Field) []string {
		out := make([]string, len(fs))
		for i, f := range fs {
			out[i] = string(f)
		}
		return out
	}
	main := []string{}
	routes := []routeFieldsJSON{}
	if tc.Provider != "" {
		main = strs(decisions.SentFields(task, tc, tc.Route, true))
		routes = append(routes, routeFieldsJSON{Route: tc.String(), Fields: main})
		for _, r := range tc.Fallback {
			routes = append(routes, routeFieldsJSON{Route: r.String(), Fields: strs(decisions.SentFields(task, tc, r, false))})
		}
	} else if tc.Fields != nil {
		main = strs(decisions.SentFields(task, tc, tc.Route, true))
	}
	return main, routes
}

// deploymentReadOnly answers a write to /settings/deployment: the view is
// read-only (ADR-0066 point 2), so the method is not allowed, and the Allow
// header says what is.
func deploymentReadOnly(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Allow", "GET")
	WriteError(w, r, MethodNotAllowed("GET"))
}

// singletonGroup returns the group /settings/{group} names: a singleton, or an
// alert kind. The other keyed objects (one decision task, one provider) have
// routes of their own (ADR-0066 point 8).
func singletonGroup(name string) (reg.Group, bool) {
	g, ok := reg.Lookup(name)
	if !ok || !g.ByName() {
		return reg.Group{}, false
	}
	return g, true
}

// secretCompanions are a secret member's read-only companions (ADR-0066 point
// 9): whether it is set, when a stored value was written, the layer it comes
// from, and whether a stored value opens (ok or unreadable, point 12). The
// value itself is never read into a response.
func secretCompanions(name string) [4]string {
	return [4]string{name + "_set", name + "_set_at", name + "_source", name + "_state"}
}

// groupJSON builds a group's representation: the effective values as
// top-level members, then the read-only members.
func groupJSON(snap *settings.Snapshot, g reg.Group, v settings.View) map[string]any {
	out := make(map[string]any, len(v.Values)+len(readOnlySettingMembers)+3)
	for k, val := range v.Values {
		out[k] = val
	}
	for _, m := range g.Members {
		if !m.Secret {
			continue
		}
		c := secretCompanions(m.Name)
		info := snap.SecretInfo(m.Key)
		out[c[0]] = info.Set
		out[c[1]] = timePtr(info.SetAt)
		if info.Set {
			out[c[2]] = info.Source
			out[c[3]] = "ok"
			if info.Unreadable {
				out[c[3]] = "unreadable"
			}
		}
	}
	pinned := v.Pinned
	if pinned == nil {
		pinned = []string{}
	}
	if strings.HasPrefix(g.Name, decisionTaskPrefix) {
		dc, _ := snap.Config().Decisions.Domain()
		out[effectiveFieldsMember], out[effectiveFieldsByRouteMember] = effectiveFields(dc, g.Name)
	}
	out["version"] = v.Version
	out["updated_at"] = timePtr(v.UpdatedAt)
	out["sources"] = v.Sources
	out["pinned"] = pinned
	out["apply_state"] = toApplyStateJSON(v.Apply)
	return out
}

// settingsError maps the settings service's errors to the API's.
func settingsError(err error) error {
	var ve *reg.ValidationError
	var pe *reg.PinnedError
	var ue *reg.SecretUnreadableError
	var re *reg.ReclassificationError
	var fe *reg.RefusalError
	switch {
	case errors.As(err, &fe):
		e := &Error{Status: http.StatusConflict, Code: Code(fe.Code), Message: fe.Message}
		for _, f := range fe.Fields {
			e.Errors = append(e.Errors, FieldDetail{Field: f.Field, Message: f.Message})
		}
		if len(e.Errors) > 0 {
			e.Field = e.Errors[0].Field
		}
		return e
	case errors.As(err, &re):
		return &Error{Status: http.StatusConflict, Code: CodeReclassificationRequired, Message: re.Error(), Field: re.Key,
			Reclassification: &Reclassification{Key: re.Key, Current: re.Current, Resulting: re.Resulting}}
	case errors.Is(err, reg.ErrUnknownGroup):
		return NotFound("no such settings group")
	case errors.As(err, &ue):
		return &Error{Status: http.StatusConflict, Code: CodeSecretUnreadable, Field: ue.Key, Message: ue.Error()}
	case errors.As(err, &ve):
		fields := make([]FieldDetail, len(ve.Fields))
		for i, f := range ve.Fields {
			fields[i] = FieldDetail{Field: f.Field, Message: f.Message}
		}
		if len(fields) == 0 {
			return Validation("", "the settings are not valid")
		}
		return ValidationFields(fields)
	case errors.As(err, &pe):
		e := &Error{Status: http.StatusConflict, Code: CodeSettingPinned, Message: pe.Error()}
		for _, k := range pe.Keys {
			e.Errors = append(e.Errors, FieldDetail{Field: k.Key, Message: "pinned by the " + k.Layer + " configuration layer"})
		}
		if len(e.Errors) > 0 {
			e.Field = e.Errors[0].Field
		}
		if len(e.Errors) < 2 {
			e.Errors = nil
		}
		return e
	}
	return err
}

type deploymentItemJSON struct {
	Key    string `json:"key"`
	Source string `json:"source"`
	// Value is present for ordinary keys. Secrets, file paths and application
	// identifiers are never shown: Set says whether they have a value.
	Value any   `json:"value,omitempty"`
	Set   *bool `json:"set,omitempty"`
}

// withheld reports whether a deployment key's value stays out of the API:
// secrets, host file paths and the Enable Banking application identifiers.
func withheld(f config.Field) bool {
	return f.Secret || strings.HasSuffix(f.Path, "_file") || strings.HasSuffix(f.Path, "_path") || strings.HasSuffix(f.Path, ".app_id")
}

func deploymentItems(snap *settings.Snapshot) ([]deploymentItemJSON, error) {
	cfg := snap.Config()
	var out []deploymentItemJSON
	for _, f := range config.Fields() {
		if !reg.DeploymentKey(f.Path) {
			continue
		}
		it := deploymentItemJSON{Key: f.Path, Source: config.Layer(snap.Source(f.Path))}
		if withheld(f) {
			set := false
			switch v := f.Value(&cfg).(type) {
			case string:
				set = v != ""
			}
			it.Set = &set
		} else {
			raw, err := config.StoredValue(f, &cfg)
			if err != nil {
				return nil, err
			}
			var v any
			if err := json.Unmarshal(raw, &v); err != nil {
				return nil, err
			}
			it.Value = v
		}
		out = append(out, it)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

func registerSettings(s *Server, svc SettingsService) {
	unavailable := func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, Unavailable("runtime settings are not available", nil))
	}
	// held reports whether the caller holds the group's own grant: settings
	// for most groups, integrations for merchant_enrichment, pulse and assistant. The
	// other grant does not stand in for it.
	held := func(r *http.Request, g reg.Group, write bool) bool {
		res := authz.Resource(g.Grant)
		act := authz.ActionRead
		if write {
			act = authz.ActionWrite
		}
		return principal(r).Allows(authz.G(res, act))
	}
	denied := func(g reg.Group, write bool) error {
		a := "read"
		if write {
			a = "write"
		}
		return Forbidden("this settings group needs the " + g.Grant + ":" + a + " grant")
	}

	s.HandleAPI("GET "+SettingsPath, settingsReadAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if svc == nil {
			unavailable(w, r)
			return
		}
		snap := svc.Snapshot()
		items := []settingsListItemJSON{}
		for _, g := range reg.Groups() {
			if g.Kind != reg.Singleton || !held(r, g, false) {
				continue
			}
			v, err := svc.View(g.Name, snap)
			if err != nil {
				WriteError(w, r, Internal(err))
				return
			}
			items = append(items, settingsListItemJSON{Group: g.Name, Grant: g.Grant, Version: v.Version, UpdatedAt: timePtr(v.UpdatedAt),
				Pinned: len(v.Pinned) > 0, ApplyState: toApplyStateJSON(v.Apply)})
		}
		WriteJSON(w, http.StatusOK, Page[settingsListItemJSON]{Items: items})
	}))

	// The deployment settings stay in the configuration system (ADR-0066 point
	// 2): this is their read-only view (settings:read only).
	s.HandleAPI("GET "+SettingsDeploymentPath, Requires(grantSettingsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if svc == nil {
			unavailable(w, r)
			return
		}
		items, err := deploymentItems(svc.Snapshot())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		WriteJSON(w, http.StatusOK, Page[deploymentItemJSON]{Items: items})
	}))

	// groupRoutes registers the GET, PATCH and DELETE of one kind of group at
	// path: the singleton groups at /settings/{group}, and the keyed decision
	// providers and tasks (ADR-0066 point 8) at their own paths. The same
	// handlers serve them, so every group follows one set of rules.
	groupRoutes := func(path string, readAccess, writeAccess Access, resolve func(*http.Request) (reg.Group, bool), notFound string) {
		s.HandleAPI("GET "+path, readAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			g, ok := resolve(r)
			if !ok {
				WriteError(w, r, NotFound(notFound))
				return
			}
			if !held(r, g, false) {
				WriteError(w, r, denied(g, false))
				return
			}
			if svc == nil {
				unavailable(w, r)
				return
			}
			snap := svc.Snapshot()
			v, err := svc.View(g.Name, snap)
			if err != nil {
				WriteError(w, r, Internal(err))
				return
			}
			SetVersion(w, v.Version)
			WriteJSON(w, http.StatusOK, groupJSON(snap, g, v))
		}))

		// current is the group's representation for a version conflict.
		current := func(g reg.Group) any {
			snap := svc.Snapshot()
			v, err := svc.View(g.Name, snap)
			if err != nil {
				return nil
			}
			return groupJSON(snap, g, v)
		}
		fail := func(w http.ResponseWriter, r *http.Request, g reg.Group, err error) {
			var vc *resource.VersionConflictError
			var ae *Error
			if errors.As(err, &vc) {
				WriteError(w, r, VersionConflict(vc.Current, current(g)))
				return
			}
			if errors.As(err, &ae) { // the sensitive-write gate of a reset
				WriteError(w, r, ae)
				return
			}
			WriteError(w, r, settingsError(err))
		}

		// PATCH is a JSON Merge Patch (ADR-0015). Members are named as in the
		// representation; null removes the stored value. A group always exists: the
		// first write names version 1 (ADR-0066 point 9).
		s.HandleAPI("PATCH "+path, writeAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.PathValue("group") == "deployment" {
				deploymentReadOnly(w, r)
				return
			}
			g, ok := resolve(r)
			if !ok {
				WriteError(w, r, NotFound(notFound))
				return
			}
			if !held(r, g, true) {
				WriteError(w, r, denied(g, true))
				return
			}
			known := append([]string{}, readOnlySettingMembers...)
			if strings.HasPrefix(g.Name, decisionTaskPrefix) {
				known = append(known, effectiveFieldsMember, effectiveFieldsByRouteMember)
			}
			if reclassifies(g) {
				known = append(known, reclassifyMember)
			}
			for _, m := range g.Members {
				known = append(known, m.Name)
				if m.Secret {
					c := secretCompanions(m.Name)
					known = append(known, c[:]...)
				}
			}
			patch, err := DecodeMergePatch(r, known...)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			var bodyVersion *int64
			if patch.Has("version") {
				var v int64
				if patch.IsNull("version") || patch.Decode("version", &v) != nil {
					WriteError(w, r, Validation("version", "version must be a positive integer"))
					return
				}
				bodyVersion = &v
			}
			expected, err := ExpectedVersion(r, bodyVersion)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			delete(patch, "version")
			var opts settings.WriteOptions
			if patch.Has(reclassifyMember) {
				if patch.IsNull(reclassifyMember) || patch.Decode(reclassifyMember, &opts.Reclassify) != nil {
					WriteError(w, r, Validation(reclassifyMember, "reclassify must be true or false"))
					return
				}
				delete(patch, reclassifyMember)
			}
			var sensitive []string
			for _, k := range sortedKeys(patch) {
				m, member := g.Member(k)
				if !member {
					WriteError(w, r, Validation(k, k+" is read-only"))
					return
				}
				if m.Sensitive || m.Secret {
					sensitive = append(sensitive, m.Key)
				}
			}
			if len(sensitive) > 0 {
				if err := s.SensitiveWrite(r, "changing "+strings.Join(sensitive, ", ")); err != nil {
					WriteError(w, r, err)
					return
				}
			}
			if svc == nil {
				unavailable(w, r)
				return
			}
			// The guards of a group (the usable single sign-on check of auth and
			// oidc, ADR-0066 point 19a) judge the write by who asks.
			p := principal(r)
			opts.Principal = &p
			snap, err := svc.Update(r.Context(), actor(r), g.Name, expected, patch, opts)
			if err != nil {
				fail(w, r, g, err)
				return
			}
			v, err := svc.View(g.Name, snap)
			if err != nil {
				WriteError(w, r, Internal(err))
				return
			}
			SetVersion(w, v.Version)
			WriteJSON(w, http.StatusOK, groupJSON(snap, g, v))
		}))

		// DELETE resets every unpinned member to its default (the destroy of a
		// Terraform settings resource); the group itself stays.
		s.HandleAPI("DELETE "+path, writeAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.PathValue("group") == "deployment" {
				deploymentReadOnly(w, r)
				return
			}
			g, ok := resolve(r)
			if !ok {
				WriteError(w, r, NotFound(notFound))
				return
			}
			if !held(r, g, true) {
				WriteError(w, r, denied(g, true))
				return
			}
			expected, err := ExpectedVersion(r, nil)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			// An optional body carries the write-only reclassify member, for a
			// reset that removes an API reporting zone (ADR-0066 point 6a).
			var body struct {
				Reclassify *bool `json:"reclassify"`
			}
			if err := decodeOptionalJSON(r, &body); err != nil {
				WriteError(w, r, err)
				return
			}
			var opts settings.WriteOptions
			if body.Reclassify != nil {
				if !reclassifies(g) {
					WriteError(w, r, Validation(reclassifyMember, "reclassify applies only to the reporting group"))
					return
				}
				opts.Reclassify = *body.Reclassify
			}
			if svc == nil {
				unavailable(w, r)
				return
			}
			p := principal(r)
			opts.Principal = &p
			// A reset that removes a stored sensitive member or secret is a
			// sensitive write; one that removes only ordinary members is not
			// (ADR-0066 point 19). The check runs on the stored state the reset
			// itself sees.
			snap, err := svc.ResetChecked(r.Context(), actor(r), g.Name, expected, func(removed []reg.Member) error {
				var keys []string
				for _, m := range removed {
					if m.Sensitive || m.Secret {
						keys = append(keys, m.Key)
					}
				}
				if len(keys) == 0 {
					return nil
				}
				return s.SensitiveWrite(r, "resetting "+strings.Join(keys, ", "))
			}, opts)
			if err != nil {
				fail(w, r, g, err)
				return
			}
			v, err := svc.View(g.Name, snap)
			if err != nil {
				WriteError(w, r, Internal(err))
				return
			}
			SetVersion(w, v.Version)
			WriteJSON(w, http.StatusOK, groupJSON(snap, g, v))
		}))

	}
	groupRoutes(SettingsGroupPath, settingsReadAccess, settingsWriteAccess, func(r *http.Request) (reg.Group, bool) {
		return singletonGroup(r.PathValue("group"))
	}, "no such settings group")
	registerKeyedSettings(s, svc, held, groupRoutes)
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
