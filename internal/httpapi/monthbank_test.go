package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// readingsFile is the table below as the API shows it. The web tests read it
// (web/src/features/month/bank-reading.test.ts) and check that the screens read
// the same connections the same way.
const readingsFile = "../../web/src/features/month/bank-readings.json"

var updateReadings = flag.Bool("update-bank-readings", false, "rewrite "+readingsFile)

type fakeViews struct {
	views []bankconnect.View
	err   error
}

func (f fakeViews) Snapshot(context.Context) ([]bankconnect.View, error) { return f.views, f.err }

var (
	readingNow     = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	readingFetched = readingNow.Add(-time.Hour)
	readingGranted = readingNow.Add(-30 * time.Minute)
)

type acct struct {
	sync     banking.AccountSync
	bankDate string // of the booked balance
	// availableDate is the date of an available balance, when there is one.
	availableDate string
	gone          bool
}

// Accounts as the stored facts have them.
func fetched(at time.Time, bankDate string) acct {
	return acct{sync: banking.AccountSync{LastSuccessAt: at, LastAttemptAt: at}, bankDate: bankDate}
}
func current() acct { return fetched(readingFetched, "2026-11-20") }
func failedWith(k banking.ErrorKind) acct {
	a := current()
	a.sync.LastAttemptAt, a.sync.LastErrorKind, a.sync.LastErrorCode = readingNow.Add(-45*time.Minute), k, "CODE"
	return a
}
func unfetched() acct { return acct{} }
func closed(a acct) acct {
	a.gone = true
	return a
}
func alsoAvailable(a acct, date string) acct {
	a.availableDate = date
	return a
}

// balanceUndated is a bank date that asks for a balance without one.
const balanceUndated = "undated"

type bankOpt func(*bankconnect.View)

func status(s banking.ConnectionStatus) bankOpt {
	return func(v *bankconnect.View) { v.Connection.Status = s }
}
func lastRun(o banking.RefreshOutcome, started time.Time, k banking.ErrorKind) bankOpt {
	return func(v *bankconnect.View) {
		r := &banking.RefreshRun{ID: "run", ConnectionID: v.Connection.ID, StartedAt: started, Outcome: o, ErrorKind: k}
		if o != banking.RefreshRunning {
			r.FinishedAt = started
		} else {
			v.RefreshRunning = true
		}
		v.LastRun = r
	}
}
func renewed(v *bankconnect.View) { v.Connection.ConsentGrantedAt = readingGranted }
func appOff(v *bankconnect.View) {
	v.Connection.Status = banking.ConnectionDisconnected
	v.Schedule = &bankimport.ConnectionStatus{ConnectionID: v.Connection.ID, Schedule: bankimport.ScheduleNoProvider}
}

// fetchedBefore is a successful fetch that brought no account: only the
// connection's own time of it tells.
func fetchedBefore(v *bankconnect.View) { v.LastSuccessAt = readingFetched.Add(-24 * time.Hour) }

