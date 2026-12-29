package httpapi

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
)

type recurringCostJSON struct {
	CommitmentID string               `json:"commitment_id"`
	Name         string               `json:"name"`
	Kind         commitments.Kind     `json:"kind"`
	Amount       money.Money          `json:"amount"`
	Schedule     commitments.Schedule `json:"schedule"`
	EndDate      *calendar.Date       `json:"end_date"`
	Year         money.Money          `json:"year"`
	NextDate     *calendar.Date       `json:"next_date"`
}

type recurringGroupJSON struct {
	// Key is a kind, or the ID of a category, label or bucket; null for the
	// commitments without one.
	Key           *string             `json:"key"`
	Group         *look               `json:"group"`
	Year          money.Money         `json:"year"`
	Month         money.Money         `json:"average_month"`
	Costs         []recurringCostJSON `json:"costs"`
	SharePermille *int                `json:"share_permille"`
}

type recurringMonthJSON struct {
	Month     calendar.YearMonth `json:"month"`
	Monthly   money.Money        `json:"monthly"`
	LessOften money.Money        `json:"less_often"`
	// LessOftenCommitments are the commitments due less often in the month.
	LessOftenCommitments []string `json:"less_often_commitments"`
}

type recurringCurrencyJSON struct {
	Currency money.Currency       `json:"currency"`
	Year     money.Money          `json:"year"`
	Month    money.Money          `json:"average_month"`
	Months   []recurringMonthJSON `json:"months"`
	Groups   []recurringGroupJSON `json:"groups"`
	// Upcoming is null when nothing falls due any more.
	Upcoming *recurringUpcomingJSON `json:"upcoming"`
}

// upcomingPayments is how many next payments Upcoming lists.
const upcomingPayments = 3

// recurringUpcomingJSON is the next payments to fall due, at most one of a
// commitment, and what those listed come to.
type recurringUpcomingJSON struct {
	Total money.Money             `json:"total"`
	Items []recurringUpcomingItem `json:"items"`
}

type recurringUpcomingItem struct {
	CommitmentID string        `json:"commitment_id"`
	Name         string        `json:"name"`
	Date         calendar.Date `json:"date"`
	Amount       money.Money   `json:"amount"`
}

// upcomingOf picks them from a currency's groups, which may list a commitment
// more than once.
func upcomingOf(groups []recurringGroupJSON) (*recurringUpcomingJSON, error) {
	var items []recurringUpcomingItem
	seen := map[string]bool{}
	for _, g := range groups {
		for _, c := range g.Costs {
			if c.NextDate != nil && !seen[c.CommitmentID] {
				seen[c.CommitmentID] = true
				items = append(items, recurringUpcomingItem{CommitmentID: c.CommitmentID, Name: c.Name, Date: *c.NextDate, Amount: c.Amount})
			}
		}
	}
	if len(items) == 0 {
		return nil, nil
	}
	slices.SortFunc(items, func(a, b recurringUpcomingItem) int {
		return cmp.Or(a.Date.Compare(b.Date), strings.Compare(a.Name, b.Name), strings.Compare(a.CommitmentID, b.CommitmentID))
	})
	items = items[:min(len(items), upcomingPayments)]
	total := items[0].Amount
	for _, x := range items[1:] {
		sum, err := total.Add(x.Amount)
		if err != nil {
			return nil, err
		}
		total = sum
	}
	return &recurringUpcomingJSON{Total: total, Items: items}, nil
}

type recurringJSON struct {
	From        calendar.YearMonth      `json:"from"`
	To          calendar.YearMonth      `json:"to"`
	GroupBy     string                  `json:"group_by"`
	Overlapping bool                    `json:"overlapping"`
	Currencies  []recurringCurrencyJSON `json:"currencies"`
	Notice      string                  `json:"notice"`
}

const (
	recurringByKind     = "kind"
	recurringByCategory = "category"
	recurringByLabel    = "label"
	recurringByBucket   = "bucket"
)

// allCommitments reads every commitment.
func allCommitments(ctx context.Context, st commitments.Store) ([]commitments.Commitment, error) {
	var out []commitments.Commitment
	f := commitments.ListFilter{Limit: MaxLimit}
	for {
		cs, err := st.List(ctx, f)
		if err != nil {
			return nil, err
		}
		if len(cs) <= MaxLimit {
			return append(out, cs...), nil
		}
		out = append(out, cs[:MaxLimit]...)
		f.After = cs[MaxLimit-1].ID
	}
}

