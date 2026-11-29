package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/store"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
	rulestore "github.com/aurimasniekis/go-ledger/internal/store/rules"
	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// matchingRun implements "ledger matching run": one automatic matching run on
// the server, through the API.
func matchingRun(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("matching run")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		r, err := c.RunPaymentMatching(ctx)
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) {
			kv(w, "candidates", strconv.Itoa(r.Candidates), "confirmed", strconv.Itoa(r.Confirmed), "suggested", strconv.Itoa(r.Suggested),
				"dropped", strconv.Itoa(r.Dropped), "skipped", strconv.Itoa(r.Skipped), "rules_incomplete", strconv.FormatBool(r.RulesIncomplete))
			if r.RulesIncomplete {
				_, _ = fmt.Fprintf(w, "warning: matching rules were not all evaluated (%s); nothing was confirmed for the pairs they could not judge\n", strings.Join(r.RulesIncompleteReasons, ", "))
			}
		})
	})
}

// matcherToday returns today in the zone pinned in the run's context, else in
// the zone in force now, so a run that pinned its zone finishes with it
// (ADR-0066 point 6a).
func matcherToday(zone calendar.ZoneFunc, now func() time.Time) func(context.Context) (calendar.Date, error) {
	return func(ctx context.Context) (calendar.Date, error) { return zone.In(ctx).Today(now()) }
}

// newMatcher builds the automatic payment-matching engine (task X2,
// ADR-0039) on the match store. The engine's store always derives payment facts
// in the reporting zone, whatever the caller passed: WithZoneFunc copies, so
// ms is left as it was. The zone can change while the server runs (ADR-0066
// point 6a), so the store and Today ask zone for it per operation; a caller
// pins one zone for a whole run with [calendar.WithZone]. Today is the current
// date in the reporting zone; rs supplies the optional matching rules (X2b,
// ADR-0072; nil runs the built-in rule alone); a run requested through the API is audited
// through al. assist is the optional matcher assist (X3, ADR-0078; nil asks nothing); it is asked in the background, bounded by assistCtx (nil: never cancelled). now defaults to time.Now.
func newMatcher(db *store.DB, al store.AuditWriter, ms *matchstore.Store, rs *rulestore.Store, zone calendar.ZoneFunc, now func() time.Time, log *slog.Logger, assist automatch.Assist, assistCtx context.Context) *automatch.Engine {
	if now == nil {
		now = time.Now
	}
	o := automatch.Options{
		Today:    matcherToday(zone, now),
		Now:      now,
		Log:      log,
		Recorder: recorder{db: db, w: al},
	}
	if rs != nil { // a typed nil pointer must not become a non-nil interface
		o.Rules = rs
	}
	if assist != nil {
		o.Assist, o.AssistContext = assist, assistCtx
	}
	return automatch.New(ms.WithZoneFunc(zone), o)
}
