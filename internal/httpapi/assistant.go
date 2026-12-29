package httpapi

import (
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
)

// AssistantPath is the assistant that reads transactions (ADR-0122).
const AssistantPath = APIPrefix + "/assistant"

// Error codes of the assistant routes (all 409).
const (
	// CodeAssistantNotReady: the assistant cannot start; GET /assistant says
	// why.
	CodeAssistantNotReady Code = "assistant_not_ready"
	// CodeAssistantConsentChanged: the list that was agreed to is not the one
	// in force.
	CodeAssistantConsentChanged Code = "assistant_consent_changed"
	// CodeQuestionAnswered: the question is closed.
	CodeQuestionAnswered Code = "question_answered"
)

type assistantJSON struct {
	Enabled bool `json:"enabled"`
	// Reason is ready, or why the assistant does not read.
	Reason sorting.Reason `json:"reason"`
	Until  *time.Time     `json:"until"`
	Model  string         `json:"model"`
	// Credential is the one in use. key_set and token_set say which exist; a
	// token exists only on the server.
	Credential   string          `json:"credential"`
	KeySet       bool            `json:"key_set"`
	TokenSet     bool            `json:"token_set"`
	AfterRefresh bool            `json:"after_refresh"`
	Program      programJSON     `json:"program"`
	Waiting      waitingJSON     `json:"waiting"`
	Usage        usageJSON       `json:"usage"`
	Run          *sortingRunJSON `json:"run"`
}

type programJSON struct {
	// Version is null before the program was fetched.
	Version *string `json:"version"`
	// State is missing, fetching, ready or own (named by the deployment).
	State string `json:"state"`
}

// waitingJSON counts what the assistant has not read: new ones came since the
// consent, old ones wait for a person. Tried ones it read before and could not
// settle; they are in neither.
type waitingJSON struct {
	New   int `json:"new"`
	Old   int `json:"old"`
	Tried int `json:"tried"`
}

// usageJSON is the use so far. Costs are decimal US dollars as the program
// reports them.
type usageJSON struct {
	Today            int    `json:"today"`
	DailyLimit       int    `json:"daily_limit"`
	Month            int    `json:"month"`
	MonthlyCost      string `json:"monthly_cost"`
	MonthlyCostLimit string `json:"monthly_cost_limit"`
}

type sentJSON struct {
	ID string `json:"id"`
	// ByProgram marks what the program adds by itself.
	ByProgram bool `json:"by_program"`
}

type assistantConsentJSON struct {
	Fields      []string    `json:"fields"`
	TextVersion int         `json:"text_version"`
	GrantedBy   deciderJSON `json:"granted_by"`
	GrantedAt   time.Time   `json:"granted_at"`
}

type assistantTermsJSON struct {
	// Sends is what the assistant sends with the settings in force.
	Sends       []sentJSON `json:"sends"`
	TextVersion int        `json:"text_version"`
	// Consent is null when nobody agreed; Covers says whether it holds for
	// what is sent now.
	Consent *assistantConsentJSON `json:"consent"`
	Covers  bool                  `json:"covers"`
}

type assistantOptionJSON struct {
	// Type is category, label, kind or text.
	Type string  `json:"type"`
	ID   *string `json:"id"`
	Name string  `json:"name"`
}

func toAssistantOptionJSON(o sorting.Option) assistantOptionJSON {
	switch {
	case o.CategoryID != "":
		return assistantOptionJSON{Type: "category", ID: &o.CategoryID, Name: o.Name}
	case o.LabelID != "":
		return assistantOptionJSON{Type: "label", ID: &o.LabelID, Name: o.Name}
	case o.Kind != "":
		return assistantOptionJSON{Type: "kind", ID: &o.Kind, Name: o.Kind}
	}
	return assistantOptionJSON{Type: "text", Name: o.Text}
}

type assistantQuestionJSON struct {
	Transaction sortedJSON            `json:"transaction"`
	Question    string                `json:"question"`
	Options     []assistantOptionJSON `json:"options"`
	AskedAt     time.Time             `json:"asked_at"`
}

func toAssistantTermsJSON(st sorting.AssistantState) assistantTermsJSON {
	out := assistantTermsJSON{Sends: []sentJSON{}, TextVersion: st.TextVersion}
	var ids []string
	for _, x := range st.Sends {
		out.Sends = append(out.Sends, sentJSON{ID: x.ID, ByProgram: x.ByProgram})
		ids = append(ids, x.ID)
	}
	if c := st.Consent; c != nil {
		out.Consent = &assistantConsentJSON{Fields: c.Fields, TextVersion: c.TextVersion, GrantedBy: toActorJSON(c.GrantedBy), GrantedAt: c.GrantedAt}
		out.Covers = c.Covers(ids, st.TextVersion)
	}
	return out
}