// commitmentGroups returns the keys of the groups a commitment is in, and notes
// their looks.
func commitmentGroups(ctx context.Context, st organisation.Store, groupBy string, c commitments.Commitment, looks map[string]*look) ([]string, error) {
	if groupBy == recurringByKind {
		return []string{string(c.Kind)}, nil
	}
	a, err := st.Get(ctx, organisation.ObjectRef{Type: organisation.ObjectCommitment, ID: c.ID})
	if err != nil {
		return nil, err
	}
	var defs []organisation.Definition
	switch groupBy {
	case recurringByCategory:
		if a.Category != nil && a.Category.Category != nil {
			defs = []organisation.Definition{*a.Category.Category}
		}
	case recurringByLabel:
		for _, l := range a.Labels {
			defs = append(defs, l.Label)
		}
	default:
		defs = a.Buckets
	}
	var keys []string
	for _, d := range defs {
		keys = append(keys, d.ID)
		looks[d.ID] = &look{ID: d.ID, Name: d.Name, Color: d.Color, Icon: d.Icon}
	}
	return keys, nil
}

func registerRecurringCosts(s *Server, d Deps, todayFn today) {
	s.HandleAPI("GET "+RecurringCostsPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		values := r.URL.Query()
		for k, v := range values {
			if k != "group_by" || len(v) != 1 {
				WriteError(w, r, Validation(k, "recurring costs take group_by, once"))
				return
			}
		}
		groupBy := recurringByKind
		if values.Has("group_by") {
			groupBy = values.Get("group_by")
		}
		if !slices.Contains([]string{recurringByKind, recurringByCategory, recurringByLabel, recurringByBucket}, groupBy) {
			WriteError(w, r, Validation("group_by", "group_by must be kind, category, label or bucket"))
			return
		}
		// Categories, labels and buckets are organisation data.
		if groupBy != recurringByKind && !requireAlso(w, r, grantOrganisationRead) {
			return
		}
		t, err := todayFn(r.Context())
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		cs, err := allCommitments(r.Context(), d.Commitments)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		looks := map[string]*look{}
		byID := map[string]commitments.Commitment{}
		in := make([]spending.Commitment, 0, len(cs))
		for _, c := range cs {
			keys, err := commitmentGroups(r.Context(), d.Organisation, groupBy, c, looks)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			byID[c.ID] = c
			in = append(in, spending.Commitment{ID: c.ID, Name: c.Name, Terms: occurrences.TermsOf(c.Fields), Groups: keys})
		}
		overlapping := groupBy == recurringByLabel || groupBy == recurringByBucket
		res, err := spending.ComputeRecurring(in, overlapping, t)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		out := recurringJSON{From: res.From, To: res.To, GroupBy: groupBy, Overlapping: res.Overlapping, Currencies: []recurringCurrencyJSON{}, Notice: spending.RecurringNotice}
		for _, c := range res.Currencies {
			cj := recurringCurrencyJSON{Currency: c.Currency, Year: c.Year, Month: c.Month, Months: []recurringMonthJSON{}, Groups: []recurringGroupJSON{}}
			for _, m := range c.Months {
				cj.Months = append(cj.Months, recurringMonthJSON{Month: m.Month, Monthly: m.Monthly, LessOften: m.LessOften, LessOftenCommitments: m.LessCounts})
			}
			for _, g := range c.Groups {
				gj := recurringGroupJSON{Key: strPtr(g.Key), Group: looks[g.Key], Year: g.Year, Month: g.Month, SharePermille: g.SharePermille, Costs: []recurringCostJSON{}}
				for _, cost := range g.Costs {
					src := byID[cost.CommitmentID]
					x := recurringCostJSON{CommitmentID: src.ID, Name: src.Name, Kind: src.Kind, Amount: src.Amount, Schedule: src.Schedule, EndDate: src.EndDate, Year: cost.Year}
					if !cost.Next.IsZero() {
						next := cost.Next
						x.NextDate = &next
					}
					gj.Costs = append(gj.Costs, x)
				}
				cj.Groups = append(cj.Groups, gj)
			}
			if cj.Upcoming, err = upcomingOf(cj.Groups); err != nil {
				WriteError(w, r, err)
				return
			}
			out.Currencies = append(out.Currencies, cj)
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, out)
	}))
}
