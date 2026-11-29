package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	dom "github.com/aurimasniekis/go-ledger/internal/domain/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Bank application routes (task S7, ADR-0066 point 8). An application is
// addressed by its name, which every connection records; its ULID id is a
// read-only member. Reads keep the connections:read grant of the connect flow.
// Writes need integrations:write and are sensitive writes (point 19): they
// move the private key and the address that bank traffic goes to.
var grantBankApplicationsWrite = grantIntegrationsWrite

// BankApplicationsService is what the routes need from the bank-application
// service. *bankapps.Service implements it. When nil, the list is the
// connection service's configured applications and every item route answers 503.
type BankApplicationsService interface {
	List(ctx context.Context) ([]bankapps.View, error)
	Get(ctx context.Context, name string) (bankapps.View, error)
	Create(ctx context.Context, by audit.Actor, in bankapps.Create) (bankapps.View, error)
	Update(ctx context.Context, by audit.Actor, name string, expected int64, p bankapps.Patch) (bankapps.View, error)
	Delete(ctx context.Context, by audit.Actor, name string, expected int64) error
}

// bankApplicationReadOnly are the members of a bank application that a write
// cannot name.
var bankApplicationReadOnly = []string{"id", "source", "version", "created_at", "updated_at", "public_key_sha256", "private_key_set", "private_key_set_at",
	"private_key_state", "account_access", "capabilities", "apply_state"}

func capabilitiesJSON(c banking.Capabilities) bankCapabilitiesJSON {
	return bankCapabilitiesJSON{BalanceTypes: append([]banking.BalanceType{}, c.BalanceTypes...), PendingTransactions: c.PendingTransactions,
		MaxConsentValidityDays: days(c.MaxConsentValidity), MaxHistoryDays: c.MaxHistoryDays, BackgroundFetchesPerDay: c.BackgroundFetchesPerDay}
}

func toBankApplicationJSON(v bankapps.View) bankApplicationJSON {
	out := bankApplicationJSON{ID: strPtr(v.ID), Provider: v.Provider, Name: v.Name, Mode: v.Mode, Environment: v.Environment, AppID: strPtr(v.AppID),
		BaseURL: strPtr(v.BaseURL), Enabled: v.Enabled, Source: v.Source, PrivateKeySet: v.KeySet, PrivateKeySetAt: timePtr(v.KeySetAt),
		PrivateKeyState: strPtr(v.KeyState), PublicKeySHA256: v.PublicKeySHA256, AccountAccess: v.Capabilities.AccountAccess(),
		Capabilities: capabilitiesJSON(v.Capabilities), ApplyState: bankAppApplyJSON(v.Apply),
		CreatedAt: timePtr(v.CreatedAt), UpdatedAt: timePtr(v.UpdatedAt)}
	if v.Version > 0 {
		out.Version = &v.Version
	}
	return out
}

func bankAppApplyJSON(a bankapps.ApplyState) applyStateJSON {
	return applyStateJSON{State: a.State, Code: a.Code, At: timePtr(a.At)}
}

// bankAppError maps the bank-application service's errors to the API's.
func bankAppError(err error) error {
	switch {
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such bank application")
	case errors.Is(err, dom.ErrNameTaken):
		return &Error{Status: http.StatusConflict, Code: CodeConflict, Message: err.Error(), Field: "name"}
	case errors.Is(err, bankapps.ErrConfiguredName):
		return &Error{Status: http.StatusConflict, Code: CodeConflict, Message: err.Error(), Field: "name"}
	case errors.Is(err, dom.ErrNameInUse):
		return &Error{Status: http.StatusConflict, Code: CodeBankApplicationNameInUse, Message: "bank connections already record an application with this name and a different mode or environment: choose another name", Field: "name"}
	case errors.Is(err, bankapps.ErrChangedMeanwhile):
		return &Error{Status: http.StatusConflict, Code: CodeConflict, Message: err.Error()}
	case errors.Is(err, dom.ErrInUse):
		return &Error{Status: http.StatusConflict, Code: CodeConflict, Message: err.Error()}
	}
	return settingsError(err)
}