// bank builds a view as bankconnect.Service does: the options first, then each
// account's freshness from the resulting status.
func bank(id string, accounts []acct, opts ...bankOpt) bankconnect.View {
	v := bankconnect.View{AsOf: readingNow, Connection: banking.Connection{ID: banking.ConnectionID(id), Application: "app",
		Institution: banking.Institution{ID: id, Name: "Bank " + id, Country: "FI"}, Status: banking.ConnectionActive,
		ConsentGrantedAt: readingNow.AddDate(0, -1, 0), ConsentValidUntil: readingNow.AddDate(0, 3, 0)}}
	for _, o := range opts {
		o(&v)
	}
	for i, a := range accounts {
		accountID := banking.AccountID(id + "-" + string(rune('a'+i)))
		av := bankconnect.AccountView{Account: banking.StoredAccount{ID: accountID}, Sync: a.sync, NoLonger: a.gone,
			Freshness: banking.AccountFreshness(v.Connection.Status, a.sync, readingNow, 0)}
		for _, b := range []struct {
			typ  banking.BalanceType
			date string
		}{{banking.BalanceBooked, a.bankDate}, {banking.BalanceAvailable, a.availableDate}} {
			if b.date == "" {
				continue
			}
			date := b.date
			if date == balanceUndated {
				date = ""
			}
			av.Balances = append(av.Balances, bankconnect.Balance{Type: b.typ, Amount: money.MustParse("1.00", "EUR"), ReferenceDate: date, ObtainedAt: a.sync.LastSuccessAt})
		}
		v.Accounts = append(v.Accounts, av)
		if a.sync.LastSuccessAt.After(v.LastSuccessAt) {
			v.LastSuccessAt = a.sync.LastSuccessAt
		}
	}
	if r := v.LastRun; r != nil && (r.Outcome == banking.RefreshSucceeded || r.Outcome == banking.RefreshPartial) && r.FinishedAt.After(v.LastSuccessAt) {
		v.LastSuccessAt = r.FinishedAt
	}
	return v
}

func one(a ...acct) []acct { return a }

type readingCase struct {
	name            string
	zone            string
	views           []bankconnect.View
	state, reading  string
	banks, affected int
	bankDate        string
}

