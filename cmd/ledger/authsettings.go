package main

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

// oidcSecretKey is the configuration key of the OIDC client secret.
const oidcSecretKey = "auth.oidc.client_secret"

// applyError is an applier's failure with a stable code for the group's
// apply state (ADR-0066 point 17). The cause is logged, never shown.
type applyError struct {
	code string
	err  error
}

func (e *applyError) Error() string {
	if e.err == nil {
		return e.code
	}
	return e.code + ": " + e.err.Error()
}
func (e *applyError) Unwrap() error     { return e.err }
func (e *applyError) ApplyCode() string { return e.code }

// liveOIDCDeps builds single sign-on from a settings snapshot: nil when it is
// off. The client secret is read through Snapshot.Secret, so a stored secret
// that does not open is a *settings.SecretUnreadableError and never falls
// back to another source (ADR-0066 point 12). prev, the single sign-on in
// force, hands over its pending sign-ins and its start limit, so a change
// that keeps the provider does not break a sign-in in progress (one with
// another provider or client fails its callback check, as it should).
func liveOIDCDeps(snap *settings.Snapshot, prev *httpapi.OIDCDeps, now func() time.Time) (*httpapi.OIDCDeps, config.AuthOIDC, error) {
	c := snap.Config().Auth.OIDC
	if !c.Enabled {
		return nil, c, nil
	}
	secret, err := snap.Secret(oidcSecretKey)
	if err != nil {
		return nil, c, err
	}
	c.ClientSecret = secret
	d, err := oidcDeps(c, now)
	if err != nil || d == nil {
		return nil, c, err
	}
	if prev != nil {
		d.Transactions, d.AuthorizeLimit = prev.Transactions, prev.AuthorizeLimit
	}
	return d, c, nil
}

// discoverOIDC checks the provider's discovery document now (oidc.Client.Discover).
func discoverOIDC(ctx context.Context, c config.AuthOIDC) error {
	cl, err := newOIDCClient(c, nil)
	if err != nil {
		return err
	}
	return cl.Discover(ctx)
}

// bindAuth makes the auth and oidc settings groups live (ADR-0066 point 16):
// after a write commits, the sign-in limits, session timeouts,
// re-authentication window, password policy and required second factor apply
// from the next request, and single sign-on is rebuilt from the new snapshot
// (it comes back without a restart once an unreadable client secret is written
// again). A rebuild that fails leaves the setting stored and the group failed
// (point 17): single sign-on is then off, not the previous instance, and
// discovery is checked so an unreachable provider shows as failed at once.
// The returned function removes both subscriptions.
func bindAuth(svc *settings.Service, a *auth.Service, live *httpapi.LiveOIDC, discover func(context.Context, config.AuthOIDC) error, now func() time.Time, log *slog.Logger) (cancel func()) {
	applyPolicy := func(snap *settings.Snapshot) error {
		if err := a.Apply(authConfig(snap.Config().Auth)); err != nil {
			log.Error("the sign-in settings could not be applied; the previous ones stay in force", "error", err.Error())
			return &applyError{code: "auth_invalid", err: err}
		}
		return nil
	}
	c1 := svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		if err := applyPolicy(snap); err != nil {
			return err
		}
		log.Info("sign-in settings applied")
		return nil
	}, "auth")
	c2 := svc.Subscribe(func(ctx context.Context, snap *settings.Snapshot) error {
		if err := applyPolicy(snap); err != nil {
			return err
		}
		d, c, err := liveOIDCDeps(snap, live.Current(), now)
		if err != nil {
			live.Set(nil)
			var ue *domsettings.SecretUnreadableError
			if errors.As(err, &ue) {
				log.Warn("single sign-on is off: the stored OIDC client secret does not open with the configured key-encryption key", "key", oidcSecretKey)
				return &applyError{code: settings.CodeSecretUnreadable, err: err}
			}
			log.Error("single sign-on is off: it could not be rebuilt from the new settings", "error", err.Error())
			return &applyError{code: "oidc_invalid", err: err}
		}
		live.Set(d)
		if d == nil {
			log.Info("single sign-on settings applied", "enabled", false)
			return nil
		}
		if discover != nil {
			if err := discover(ctx, c); err != nil {
				log.Warn("single sign-on settings applied, but the provider's discovery failed; sign-ins fail until it answers", "provider", c.Name, "error", err.Error())
				return &applyError{code: "discovery_failed", err: err}
			}
		}
		log.Info("single sign-on settings applied", "enabled", true, "provider", c.Name)
		return nil
	}, "oidc")
	return func() { c1(); c2() }
}

