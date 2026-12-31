package income

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

const (
	// margin is how many days around a range are read, so that a transaction
	// near its edge is compared with every day it may be.
	margin = 3 * AskDays
	// runBack is how many days back [Service.Run] links.
	runBack = 366
	// historyMonths is how far back regular income is looked for: three
	// payments of a yearly one.
	historyMonths = 37
)

// AccountInfo is what a day needs to know of its account.
type AccountInfo struct {
	Name        string
	Institution string
	// CheckedAt is when the account was last read; zero when it never was.
	CheckedAt time.Time
}

// Service answers what is expected and what of it arrived.
type Service struct {
	Store     Store
	Facts     proposals.FactReader
	Texts     proposals.TextReader
	Merchants proposals.MerchantReader
	// Accounts reads the accounts of every bank.
	Accounts func(ctx context.Context) (map[banking.AccountID]AccountInfo, error)
	Today    func() (calendar.Date, error)
	Zone     calendar.ZoneFunc
}

// Snapshot is the expected income of a range of days with what the bank shows
// for it.
type Snapshot struct {
	Today    calendar.Date
	Incomes  map[string]Income
	Accounts map[banking.AccountID]AccountInfo
	// Days are by expected day, then by name.
	Days []Day
	// links are the certain links not stored yet.
	links []Link
	zone  calendar.Zone
}

// Checked is the day an account was last read.
func (s Snapshot) Checked(id banking.AccountID) calendar.Date {
	at := s.Accounts[id].CheckedAt
	if at.IsZero() {
		return calendar.Date{}
	}
	d, err := orUTC(s.zone).DateOf(at)
	if err != nil {
		return calendar.Date{}
	}
	return d
}

// State is the state of one of the days.
func (s Snapshot) State(d Day) State { return d.StateOn(s.Today, s.Checked(d.AccountID)) }

// Questions counts the booked transactions that wait for an answer, each once.
func (s Snapshot) Questions() int {
	ids := map[banking.TransactionID]bool{}
	for _, d := range s.Days {
		for _, q := range d.Questions {
			if !q.Pending {
				ids[q.ID] = true
			}
		}
	}
	return len(ids)
}

func shift(d calendar.Date, n int) calendar.Date {
	if s, err := d.AddDays(n); err == nil {
		return s
	}
	return d
}

// DaysOf returns the days of an income expected from from through to: the
// stored ones, and those of the schedule after the last change. A stored day
// after the income's end is left out unless something was said about it.
func DaysOf(i Income, stored []Day, from, to calendar.Date) []Day {
	var out []Day
	for _, d := range stored {
		if d.Void || d.Expected.Before(from) || d.Expected.After(to) ||
			!i.End.IsZero() && d.Scheduled.After(i.End) && d.Decision == "" && len(d.Arrivals) == 0 {
			continue
		}
		d.IncomeID, d.Name, d.AccountID, d.PayerKey, d.StartsStretch, d.Split = i.ID, i.Name, i.AccountID, i.PayerKey, i.StartsStretch, i.Split
		out = append(out, d)
	}
	if first := shift(i.Since, 1); from.Before(first) {
		from = first
	}
	for _, s := range Upcoming(i, stored, from, to) {
		out = append(out, Day{IncomeID: i.ID, Name: i.Name, AccountID: i.AccountID, PayerKey: i.PayerKey, StartsStretch: i.StartsStretch,
			Scheduled: s.Scheduled, Expected: s.Expected, Amount: i.Amount, Kind: i.Kind, Split: i.Split})
	}
	return out
}

// Snapshot returns the days expected from from through to. It stores nothing.
func (s Service) Snapshot(ctx context.Context, from, to calendar.Date) (Snapshot, error) {
	today, err := s.Today()
	if err != nil {
		return Snapshot{}, fmt.Errorf("income: resolving today: %w", err)
	}
	out := Snapshot{Today: today, Incomes: map[string]Income{}, Accounts: map[banking.AccountID]AccountInfo{}, Days: []Day{}, zone: s.Zone.In(ctx)}
	incomes, err := s.Store.List(ctx)
	if err != nil || len(incomes) == 0 {
		return out, err
	}
	stored, err := s.Store.StoredDays(ctx)
	if err != nil {
		return out, err
	}
	of := map[string][]Day{}
	linked := map[banking.TransactionID]bool{}
	for _, d := range stored {
		of[d.IncomeID] = append(of[d.IncomeID], d)
		for _, a := range d.Arrivals {
			linked[a.TransactionID] = linked[a.TransactionID] || a.State == Confirmed
		}
	}
	var days []Day
	for _, i := range incomes {
		out.Incomes[i.ID] = i
		days = append(days, DaysOf(i, of[i.ID], shift(from, -margin), shift(to, margin))...)
	}
	last := shift(to, margin)
	if soon := shift(today, margin); last.After(soon) {
		last = soon
	}
	var txns []Transaction
	if first := shift(from, -margin-AskDays); !first.After(last) {
		var left map[banking.TransactionID]bool
		if txns, left, err = s.incoming(ctx, first, last); err != nil {
			return out, err
		}
		for i := range days {
			for n, a := range days[i].Arrivals {
				if left[a.TransactionID] {
					days[i].Arrivals = slices.Clone(days[i].Arrivals)
					days[i].Arrivals[n].Counts = false
				}
			}
		}
	}
	// A day outside the range can hold a transaction dated inside it.
	matched, links := Match(days, slices.DeleteFunc(txns, func(t Transaction) bool { return linked[t.ID] }))
	out.links = links
	for _, d := range matched {
		if !d.Expected.Before(from) && !d.Expected.After(to) {
			out.Days = append(out.Days, d)
		}
	}
	slices.SortFunc(out.Days, func(a, b Day) int {
		if c := a.Expected.Compare(b.Expected); c != 0 {
			return c
		}
		if c := strings.Compare(a.Name, b.Name); c != 0 {
			return c
		}
		return strings.Compare(a.IncomeID, b.IncomeID)
	})
	if s.Accounts != nil {
		if out.Accounts, err = s.Accounts(ctx); err != nil {
			return out, err
		}
	}
	return out, nil
}