func readingCases() []readingCase {
	refused := lastRun(banking.RefreshFailed, readingNow.Add(-45*time.Minute), banking.KindReconnectRequired)
	outage := lastRun(banking.RefreshFailed, readingNow.Add(-45*time.Minute), banking.KindRetryable)
	succeeded := lastRun(banking.RefreshSucceeded, readingFetched, "")
	ok := bank("ok", one(current()))
	stale := fetched(readingNow.Add(-72*time.Hour), "2026-11-18")
	return []readingCase{
		{name: "no connection", state: "none", reading: "none"},
		{name: "fresh", views: []bankconnect.View{ok}, state: "fresh", reading: "fresh", banks: 1},
		{name: "stale", views: []bankconnect.View{bank("x", one(stale))}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-18"},
		{name: "one stale of two", views: []bankconnect.View{ok, bank("x", one(stale))}, state: "stale", reading: "stale", banks: 2, affected: 1, bankDate: "2026-11-18"},
		{name: "temporary failure", views: []bankconnect.View{bank("x", one(failedWith(banking.KindRetryable)), outage)}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "permanent refusal", views: []bankconnect.View{bank("x", one(failedWith(banking.KindPermanent)), lastRun(banking.RefreshFailed, readingNow.Add(-45*time.Minute), banking.KindPermanent))}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "access withdrawn", views: []bankconnect.View{bank("x", one(current()), status(banking.ConnectionReconnectRequired), refused)}, state: "reconnect_required", reading: "reconnect_required", banks: 1, affected: 1},
		{name: "refused, stored status still active", views: []bankconnect.View{bank("x", one(failedWith(banking.KindReconnectRequired)), refused)}, state: "reconnect_required", reading: "reconnect_required", banks: 1, affected: 1},
		{name: "consent date passed, not refused yet", views: []bankconnect.View{bank("x", one(current()), func(v *bankconnect.View) { v.Connection.ConsentValidUntil = readingNow.Add(-time.Hour) })}, state: "fresh", reading: "fresh", banks: 1},
		{name: "disconnected only", views: []bankconnect.View{bank("x", one(current()), status(banking.ConnectionDisconnected))}, state: "disconnected", reading: "disconnected"},
		{name: "disconnected beside fresh", views: []bankconnect.View{ok, bank("x", one(current()), status(banking.ConnectionDisconnected))}, state: "fresh", reading: "fresh", banks: 1},
		{name: "disconnected beside failed", views: []bankconnect.View{bank("y", one(failedWith(banking.KindRetryable)), outage), bank("x", one(current()), status(banking.ConnectionDisconnected))}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "application off", views: []bankconnect.View{bank("x", one(current()), appOff)}, state: "disconnected", reading: "application_off", banks: 1, affected: 1},
		{name: "application off beside fresh", views: []bankconnect.View{ok, bank("x", one(current()), appOff)}, state: "disconnected", reading: "application_off", banks: 2, affected: 1},
		{name: "application off beside stale", views: []bankconnect.View{bank("y", one(stale)), bank("x", one(current()), appOff)}, state: "disconnected", reading: "application_off", banks: 2, affected: 1},
		{name: "access withdrawn and application off", views: []bankconnect.View{bank("x", one(current()), status(banking.ConnectionReconnectRequired), refused)}, state: "reconnect_required", reading: "reconnect_required", banks: 1, affected: 1},
		{name: "never fetched", views: []bankconnect.View{bank("x", one(unfetched()))}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
		{name: "connected, no account yet", views: []bankconnect.View{bank("x", nil)}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
		{name: "one of two never fetched", views: []bankconnect.View{ok, bank("x", one(unfetched()))}, state: "never_refreshed", reading: "never_refreshed", banks: 2, affected: 1},
		{name: "renewed after a refusal", views: []bankconnect.View{bank("x", one(failedWith(banking.KindReconnectRequired)), refused, renewed)}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-20"},
		{name: "renewed, never fetched", views: []bankconnect.View{bank("x", one(acct{sync: banking.AccountSync{LastAttemptAt: readingNow.Add(-45 * time.Minute), LastErrorKind: banking.KindReconnectRequired}}), refused, renewed)}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
		{name: "renewed, then a temporary failure", views: []bankconnect.View{bank("x", one(failedWith(banking.KindRetryable)), lastRun(banking.RefreshFailed, readingNow.Add(-time.Minute), banking.KindRetryable), renewed)}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "renewed, refreshing", views: []bankconnect.View{bank("x", one(failedWith(banking.KindRetryable)), lastRun(banking.RefreshRunning, readingNow.Add(-time.Minute), ""), renewed)}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-20"},
		{name: "renewed, run hung past 30 minutes", views: []bankconnect.View{bank("x", one(failedWith(banking.KindRetryable)), lastRun(banking.RefreshRunning, readingNow.Add(-2*time.Hour), ""), renewed)}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-20"},
		{name: "renewed, run interrupted", views: []bankconnect.View{bank("x", one(failedWith(banking.KindRetryable)), lastRun(banking.RefreshInterrupted, readingNow.Add(-time.Minute), ""), renewed)}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-20"},
		{name: "failed, then an interrupted run without a renewal", views: []bankconnect.View{bank("x", one(failedWith(banking.KindRetryable)), lastRun(banking.RefreshInterrupted, readingNow.Add(-time.Minute), ""))}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "one account fresh, one failed", views: []bankconnect.View{bank("x", one(current(), failedWith(banking.KindRetryable)), lastRun(banking.RefreshPartial, readingNow.Add(-45*time.Minute), banking.KindRetryable))}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "one account fetched, one refused, then renewed", views: []bankconnect.View{bank("x", one(current(), failedWith(banking.KindReconnectRequired)), refused, renewed)}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-20"},
		{name: "reconnect beats failed", views: []bankconnect.View{bank("y", one(failedWith(banking.KindRetryable)), outage), bank("x", one(current()), status(banking.ConnectionReconnectRequired))}, state: "reconnect_required", reading: "reconnect_required", banks: 2, affected: 1},
		{name: "unfinished entry only", views: []bankconnect.View{bank("x", nil, status(banking.ConnectionPending))}, state: "disconnected", reading: "disconnected"},
		{name: "never connected beside fresh", views: []bankconnect.View{ok, bank("x", nil, status(banking.ConnectionFailed))}, state: "fresh", reading: "fresh", banks: 1},
		{name: "old bank date", views: []bankconnect.View{bank("x", one(fetched(readingFetched, "2026-11-17")))}, state: "stale", reading: "old_bank_date", banks: 1, affected: 1, bankDate: "2026-11-17"},
		{name: "old bank date on one of two accounts", views: []bankconnect.View{ok, bank("x", one(current(), fetched(readingFetched, "2026-11-09")))}, state: "stale", reading: "old_bank_date", banks: 2, affected: 1, bankDate: "2026-11-09"},
		{name: "bank date three days behind", views: []bankconnect.View{bank("x", one(fetched(readingFetched, "2026-11-18")))}, state: "fresh", reading: "fresh", banks: 1},
		{name: "fetch dated in the reporting zone", zone: "Europe/Helsinki", views: []bankconnect.View{bank("x", one(fetched(time.Date(2026, 11, 20, 23, 0, 0, 0, time.UTC), "2026-11-17")))}, state: "stale", reading: "old_bank_date", banks: 1, affected: 1, bankDate: "2026-11-17"},
		{name: "bank date unknown", views: []bankconnect.View{bank("x", one(current(), fetched(readingFetched, "")))}, state: "stale", reading: "bank_date_unknown", banks: 1, affected: 1},
		{name: "account no longer reported is ignored", views: []bankconnect.View{bank("x", one(current(), acct{sync: failedWith(banking.KindRetryable).sync, gone: true}))}, state: "fresh", reading: "fresh", banks: 1},
		{name: "no account reported any more", views: []bankconnect.View{bank("x", one(closed(current()), closed(current())), succeeded)}, state: "disconnected", reading: "no_accounts"},
		{name: "no account reported any more, beside fresh", views: []bankconnect.View{ok, bank("x", one(closed(current())))}, state: "fresh", reading: "fresh", banks: 1},
		{name: "no account reported any more, beside stale", views: []bankconnect.View{bank("y", one(stale)), bank("x", one(closed(current())))}, state: "stale", reading: "stale", banks: 1, affected: 1, bankDate: "2026-11-18"},
		{name: "no account reported any more, beside never fetched", views: []bankconnect.View{bank("y", one(unfetched())), bank("x", one(closed(current())))}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
		{name: "no account reported any more, beside disconnected", views: []bankconnect.View{bank("y", one(current()), status(banking.ConnectionDisconnected)), bank("x", one(closed(current())))}, state: "disconnected", reading: "no_accounts"},
		{name: "no account reported any more, refreshing", views: []bankconnect.View{bank("x", one(closed(current())), lastRun(banking.RefreshRunning, readingNow.Add(-time.Minute), ""))}, state: "disconnected", reading: "no_accounts"},
		{name: "no account reported any more, run interrupted", views: []bankconnect.View{bank("x", one(closed(current())), lastRun(banking.RefreshInterrupted, readingNow.Add(-time.Minute), ""))}, state: "disconnected", reading: "no_accounts"},
		{name: "no account reported any more, partial run", views: []bankconnect.View{bank("x", one(closed(current())), lastRun(banking.RefreshPartial, readingNow.Add(-45*time.Minute), banking.KindRetryable))}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "no account reported any more, refresh failed", views: []bankconnect.View{bank("x", one(closed(current())), outage)}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "no account reported any more, access withdrawn", views: []bankconnect.View{bank("x", one(closed(current())), status(banking.ConnectionReconnectRequired), refused)}, state: "reconnect_required", reading: "reconnect_required", banks: 1, affected: 1},
		{name: "fetched, the bank has no account", views: []bankconnect.View{bank("x", nil, succeeded)}, state: "disconnected", reading: "no_accounts"},
		{name: "first refresh failed, no account", views: []bankconnect.View{bank("x", nil, outage)}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
		{name: "fetched empty, then a failed refresh", views: []bankconnect.View{bank("x", nil, outage, fetchedBefore)}, state: "failed", reading: "failed", banks: 1, affected: 1},
		{name: "fetched empty, then renewed", views: []bankconnect.View{bank("x", nil, refused, renewed, fetchedBefore)}, state: "stale", reading: "stale", banks: 1, affected: 1},
		{name: "booked date old, available date newer", views: []bankconnect.View{bank("x", one(alsoAvailable(fetched(readingFetched, "2026-11-17"), "2026-11-20")))}, state: "stale", reading: "old_bank_date", banks: 1, affected: 1, bankDate: "2026-11-17"},
		{name: "booked date current, available date old", views: []bankconnect.View{bank("x", one(alsoAvailable(current(), "2026-11-09")))}, state: "fresh", reading: "fresh", banks: 1},
		{name: "never fetched, with a bank date", views: []bankconnect.View{bank("x", one(fetched(time.Time{}, "2026-11-09")))}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
		{name: "never fetched, balance without a date", views: []bankconnect.View{bank("x", one(fetched(time.Time{}, balanceUndated)))}, state: "never_refreshed", reading: "never_refreshed", banks: 1, affected: 1},
	}
}

// TestMonthBank holds the server's reading of every bank state.
func TestMonthBank(t *testing.T) {
	type golden struct {
		Name        string               `json:"name"`
		Now         time.Time            `json:"now"`
		Zone        string               `json:"zone"`
		Connections []bankConnectionJSON `json:"connections"`
		Bank        monthBankJSON        `json:"bank"`
	}
	var table []golden
	for _, tc := range readingCases() {
		zone := tc.zone
		if zone == "" {
			zone = "UTC"
		}
		ctx := calendar.WithZone(context.Background(), calendar.MustLoadZone(zone))
		got := monthBank(ctx, fakeViews{views: tc.views})
		date := ""
		if got.BankDate != nil {
			date = got.BankDate.String()
		}
		if got.State != tc.state || got.Reading != tc.reading || got.Banks != tc.banks || got.BanksAffected != tc.affected || date != tc.bankDate ||
			got.Connections != len(tc.views) || got.Available != (len(tc.views) > 0) || got.Note == "" {
			t.Errorf("%s: got %+v (bank date %q)", tc.name, got, date)
		}
		g := golden{Name: tc.name, Now: readingNow, Zone: zone, Connections: []bankConnectionJSON{}, Bank: got}
		for _, v := range tc.views {
			g.Connections = append(g.Connections, toBankConnectionJSON(v))
		}
		table = append(table, g)
	}
	// One case a line, so a change to one state shows as one line.
	lines := make([]string, len(table))
	for i, g := range table {
		b, err := json.Marshal(g)
		if err != nil {
			t.Fatal(err)
		}
		lines[i] = string(b)
	}
	want := []byte("[\n" + strings.Join(lines, ",\n") + "\n]\n")
	if *updateReadings {
		if err := os.WriteFile(readingsFile, want, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	have, err := os.ReadFile(readingsFile)
	if err != nil || string(have) != string(want) {
		t.Errorf("%s is out of date (%v): run go test ./internal/httpapi -run TestMonthBank -update-bank-readings", readingsFile, err)
	}
}

func TestMonthBankTimes(t *testing.T) {
	older := readingNow.Add(-72 * time.Hour)
	got := monthBank(context.Background(), fakeViews{views: []bankconnect.View{bank("x", one(current())), bank("y", one(fetched(older, "2026-11-18")))}})
	if got.LastSuccessAt == nil || !got.LastSuccessAt.Equal(readingFetched) || got.OldestSuccess == nil || !got.OldestSuccess.Equal(older) || got.Accounts != 2 {
		t.Fatalf("newest and oldest fetch: %+v", got)
	}
}

func TestMonthBankUnread(t *testing.T) {
	if got := monthBank(context.Background(), nil); got.State != "none" || got.Reading != "none" || got.Available {
		t.Errorf("no source: %+v", got)
	}
	got := monthBank(context.Background(), fakeViews{err: errors.New("db")})
	if got.State != "unknown" || got.Reading != "unknown" || got.Available || got.Note != bankUnknownNote {
		t.Errorf("unreadable: %+v", got)
	}
}