// Field names of the usable-OIDC check.
const (
	keyPasswordEnabled = "auth.password.enabled"
	keyOIDCIssuer      = "auth.oidc.issuer"
)

// signInGuard is the usable-OIDC check of ADR-0066 point 19a: a write to the
// auth or oidc group that leaves password sign-in disabled is accepted only
// when single sign-on is usable by the person writing it, so the write cannot
// lock everyone out:
//
//   - the effective oidc group is enabled, valid (the settings service has
//     validated the whole configuration already) and its client secret opens;
//   - the acting person (a token acts as its owner) has an identity linked for
//     the effective issuer, or provisioning is enabled;
//   - from a session, the recent authentication behind the write is a single
//     sign-on (an OIDC sign-in or an OIDC re-authentication), not a password
//     or a recovery link: the password about to be disabled cannot authorise
//     its own removal;
//   - discovery against the effective issuer succeeds, inside the request,
//     before the commit (checked last, only when everything else holds).
//
// A failure is 400 validation_failed naming auth.password.enabled and the
// other fields involved. The environment (for example
// LEDGER_AUTH_PASSWORD_ENABLED=true and a restart) and "ledger auth
// recovery-sign-in" stay the way back; host commands are not guarded.
func signInGuard(a *auth.Service, discover func(context.Context, config.AuthOIDC) error, log *slog.Logger) settings.Guard {
	return func(ctx context.Context, w settings.WriteContext) error {
		after := w.After.Auth
		if after.Password.Enabled {
			return nil
		}
		o := after.OIDC
		fes := []domsettings.FieldError{{Field: keyPasswordEnabled,
			Message: "can only be false while single sign-on is usable by you: otherwise this write could lock everyone out (ADR-0066 point 19a)"}}
		bad := func(key, msg string) { fes = append(fes, domsettings.FieldError{Field: key, Message: msg}) }
		refuse := func() error { return &domsettings.ValidationError{Fields: fes} }
		if !o.Enabled {
			bad("auth.oidc.enabled", "must be true while password sign-in is disabled")
			return refuse()
		}
		for _, k := range w.Unreadable {
			if k == oidcSecretKey {
				bad(oidcSecretKey, "the stored client secret does not open with the configured key-encryption key; write it again first")
				return refuse()
			}
		}
		if o.ClientSecret == "" {
			bad(oidcSecretKey, "required while password sign-in is disabled")
			return refuse()
		}
		p := w.Principal
		switch {
		case p.UserID == "":
			bad(keyPasswordEnabled, "the write names no person or token to check single sign-on for")
		case o.Provisioning.Enabled:
			// Any identity at the provider gets an account at its first
			// sign-in.
		default:
			l, err := a.OIDCLinkOf(ctx, p.UserID)
			switch {
			case errors.Is(err, resource.ErrNotFound):
				bad(keyOIDCIssuer, "your account has no single-sign-on identity linked, and auth.oidc.provisioning.enabled is false: link one first")
			case err != nil:
				return err
			case l.Issuer != o.Issuer:
				bad(keyOIDCIssuer, "your account's single-sign-on identity is linked for another issuer, and auth.oidc.provisioning.enabled is false: link one for this issuer first")
			}
		}
		if p.SessionID != "" && (p.AuthMethod != auth.SessionMethodOIDC || !a.Recent(p)) {
			bad(keyPasswordEnabled, "from a session, the recent authentication must be a single sign-on: sign in with it, or re-authenticate with it (POST /api/v1/auth/oidc/reauthenticate), then repeat the write")
		}
		if len(fes) > 1 {
			return refuse()
		}
		if err := discover(ctx, o); err != nil {
			log.Warn("a settings write that disables password sign-in was refused: the provider's discovery failed", "issuer", o.Issuer, "error", err.Error())
			bad(keyOIDCIssuer, "discovery against this issuer failed: the provider must answer, name exactly this issuer and support PKCE with S256")
			return refuse()
		}
		return nil
	}
}
