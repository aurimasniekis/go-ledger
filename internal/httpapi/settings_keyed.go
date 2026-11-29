package httpapi

import (
	"net/http"
	"strings"
	"time"

	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// Keyed settings objects (task S8, ADR-0066 point 8): the decision providers
// and the decision tasks of ADR-0060. Each is one object of a fixed set of
// keys, with no create or delete: it always exists for the API, and DELETE
// resets it to configuration or the defaults. They follow the same rules as
// the singleton groups (merge patch, If-Match, pinning, write-only secrets,
// apply state) because the same handlers serve them.
const (
	DecisionProvidersPath    = APIPrefix + "/decision-providers"
	DecisionProviderPath     = APIPrefix + "/decision-providers/{provider}"
	DecisionTasksPath        = APIPrefix + "/decision-tasks"
	DecisionTaskPath         = APIPrefix + "/decision-tasks/{task}"
	decisionProviderGroupPre = "decision_providers."
	decisionTaskGroupPre     = "decision_tasks."
)

// Every member of a keyed decision object is sensitive (a provider's key and
// upstreams, and a task's switch, provider, model and fields decide what
// leaves the process, ADR-0066 point 8), so every write on these routes is a
// sensitive write: a session needs recent authentication, an API token the
// root token of the root account, and MCP is refused whatever the token
// (point 19). This includes a DELETE: resetting a task changes what is sent.
var (
	keyedReadAccess  = Requires(grantIntegrationsRead)
	keyedWriteAccess = Requires(grantIntegrationsWrite).WithRecentAuth().WithRootToken()
)

// keyedGroup returns the keyed object of the given collection prefix and key.
func keyedGroup(prefix, key string) (reg.Group, bool) {
	if key == "" || strings.Contains(key, ".") {
		return reg.Group{}, false
	}
	g, ok := reg.Lookup(prefix + key)
	if !ok || g.Kind != reg.Keyed {
		return reg.Group{}, false
	}
	return g, true
}

type keyedListItemJSON struct {
	Name       string         `json:"name"`
	Version    int64          `json:"version"`
	UpdatedAt  *time.Time     `json:"updated_at"`
	Pinned     bool           `json:"pinned"`
	ApplyState applyStateJSON `json:"apply_state"`
}

func registerKeyedSettings(s *Server, svc SettingsService, held func(*http.Request, reg.Group, bool) bool,
	groupRoutes func(path string, readAccess, writeAccess Access, resolve func(*http.Request) (reg.Group, bool), notFound string)) {
	groupRoutes(DecisionProviderPath, keyedReadAccess, keyedWriteAccess, func(r *http.Request) (reg.Group, bool) {
		return keyedGroup(decisionProviderGroupPre, r.PathValue("provider"))
	}, "no such decision provider")
	groupRoutes(DecisionTaskPath, keyedReadAccess, keyedWriteAccess, func(r *http.Request) (reg.Group, bool) {
		return keyedGroup(decisionTaskGroupPre, r.PathValue("task"))
	}, "no such decision task")

	list := func(path, prefix string) {
		s.HandleAPI("GET "+path, keyedReadAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if svc == nil {
				WriteError(w, r, Unavailable("runtime settings are not available", nil))
				return
			}
			snap := svc.Snapshot()
			items := []keyedListItemJSON{}
			for _, g := range reg.Groups() {
				if g.Kind != reg.Keyed || !strings.HasPrefix(g.Name, prefix) || !held(r, g, false) {
					continue
				}
				v, err := svc.View(g.Name, snap)
				if err != nil {
					WriteError(w, r, Internal(err))
					return
				}
				items = append(items, keyedListItemJSON{Name: strings.TrimPrefix(g.Name, prefix), Version: v.Version, UpdatedAt: timePtr(v.UpdatedAt),
					Pinned: len(v.Pinned) > 0, ApplyState: toApplyStateJSON(v.Apply)})
			}
			WriteJSON(w, http.StatusOK, Page[keyedListItemJSON]{Items: items})
		}))
	}
	list(DecisionProvidersPath, decisionProviderGroupPre)
	list(DecisionTasksPath, decisionTaskGroupPre)
}
