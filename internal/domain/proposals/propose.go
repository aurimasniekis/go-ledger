package proposals

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

// MaxName is the longest name of a proposal.
const MaxName = 100

var (
	// ErrNotASeries: the payments are not a series: fewer than two, not all
	// payments that count, of several currencies, too far apart in amount or
	// not a whole number of months apart, or no longer running.
	ErrNotASeries = errors.New("these payments are not a running series")
	// ErrDismissed: the person said no to this series, or already made a
	// commitment of it.
	ErrDismissed = errors.New("this series was dismissed or accepted already")
	// ErrCovered: a recorded commitment already stands for the series.
	ErrCovered = errors.New("a commitment already stands for this series")
	// ErrSuggestion: the name or what it looks like is not usable.
	ErrSuggestion = errors.New("a suggestion needs a name of 1 to 100 characters and looks_like subscription, service or contract")
)

// Suggestion is a series the assistant saw. It names the payments; what the
// series is comes from them, by the same rule as for the series found here,
// except that two payments are enough.
type Suggestion struct {
	TransactionIDs []banking.TransactionID
	Name           string
	Looks          Looks
}

// Propose records a suggestion as an open proposal of origin model and returns
// it, or the open proposal that already stands for the series.
func (s Service) Propose(ctx context.Context, sg Suggestion, today calendar.Date) (Proposal, error) {
	name := strings.TrimSpace(sg.Name)
	if name == "" || utf8.RuneCountInString(name) > MaxName || !slices.Contains([]Looks{LooksSubscription, LooksService, LooksContract}, sg.Looks) {
		return Proposal{}, ErrSuggestion
	}
	all, err := s.payments(ctx, today)
	if err != nil {
		return Proposal{}, err
	}
	var chosen []Payment
	for _, p := range all {
		if slices.Contains(sg.TransactionIDs, p.ID) {
			chosen = append(chosen, p)
		}
	}
	ids := slices.Clone(sg.TransactionIDs)
	slices.Sort(ids)
	if len(chosen) != len(slices.Compact(ids)) {
		return Proposal{}, ErrNotASeries
	}
	series, ok := seriesFrom(chosen, today)
	if !ok {
		return Proposal{}, ErrNotASeries
	}
	cs, err := s.commitments(ctx)
	if err != nil {
		return Proposal{}, err
	}
	series.Name, series.Looks = name, sg.Looks
	if covered(series, series.Payments[len(series.Payments)-1].Date, cs, today) {
		return Proposal{}, ErrCovered
	}
	stored, err := s.Store.List(ctx)
	if err != nil {
		return Proposal{}, err
	}
	change := Reconcile(stored, []Series{series})
	if len(change.Create) > 0 {
		change.Create[0].Origin = OriginModel
	}
	if err := s.Store.Apply(ctx, change); err != nil {
		return Proposal{}, err
	}
	if stored, err = s.Store.List(ctx); err != nil {
		return Proposal{}, err
	}
	for _, p := range stored {
		if slices.ContainsFunc(series.Payments, func(x Payment) bool { return slices.Contains(p.TransactionIDs, x.ID) }) ||
			payee(p.SeriesKey) == payee(Key(series)) && Same(p.Amount, series.Amount) {
			if p.State != StateOpen {
				return Proposal{}, ErrDismissed
			}
			return p, nil
		}
	}
	return Proposal{}, ErrNotASeries
}
