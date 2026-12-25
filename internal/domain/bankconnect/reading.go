package bankconnect

import (
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

// The one server rule for what the bank data as a whole reads as. It is the
// rule of the screens (web/src/features/banking/diagnosis.ts and the pillReading
// of web/src/components/shell/freshness-pill.tsx), so that an API client is told
// what a person sees. The two are held together by one table of bank states
// that both sides test (internal/httpapi/monthbank_test.go). Change them
// together.

// ReadingState is what the bank data as a whole reads as.
type ReadingState string

// The readings, in the order they win: the first that applies to any counted
// bank is the reading.
const (
	// ReadingNone: there is no bank connection.
	ReadingNone ReadingState = "none"
	// ReadingDisconnected: there are connections, and none is being fetched.
	ReadingDisconnected ReadingState = "disconnected"
	// ReadingReconnectRequired: a bank's access has ended or was withdrawn.
	ReadingReconnectRequired ReadingState = "reconnect_required"
	// ReadingFailed: a bank's latest refresh failed.
	ReadingFailed ReadingState = "failed"
	// ReadingApplicationOff: a bank's application is off, so it is not fetched.
	ReadingApplicationOff ReadingState = "application_off"
	// ReadingStale: a bank's last fetch is too old, or predates a renewal.
	ReadingStale ReadingState = "stale"
	// ReadingOldBankDate: a bank's own date lags its fetch.
	ReadingOldBankDate ReadingState = "old_bank_date"
	// ReadingBankDateUnknown: a fetched account has no readable bank date.
	ReadingBankDateUnknown ReadingState = "bank_date_unknown"
	// ReadingNeverRefreshed: nothing was fetched yet from some or all banks.
	ReadingNeverRefreshed ReadingState = "never_refreshed"
	// ReadingFresh: every counted bank is current.
	ReadingFresh ReadingState = "fresh"
	// ReadingNoAccounts: no bank is counted, and at least one that was fetched
	// reports no account. Beside counted banks such a bank says nothing.
	ReadingNoAccounts ReadingState = "no_accounts"
)

// bankDateLagDays is how far the bank's own date may be behind the fetch
// before the data is no longer called current (decision UI-3).
const bankDateLagDays = 3

// Reading is the bank data as a whole. The counted banks are those Ledger
// still fetches and those whose application is off: a bank the person
// disconnected, an entry that never finished connecting and a bank that was
// fetched and reports no account are not counted.
type Reading struct {
	State ReadingState
	// Banks is how many banks are counted.
	Banks int
	// Affected is how many of them the state is about; 0 for none,
	// disconnected and fresh.
	Affected int
	// Accounts is how many accounts the banks still fetched report.
	Accounts int
	// BankDate is the oldest bank date the state speaks of: over every such
	// account when stale, over the lagging ones when old. Zero otherwise.
	BankDate calendar.Date
	// OldestSuccessAt is the oldest of the counted accounts' last successful
	// fetches; zero if nothing was ever fetched.
	OldestSuccessAt time.Time
}

// freshnessRank orders account states from worst to best.
var freshnessRank = map[banking.FreshnessState]int{
	banking.FreshnessReconnectRequired: 0, banking.FreshnessDisconnected: 1, banking.FreshnessFailed: 2,
	banking.FreshnessStale: 3, banking.FreshnessNeverRefreshed: 4, banking.FreshnessFresh: 5,
}

// Freshness is the connection's own summary (the freshness member of a bank
// connection): the worst state of the accounts an active connection still
// reports, never_refreshed when it reports none (no account yet, or all of them
// closed: nothing current comes from it), and otherwise what its status alone
// says.
func (v View) Freshness() banking.FreshnessState {
	switch v.Connection.Status {
	case banking.ConnectionReconnectRequired:
		return banking.FreshnessReconnectRequired
	case banking.ConnectionFailed:
		return banking.FreshnessFailed
	case banking.ConnectionActive:
	default:
		return banking.FreshnessDisconnected
	}
	live := reported(v)
	if len(live) == 0 {
		return banking.FreshnessNeverRefreshed
	}
	worst := banking.FreshnessFresh
	for _, a := range live {
		if freshnessRank[a.Freshness.State] < freshnessRank[worst] {
			worst = a.Freshness.State
		}
	}
	return worst
}

// access is what the latest refresh says about the consent of a connection.
type access int

const (
	accessAsStored access = iota
	// accessRefused: a reconnect is needed.
	accessRefused
	// accessRenewed: the bank's answers predate the current consent.
	accessRenewed
)

func (v View) access() access {
	c := v.Connection
	switch c.Status {
	case banking.ConnectionReconnectRequired:
		return accessRefused
	case banking.ConnectionActive:
	default:
		return accessAsStored
	}
	granted := c.ConsentGrantedAt
	if r := v.LastRun; r != nil && r.ErrorKind != "" && r.Outcome != banking.RefreshSucceeded {
		// A run that began before the consent speaks for the old access,
		// whatever error it met first.
		if !granted.IsZero() && r.StartedAt.Before(granted) {
			return accessRenewed
		}
		if r.ErrorKind == banking.KindReconnectRequired {
			return accessRefused
		}
		return accessAsStored
	}
	// A run that has not finished says nothing yet, while the accounts keep
	// what they met before it: an old refusal, or a failure with no success
	// since the consent, still belongs to the access from before the renewal.
	// This lasts until another run finishes, also after an interrupted one.
	r := v.LastRun
	if granted.IsZero() || r == nil || (r.Outcome != banking.RefreshRunning && r.Outcome != banking.RefreshInterrupted) {
		return accessAsStored
	}
	for _, a := range v.Accounts {
		f := a.Freshness
		if a.NoLonger || (f.State != banking.FreshnessFailed && f.State != banking.FreshnessReconnectRequired) {
			continue
		}
		if f.State == banking.FreshnessReconnectRequired || f.LastErrorKind == banking.KindReconnectRequired ||
			f.LastSuccessAt.IsZero() || f.LastSuccessAt.Before(granted) {
			return accessRenewed
		}
	}
	return accessAsStored
}

// reading is one bank's freshness as the screens show it: the stored summary
// read with the bank's access.
func (v View) reading() banking.FreshnessState {
	c, stored := v.Connection, v.Freshness()
	switch v.access() {
	case accessRenewed:
		for _, a := range v.Accounts {
			if !a.Freshness.LastSuccessAt.IsZero() {
				return banking.FreshnessStale
			}
		}
		return banking.FreshnessNeverRefreshed
	case accessRefused:
		return banking.FreshnessReconnectRequired
	}
	if stored == banking.FreshnessReconnectRequired || (stored == banking.FreshnessFailed && c.LastErrorKind == banking.KindReconnectRequired) {
		return banking.FreshnessReconnectRequired
	}
	// With no reported account nothing else tells that the latest refresh
	// failed, and a bank fetched before is not "not fetched yet".
	if c.Status == banking.ConnectionActive && len(reported(v)) == 0 && v.wasFetched() && v.runFailed() {
		return banking.FreshnessFailed
	}
	return stored
}

// wasFetched reports whether anything was ever fetched from the bank: the
// latest refresh succeeded, or an account, reported or not, has a success.
func (v View) wasFetched() bool {
	if v.LastRun != nil && v.LastRun.Outcome == banking.RefreshSucceeded {
		return true
	}
	for _, a := range v.Accounts {
		if !a.Freshness.LastSuccessAt.IsZero() {
			return true
		}
	}
	return false
}

// runFailed reports whether the latest refresh met an error it did not get past.
func (v View) runFailed() bool {
	r := v.LastRun
	return r != nil && r.ErrorKind != "" && r.Outcome != banking.RefreshSucceeded
}

// noAccounts reports whether the bank was fetched and reports no account, with
// nothing wrong with its access or its latest refresh.
func (v View) noAccounts() bool {
	return v.Connection.Status == banking.ConnectionActive && len(reported(v)) == 0 && v.wasFetched() && !v.runFailed() && v.access() == accessAsStored
}

// applicationOff reports whether the connection reads as disconnected only
// because its bank application is not in force.
func (v View) applicationOff() bool {
	return v.Connection.Status == banking.ConnectionDisconnected && v.Schedule != nil && v.Schedule.Schedule == bankimport.ScheduleNoProvider
}

// bankDate is the bank's own date for an account: the latest reference date
// among its balances, booked ones first. It is unknown (false) when no balance
// has a date or any date does not parse.
func (a AccountView) bankDate() (calendar.Date, bool) {
	var booked, latest calendar.Date
	for _, b := range a.Balances {
		if b.ReferenceDate == "" {
			continue
		}
		d, err := calendar.ParseDate(b.ReferenceDate)
		if err != nil {
			return calendar.Date{}, false
		}
		if latest.IsZero() || d.After(latest) {
			latest = d
		}
		if b.Type == banking.BalanceBooked && (booked.IsZero() || d.After(booked)) {
			booked = d
		}
	}
	if !booked.IsZero() {
		return booked, true
	}
	return latest, !latest.IsZero()
}

// lags reports whether the bank date d is too far behind the fetch at
// fetchedAt, by calendar date in zone. Without a fetch it cannot be current.
func lags(fetchedAt time.Time, d calendar.Date, zone calendar.Zone) bool {
	if fetchedAt.IsZero() {
		return true
	}
	day, err := zone.DateOf(fetchedAt)
	return err != nil || d.DaysUntil(day) > bankDateLagDays
}

func reported(v View) []AccountView {
	out := make([]AccountView, 0, len(v.Accounts))
	for _, a := range v.Accounts {
		if !a.NoLonger {
			out = append(out, a)
		}
	}
	return out
}

func earlier(a, b calendar.Date) calendar.Date {
	if a.IsZero() || b.Before(a) {
		return b
	}
	return a
}

// Read reads every connection into one reading. zone is the reporting zone, in
// which a fetch is dated; the zero zone means UTC.
func Read(views []View, zone calendar.Zone) Reading {
	if zone.IsZero() {
		zone = calendar.MustLoadZone("UTC")
	}
	var fetched, off []View
	var empty int
	for _, v := range views {
		switch {
		case v.noAccounts():
			empty++
		case v.Connection.Status == banking.ConnectionActive || v.Connection.Status == banking.ConnectionReconnectRequired:
			fetched = append(fetched, v)
		case v.applicationOff():
			off = append(off, v)
		}
	}
	out := Reading{Banks: len(fetched) + len(off)}
	if out.Banks == 0 {
		out.State = ReadingNone
		switch {
		case empty > 0:
			out.State = ReadingNoAccounts
		case len(views) > 0:
			out.State = ReadingDisconnected
		}
		return out
	}
	for _, v := range append(append([]View{}, fetched...), off...) {
		for _, a := range reported(v) {
			if t := a.Freshness.LastSuccessAt; !t.IsZero() && (out.OldestSuccessAt.IsZero() || t.Before(out.OldestSuccessAt)) {
				out.OldestSuccessAt = t
			}
		}
	}
	for _, v := range fetched {
		out.Accounts += len(reported(v))
	}
	is := map[banking.FreshnessState]int{}
	for _, v := range fetched {
		is[v.reading()]++
	}
	state := func(s ReadingState, affected int) Reading {
		out.State, out.Affected = s, affected
		return out
	}
	if n := is[banking.FreshnessReconnectRequired]; n > 0 {
		return state(ReadingReconnectRequired, n)
	}
	if n := is[banking.FreshnessFailed]; n > 0 {
		return state(ReadingFailed, n)
	}
	if len(off) > 0 {
		return state(ReadingApplicationOff, len(off))
	}
	if n := is[banking.FreshnessStale]; n > 0 {
		for _, v := range fetched {
			for _, a := range reported(v) {
				if d, ok := a.bankDate(); ok {
					out.BankDate = earlier(out.BankDate, d)
				}
			}
		}
		return state(ReadingStale, n)
	}
	var lagging, unknown int
	for _, v := range fetched {
		var behind, dateless bool
		for _, a := range reported(v) {
			d, ok := a.bankDate()
			switch {
			case !ok:
				dateless = dateless || v.reading() != banking.FreshnessNeverRefreshed
			case lags(a.Freshness.LastSuccessAt, d, zone):
				behind = true
				out.BankDate = earlier(out.BankDate, d)
			}
		}
		if behind {
			lagging++
		}
		if dateless {
			unknown++
		}
	}
	anyFetch := !out.OldestSuccessAt.IsZero()
	if lagging > 0 && anyFetch {
		return state(ReadingOldBankDate, lagging)
	}
	out.BankDate = calendar.Date{}
	if unknown > 0 && anyFetch {
		return state(ReadingBankDateUnknown, unknown)
	}
	switch never := is[banking.FreshnessNeverRefreshed]; {
	case !anyFetch:
		return state(ReadingNeverRefreshed, out.Banks)
	case never > 0:
		return state(ReadingNeverRefreshed, never)
	}
	return state(ReadingFresh, 0)
}
