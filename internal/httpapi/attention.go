package httpapi

import (
	"context"
	"maps"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
)

// AttentionPath is the attention counts route.
const AttentionPath = APIPrefix + "/attention"

// attentionWindowDays is how far back unmatched outgoing transactions are
// counted: bank dates from as_of minus this many days, inclusive.
const attentionWindowDays = 30

// AttentionSource counts what needs attention (internal/store/attention).
// Every count is exact.
type AttentionSource interface {
	// Matches returns the match counts: suggested, the open matches that
	// need review (their bank transaction can no longer back them) and
	// to_review, their union with each match once.
	Matches(ctx context.Context) (matches.Counts, error)
	// PendingSuggestions counts pending model suggestions.
	PendingSuggestions(ctx context.Context) (int, error)
	// AssistantQuestions counts the assistant's open questions.
	AssistantQuestions(ctx context.Context) (int, error)
	// OpenAlerts counts open alerts per kind.
	OpenAlerts(ctx context.Context) (map[string]int, error)
	// UnmatchedOutgoing counts booked, still reported outgoing transactions
	// placed on or after since that have no open payment match.
	UnmatchedOutgoing(ctx context.Context, since calendar.Date) (int, error)
}

type attentionMatchesJSON struct {
	Suggested   int `json:"suggested"`
	NeedsReview int `json:"needs_review"`
	// ToReview is suggested plus the confirmed matches that need review: a
	// suggested match that needs review counts once (decision C-UI-S6-1).
	ToReview int `json:"to_review"`
}

type attentionAlertJSON struct {
	Kind  string `json:"kind"`
	Count int    `json:"count"`
}

type attentionConnectionsJSON struct {
	NeedsAction     int `json:"needs_action"`
	ConsentExpiring int `json:"consent_expiring"`
}

type attentionUnmatchedJSON struct {
	Count int           `json:"count"`
	Since calendar.Date `json:"since"`
}

type attentionOverdueJSON struct {
	Currency money.Currency `json:"currency"`
	Count    int            `json:"count"`
	Amount   money.Money    `json:"amount"`
}

// attentionJSON is what needs the person's attention. A member the caller
// holds no grant for is null, which is not the same as zero: the UI can tell
// "cannot see" from "nothing".
type attentionJSON struct {
	AsOf               calendar.Date             `json:"as_of"`
	Matches            *attentionMatchesJSON     `json:"matches"`
	SuggestionsPending *int                      `json:"suggestions_pending"`
	AssistantQuestions *int                      `json:"assistant_questions"`
	IncomeQuestions    *int                      `json:"income_questions"`
	AlertsOpen         *[]attentionAlertJSON     `json:"alerts_open"`
	Connections        *attentionConnectionsJSON `json:"connections"`
	UnmatchedOutgoing  *attentionUnmatchedJSON   `json:"unmatched_outgoing"`
	Overdue            *[]attentionOverdueJSON   `json:"overdue"`
}

// registerAttention registers GET /attention. A caller needs at least one of
// the grants its members read (commitments:read, decisions:read,
// connections:read, income:read); each member is computed only when the caller holds its
// own grant, and is null otherwise. Overdue comes from the outlook builder
// with no balances and no conversion: one line per currency with a commitment
// still due, each equal to that currency's line of GET /outlook. The build
// reads occurrences through a read-only reader (ADR-0087 amendment), so the
// call writes nothing.
// Connections come from the connection service. Cost is one query per member,
// plus that outlook build for overdue.
func registerAttention(s *Server, src AttentionSource, base outlook.Service, banks *bankconnect.Service, incomeQuestions func(context.Context) (int, error), zone calendar.ZoneFunc, now func() time.Time) {
	if now == nil {
		now = time.Now
	}
	s.HandleAPI("GET "+AttentionPath, RequiresAny(grantCommitmentsRead, grantDecisionsRead, grantConnectionsRead, grantIncomeRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.URL.Query()) > 0 {
			WriteError(w, r, Validation("query", "attention takes no parameters"))
			return
		}
		p, _ := authz.FromContext(r.Context())
		// A member reads a dependency that production always wires. A service
		// wired without it answers 503, rather than panicking or reporting a
		// null that reads as "no grant".
		if (p.Allows(grantCommitmentsRead) || p.Allows(grantDecisionsRead)) && src == nil {
			WriteError(w, r, Unavailable("attention is not available", nil))
			return
		}
		if p.Allows(grantConnectionsRead) && banks == nil {
			WriteError(w, r, Unavailable("bank connections are not available", nil))
			return
		}
		svc := base
		z := calendar.Zone{}
		if zone != nil {
			z = zone.In(r.Context())
			svc.Zone = z
			svc.Today = func() (calendar.Date, error) { return todayIn(z, now) }
		}
		today, err := svc.Today()
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		out := attentionJSON{AsOf: today}
		fail := func(err error) {
			WriteError(w, r, err)
		}
		if p.Allows(grantCommitmentsRead) {
			c, err := src.Matches(r.Context())
			if err != nil {
				fail(err)
				return
			}
			out.Matches = &attentionMatchesJSON{Suggested: c.Suggested, NeedsReview: c.NeedsReview, ToReview: c.ToReview}
			o, err := svc.Build(r.Context(), outlook.Request{})
			if err != nil {
				fail(err)
				return
			}
			lines := make([]attentionOverdueJSON, len(o.Currencies))
			for i, l := range o.Currencies {
				lines[i] = attentionOverdueJSON{Currency: l.Currency, Count: l.OverdueCount, Amount: l.Overdue}
			}
			out.Overdue = &lines
		}
		if p.Allows(grantDecisionsRead) {
			n, err := src.PendingSuggestions(r.Context())
			if err != nil {
				fail(err)
				return
			}
			out.SuggestionsPending = &n
			alerts, err := src.OpenAlerts(r.Context())
			if err != nil {
				fail(err)
				return
			}
			list := make([]attentionAlertJSON, 0, len(alerts))
			for _, k := range slices.Sorted(maps.Keys(alerts)) {
				list = append(list, attentionAlertJSON{Kind: k, Count: alerts[k]})
			}
			out.AlertsOpen = &list
		}
		if p.Allows(grantSortingRead) && src != nil {
			n, err := src.AssistantQuestions(r.Context())
			if err != nil {
				fail(err)
				return
			}
			out.AssistantQuestions = &n
		}
		if p.Allows(grantIncomeRead) && incomeQuestions != nil {
			n, err := incomeQuestions(r.Context())
			if err != nil {
				fail(err)
				return
			}
			out.IncomeQuestions = &n
		}
		if p.Allows(grantConnectionsRead) {
			if banks != nil {
				views, err := banks.List(r.Context())
				if err != nil {
					fail(bankError(w, err))
					return
				}
				c := attentionConnectionsJSON{}
				for _, v := range views {
					switch v.Connection.Status {
					case banking.ConnectionReconnectRequired, banking.ConnectionFailed:
						c.NeedsAction++
					}
					if toBankConnectionJSON(v).ConsentExpiresSoon {
						c.ConsentExpiring++
					}
				}
				out.Connections = &c
			}
			if p.Allows(grantCommitmentsRead) {
				since, err := today.AddDays(-attentionWindowDays)
				if err != nil {
					fail(Internal(err))
					return
				}
				n, err := src.UnmatchedOutgoing(r.Context(), since)
				if err != nil {
					fail(err)
					return
				}
				out.UnmatchedOutgoing = &attentionUnmatchedJSON{Count: n, Since: since}
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		WriteJSON(w, http.StatusOK, out)
	}))
}
