package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/logos"
)

// Error codes of the logo routes.
const (
	// CodeLogosOff (409): logos are turned off or no key is set.
	CodeLogosOff Code = "logos_off"
	// CodeLogosPaused (409): logo.dev refuses for now, because the month's
	// credits are used up or it does not accept the key.
	CodeLogosPaused Code = "logos_paused"
	// CodeMerchantNoDomain (409): the merchant has no website to look up.
	CodeMerchantNoDomain Code = "merchant_no_domain"
)

// LogoService looks up, serves and removes merchant logos (ADR-0121).
type LogoService interface {
	Logo(ctx context.Context, merchantID string) (logos.Logo, error)
	Refresh(ctx context.Context, actor audit.Actor, merchantID string) (logos.Logo, error)
	Remove(ctx context.Context, actor audit.Actor, merchantID string) error
}

type merchantLogoJSON struct {
	MerchantID string       `json:"merchant_id"`
	Status     logos.Status `json:"status"`
	Domain     string       `json:"domain"`
	Source     string       `json:"source"`
	LogoURL    *string      `json:"logo_url"`
	CheckedAt  time.Time    `json:"checked_at"`
}

func logoError(err error) error {
	conflict := func(c Code, msg string) error {
		return &Error{Status: http.StatusConflict, Code: c, Message: msg, Cause: err}
	}
	switch {
	case errors.Is(err, resource.ErrNotFound):
		return NotFound("no such merchant or logo")
	case errors.Is(err, logos.ErrNoDomain):
		return conflict(CodeMerchantNoDomain, logos.ErrNoDomain.Error())
	case errors.Is(err, logos.ErrOff):
		return conflict(CodeLogosOff, "logos are turned off: turn them on and set the logo.dev key in the logos settings")
	case errors.Is(err, logos.ErrOutOfCredits):
		return conflict(CodeLogosPaused, "the logo.dev account is out of credits for this month")
	case errors.Is(err, logos.ErrKeyRefused):
		return conflict(CodeLogosPaused, "logo.dev refused the key: write a valid secret key in the logos settings")
	case errors.Is(err, logos.ErrLater):
		return Unavailable("logo.dev is still preparing this logo; try again in a minute", err)
	}
	return err
}

// registerLogos registers a merchant's logo: the picture, taking it away and
// looking again. The picture is a PNG Ledger encoded itself.
func registerLogos(s *Server, svc LogoService) {
	path := MerchantsPath + "/{id}/logo"
	s.HandleAPI("GET "+path, Requires(grantMerchantsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for k := range r.URL.Query() {
			if k != "v" {
				WriteError(w, r, Validation(k, "unknown query parameter"))
				return
			}
		}
		l, err := svc.Logo(r.Context(), r.PathValue("id"))
		if err == nil && l.Status != logos.StatusStored {
			err = resource.ErrNotFound
		}
		if err != nil {
			WriteError(w, r, logoError(err))
			return
		}
		tag := strconv.Quote(l.SHA256[:32])
		h := w.Header()
		h.Set("ETag", tag)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
		// Private: which shops a person uses is nobody else's business. Only
		// the address that names this very version may be kept without asking.
		h.Set("Cache-Control", "private, no-cache")
		if r.URL.Query().Get("v") == l.SHA256[:16] {
			h.Set("Cache-Control", "private, max-age=31536000, immutable")
		}
		if r.Header.Get("If-None-Match") == tag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		h.Set("Content-Type", "image/png")
		h.Set("Content-Length", strconv.Itoa(len(l.Image)))
		_, _ = w.Write(l.Image)
	}))
	s.HandleAPI("DELETE "+path, Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := svc.Remove(r.Context(), matchActor(r), r.PathValue("id")); err != nil {
			WriteError(w, r, logoError(err))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	s.HandleAPI("POST "+path+"/refresh", Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		l, err := svc.Refresh(r.Context(), matchActor(r), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, logoError(err))
			return
		}
		out := merchantLogoJSON{MerchantID: l.MerchantID, Status: l.Status, Domain: l.Domain, Source: l.Source, CheckedAt: l.CheckedAt}
		if l.Status == logos.StatusStored {
			out.LogoURL = logoURL(l.MerchantID, l.SHA256[:16])
		}
		WriteJSON(w, http.StatusOK, out)
	}))
}