func orUTC(z calendar.Zone) calendar.Zone {
	if z.IsZero() {
		return calendar.MustLoadZone("UTC")
	}
	return z
}

// incoming returns the transactions of a range that can be an income, and those
// left out as own transfers.
func (s Service) incoming(ctx context.Context, from, to calendar.Date) ([]Transaction, map[banking.TransactionID]bool, error) {
	// A pair of an own transfer is only sure when all its candidates are read.
	const pair = 2 * cashflow.PairWindowDays
	facts, err := s.Facts.Facts(ctx, shift(from, -pair), shift(to, pair))
	if err != nil {
		return nil, nil, err
	}
	texts, err := s.Texts.Texts(ctx)
	if err != nil {
		return nil, nil, err
	}
	resolved, err := s.Merchants.AllResolved(ctx)
	if err != nil {
		return nil, nil, err
	}
	names := map[string]string{}
	transfers := cashflow.FindTransfers(facts.Rows)
	left := map[banking.TransactionID]bool{}
	for id := range transfers.LeftOut {
		left[id] = true
	}
	var out []Transaction
	for _, r := range facts.Rows {
		pending := r.Status == banking.StatusPending && !r.NoLongerReported && !r.Superseded && r.Mark != cashflow.MarkOwnTransfer
		if r.Amount.Sign() <= 0 || r.Kind == string(presentation.KindRefund) || !transfers.Counts(r) && !pending || r.Date.Before(from) || r.Date.After(to) {
			continue
		}
		t := Transaction{ID: r.ID, AccountID: r.AccountID, Amount: r.Amount, Date: r.Date, Pending: pending,
			Doubt: transfers.Check[r.ID] || r.Kind == string(presentation.KindOwnTransfer)}
		t.Text = strings.TrimSpace(texts[r.ID].Counterparty)
		if t.Text == "" {
			t.Text = strings.TrimSpace(texts[r.ID].Description)
		}
		t.Name = t.Text
		if id := resolved[r.ID]; id != "" {
			if _, ok := names[id]; !ok {
				if names[id], err = s.merchant(ctx, id); err != nil {
					return nil, nil, err
				}
			}
			if names[id] != "" {
				t.Keys, t.Name = append(t.Keys, id), names[id]
			}
		}
		if k, ok := merchants.AliasKey(t.Text); ok {
			t.Keys = append(t.Keys, k)
		}
		out = append(out, t)
	}
	return out, left, nil
}

func (s Service) merchant(ctx context.Context, id string) (string, error) {
	e, err := s.Merchants.GetEntity(ctx, id)
	if errors.Is(err, resource.ErrNotFound) {
		return "", nil
	}
	return e.DisplayName, err
}

// PayerNames says what to call the payers known by keys: a merchant's name,
// or how the bank wrote it last. A payer with no payment left is its key.
func (s Service) PayerNames(ctx context.Context, keys []string) (map[string]string, error) {
	out := map[string]string{}
	written := false
	for _, k := range keys {
		if !resource.ValidID(k) {
			out[k], written = k, true
			continue
		}
		name, err := s.merchant(ctx, k)
		if err != nil {
			return nil, err
		}
		out[k] = name
	}
	if !written {
		return out, nil
	}
	today, err := s.Today()
	if err != nil {
		return nil, err
	}
	payments, _, err := s.incoming(ctx, shift(today, -nameBack), today)
	if err != nil {
		return nil, err
	}
	last := map[string]calendar.Date{}
	for _, t := range payments {
		k, ok := merchants.AliasKey(t.Text)
		if _, asked := out[k]; ok && asked && !t.Date.Before(last[k]) {
			out[k], last[k] = t.Text, t.Date
		}
	}
	return out, nil
}

// nameBack is how many days back a payer's name is looked for.
const nameBack = 400