func registerAssistant(s *Server, st SortingStore, run Sorter) {
	handle := sortingHandle(s, st != nil && run != nil)

	handle("GET "+AssistantPath, Requires(grantIntegrationsRead), func(w http.ResponseWriter, r *http.Request) error {
		a, err := run.State(r.Context())
		if err != nil {
			return err
		}
		out := assistantJSON{Enabled: a.Enabled, Reason: a.Reason, Until: a.Until, Model: a.Model, Credential: a.Credential, KeySet: a.KeySet, TokenSet: a.TokenSet, AfterRefresh: a.AfterRefresh,
			Program: programJSON{Version: strPtr(a.ProgramVersion), State: "missing"},
			Waiting: waitingJSON{New: a.Waiting.New, Old: a.Waiting.Old, Tried: a.Waiting.Tried},
			Usage: usageJSON{Today: a.Usage.Today, DailyLimit: a.DailyLimit, Month: a.Usage.Month,
				MonthlyCost: sorting.Dollars(a.Usage.MonthlyMicro), MonthlyCostLimit: sorting.Dollars(a.MonthlyLimitMicro)}}
		switch {
		case a.OwnProgram:
			out.Program = programJSON{State: "own"}
		case a.Fetching:
			out.Program.State = "fetching"
		case a.ProgramVersion != "":
			out.Program.State = "ready"
		}
		runs, err := st.Runs(r.Context(), sorting.RunAssistant, "", 1)
		if err != nil {
			return err
		}
		if len(runs) > 0 {
			j := toSortingRunJSON(runs[0])
			out.Run = &j
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})

	terms := func(w http.ResponseWriter, r *http.Request) error {
		a, err := run.State(r.Context())
		if err != nil {
			return err
		}
		WriteJSON(w, http.StatusOK, toAssistantTermsJSON(a))
		return nil
	}
	handle("GET "+AssistantPath+"/consent", Requires(grantIntegrationsRead), terms)
	// Agreeing lets data out of Ledger, so it needs a recent sign-in.
	handle("POST "+AssistantPath+"/consent", Requires(grantIntegrationsWrite).WithRecentAuth().WithRootToken(), func(w http.ResponseWriter, r *http.Request) error {
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		b.unknown(doc, "fields", "text_version")
		var fields []string
		var version int
		b.decode(doc, "fields", &fields, "fields must be the list of what is sent")
		b.decode(doc, "text_version", &version, "text_version must be a number")
		if len(fields) == 0 {
			b.add("fields", "fields is required: the list of what is sent")
		}
		if version < 1 {
			b.add("text_version", "text_version is required")
		}
		if err := b.err(); err != nil {
			return err
		}
		if _, err := run.Grant(r.Context(), matchActor(r), fields, version); err != nil {
			return err
		}
		return terms(w, r)
	})
	handle("POST "+AssistantPath+"/consent/revoke", Requires(grantIntegrationsWrite).WithRecentAuth().WithRootToken(), func(w http.ResponseWriter, r *http.Request) error {
		if err := run.Revoke(r.Context(), matchActor(r)); err != nil {
			return err
		}
		return terms(w, r)
	})

	handle("GET "+AssistantPath+"/questions", Requires(grantSortingRead), func(w http.ResponseWriter, r *http.Request) error {
		if err := needs(r, "reading the assistant's questions", grantBankingRead); err != nil {
			return err
		}
		q, err := ParseList(r, ListSpec{Filters: map[string]FilterSpec{"transaction_id": {Ops: []FilterOp{OpEq}, Check: isID("transaction_id")}}})
		if err != nil {
			return err
		}
		items, err := st.Questions(r.Context(), q.Filter("transaction_id", OpEq)...)
		if err != nil {
			return err
		}
		out := []assistantQuestionJSON{}
		for _, x := range pageAfter(items, q, func(x sorting.Question) string { return x.ID }) {
			j := assistantQuestionJSON{Transaction: toSortedJSON(x.Stored), Question: x.Question, Options: []assistantOptionJSON{}, AskedAt: x.AskedAt}
			for _, o := range x.Options {
				j.Options = append(j.Options, toAssistantOptionJSON(o))
			}
			out = append(out, j)
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(x assistantQuestionJSON) string { return x.Transaction.ID }))
		return nil
	})

	handle("POST "+TransactionsPath+"/{id}/question/answer", Requires(grantOrganisationWrite), func(w http.ResponseWriter, r *http.Request) error {
		if err := needs(r, "answering the assistant", grantBankingRead); err != nil {
			return err
		}
		doc, err := decodeObject(r)
		if err != nil {
			return err
		}
		var b bodyErrors
		b.unknown(doc, "option")
		var option *int
		b.decode(doc, "option", &option, "option must be the place of an answer in the list, counted from 0")
		if option == nil && len(b.errs) == 0 {
			b.add("option", "option is required: the place of an answer in the list, counted from 0")
		}
		if err := b.err(); err != nil {
			return err
		}
		id := r.PathValue("id")
		o, err := st.Answer(r.Context(), matchActor(r), id, *option)
		if err != nil {
			return err
		}
		out := struct {
			Option     assistantOptionJSON `json:"option"`
			Remembered *rememberedJSON     `json:"remembered"`
		}{Option: toAssistantOptionJSON(o)}
		if o.CategoryID != "" {
			out.Remembered = remember(r, st, run, id)
		}
		WriteJSON(w, http.StatusOK, out)
		return nil
	})
}
