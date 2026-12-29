package main

import (
	"context"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/logos"
	"github.com/aurimasniekis/go-ledger/internal/redact"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/web"
)

// iconsOn reads the appearance.icons setting each time it is asked.
func iconsOn(svc *settings.Service) func() bool {
	return func() bool { return svc.Snapshot().Config().Appearance.Icons }
}

// uiHandler serves the embedded UI. Its content policy lets the page fetch
// icons only while they are on (ADR-0121).
func uiHandler(ui fs.FS, icons func() bool) http.Handler {
	return web.Handler(ui, web.WithIcons(icons))
}

// logosKey is the settings secret of the logo.dev account.
const logosKey = "merchants.logos.api_key"

// logosInterval is how often the loop looks for merchants without a logo. A
// pass with nothing to do is one small query.
const logosInterval = 5 * time.Minute

// logosLive is the logo service with the logos settings group in force
// (ADR-0121). now wakes the loop after a change of the settings.
type logosLive struct {
	*logos.Service
	now     chan struct{}
	log     *slog.Logger
	fetcher func(key string) logos.Fetcher
}

func newLogosLive(st logos.Store, log *slog.Logger, fetcher func(key string) logos.Fetcher) *logosLive {
	if fetcher == nil {
		fetcher = func(key string) logos.Fetcher { return logos.NewClient(key) }
	}
	return &logosLive{Service: logos.NewService(st, nil), now: make(chan struct{}, 1), log: log, fetcher: fetcher}
}

// apply puts the settings in force. A stored key that does not open turns
// logos off and is returned, so the group shows as failed.
func (l *logosLive) apply(snap *settings.Snapshot) error {
	cfg := snap.Config().Merchants.Logos
	if !cfg.Enabled {
		l.Use(nil)
		return nil
	}
	key, err := snap.Secret(logosKey)
	if err != nil {
		l.Use(nil)
		return err
	}
	if key == "" {
		l.Use(nil)
		l.log.Warn("logos are on but have no logo.dev key, so none are looked up", "key", logosKey)
		return nil
	}
	redact.Default().Add(key)
	l.Use(l.fetcher(key))
	select {
	case l.now <- struct{}{}:
	default:
	}
	return nil
}

// bindLogos makes the logos group live. The returned function removes the
// subscription.
func bindLogos(svc *settings.Service, l *logosLive) (cancel func()) {
	if err := l.apply(svc.Snapshot()); err != nil {
		svc.MarkFailed("logos", "secret_unreadable")
		l.log.Warn("logos are off: the stored logo.dev key does not open with the configured key-encryption key", "key", logosKey)
	}
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error { return l.apply(snap) }, "logos")
}

// loop looks for missing logos until ctx ends.
func (l *logosLive) loop(ctx context.Context, runner jobs.Runner) {
	t := time.NewTicker(logosInterval)
	defer t.Stop()
	for {
		trigger := jobs.TriggerSchedule
		select {
		case <-ctx.Done():
			return
		case <-l.now:
			trigger = jobs.TriggerPerson
		case <-t.C:
		}
		if err := runner.Run(ctx, jobs.Logos, "", trigger, audit.System, l.Run); err != nil && ctx.Err() == nil {
			l.log.Warn("looking up logos failed", "error", err.Error())
		}
	}
}

// start runs the loop in the background; the returned channel closes when it
// has ended.
func (l *logosLive) start(ctx context.Context, runner jobs.Runner) <-chan struct{} {
	done := make(chan struct{})
	go func() { defer close(done); l.loop(ctx, runner) }()
	return done
}

// source describes logo.dev for the merchant sources page.
func (l *logosLive) source() httpapi.MerchantSourceInfo {
	st, attribution := l.State(), logos.Attribution
	info := httpapi.MerchantSourceInfo{Name: logos.Source, Kind: "remote", Enabled: st.Enabled, Attribution: &attribution,
		Description: "Company logos. Ledger asks for each merchant's website once, stores the picture and shows it from here; your browser never contacts logo.dev.",
	}
	if st.Enabled {
		info.SendsOffMachine = []string{"the merchant's website name (such as shop.example) and your logo.dev key"}
	}
	if st.Pause != logos.PauseNone {
		p := string(st.Pause)
		info.Paused = &p
		if !st.Until.IsZero() {
			u := st.Until
			info.PausedUntil = &u
		}
	}
	return info
}

// withLogos adds logo.dev to the merchant sources.
func (l *logosLive) withLogos(sources func() []httpapi.MerchantSourceInfo) func() []httpapi.MerchantSourceInfo {
	return func() []httpapi.MerchantSourceInfo { return append(slices.Clone(sources()), l.source()) }
}