func registerBankApplications(s *Server, svc BankApplicationsService, conns *bankconnect.Service) {
	write := Requires(grantBankApplicationsWrite).WithRecentAuth().WithRootToken()
	unavailable := func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, Unavailable("bank applications are not available", nil))
	}

	s.HandleAPI("GET "+BankApplicationsPath, Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if svc == nil {
			// Without the service only the connection service's applications
			// are known (a test wiring): list them as configured.
			items := []bankApplicationJSON{}
			if conns != nil {
				for _, a := range conns.Applications() {
					items = append(items, bankApplicationJSON{Provider: a.Provider, Name: a.Name, Mode: a.Mode, Environment: a.Environment, Enabled: true,
						Source: bankapps.SourceConfig, AccountAccess: a.AccountAccess, Capabilities: capabilitiesJSON(a.Capabilities),
						ApplyState: applyStateJSON{State: bankapps.StateApplied}})
				}
			}
			WriteJSON(w, http.StatusOK, Page[bankApplicationJSON]{Items: items})
			return
		}
		views, err := svc.List(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		items := make([]bankApplicationJSON, len(views))
		for i, v := range views {
			items[i] = toBankApplicationJSON(v)
		}
		WriteJSON(w, http.StatusOK, Page[bankApplicationJSON]{Items: items})
	}))

	reply := func(w http.ResponseWriter, status int, v bankapps.View) {
		if v.Version > 0 {
			SetVersion(w, v.Version)
		}
		WriteJSON(w, status, toBankApplicationJSON(v))
	}
	fail := func(w http.ResponseWriter, r *http.Request, name string, err error) {
		var vc *resource.VersionConflictError
		if errors.As(err, &vc) {
			var cur any
			if v, gerr := svc.Get(r.Context(), name); gerr == nil {
				cur = toBankApplicationJSON(v)
			}
			WriteError(w, r, VersionConflict(vc.Current, cur))
			return
		}
		WriteError(w, r, bankAppError(err))
	}

	s.HandleAPI("GET "+BankApplicationsPath+"/{application}", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if svc == nil {
			unavailable(w, r)
			return
		}
		v, err := svc.Get(r.Context(), r.PathValue("application"))
		if err != nil {
			WriteError(w, r, bankAppError(err))
			return
		}
		reply(w, http.StatusOK, v)
	}))

	s.HandleAPI("POST "+BankApplicationsPath, write, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, err := decodeBankBody(r, "name", "provider", "mode", "environment", "app_id", "base_url", "enabled", "private_key")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var in bankapps.Create
		if in.Name, err = bodyString(doc, "name", false, 64); err == nil {
			if in.Mode, err = bodyString(doc, "mode", false, 16); err == nil {
				if in.Environment, err = bodyString(doc, "environment", false, 16); err == nil {
					if in.AppID, err = bodyString(doc, "app_id", false, 64); err == nil {
						if in.BaseURL, err = bodyString(doc, "base_url", false, 2048); err == nil {
							in.PrivateKey, err = bodyString(doc, "private_key", false, 64<<10)
						}
					}
				}
			}
		}
		if err == nil {
			var provider string
			if provider, err = bodyString(doc, "provider", false, 32); err == nil && provider != "" && provider != dom.ProviderEnableBanking {
				err = Validation("provider", "provider must be "+dom.ProviderEnableBanking)
			}
		}
		if err == nil {
			if raw, ok := doc["enabled"]; ok && !isJSONNull(raw) {
				var b bool
				if jerr := json.Unmarshal(raw, &b); jerr != nil {
					err = Validation("enabled", "enabled must be true or false")
				}
				in.Enabled = &b
			}
		}
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if svc == nil {
			unavailable(w, r)
			return
		}
		v, err := svc.Create(r.Context(), actor(r), in)
		if err != nil {
			WriteError(w, r, bankAppError(err))
			return
		}
		w.Header().Set("Location", BankApplicationsPath+"/"+v.Name)
		reply(w, http.StatusCreated, v)
	}))

	s.HandleAPI("PATCH "+BankApplicationsPath+"/{application}", write, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("application")
		known := append([]string{"provider", "name", "mode", "environment", "app_id", "base_url", "enabled", "private_key"}, bankApplicationReadOnly...)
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
		for _, k := range sortedKeys(patch) {
			if slices.Contains(bankApplicationReadOnly, k) {
				WriteError(w, r, Validation(k, k+" is read-only"))
				return
			}
		}
		var p bankapps.Patch
		str := func(field string, dst **string) error {
			if !patch.Has(field) {
				return nil
			}
			var v string
			if patch.IsNull(field) || patch.Decode(field, &v) != nil {
				return Validation(field, field+" must be text and cannot be removed")
			}
			*dst = &v
			return nil
		}
		for _, step := range []func() error{
			func() error { return str("name", &p.Name) }, func() error { return str("mode", &p.Mode) },
			func() error { return str("environment", &p.Environment) }, func() error { return str("app_id", &p.AppID) },
			func() error { return str("private_key", &p.PrivateKey) },
			func() error {
				if patch.Has("provider") {
					var v string
					if patch.IsNull("provider") || patch.Decode("provider", &v) != nil || v != dom.ProviderEnableBanking {
						return Validation("provider", "provider must be "+dom.ProviderEnableBanking)
					}
				}
				return nil
			},
			func() error {
				if !patch.Has("base_url") {
					return nil
				}
				if patch.IsNull("base_url") {
					p.ClearBaseURL = true
					return nil
				}
				return str("base_url", &p.BaseURL)
			},
			func() error {
				if patch.Has("enabled") {
					var v bool
					if patch.IsNull("enabled") || patch.Decode("enabled", &v) != nil {
						return Validation("enabled", "enabled must be true or false")
					}
					p.Enabled = &v
				}
				return nil
			},
		} {
			if err := step(); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		if p.PrivateKey != nil && len(*p.PrivateKey) > 64<<10 {
			WriteError(w, r, Validation("private_key", "private_key is too large"))
			return
		}
		if svc == nil {
			unavailable(w, r)
			return
		}
		v, err := svc.Update(r.Context(), actor(r), name, expected, p)
		if err != nil {
			fail(w, r, name, err)
			return
		}
		reply(w, http.StatusOK, v)
	}))

	s.HandleAPI("DELETE "+BankApplicationsPath+"/{application}", write, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("application")
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		if svc == nil {
			unavailable(w, r)
			return
		}
		if err := svc.Delete(r.Context(), actor(r), name, expected); err != nil {
			fail(w, r, name, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