// Run stores the days that are near and the certain links. It returns how many
// links it made.
func (s Service) Run(ctx context.Context) (int, error) {
	if err := s.Store.Prepare(ctx); err != nil {
		return 0, err
	}
	today, err := s.Today()
	if err != nil {
		return 0, err
	}
	snap, err := s.Snapshot(ctx, shift(today, -runBack), shift(today, StoreDays))
	if err != nil || len(snap.links) == 0 {
		return 0, err
	}
	return s.Store.LinkCertain(ctx, snap.links)
}

// Day returns one day of an income.
func (s Service) Day(ctx context.Context, id string, scheduled calendar.Date) (Snapshot, Day, error) {
	snap, err := s.Snapshot(ctx, shift(scheduled, -WaitDays), shift(scheduled, WaitDays))
	if err != nil {
		return snap, Day{}, err
	}
	for _, d := range snap.Days {
		if d.IncomeID == id && d.Scheduled == scheduled {
			return snap, d, nil
		}
	}
	return snap, Day{}, ErrNoDay
}

// Payer returns the key to learn from a transaction the person links.
func (s Service) Payer(ctx context.Context, id banking.TransactionID) (string, error) {
	resolved, err := s.Merchants.AllResolved(ctx)
	if err != nil {
		return "", err
	}
	if m := resolved[id]; m != "" {
		return m, nil
	}
	texts, err := s.Texts.Texts(ctx)
	if err != nil {
		return "", err
	}
	text := strings.TrimSpace(texts[id].Counterparty)
	if text == "" {
		text = strings.TrimSpace(texts[id].Description)
	}
	k, _ := merchants.AliasKey(text)
	return k, nil
}

// Offers returns the regular income found in the transactions that is not
// expected yet and that the person did not dismiss.
func (s Service) Offers(ctx context.Context) ([]Offer, error) {
	today, err := s.Today()
	if err != nil {
		return nil, err
	}
	since, err := today.YearMonth().AddMonths(-historyMonths)
	if err != nil {
		return nil, err
	}
	txns, _, err := s.incoming(ctx, since.First(), today)
	if err != nil {
		return nil, err
	}
	kinds, err := s.kinds(ctx, since.First(), today)
	if err != nil {
		return nil, err
	}
	txns = slices.DeleteFunc(txns, func(t Transaction) bool { return t.Doubt || kinds[t.ID] == string(presentation.KindTransfer) })
	found, err := Find(ctx, txns, today)
	if err != nil || len(found) == 0 {
		return nil, err
	}
	gone, err := s.Store.Dismissals(ctx)
	if err != nil {
		return nil, err
	}
	incomes, err := s.Store.List(ctx)
	if err != nil {
		return nil, err
	}
	stored, err := s.Store.StoredDays(ctx)
	if err != nil {
		return nil, err
	}
	linked := map[banking.TransactionID]bool{}
	running := map[string]bool{}
	for _, i := range incomes {
		running[i.ID] = i.End.IsZero() || !i.End.Before(today)
	}
	for _, d := range stored {
		for _, a := range d.Arrivals {
			if a.State == Confirmed && running[d.IncomeID] {
				linked[a.TransactionID] = true
			}
		}
	}
	dismissed := func(o Offer) bool {
		return slices.ContainsFunc(gone, func(k string) bool { return SameSeries(k, o.Key) })
	}
	found = slices.DeleteFunc(found, func(o Offer) bool {
		return o.linked(linked) || dismissed(o) || slices.ContainsFunc(incomes, func(i Income) bool { return running[i.ID] && covers(i, o) })
	})
	return slices.DeleteFunc(Combine(found), dismissed), nil
}

func (s Service) kinds(ctx context.Context, from, to calendar.Date) (map[banking.TransactionID]string, error) {
	facts, err := s.Facts.Facts(ctx, from, to)
	if err != nil {
		return nil, err
	}
	out := map[banking.TransactionID]string{}
	for _, r := range facts.Rows {
		out[r.ID] = r.Kind
	}
	return out, nil
}

// covers reports whether an income is the one an offer describes: the same
// currency, a day near the offer's next one, and its payer or an amount like
// it.
func covers(i Income, o Offer) bool {
	if i.Amount.Currency() != o.Draft.Amount.Currency() || i.AccountID != "" && i.AccountID != o.Draft.AccountID {
		return false
	}
	payer := slices.ContainsFunc(o.Payments, func(t Transaction) bool { return t.from(i.PayerKey) })
	if !payer && (i.PayerKey != "" || !near(i.Amount, o.Draft.Amount, 4)) {
		return false
	}
	// The start is left out: an income entered to begin later is still it.
	n := o.Next.Expected
	start := i.Start
	if start.After(n) && i.Schedule.Kind != EveryWeeks {
		start = n.YearMonth().First()
	}
	return len(i.Schedule.Days(start, i.End, shift(n, -WaitDays), shift(n, WaitDays))) > 0
}
