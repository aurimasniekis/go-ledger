package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
)

// AlertKindsPath lists the kinds of alert with what each is doing (ADR-0125).
const AlertKindsPath = APIPrefix + "/alert-kinds"

// AlertKindState is one kind as it stands.
type AlertKindState struct {
	Info    alerts.Info
	Setting alerts.Setting
	// Available is false while the part of Ledger that the kind watches is not
	// there, so nothing is checked.
	Available   bool
	LastChecked time.Time
	NextCheck   time.Time
}

// AlertKindReader reports every kind.
type AlertKindReader interface {
	AlertKinds(ctx context.Context) []AlertKindState
}

type alertKindJSON struct {
	Kind        alerts.Kind  `json:"kind"`
	Group       alerts.Group `json:"group"`
	Title       string       `json:"title"`
	Raised      string       `json:"raised"`
	Template    string       `json:"template"`
	Cleared     string       `json:"cleared"`
	Unit        *alerts.Unit `json:"unit"`
	Value       *int         `json:"value"`
	Amount      *string      `json:"amount"`
	Currency    *string      `json:"currency"`
	Enabled     bool         `json:"enabled"`
	Pulse       bool         `json:"pulse"`
	Available   bool         `json:"available"`
	LastChecked *time.Time   `json:"last_checked_at"`
	NextCheck   *time.Time   `json:"next_check_at"`
	Open        int          `json:"open"`
}

// alertKindSentence is the kind's "raised when" with the setting written in.
func alertKindSentence(i alerts.Info, s alerts.Setting) string {
	var value string
	switch i.Unit {
	case alerts.UnitNone:
		return i.Raised
	case alerts.UnitAmount:
		value = "the amount you set"
		if s.Amount.IsValid() {
			value = s.Amount.String()
		}
	case alerts.UnitPercent:
		value = strconv.Itoa(s.Value) + " %"
	default:
		unit := string(i.Unit)
		if s.Value == 1 {
			unit = strings.TrimSuffix(unit, "s")
		}
		value = strconv.Itoa(s.Value) + " " + unit
	}
	return strings.Replace(i.Raised, "{value}", value, 1)
}

func registerAlertKinds(s *Server, kinds AlertKindReader, al AlertStore) {
	s.HandleAPI("GET "+AlertKindsPath, Requires(grantDecisionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if kinds == nil || al == nil {
			WriteError(w, r, Unavailable("alerts are not available", nil))
			return
		}
		open := map[alerts.Kind]int{}
		f := alerts.Filter{States: []alerts.State{alerts.StateOpen}, Limit: 500}
		for {
			page, err := al.Find(r.Context(), f)
			if err != nil {
				WriteError(w, r, Internal(err))
				return
			}
			for _, a := range page {
				open[a.Kind]++
			}
			if len(page) < f.Limit {
				break
			}
			f.After = page[len(page)-1].ID
		}
		items := []alertKindJSON{}
		for _, k := range kinds.AlertKinds(r.Context()) {
			i, set := k.Info, k.Setting
			out := alertKindJSON{Kind: i.Kind, Group: i.Group, Title: i.Title, Raised: alertKindSentence(i, set), Template: i.Raised, Cleared: i.Cleared,
				Enabled: set.Enabled, Pulse: set.Pulse, Available: k.Available, LastChecked: timePtr(k.LastChecked), NextCheck: timePtr(k.NextCheck), Open: open[i.Kind]}
			if i.Unit != alerts.UnitNone {
				out.Unit = &i.Unit
			}
			switch i.Unit {
			case alerts.UnitNone:
			case alerts.UnitAmount:
				if set.Amount.IsValid() {
					amount, currency := set.Amount.Amount().String(), set.Amount.Currency().Code()
					out.Amount, out.Currency = &amount, &currency
				}
			default:
				out.Value = &set.Value
			}
			items = append(items, out)
		}
		WriteJSON(w, http.StatusOK, Page[alertKindJSON]{Items: items})
	}))
}
