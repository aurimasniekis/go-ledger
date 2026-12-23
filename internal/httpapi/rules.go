package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
)

// RulesPath is the matching rules collection (task X2b, ADR-0072).
const RulesPath = APIPrefix + "/rules"

var (
	grantRulesRead  = authz.G(authz.ResourceRules, authz.ActionRead)
	grantRulesWrite = authz.G(authz.ResourceRules, authz.ActionWrite)
)

// rulesSensitiveMembers are the members of a rule whose write can be
// sensitive (ADR-0066 point 19): the write is sensitive when the rule is, or
// becomes, confirming (see [ruleWriteSensitive]).
var rulesSensitiveMembers = []string{"confirming", "expression", "purpose", "priority", "enabled"}

// rulesWriteAccess is the access of the routes whose write may be sensitive.
var rulesWriteAccess = Requires(grantRulesWrite).WithSensitiveMembers(map[string][]string{AnyKey: rulesSensitiveMembers})

type ruleJSON struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Expression string     `json:"expression"`
	Purpose    string     `json:"purpose"`
	Confirming bool       `json:"confirming"`
	Priority   int        `json:"priority"`
	Enabled    bool       `json:"enabled"`
	Archived   bool       `json:"archived"`
	ArchivedAt *time.Time `json:"archived_at"`
	Version    int64      `json:"version"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	// LastRun is the rule's outcome in the latest matching run that
	// evaluated it (ADR-0106); null when none has.
	LastRun *ruleRunJSON `json:"last_run"`
}

// ruleRunJSON is a rule's last run. The counts are null exactly when the
// outcome is failed; reasons is empty exactly when it is complete.
type ruleRunJSON struct {
	At          time.Time `json:"at"`
	RuleVersion int64     `json:"rule_version"`
	Outcome     string    `json:"outcome"`
	Evaluated   *int      `json:"evaluated"`
	Matched     *int      `json:"matched"`
	Errors      *int      `json:"errors"`
	Reasons     []string  `json:"reasons"`
}

func toRuleJSON(r rules.Rule) ruleJSON {
	out := ruleJSON{ID: r.ID, Name: r.Name, Expression: r.Expression, Purpose: string(r.Purpose), Confirming: r.Confirming, Priority: r.Priority, Enabled: r.Enabled,
		Archived: r.Archived(), ArchivedAt: r.ArchivedAt, Version: r.Version, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}
	if lr := r.LastRun; lr != nil {
		run := ruleRunJSON{At: lr.At.UTC(), RuleVersion: lr.RuleVersion, Outcome: string(lr.Outcome), Reasons: lr.Reasons}
		if run.Reasons == nil {
			run.Reasons = []string{}
		}
		if c := lr.Counts; c != nil {
			run.Evaluated, run.Matched, run.Errors = &c.Evaluated, &c.Matched, &c.Errors
		}
		out.LastRun = &run
	}
	return out
}

// ruleMembers are the writable members of a rule.
var ruleMembers = []string{"name", "expression", "purpose", "confirming", "priority", "enabled"}

func decodeRule(doc map[string]json.RawMessage, base rules.Fields, create bool) (rules.Fields, []commitments.FieldError) {
	var errs []commitments.FieldError
	f := base
	var unknown []string
	for key := range doc {
		if !slices.Contains(ruleMembers, key) {
			unknown = append(unknown, key)
		}
	}
	slices.Sort(unknown)
	for _, key := range unknown {
		errs = append(errs, commitments.FieldError{Field: key, Message: "unknown field " + key})
	}
	str := func(key string, dst *string, required bool) {
		raw, ok := doc[key]
		switch {
		case ok && !isJSONNull(raw):
			if json.Unmarshal(raw, dst) != nil {
				errs = append(errs, commitments.FieldError{Field: key, Message: key + " must be a string"})
			}
		case ok || (create && required):
			errs = append(errs, commitments.FieldError{Field: key, Message: key + " is required"})
		}
	}
	str("name", &f.Name, true)
	str("expression", &f.Expression, true)
	if raw, ok := doc["purpose"]; ok {
		var p string
		if isJSONNull(raw) || json.Unmarshal(raw, &p) != nil {
			errs = append(errs, commitments.FieldError{Field: "purpose", Message: "purpose must be a string"})
		} else {
			f.Purpose = rules.Purpose(p)
		}
	}
	flag := func(key string, dst *bool) {
		if raw, ok := doc[key]; ok {
			if isJSONNull(raw) || json.Unmarshal(raw, dst) != nil {
				errs = append(errs, commitments.FieldError{Field: key, Message: key + " must be true or false"})
			}
		}
	}
	flag("confirming", &f.Confirming)
	flag("enabled", &f.Enabled)
	if raw, ok := doc["priority"]; ok {
		var n int
		if isJSONNull(raw) || json.Unmarshal(raw, &n) != nil {
			errs = append(errs, commitments.FieldError{Field: "priority", Message: "priority must be an integer"})
		} else {
			f.Priority = n
		}
	}
	if len(errs) == 0 {
		errs = f.Normalized().Validate()
	}
	return f.Normalized(), errs
}

// ruleDefaults are the members a create does not have to name.
var ruleDefaults = rules.Fields{Purpose: rules.PurposeMatching, Priority: 100, Enabled: true}

// ruleCreateSensitive reports whether creating a rule is a sensitive write:
// one that is confirming can confirm payments without a person (D9).
func ruleCreateSensitive(f rules.Fields) bool { return f.Confirming }

// ruleWriteSensitive reports whether replacing cur by next is a sensitive
// write (ADR-0066 point 19): the rule becomes confirming, or a confirming
// rule's expression, purpose or priority changes, or it is enabled.
func ruleWriteSensitive(cur, next rules.Fields) bool {
	if next.Confirming && !cur.Confirming {
		return true
	}
	if !cur.Confirming {
		return false
	}
	return next.Expression != cur.Expression || next.Purpose != cur.Purpose || next.Priority != cur.Priority || (next.Enabled && !cur.Enabled)
}

var rulesListSpec = ListSpec{Filters: map[string]FilterSpec{
	"archived":   {Ops: []FilterOp{OpEq}, Check: checkBool("archived")},
	"enabled":    {Ops: []FilterOp{OpEq}, Check: checkBool("enabled")},
	"confirming": {Ops: []FilterOp{OpEq}, Check: checkBool("confirming")},
	"purpose": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if !rules.Purpose(v).Valid() {
			return errors.New("purpose must be matching")
		}
		return nil
	}},
	"name": {Ops: []FilterOp{OpPrefix}, Check: func(v string) error {
		if len(v) > rules.MaxName*4 {
			return errors.New("name prefix is too long")
		}
		return nil
	}},
}}

func checkBool(name string) func(string) error {
	return func(v string) error {
		if v != "true" && v != "false" {
			return errors.New(name + " must be true or false")
		}
		return nil
	}
}

// ruleError maps the rules package's errors to API errors.
func ruleError(err error) error {
	var ve *commitments.ValidationError
	switch {
	case errors.As(err, &ve) && len(ve.Errors) > 0:
		return fieldErrors(ve.Errors)
	case errors.Is(err, rules.ErrDuplicateName):
		return orgConflict(CodeDuplicateName, err)
	}
	return err
}

// evaluateJSON is the sample a dry run evaluates a rule on. It carries the
// members of rules.TransactionInput and rules.OccurrenceInput; none is
// stored.
type evaluateJSON struct {
	Expression  *string `json:"expression"`
	Transaction struct {
		Amount       string `json:"amount"`
		Currency     string `json:"currency"`
		Date         string `json:"date"`
		Status       string `json:"status"`
		Description  string `json:"description"`
		Counterparty string `json:"counterparty"`
	} `json:"transaction"`
	Occurrence struct {
		Commitment  string `json:"commitment"`
		Amount      string `json:"amount"`
		Currency    string `json:"currency"`
		DueDate     string `json:"due_date"`
		PlannedDate string `json:"planned_date"`
	} `json:"occurrence"`
}

func registerRules(s *Server, st rules.Store) {
	item := RulesPath + "/{id}"
	failed := func(w http.ResponseWriter, r *http.Request, id string, err error) {
		var vc *resource.VersionConflictError
		if errors.As(err, &vc) {
			if cur, gerr := st.Get(r.Context(), id); gerr == nil {
				WriteError(w, r, VersionConflict(cur.Version, toRuleJSON(cur)))
				return
			}
		}
		WriteError(w, r, ruleError(err))
	}

	s.HandleAPI("GET "+RulesPath, Requires(grantRulesRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, rulesListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f := rules.ListFilter{After: q.After, Limit: q.Limit}
		once := func(name string, op FilterOp) (string, bool, bool) {
			v := q.Filter(name, op)
			if len(v) > 1 {
				WriteError(w, r, Validation(name, name+" must be given once"))
				return "", false, false
			}
			if len(v) == 0 {
				return "", false, true
			}
			return v[0], true, true
		}
		for _, b := range []struct {
			name string
			dst  **bool
		}{{"archived", &f.Archived}, {"enabled", &f.Enabled}, {"confirming", &f.Confirming}} {
			v, ok, valid := once(b.name, OpEq)
			if !valid {
				return
			}
			if ok {
				t := v == "true"
				*b.dst = &t
			}
		}
		if v, ok, valid := once("purpose", OpEq); !valid {
			return
		} else if ok {
			f.Purpose = rules.Purpose(v)
		}
		if v, ok, valid := once("name", OpPrefix); !valid {
			return
		} else if ok {
			f.NamePrefix = v
		}
		items, err := st.List(r.Context(), f)
		if err != nil {
			WriteError(w, r, ruleError(err))
			return
		}
		out := make([]ruleJSON, len(items))
		for i, it := range items {
			out[i] = toRuleJSON(it)
		}
		WriteJSON(w, http.StatusOK, NewPage(out, q, func(r ruleJSON) string { return r.ID }))
	}))

	s.HandleAPI("POST "+RulesPath, rulesWriteAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, err := decodeObject(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f, errs := decodeRule(doc, ruleDefaults, true)
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		if ruleCreateSensitive(f) {
			if err := s.SensitiveWrite(r, "creating a confirming rule"); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		created, err := st.Create(r.Context(), matchActor(r), f)
		if err != nil {
			WriteError(w, r, ruleError(err))
			return
		}
		w.Header().Set("Location", RulesPath+"/"+created.ID)
		SetVersion(w, created.Version)
		WriteJSON(w, http.StatusCreated, toRuleJSON(created))
	}))

	// POST /rules/evaluate runs an expression on a sample, without storing
	// anything: the dry run of ADR-0072. A compile problem is a 400 on
	// expression; an evaluation problem is a 200 with matched false and its
	// message. The expression and the sample are never logged or audited.
	s.HandleAPI("POST "+RulesPath+"/evaluate", Requires(grantRulesWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, err := decodeObject(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var in evaluateJSON
		raw, _ := json.Marshal(doc)
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&in); err != nil {
			WriteError(w, r, Validation("body", "the body must be an object with expression, transaction and occurrence, strings only"))
			return
		}
		if in.Expression == nil {
			WriteError(w, r, Validation("expression", "expression is required"))
			return
		}
		// Trimmed like create and PATCH (rules.Fields.Validate), so the dry run
		// and the save agree at the expression cap.
		prog, cerr := rules.Compile(strings.TrimSpace(*in.Expression))
		if cerr != nil {
			WriteError(w, r, Validation("expression", cerr.Error()))
			return
		}
		input := rules.Input{
			Tx: rules.TransactionInput{Amount: in.Transaction.Amount, Currency: in.Transaction.Currency, Date: in.Transaction.Date, Status: in.Transaction.Status,
				Description: in.Transaction.Description, Counterparty: in.Transaction.Counterparty},
			Occ: rules.OccurrenceInput{Commitment: in.Occurrence.Commitment, Amount: in.Occurrence.Amount, Currency: in.Occurrence.Currency,
				DueDate: in.Occurrence.DueDate, PlannedDate: in.Occurrence.PlannedDate},
		}
		out := struct {
			Matched bool    `json:"matched"`
			Error   *string `json:"error"`
		}{}
		matched, merr := prog.Match(input)
		out.Matched = matched
		if merr != nil {
			msg := merr.Error()
			out.Error = &msg
		}
		WriteJSON(w, http.StatusOK, out)
	}))

	s.HandleAPI("GET "+item, Requires(grantRulesRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cur, err := st.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, ruleError(err))
			return
		}
		SetVersion(w, cur.Version)
		WriteJSON(w, http.StatusOK, toRuleJSON(cur))
	}))

	// PATCH is a JSON Merge Patch of the writable members. The result is
	// validated as a whole, and a patch that changes nothing is a no-op.
	s.HandleAPI("PATCH "+item, rulesWriteAccess, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		patch, err := DecodeMergePatch(r, append([]string{"version"}, ruleMembers...)...)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var bodyVersion *int64
		if patch.Has("version") {
			var v int64
			if patch.IsNull("version") || patch.Decode("version", &v) != nil {
				WriteError(w, r, Validation("version", "version must be a positive integer"))
				return
			}
			bodyVersion = &v
			delete(patch, "version")
		}
		expected, err := ExpectedVersion(r, bodyVersion)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		id := r.PathValue("id")
		cur, err := st.Get(r.Context(), id)
		if err != nil {
			WriteError(w, r, ruleError(err))
			return
		}
		if cur.Version != expected {
			WriteError(w, r, VersionConflict(cur.Version, toRuleJSON(cur)))
			return
		}
		f, errs := decodeRule(map[string]json.RawMessage(patch), cur.Fields, false)
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		if ruleWriteSensitive(cur.Fields, f) {
			if err := s.SensitiveWrite(r, "changing a confirming rule"); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		updated, err := st.Update(r.Context(), matchActor(r), id, expected, f)
		if err != nil {
			failed(w, r, id, err)
			return
		}
		SetVersion(w, updated.Version)
		WriteJSON(w, http.StatusOK, toRuleJSON(updated))
	}))

	archive := func(archived bool, access Access) {
		verb := "unarchive"
		if archived {
			verb = "archive"
		}
		s.HandleAPI("POST "+item+"/"+verb, access, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			expected, err := ExpectedVersion(r, nil)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			id := r.PathValue("id")
			if !archived {
				// Unarchiving a confirming rule lets it act again.
				cur, err := st.Get(r.Context(), id)
				if err != nil {
					WriteError(w, r, ruleError(err))
					return
				}
				if cur.Version != expected {
					WriteError(w, r, VersionConflict(cur.Version, toRuleJSON(cur)))
					return
				}
				if cur.Confirming && cur.Archived() {
					if err := s.SensitiveWrite(r, "unarchiving a confirming rule"); err != nil {
						WriteError(w, r, err)
						return
					}
				}
			}
			updated, err := st.SetArchived(r.Context(), matchActor(r), id, expected, archived)
			if err != nil {
				failed(w, r, id, err)
				return
			}
			SetVersion(w, updated.Version)
			WriteJSON(w, http.StatusOK, toRuleJSON(updated))
		}))
	}
	archive(true, Requires(grantRulesWrite))
	archive(false, rulesWriteAccess)

	// DELETE needs If-Match. The suggestions the rule made stay, and the
	// engine drops them as stale on its next run.
	s.HandleAPI("DELETE "+item, Requires(grantRulesWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		id := r.PathValue("id")
		if err := st.Delete(r.Context(), matchActor(r), id, expected); err != nil {
			failed(w, r, id, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
