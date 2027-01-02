package mcpserver

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// Kind classifies what a tool does, for the MCP tool annotations and for
// audit: only [KindRead] tools are left out of the audit log.
type Kind int

// Tool kinds.
const (
	// KindRead tools never change state (readOnlyHint).
	KindRead Kind = iota + 1
	// KindWrite tools change state without removing anything.
	KindWrite
	// KindDestructive tools remove or overwrite data (destructiveHint). Clients
	// should ask the person before calling them.
	KindDestructive
)

func (k Kind) String() string {
	switch k {
	case KindRead:
		return "read"
	case KindWrite:
		return "write"
	case KindDestructive:
		return "destructive"
	}
	return "invalid"
}

// Tool is one MCP tool: a name, a description, an input schema and the API
// operation it maps to. A tool has no logic of its own: its arguments become
// the path, query, body and version of the operation, which is run through
// the same route as a direct HTTP call (ADR-0038). The grant is the grant of
// that route; a test compares the two so they cannot drift.
type Tool struct {
	Name        string
	Title       string
	Description string
	// Method and Path name the operation, relative to /api/v1, in the form
	// the route is registered: Path may hold {name} placeholders that are
	// filled from arguments of the same name.
	Method string
	Path   string
	Grant  authz.Grant
	// AnyGrants, when set instead of Grant, is a list of grants of which the
	// token needs at least one, mirroring the route's httpapi.RequiresAny. The
	// route (or ObjectGrants) then decides per object.
	AnyGrants []authz.Grant
	// ObjectGrants names a grant needed in addition to Grant when the
	// object_type argument has the given value (a merchant's assignments need
	// the admin-only merchants grant, as the route requires).
	ObjectGrants map[string]authz.Grant
	// ObjectGrantArg names the argument ObjectGrants is keyed by; empty means
	// object_type.
	ObjectGrantArg string
	// IfMatchArg names the top-level argument sent as the If-Match version
	// (such as "version"); empty when the operation takes none. It must be a
	// required integer argument and is not part of the body.
	IfMatchArg string
	Kind       Kind
	// OpenWorld marks a tool whose call reaches an external provider (a bank),
	// reported as the openWorldHint annotation.
	OpenWorld bool
	// Schema is the JSON Schema of the arguments (an object).
	Schema map[string]any
}

// Grants returns the grants the tool accepts: AnyGrants, or Grant alone.
func (t Tool) Grants() []authz.Grant {
	if len(t.AnyGrants) > 0 {
		return t.AnyGrants
	}
	return []authz.Grant{t.Grant}
}

// objectGrantLead opens a per-object grant line: a tool with a single grant
// needs the object's grant in addition ("Also needs"); a tool that accepts
// any of several grants needs the object's grant instead of choosing among
// them ("Needs").
func (t Tool) objectGrantLead() string {
	if len(t.AnyGrants) > 0 {
		return "Needs"
	}
	return "Also needs"
}

// grantsText names the grants as "a" or "a or b".
func (t Tool) grantsText() string {
	var parts []string
	for _, g := range t.Grants() {
		parts = append(parts, g.String())
	}
	return strings.Join(parts, " or ")
}

// allowed reports whether the principal holds one of the tool's grants.
func (t Tool) allowed(p authz.Principal) bool {
	for _, g := range t.Grants() {
		if p.Allows(g) {
			return true
		}
	}
	return false
}

func (t Tool) objectGrantArg() string {
	if t.ObjectGrantArg != "" {
		return t.ObjectGrantArg
	}
	return "object_type"
}

// object builds an object schema that refuses unknown members.
func object(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func str(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }

func enum[T ~string](desc string, vs []T) map[string]any {
	out := make([]string, len(vs))
	for i, v := range vs {
		out[i] = string(v)
	}
	return map[string]any{"type": "string", "enum": out, "description": desc}
}

func idArg(what string) map[string]any {
	return map[string]any{"type": "string", "pattern": "^[0-9A-HJKMNP-TV-Z]{26}$", "description": "The " + what + " identifier (26 upper-case characters)."}
}

func versionArg(what string) map[string]any {
	return map[string]any{"type": "integer", "minimum": 1,
		"description": "The version of the " + what + " this change is based on, as returned by a read. A stale version is refused with a conflict that names the current one."}
}

// organisedFilterArgs are the category and label filters of the lists that show
// organised objects (task O3): the arguments of one object type are those of
// its owner, named in what.
func organisedFilterArgs(props map[string]any, what string) map[string]any {
	props["category_id"] = map[string]any{"type": "array", "items": idArg("category"), "description": "Only " + what + " in these categories or their child categories (any of them). Categories group; they allocate no money. Needs the organisation:read grant too."}
	props["label_id"] = map[string]any{"type": "array", "items": idArg("label"), "description": "Only " + what + " with these labels (any of them). Combined with category_id, both must hold. Needs the organisation:read grant too."}
	return props
}

func pagingArgs(props map[string]any) map[string]any {
	props["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 200, "description": "Page size (default 50)."}
	props["cursor"] = str("The next_cursor of the previous page; valid only with the same filters.")
	return props
}

var monthPattern = "^[0-9]{4}-(0[1-9]|1[0-2])$"

func monthArg(desc string) map[string]any {
	return map[string]any{"type": "string", "pattern": monthPattern, "description": desc}
}

func moneyArg() map[string]any {
	return object(map[string]any{
		"amount":   map[string]any{"type": "string", "pattern": "^[0-9]+(\\.[0-9]+)?$", "description": "A decimal string such as \"12.50\", never a number."},
		"currency": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$", "description": "ISO 4217 code, three upper-case letters."},
	}, "amount", "currency")
}

func withDescription(s map[string]any, desc string) map[string]any {
	s["description"] = desc
	return s
}

var grantConnectionsRead = authz.G(authz.ResourceConnections, authz.ActionRead)
var grantConnectionsWrite = authz.G(authz.ResourceConnections, authz.ActionWrite)
var grantCommitmentsRead = authz.G(authz.ResourceCommitments, authz.ActionRead)
var grantCommitmentsWrite = authz.G(authz.ResourceCommitments, authz.ActionWrite)

// withProps adds the extra members to props.
func withProps(props, extra map[string]any) map[string]any {
	maps.Copy(props, extra)
	return props
}

func registry() []Tool {
	return slices.Concat(coreTools(), matchTools(), deferralTools(), bankTools(), bankDataTools(), bankDataWriteTools(), cashFlowTools(), transactionTools(), rateTools(), merchantTools(), merchantWriteTools(), organisationTools(), decisionTools(), settingsTools(), jobTools(), sortingTools(), spendingTools(), incomeTools())
}

func removeOccurrencesArg() map[string]any {
	return map[string]any{"type": "array", "maxItems": 500, "items": idArg("occurrence"),
		"description": "Optional: left-over unpaid due dates to remove (left_over in the preview or the commitment's due dates). Only on the person's instruction: never remove one because it looks unwanted."}
}

func applyAmountArg() map[string]any {
	return map[string]any{"type": "array", "maxItems": 500, "items": idArg("occurrence"),
		"description": "Optional: due dates that take the commitment's amount although the change keeps them (paid, partly paid or earlier ones; kept_amount in the preview). Their payments stay. Only the dates the person names."}
}

func commitmentProps() map[string]any {
	return map[string]any{
		"name":       map[string]any{"type": "string", "minLength": 1, "description": "Display name."},
		"kind":       enum("What kind of commitment it is.", commitments.Kinds()),
		"amount":     withDescription(moneyArg(), "The amount due each time, in one currency."),
		"schedule":   scheduleSchema(),
		"start_date": map[string]any{"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "First date the commitment applies, YYYY-MM-DD."},
		"end_date":   map[string]any{"type": []string{"string", "null"}, "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "Last date it applies, YYYY-MM-DD; omit for none."},
		"priority":   map[string]any{"type": []string{"string", "null"}, "enum": priorityNames(), "description": "essential, important or flexible; omit for none."},
		"notes":      map[string]any{"type": []string{"string", "null"}, "description": "Free-form notes."},
		"match_tolerance": map[string]any{"oneOf": []any{moneyArg(), map[string]any{"type": "null"}},
			"description": "Optional, in the commitment's currency; omit or null for none. How far a booked bank payment may fall short of amount and still be confirmed automatically. A payment above amount is never confirmed automatically."},
		"leeway": map[string]any{"type": []string{"object", "null"}, "additionalProperties": false, "required": []string{"kind"},
			"description": "Optional; omit when the person said nothing. What the person knows about the grace after a due date. kind unknown: they do not know. none: no grace. period: days (1 to 365) after each due date. deadline: until a fixed date. Never infer it from payment history or from the commitment's name.",
			"properties": map[string]any{
				"kind":         map[string]any{"type": "string", "enum": []string{"unknown", "none", "period", "deadline"}},
				"days":         map[string]any{"type": []string{"integer", "null"}, "minimum": 1, "maximum": 365, "description": "Only for kind period."},
				"until":        map[string]any{"type": []string{"string", "null"}, "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "Only for kind deadline, YYYY-MM-DD."},
				"conditions":   map[string]any{"type": []string{"string", "null"}, "maxLength": 500, "description": "What the grace depends on."},
				"consequences": map[string]any{"type": []string{"string", "null"}, "maxLength": 500, "description": "Known fees or other consequences of paying late."},
				"source":       map[string]any{"type": []string{"string", "null"}, "maxLength": 200, "description": "Where the information comes from."},
			}},
	}
}

// commitmentPatchProps is commitmentProps for a merge patch: amount and schedule take any members, interval and month may be
// null (which removes them, so the frequency can change), and the merged result is validated by the HTTP API.
func commitmentPatchProps() map[string]any {
	props := commitmentProps()
	props["amount"] = map[string]any{"type": "object", "additionalProperties": false,
		"description": "Merged member by member: send only what changes, such as {amount:\"20.00\"}. The amount is in one currency.",
		"properties": map[string]any{
			"amount":   map[string]any{"type": "string", "pattern": "^[0-9]+(\\.[0-9]+)?$", "description": "A decimal string such as \"12.50\", never a number."},
			"currency": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$", "description": "ISO 4217 code, three upper-case letters."},
		}}
	props["schedule"] = map[string]any{"type": "object", "additionalProperties": false,
		"description": "Merged member by member (ADR-0024). To change frequency send the new frequency with its members and null for the member of the old one (interval or month). The merged schedule is validated as a whole.",
		"properties": map[string]any{
			"version":   map[string]any{"const": 1},
			"frequency": map[string]any{"type": "string", "enum": []string{"monthly", "annual"}},
			"interval":  map[string]any{"type": []string{"integer", "null"}, "minimum": 1, "maximum": 120, "description": "Months between due dates; monthly only, null for annual."},
			"month":     map[string]any{"type": []string{"integer", "null"}, "minimum": 1, "maximum": 12, "description": "Annual only, null for monthly."},
			"day":       map[string]any{"type": "integer", "minimum": 1, "maximum": 31},
		}}
	return props
}

func coreTools() []Tool {
	return []Tool{
		{
			Name: "list_commitments", Title: "List commitments", Method: "GET", Path: "/commitments",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "List recurring commitment definitions (name, kind, amount with currency, schedule, dates, priority), oldest first, one page at a time, each with next_due: the earliest occurrence due today or later that is still owed (due_date, amount with currency, status upcoming, due or partially_paid, and occurrence_id, null while the occurrence is not stored yet), or null when the commitment schedules nothing more. An overdue occurrence is never next_due; list_occurrences and get_month_summary show overdue ones. Filters combine; a repeated filter accepts any of its values.",
			Schema: object(organisedFilterArgs(pagingArgs(map[string]any{
				"kind":     map[string]any{"type": "array", "items": enum("", commitments.Kinds()), "description": "Only these kinds."},
				"priority": map[string]any{"type": "array", "items": enum("", commitments.Priorities()), "description": "Only these priorities."},
				"currency": map[string]any{"type": "array", "items": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"}, "description": "Only these currencies (ISO 4217)."},
			}), "commitments")),
		},
		{
			Name: "list_commitment_occurrences", Title: "List a commitment's due dates", Method: "GET", Path: "/commitments/{id}/occurrences",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "One commitment's due dates of all months, newest first, each with its payment state, its payment evidence (manual payments and bank matches) and, when paid, the paid date; last_paid is the one paid most recently. left_over marks an unpaid past due date that the current schedule does not have. While a change of schedule is still ahead nothing is left over, because the present schedule is still owed: left_over_from then names the date from which such a date can be removed. Only months already stored are listed; reading creates none.",
			Schema:      object(pagingArgs(map[string]any{"id": idArg("commitment")}), "id"),
		},
		{
			Name: "get_commitment", Title: "Get a commitment", Method: "GET", Path: "/commitments/{id}",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Get one commitment definition, including its version (needed to change or delete it).",
			Schema:      object(map[string]any{"id": idArg("commitment")}, "id"),
		},
		{
			Name: "list_occurrences", Title: "List occurrences of a month or due-date range", Method: "GET", Path: "/occurrences",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "List the dated occurrences of recurring commitments in one reporting month, or due between due_date[gte] and due_date[lte] (give the month or the range, not both; the range spans at most 366 days), each with its commitment's name, its derived payment state (paid, upcoming, overdue ...) and its active deferral plan. Payment state comes from recorded manual payments and confirmed matches, not from a guess. Cancelled occurrences are left out unless asked for. Months more than 60 months ahead are refused.",
			Schema: object(organisedFilterArgs(pagingArgs(map[string]any{
				"month":             monthArg("The reporting month, such as 2026-11. Required unless due_date[gte] and due_date[lte] are given."),
				"due_date[gte]":     map[string]any{"type": "string", "format": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "First due date of a range (YYYY-MM-DD, inclusive); needs due_date[lte]; not with month."},
				"due_date[lte]":     map[string]any{"type": "string", "format": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "Last due date of a range (YYYY-MM-DD, inclusive); needs due_date[gte]; not with month."},
				"commitment_id":     map[string]any{"type": "array", "items": idArg("commitment"), "description": "Only occurrences of these commitments."},
				"include_cancelled": map[string]any{"type": "boolean", "description": "Include cancelled occurrences (default false)."},
			}), "occurrences of commitments")),
		},
		{
			Name: "get_month_summary", Title: "Get the monthly view", Method: "GET", Path: "/occurrences/summary",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "The monthly view: every occurrence of the month with its payment state, its commitment's kind and its payment evidence, and exact totals per currency (due, paid, outstanding, overdue, overpaid, upcoming, and the planned figures with unpaid deferral fees under their own currency). upcoming is the part of outstanding still due and not overdue (due today or later), so upcoming + overdue = outstanding. Each evidence entry is a manual payment the person recorded or a confirmed bank match; a bank match's bank member keeps the bank's own facts apart from the allocated amount: the transaction, its booking date and its description (the description only with the banking:read grant; otherwise, and once the bank evidence was removed from the host, it is null with bank_text_redacted true). A paid item's paid member gives the paid date and the evidence it comes from (a manual payment's recorded date, or a bank match's booking date), and by_override when the person's status override, not the evidence, makes it paid. Each row's deferral carries missed and missed_reason (plan date passed: principal still owed, or a fee still planned). Currencies are never added together. It describes recorded commitments and recorded payments only; it is not a statement of money that is safe to spend. The freshness member says how current it is: freshness.bank.reading is what the web UI says about the bank data as a whole, with how many banks it is about (banks_affected of banks); state is the same in fewer values. Call the bank data current only when reading is fresh; last_success_at is the newest fetch of any account and does not say that. With category_id or label_id the month is restricted to the matching commitments: the filter member says so, and the items and the totals then cover only those commitments, not the whole month.",
			Schema:      object(organisedFilterArgs(map[string]any{"month": monthArg("The reporting month, such as 2026-11. Defaults to the current reporting month; the result's month says which.")}, "occurrences of commitments")),
		},
		{
			Name: "get_attention", Title: "Get the counts of what needs attention", Method: "GET", Path: "/attention",
			AnyGrants: []authz.Grant{grantCommitmentsRead, grantDecisionsRead, grantConnectionsRead, authz.G(authz.ResourceIncome, authz.ActionRead)}, Kind: KindRead,
			Description: "Exact counts of what needs the person's attention: payment matches awaiting a decision (matches.suggested), open matches whose bank transaction can no longer back them (matches.needs_review) and their union with each match once (matches.to_review; the two overlap, so do not add them), pending model suggestions, open alerts per kind, booked payments that may be an expected income (income_questions), bank connections needing action or with consent ending soon, booked outgoing bank transactions of the last 30 days with no open payment match, and overdue commitments per currency (never summed). The token needs at least one of commitments:read, decisions:read, connections:read or income:read. Each member is null, not zero, when the token lacks the grant it needs (commitments:read, decisions:read, connections:read, income:read; unmatched_outgoing needs connections:read and commitments:read). The counts say what to look at, not that a payment is missing, and are never a statement of money that is safe to spend.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_outlook", Title: "Get the outlook against recorded commitments", Method: "GET", Path: "/outlook",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Compare bank balances with the commitments Ledger has recorded as still due, per currency (never summed across currencies), with an optional secondary total converted into one reporting currency only where an acceptable rate exists (excluded currencies are listed with the reason). It is an outlook against recorded commitments: not a forecast and never a statement of money that is safe to spend. Balances and each account's data freshness need the connections:read grant too; without it only commitments are compared. A currency's balance counts only accounts whose purpose counts toward it (balances.counted_purposes; day_to_day by default); every usable balance is also grouped by purpose in by_purpose, where credit_card and loan are owed, keep the bank's sign and are never in the balance, and each account says whether it counted and why not. For income, see get_estimate. The accounts of a disconnected bank (not_counted_reason disconnected) keep their last balance in accounts and are in no total, the owed ones included, so name them when you report a total (an account whose bank gave no type, provider_account_type null, is day_to_day). With bucket the outlook is a slice: only the commitments and accounts in that bucket are counted, the slice member says so, and a balance is still the whole balance of an account in the bucket because a bucket allocates no money. Slicing needs the organisation:read grant too.",
			Schema: object(map[string]any{
				"through":  monthArg("The last month whose commitments count (default the current month; at most 60 months ahead)."),
				"currency": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$", "description": "Reporting currency of the converted aggregate (ISO 4217); default is the configured reporting currency."},
				"bucket":   idArg("bucket"),
			}),
		},
		{
			Name: "get_occurrence", Title: "Get an occurrence", Method: "GET", Path: "/occurrences/{id}",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Get one occurrence with its derived payment state.",
			Schema:      object(map[string]any{"id": idArg("occurrence")}, "id"),
		},
		{
			Name: "create_commitment", Title: "Create a commitment", Method: "POST", Path: "/commitments",
			Grant: grantCommitmentsWrite, Kind: KindWrite,
			Description: "Create a recurring commitment. Its occurrences are generated from the schedule. The same validation as the HTTP API applies; field errors name the member that is wrong. Optionally sets match_tolerance for automatic payment matching and leeway (the grace the creditor allows, only as the person states it: never guess it, and use kind 'unknown' when they say they do not know; omit it when they said nothing). Not idempotent: calling it twice creates two commitments. If the answer is reported as too large to return, the commitment WAS created: find it with list_commitments instead of calling this again.",
			Schema:      object(commitmentProps(), "name", "kind", "amount", "schedule", "start_date"),
		},
		{
			Name: "update_commitment", Title: "Change a commitment", Method: "PATCH", Path: "/commitments/{id}",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change a commitment definition (send only the members that change, a JSON Merge Patch: amount and schedule merge member by member, so schedule {day:15} changes only the day; to switch frequency send frequency with the new members and null for the member that no longer applies: monthly to annual is {frequency: 'annual', month: 3, day: 15, interval: null}, annual to monthly is {frequency: 'monthly', interval: 1, month: null}; null clears end_date, priority, notes, match_tolerance or leeway, and name, kind, amount, schedule and start_date cannot be cleared). The result is validated as a whole, with the same errors as the HTTP API. A change to amount, schedule, start_date or end_date also rewrites the commitment's unpaid occurrences from effective_from forward (default today in the reporting time zone): paid occurrences, payment history, occurrences whose status the person set by hand and unpaid occurrences due before that date stay as they are. Preview it first with preview_commitment_update. Leeway is only as the person states it: never guess it. A stale version is refused with version_conflict naming the current one: read the commitment again and decide again. A currency change should normally come with the amount (a currency-only patch keeps the number and only relabels it). A change of currency is refused while an occurrence has an active deferral plan (deferral_plan_currency); an earlier edit that takes effect later is refused with pending_terms_change.",
			Schema: object(withProps(commitmentPatchProps(), map[string]any{
				"id":      idArg("commitment"),
				"version": versionArg("commitment"),
				"effective_from": map[string]any{"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
					"description": "Optional, YYYY-MM-DD: the first date from which changed terms reach occurrences. Not a member of the commitment. Defaults to today; at most 60 months after the current month."},
				"remove_occurrences":          removeOccurrencesArg(),
				"apply_amount_to_occurrences": applyAmountArg(),
			}), "id", "version"),
		},
		{
			Name: "preview_commitment_update", Title: "Preview a change of a commitment", Method: "POST", Path: "/commitments/{id}/preview",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "What update_commitment with the same arguments would do, date by date: each occurrence is kept_paid, kept_unpaid, kept_override (a status the person set by hand: never changed), rewritten, removed or created, with the old and new date and amount. left_over marks an unpaid past due date of the old schedule that the new terms do not have; it stays unless named in remove_occurrences. While a change is still ahead nothing is left over: such a date is owed until then and left_over_from says from when it can be removed. Nothing of the edit is stored (the call itself is audited as a token write). Use it before changing an amount or a schedule, and show the person the result.",
			Schema: object(withProps(commitmentPatchProps(), map[string]any{
				"id":      idArg("commitment"),
				"version": versionArg("commitment"),
				"effective_from": map[string]any{"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
					"description": "Optional, YYYY-MM-DD: as for update_commitment."},
				"remove_occurrences":          removeOccurrencesArg(),
				"apply_amount_to_occurrences": applyAmountArg(),
			}), "id", "version"),
		},
		{
			Name: "delete_commitment", Title: "Delete a commitment", Method: "DELETE", Path: "/commitments/{id}",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Delete a commitment and its unpaid future occurrences. Refused while the commitment is in use (it has payment history). Destructive and not undoable: confirm with the person first.",
			Schema:      object(map[string]any{"id": idArg("commitment"), "version": versionArg("commitment")}, "id", "version"),
		},
	}
}

// matchTools are the payment-matching tools (task X4, ADR-0035, ADR-0039). The similarity score in a suggestion's
// reason is a hint, never proof of a payment, and only a person decides: write tools must be used on the person's
// instruction, never to settle an ambiguous suggestion on their behalf.
func matchTools() []Tool {
	reason := str("Why, in 1 to 500 characters; kept on the match and in its history. Optional.")
	allow := map[string]any{"type": "boolean", "description": "Set true only when the person has said the payment really is larger than the amount due. Without it an overpayment is refused (occurrence_overpaid)."}
	action := func(name, title, path, desc string, kind Kind, extra map[string]any, required ...string) Tool {
		props := map[string]any{"id": idArg("payment match"), "version": versionArg("payment match"), "reason": reason}
		for k, v := range extra {
			props[k] = v
		}
		return Tool{Name: name, Title: title, Method: "POST", Path: path, Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: kind, Description: desc,
			Schema: object(props, append([]string{"id", "version"}, required...)...)}
	}
	group := func(name, title, path, desc string, kind Kind) Tool {
		return Tool{Name: name, Title: title, Method: "POST", Path: path, Grant: grantCommitmentsWrite, Kind: kind, Description: desc,
			Schema: object(map[string]any{
				"matches": map[string]any{"type": "array", "minItems": matches.MinGroup, "maxItems": matches.MaxGroup, "description": "The matches, each once, all of one occurrence.",
					"items": object(map[string]any{"id": idArg("payment match"), "version": versionArg("payment match")}, "id", "version")},
				"reason": reason,
			}, "matches")}
	}
	return []Tool{
		{
			Name: "list_payment_matches", Title: "List payment matches", Method: "GET", Path: "/payment-matches",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "List links between bank transactions and commitment occurrences, one page at a time. state=suggested is the review queue: proposals that do not count as payment until a person confirms them. Each match keeps apart the bank fact (transaction), who proposed it (origin), the decision (state, decided_by) and whether it counts as payment now (counts_as_evidence). undo says which undo the server would accept from this token now (none, unconfirm, unreject or unreject_group). A similarity score in a reason is a hint, never proof. The bank's description and counterparty are null (bank_text_redacted) unless the token holds banking:read.",
			Schema: object(organisedFilterArgs(pagingArgs(map[string]any{
				"state":          map[string]any{"type": "array", "items": enum("", matches.States()), "description": "Only these states."},
				"origin":         map[string]any{"type": "array", "items": enum("", matches.Origins()), "description": "Only these origins."},
				"occurrence_id":  map[string]any{"type": "array", "items": idArg("occurrence"), "description": "Only matches of these occurrences."},
				"transaction_id": map[string]any{"type": "array", "items": idArg("bank transaction"), "description": "Only matches of these bank transactions."},
				"needs_review":   map[string]any{"type": "boolean", "description": "true lists open (suggested or confirmed) matches whose bank transaction can no longer back them (no longer reported, superseded, or neither booked nor pending), and payments confirmed while pending that the bank dropped, booked with another amount or reported again after the occurrence was paid otherwise; false lists the others. A fresh suggestion is not one of them."},
				"order":          map[string]any{"type": "string", "enum": []any{"id", string(matches.OrderUpdatedAsc), string(matches.OrderUpdatedDesc)}, "description": "id (default): creation order, oldest first. -updated_at: most recently decided or changed first (newest closed first for rejected and reversed). updated_at: least recent first. A cursor is valid only with the same order."},
			}), "matches whose bank transaction is")),
		},
		{
			Name: "get_payment_match_counts", Title: "Count payment matches to review", Method: "GET", Path: "/payment-matches/counts",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Exact counts of payment matches: to_review is every suggested match plus every confirmed match whose bank transaction can no longer back it, each match counted once; confirmed is every confirmed match (one that needs review is also in to_review); closed is the rejected and reversed matches. Use it instead of counting pages of list_payment_matches. The counts say what to look at; they are not amounts and never a statement of money that is safe to spend.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_payment_match", Title: "Get a payment match", Method: "GET", Path: "/payment-matches/{id}",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Get one payment match with its history, including its version (needed for every change).",
			Schema:      object(map[string]any{"id": idArg("payment match")}, "id"),
		},
		{
			Name: "create_payment_match", Title: "Match a transaction to an occurrence", Method: "POST", Path: "/payment-matches",
			Grant: grantCommitmentsWrite, Kind: KindWrite,
			Description: "Record the person's own confirmed match: an outgoing bank transaction pays an occurrence, in the same currency. It counts as payment at once, so use it only on the person's instruction. A payment still pending at the bank can be confirmed: say that it is pending (pending is true) until the bank books it, and when it drops or changes it the match needs review (review_reason). Refused for a transaction the bank no longer reports, a transaction already fully allocated, or an overpayment unless allow_overpayment is set. Not idempotent: a second call for the same pair is refused as duplicate_match.",
			Schema: object(map[string]any{
				"transaction_id":    idArg("bank transaction"),
				"occurrence_id":     idArg("occurrence"),
				"amount":            withDescription(moneyArg(), "How much of the transaction pays this occurrence, in the transaction's currency."),
				"allow_overpayment": allow,
				"reason":            reason,
			}, "transaction_id", "occurrence_id", "amount"),
		},
		action("confirm_payment_match", "Confirm a suggested match", "/payment-matches/{id}/confirm",
			"Confirm a suggestion: from then on it counts as payment. Only on the person's instruction; the model that suggested a match, a similarity score or an amount that looks right never justifies it. A payment still pending at the bank can be confirmed; say that it is pending (pending is true) until the bank books it. Also accepts the booked amount of a match whose review_reason is amount_changed. One whose review_reason is already_paid may be the payment the person recorded by hand: ask, and if so use confirm_payment_match_replacing; confirm it here with allow_overpayment only when they say both were paid. An overpayment is refused unless allow_overpayment is set. A stale version is refused with version_conflict naming the current one.",
			KindWrite, map[string]any{"allow_overpayment": allow}),
		action("correct_payment_match", "Correct a match's amount", "/payment-matches/{id}/correct",
			"Change how much of the transaction pays the occurrence, on a suggested or confirmed match. What it links, its currency and origin never change: for a different target, unmatch and create a new match. A confirmed match is checked again (over-allocation, overpayment).",
			KindWrite, map[string]any{"amount": withDescription(moneyArg(), "The new allocated amount, in the match's currency."), "allow_overpayment": allow}, "amount"),
		action("reject_payment_match", "Reject a suggested match", "/payment-matches/{id}/reject",
			"Reject a suggestion: it is not the payment for that occurrence. The pair is closed and automatic matching will not suggest it again. Final once the undo window has passed (unreject_payment_match takes it back until then). Destructive; confirm with the person first.",
			KindDestructive, nil),
		action("unmatch_payment_match", "Unmatch a confirmed match", "/payment-matches/{id}/unmatch",
			"Take back a confirmed match that was wrong: the occurrence stops counting this transaction as payment. Final: the pair is closed and automatic matching will not suggest it again. Destructive; confirm with the person first.",
			KindDestructive, nil),
		action("unconfirm_payment_match", "Undo a confirmation", "/payment-matches/{id}/unconfirm",
			"Take back a confirmation right after it was made, on the person's instruction: the match becomes a suggestion again, exactly as before, and stops counting as payment. Only the person who confirmed it may (this token counts as its owner); otherwise match_undo_not_decider. Only while the confirmation is still the match's latest change, the person's latest match decision, and nothing else changed the occurrence since; otherwise match_undo_window_closed, and unmatch_payment_match is the way to take it back. A match created confirmed cannot be unconfirmed (invalid_match_state).",
			KindWrite, nil),
		action("unreject_payment_match", "Undo a rejection", "/payment-matches/{id}/unreject",
			"Take back a rejection right after it was made, on the person's instruction: the match becomes a suggestion again, exactly as before, and is to be reviewed again (it does not count as payment). Only the person who rejected it may (this token counts as its owner); otherwise match_undo_not_decider. Only while the rejection is still the match's latest change, the person's latest match decision, and nothing else changed the occurrence since (a new match of the same pair included); otherwise match_undo_window_closed, and the rejection is final. An unmatched confirmation is final too (invalid_match_state). A match rejected together with others is refused (match_group_mismatch): use unreject_payment_match_group.",
			KindWrite, nil),
		group("reject_payment_match_group", "Reject several suggestions of one occurrence", "/payment-matches/reject-group",
			"Reject several suggested matches of one occurrence as one decision: none of them is the payment for it. All are rejected or none is. Each pair is closed and automatic matching will not suggest it again. Final once the undo window has passed (unreject_payment_match_group takes them all back until then). Destructive; confirm with the person first.",
			KindDestructive),
		group("unreject_payment_match_group", "Undo a rejection of several matches", "/payment-matches/unreject-group",
			"Take back a reject_payment_match_group right after it was made, on the person's instruction: every match becomes the suggestion it was, all or none. Name exactly the matches that were rejected together (undo_matches of any of them, while its undo is unreject_group); otherwise match_group_mismatch. Who may and until when is as for unreject_payment_match, held once for the group: match_undo_not_decider, match_undo_window_closed.",
			KindWrite),
		action("confirm_payment_match_replacing", "Confirm a match as the payment already recorded", "/payment-matches/{id}/confirm-replacing",
			"Confirm a suggestion as the payment the person already recorded by hand (\"this is the payment I recorded\"): the listed manual payments of the match's occurrence are marked replaced by the match and stop counting, so the payment is not counted twice; they stay listed with replaced_by_match_id. Only on the person's instruction, for the records they name; never infer it from similar amounts or dates. Each record must be of the match's occurrence (manual_payment_other_occurrence), in its currency, not deleted and not already replaced (manual_payment_not_replaceable). An overpayment by what remains is refused unless allow_overpayment is set. If the bank re-reported a payment that an earlier match of this occurrence already replaces (the record is then not replaceable here), unmatch that earlier match first: it restores the record. Then confirm the new transaction as replacing it. Do not use allow_overpayment for that: it counts the restored record and the new match together, shown as overpaid. unconfirm_payment_match inside the undo window makes the records count again.",
			KindWrite, map[string]any{
				"manual_payment_ids": map[string]any{"type": "array", "items": idArg("manual payment"), "minItems": 1, "maxItems": 20, "uniqueItems": true,
					"description": "The manual payments of the match's occurrence that this bank payment is."},
				"allow_overpayment": allow,
			}, "manual_payment_ids"),
		action("reverse_payment_match", "Reverse a confirmed match", "/payment-matches/{id}/reverse",
			"Record that a confirmed match was right but the payment was reversed (bounced, refunded, returned): the occurrence reopens and the history of both decisions is kept. Final. Destructive; confirm with the person first.",
			KindDestructive, nil),
		{
			Name: "run_payment_matching", Title: "Run automatic payment matching", Method: "POST", Path: "/payment-matching/runs",
			Grant: grantCommitmentsWrite, Kind: KindWrite,
			Description: "Run the matching engine now (it also runs after every bank refresh). It confirms a booked payment automatically only when every safeguard passes (exact amount or within the commitment's match_tolerance, close to the due date, no ambiguity); everything else becomes a suggestion for a person. It never rejects, unmatches or reverses a decision a person made. Returns the counts and whether every matching rule was evaluated: rules_incomplete is true when some were not (a rule failed on a pair, a rule could not be loaded, or the run hit its evaluation or time limit or was cancelled) and rules_incomplete_reasons says why (evaluation_budget, time_limit, cancelled, evaluation_errors, rules_skipped). Then nothing was confirmed automatically for the pairs those rules could not judge: they are only suggestions (reason rules_incomplete). Re-running with unchanged data changes nothing. Its automatic confirmations count as payment and can be undone with unmatch_payment_match.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_latest_payment_matching_run", Title: "Get the latest payment matching run", Method: "GET", Path: "/payment-matching/runs/latest",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Read the outcome of the latest finished matching run since the server started, so you can tell whether every matching rule was evaluated. ran is false before the first run since the server started: the state is then unknown, never complete. failed is true when the latest run ended with an error (at is when it failed and run is null: its rule state is not known). Otherwise run holds the counts, rules_incomplete and rules_incomplete_reasons (evaluation_budget, time_limit, cancelled, evaluation_errors, rules_skipped); when rules_incomplete is true, nothing was confirmed automatically for the pairs the rules could not judge. The state is kept in memory and forgotten at a restart. Counts only, no bank text.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "record_manual_payment", Title: "Record a manual payment", Method: "POST", Path: "/occurrences/{id}/manual-payments",
			Grant: grantCommitmentsWrite, Kind: KindWrite,
			Description: "Mark an occurrence as paid, fully or in part, by recording a payment the person made (cash, a card the bank does not report). Counts as payment at once; use it only on the person's instruction. Same currency as the occurrence. Not idempotent: calling it twice records two payments. If the answer is reported as too large to return, the payment WAS recorded: read the occurrence instead of calling this again.",
			Schema: object(map[string]any{
				"id":      idArg("occurrence"),
				"amount":  withDescription(moneyArg(), "The amount paid, in the occurrence's currency."),
				"paid_on": map[string]any{"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": "The date it was paid, YYYY-MM-DD."},
				"note":    map[string]any{"type": []string{"string", "null"}, "description": "Free-form note."},
			}, "id", "amount", "paid_on"),
		},
		{
			Name: "delete_manual_payment", Title: "Delete a manual payment", Method: "DELETE", Path: "/occurrences/{id}/manual-payments/{payment_id}",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Remove a manual payment record (the undo of record_manual_payment): the occurrence stops counting it. The record is kept as history. Destructive; confirm with the person first.",
			Schema: object(map[string]any{
				"id":         idArg("occurrence"),
				"payment_id": idArg("manual payment"),
				"version":    versionArg("manual payment"),
			}, "id", "payment_id", "version"),
		},
		{
			Name: "list_manual_payments", Title: "List the manual payments of an occurrence", Method: "GET", Path: "/occurrences/{id}/manual-payments",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "List the manual payments the person recorded on an occurrence (amount, paid date, note, version, and whether it was removed), one page at a time. These are the person's own records, kept apart from bank transactions and confirmed matches; the occurrence's payment state combines all of them.",
			Schema:      object(pagingArgs(map[string]any{"id": idArg("occurrence")}), "id"),
		},
		{
			Name: "get_manual_payment", Title: "Get a manual payment", Method: "GET", Path: "/occurrences/{id}/manual-payments/{payment_id}",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Get one manual payment record with its version (needed to delete it).",
			Schema:      object(map[string]any{"id": idArg("occurrence"), "payment_id": idArg("manual payment")}, "id", "payment_id"),
		},
		{
			Name: "set_occurrence_expected_amount", Title: "Change what one due date expects", Method: "PUT", Path: "/occurrences/{id}/expected-amount",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change the expected amount of this one due date, also when it has payments, is overdue or is paid. The commitment, the other dates and the payments stay; the status is derived again, so a partly paid date can become paid and a paid one partly paid. Preview it first with preview_occurrence_expected_amount. Only on the person's instruction, with the amount they gave. To change the commitment and following dates use update_commitment with apply_amount_to_occurrences. Same currency only. The version is the occurrence's, from get_occurrence. Undo with undo_occurrence_expected_amount.",
			Schema:      object(map[string]any{"id": idArg("occurrence"), "version": versionArg("occurrence"), "amount": withDescription(moneyArg(), "What this due date expects, in the occurrence's currency.")}, "id", "version", "amount"),
		},
		{
			Name: "preview_occurrence_expected_amount", Title: "Preview a new amount for one due date", Method: "POST", Path: "/occurrences/{id}/expected-amount/preview",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "The occurrence as set_occurrence_expected_amount would leave it, with its payment state. Nothing is stored (the call itself is audited as a token write).",
			Schema:      object(map[string]any{"id": idArg("occurrence"), "version": versionArg("occurrence"), "amount": withDescription(moneyArg(), "What this due date expects, in the occurrence's currency.")}, "id", "version", "amount"),
		},
		{
			Name: "undo_occurrence_expected_amount", Title: "Undo the last change of a due date's amount", Method: "DELETE", Path: "/occurrences/{id}/expected-amount",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Restore the amount the last change of this due date replaced. The version is the occurrence's, from get_occurrence.",
			Schema:      object(map[string]any{"id": idArg("occurrence"), "version": versionArg("occurrence")}, "id", "version"),
		},
		{
			Name: "set_occurrence_status_override", Title: "Override an occurrence's payment status", Method: "PUT", Path: "/occurrences/{id}/status-override",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Record the person's own statement that an occurrence is paid or unpaid although the counted evidence says otherwise (for example a payment in another currency, or a creditor accepting less). paid needs evidence on the occurrence; unpaid says the evidence does not settle it. It changes what the monthly view shows as paid, so use it only on the person's instruction and give the reason they gave. Replaces an active override (undo_occurrence_status_override restores the previous one). The version is the occurrence's, from get_occurrence; a stale one is a version_conflict.",
			Schema: object(map[string]any{
				"id":      idArg("occurrence"),
				"version": versionArg("occurrence"),
				"status":  enum("paid: the occurrence is settled; unpaid: the evidence does not settle it.", payments.OverrideStatuses()),
				"reason":  map[string]any{"type": "string", "minLength": 1, "maxLength": payments.MaxReason, "description": "Why, in 1 to 500 characters; kept on the occurrence and in the audit log."},
			}, "id", "version", "status", "reason"),
		},
		{
			Name: "undo_occurrence_status_override", Title: "Undo the last status override", Method: "DELETE", Path: "/occurrences/{id}/status-override",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Undo the last override change of an occurrence: restores the override the active one replaced, or none, so the status follows the recorded payments again. Destructive for the person's override; confirm with them first. The version is the occurrence's, from get_occurrence.",
			Schema:      object(map[string]any{"id": idArg("occurrence"), "version": versionArg("occurrence")}, "id", "version"),
		},
	}
}

// deferralTools are the deferral plan tools (task DF1, ADR-0050). A plan is
// the person's decision to pay later; it is never payment, never forgiveness
// and never a creditor agreement unless its plan_type records one. Write
// tools must be used on the person's instruction.
func deferralTools() []Tool {
	reason := map[string]any{"type": []string{"string", "null"}, "minLength": 1, "maxLength": 500, "description": "Why, in 1 to 500 characters; optional (null for none)."}
	planType := enum("personal: the person's own plan; creditor_agreed: a later date the creditor agreed to; documented_grace: a grace period the creditor documents, ending on planned_date. Never record creditor_agreed or documented_grace unless the person says the creditor agreed or documents it.", deferrals.PlanTypes())
	date := func(desc string) map[string]any {
		return map[string]any{"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": desc}
	}
	return []Tool{
		{
			Name: "list_deferral_plans", Title: "List deferral plans", Method: "GET", Path: "/deferral-plans",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "List plans to pay outstanding occurrences later, oldest first, one page at a time, each with its type, planned date, explicit fees (each with its paid marker), the occurrence's original due date and amount, and the occurrence's live payment state (a plan never changes it: a deferred occurrence stays outstanding and, past its original due date, overdue). missed is true when the plan's date has passed while the occurrence is overdue and still owes something (missed_reason principal) or while a recorded fee is still planned, even when the principal is paid (missed_reason fee); it is derived when read, is not payment state and clears when the occurrence is paid and every fee is paid or removed, or the plan is revised or undone. Filters combine; a repeated filter accepts any of its values.",
			Schema: object(pagingArgs(map[string]any{
				"occurrence_id": map[string]any{"type": "array", "items": idArg("occurrence"), "description": "Only plans of these occurrences."},
				"commitment_id": map[string]any{"type": "array", "items": idArg("commitment"), "description": "Only plans of these commitments' occurrences."},
				"state":         map[string]any{"type": "array", "items": enum("", deferrals.States()), "description": "active or undone."},
				"planned_month": monthArg("Only plans whose planned date is in this month, such as 2026-11."),
			})),
		},
		{
			Name: "get_deferral_plan", Title: "Get a deferral plan", Method: "GET", Path: "/deferral-plans/{id}",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Get one deferral plan, including its version (needed to revise or undo it), its adjustments with their paid markers, and missed and missed_reason (plan date passed: principal still owed, or a fee still planned).",
			Schema:      object(map[string]any{"id": idArg("deferral plan")}, "id"),
		},
		{
			Name: "list_deferral_plan_history", Title: "List a deferral plan's history", Method: "GET", Path: "/deferral-plans/{id}/history",
			Grant: grantCommitmentsRead, Kind: KindRead,
			Description: "Every change of a deferral plan, oldest first: created, revised, adjustments added, removed, marked paid or unpaid, undone, each with the type and planned date after it, who made it and how, and the reason recorded with it.",
			Schema:      object(pagingArgs(map[string]any{"id": idArg("deferral plan")}), "id"),
		},
		{
			Name: "create_deferral_plan", Title: "Defer an occurrence", Method: "POST", Path: "/deferral-plans",
			Grant: grantCommitmentsWrite, Kind: KindWrite,
			Description: "Record the person's plan to pay an outstanding occurrence on a later date, in the same month or a later one. It is NOT a payment: the occurrence keeps its due date and amount and stays outstanding and, past its due date, overdue. The monthly view then plans its outstanding amount in the planned date's month instead of its own, never in both. Refused for an occurrence that owes nothing (nothing_outstanding), that already has an active plan (deferral_plan_exists: revise it instead) or for a planned date not after the due date. Fees are never added automatically: record them with add_deferral_adjustment only when the person states them. Not idempotent while no plan exists.",
			Schema: object(map[string]any{
				"occurrence_id": idArg("occurrence"),
				"plan_type":     planType,
				"planned_date":  date("The date the person plans to pay, YYYY-MM-DD, after the occurrence's due date."),
				"reason":        reason,
			}, "occurrence_id", "plan_type", "planned_date"),
		},
		{
			Name: "revise_deferral_plan", Title: "Revise a deferral plan", Method: "PATCH", Path: "/deferral-plans/{id}",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change an active plan's type, planned date or reason (send only what changes; null clears the reason). The previous values stay in the plan's history. Refused once the plan was undone or the occurrence owes nothing.",
			Schema: object(map[string]any{
				"id":           idArg("deferral plan"),
				"version":      versionArg("deferral plan"),
				"plan_type":    planType,
				"planned_date": date("The new planned date, YYYY-MM-DD, after the occurrence's due date."),
				"reason":       reason,
			}, "id", "version"),
		},
		{
			Name: "undo_deferral_plan", Title: "Undo a deferral plan", Method: "POST", Path: "/deferral-plans/{id}/undo",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "End an active plan: the occurrence's outstanding amount is planned in its own month again. Refused while a fee is still planned (deferral_adjustments_unpaid): mark it paid or remove it first. Nothing about the occurrence or its payments changes; the plan is kept as history and cannot be revised afterwards (a new plan can be made). Destructive; confirm with the person first.",
			Schema:      object(map[string]any{"id": idArg("deferral plan"), "version": versionArg("deferral plan"), "reason": reason}, "id", "version"),
		},
		{
			Name: "add_deferral_adjustment", Title: "Record a fee on a deferral plan", Method: "POST", Path: "/deferral-plans/{id}/adjustments",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Record an explicit fee, interest or other charge the person states for an active plan, in the plan's currency. It adds to the planned total of the plan's month, under its own currency, and stays planned until it is marked paid (mark_deferral_adjustment_paid) or removed, even after the occurrence's principal is paid; it never changes the occurrence's amount and is never payment evidence for it. Never infer a fee. Not idempotent: calling it twice records two charges.",
			Schema: object(map[string]any{
				"id":      idArg("deferral plan"),
				"version": versionArg("deferral plan"),
				"kind":    enum("fee, interest or other.", deferrals.AdjustmentKinds()),
				"amount":  withDescription(moneyArg(), "The charge, greater than zero, in the plan's currency."),
				"note":    map[string]any{"type": []string{"string", "null"}, "maxLength": 500, "description": "Free-form note, up to 500 characters."},
			}, "id", "version", "kind", "amount"),
		},
		{
			Name: "remove_deferral_adjustment", Title: "Remove a fee from a deferral plan", Method: "DELETE", Path: "/deferral-plans/{id}/adjustments/{adjustment_id}",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Remove an adjustment of an active plan; it is kept as history and no longer counts. Destructive; confirm with the person first.",
			Schema: object(map[string]any{
				"id":            idArg("deferral plan"),
				"adjustment_id": idArg("adjustment"),
				"version":       versionArg("deferral plan"),
			}, "id", "adjustment_id", "version"),
		},
		{
			Name: "mark_deferral_adjustment_paid", Title: "Mark a deferral plan fee paid", Method: "POST", Path: "/deferral-plans/{id}/adjustments/{adjustment_id}/paid",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Record that the person paid a fee, interest or other adjustment of an active plan, so it is no longer planned. Only on the person's statement. It is not payment evidence for the occurrence and does not touch its principal. Reversible with unmark_deferral_adjustment_paid; marking an already paid adjustment is refused (deferral_adjustment_paid).",
			Schema: object(map[string]any{
				"id":            idArg("deferral plan"),
				"adjustment_id": idArg("adjustment"),
				"version":       versionArg("deferral plan"),
			}, "id", "adjustment_id", "version"),
		},
		{
			Name: "unmark_deferral_adjustment_paid", Title: "Clear a deferral plan fee's paid marker", Method: "POST", Path: "/deferral-plans/{id}/adjustments/{adjustment_id}/unpaid",
			Grant: grantCommitmentsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Reverse mark_deferral_adjustment_paid: the adjustment is planned again. Refused when it is not marked paid (deferral_adjustment_not_paid).",
			Schema: object(map[string]any{
				"id":            idArg("deferral plan"),
				"adjustment_id": idArg("adjustment"),
				"version":       versionArg("deferral plan"),
			}, "id", "adjustment_id", "version"),
		},
	}
}

// bankTools are the bank connection tools (task B4f, ADR-0040). The grants are administrator-only
// (connections:read|write). Only reads and refresh are exposed: starting, renewing and ending a connection involve
// the person at the bank's consent page or end access to bank data, so they are done with the CLI or the web UI.
// Nothing returned holds a provider session, an authorisation code, an account handle or a full account number.
func bankTools() []Tool {
	return []Tool{
		{
			Name: "list_bank_applications", Title: "List bank provider applications", Method: "GET", Path: "/bank-applications",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List the configured bank-data provider applications with their mode (app or developer: the provider's own terms, not production versus sandbox), environment, which accounts they can reach and what they support. A capability of zero means not known, never none.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "list_bank_institutions", Title: "List banks an application offers", Method: "GET", Path: "/bank-applications/{application}/institutions",
			Grant: grantConnectionsRead, Kind: KindRead, OpenWorld: true,
			Description: "Ask the provider which banks the named application offers in a country. A read; the provider may be slow or unavailable (the error says whether to retry later).",
			Schema: object(map[string]any{
				"application": str("The application name, as returned by list_bank_applications."),
				"country":     map[string]any{"type": "string", "pattern": "^[A-Z]{2}$", "description": "ISO 3166-1 alpha-2 code in capitals, such as DE."},
			}, "application", "country"),
		},
		{
			Name: "list_bank_connections", Title: "List bank connections", Method: "GET", Path: "/bank-connections",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List bank connections, oldest first, one page at a time, each with its status, consent validity, accounts, latest balances and data freshness (when data was last fetched successfully, whether it is stale, and why a refresh failed). Check freshness before relying on a balance: stored figures stay visible after a failed refresh, labelled as from the last success. An account with no reported balance shows none, never zero. Bank account numbers are shown only as a four-character hint.",
			Schema:      object(pagingArgs(map[string]any{})),
		},
		{
			Name: "get_bank_connection", Title: "Get a bank connection", Method: "GET", Path: "/bank-connections/{id}",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Get one bank connection with its accounts, balances, freshness, last refresh run and scheduler state. While refresh_running is true a refresh is still going on in the background: read it again later.",
			Schema:      object(map[string]any{"id": idArg("bank connection")}, "id"),
		},
		{
			Name: "refresh_bank_connection", Title: "Refresh a bank connection now", Method: "POST", Path: "/bank-connections/{id}/refresh",
			Grant: grantConnectionsWrite, Kind: KindWrite, OpenWorld: true,
			Description: "Fetch the connection's accounts, balances and transactions from the bank now, only on the person's request: it calls the bank, which limits how often it may be asked. A refresh that failed still answers successfully: read last_refresh_run.error.kind and the accounts' freshness. reconnect_required means only a new consent helps (the person must reconnect with the CLI or web UI; retrying cannot work); retryable and rate_limited mean try later; stored data is never changed by a failure. If refresh_running is true the refresh outlived the wait and continues in the background: read the connection again with get_bank_connection instead of calling this again. A connection refreshed within the cooldown (banking.refresh.request_cooldown, default 5 minutes) is refused with HTTP 429 refresh_cooldown and a retry-after wait: do not retry before it; the stored data and refresh_available_at on get_bank_connection say what is current.",
			Schema:      object(map[string]any{"id": idArg("bank connection")}, "id"),
		},
	}
}

var grantRatesRead = authz.G(authz.ResourceRates, authz.ActionRead)

// rateTools are the exchange-rate reads (task FX2c, ADR-0048): the cached
// rates with provenance and freshness, and the provider status. Reads only: a
// refresh calls the rate provider and is an administrator action done with the
// CLI or the web UI.
func rateTools() []Tool {
	return []Tool{
		{
			Name: "list_exchange_rates", Title: "List cached exchange rates", Method: "GET", Path: "/rates",
			Grant: grantRatesRead, Kind: KindRead,
			Description: "List the exchange rates Ledger has cached, which its converted totals use, one page at a time, ordered by provider, source and pair with the newest rate date first. Each has the provider, the source (ECB or blended: rates of different sources are never mixed), the pair, the exact value as published (a string, never rounded), the rate date (the day it is for; a provider publishes on working days only), when Ledger retrieved it and whether it is stale (not retrieved for 5 days, or dated more than 5 days ago). A stale rate is never used in a converted total. It reads the local cache and never calls the rate provider.",
			Schema: object(pagingArgs(map[string]any{
				"provider":  str("Only rates of this provider adapter, for example frankfurter."),
				"source":    str("Only rates of this source key, for example ECB."),
				"base":      map[string]any{"type": "string", "pattern": "^[A-Z]{3}$", "description": "Only rates from this currency."},
				"quote":     map[string]any{"type": "string", "pattern": "^[A-Z]{3}$", "description": "Only rates to this currency."},
				"date[gte]": map[string]any{"type": "string", "format": "date", "description": "Only rates dated on or after this date (YYYY-MM-DD)."},
				"date[lte]": map[string]any{"type": "string", "format": "date", "description": "Only rates dated on or before this date (YYYY-MM-DD)."},
			})),
		},
		{
			Name: "get_exchange_rate_status", Title: "Get exchange-rate provider status", Method: "GET", Path: "/rates/status",
			Grant: grantRatesRead, Kind: KindRead,
			Description: "Report whether an exchange-rate provider is configured (it is optional), which source it serves, the reporting currency rates are fetched to, the freshness policy (stale after 5 days by default) and how the last refresh went since Ledger started (outcome and the provider's error kind and code, never a URL). When the provider is off, cached rates stay listed but nothing refreshes them.",
			Schema:      object(map[string]any{}),
		},
	}
}

var (
	grantDecisionsRead  = authz.G(authz.ResourceDecisions, authz.ActionRead)
	grantDecisionsWrite = authz.G(authz.ResourceDecisions, authz.ActionWrite)
)

// decisionTools are the model suggestions and in-app alerts (task L6c,
// ADR-0065): each is a typed call of the Management API route, so the HTTP
// grants (accepting, correcting and reverting also need organisation:write, and
// merchants:write for a merchant: the server enforces it), error codes and audit
// apply unchanged.
func decisionTools() []Tool {
	const suggestionNote = " A suggestion is model output, never an assignment: it assigns nothing until a person accepts or corrects it (or, for categorisation with auto-apply on, until it was applied automatically as a model-origin assignment). Every suggestion names the provider and model that said it (suggested_by, provenance)."
	const txNote = " A suggestion about a transaction includes it (transaction) when the token holds connections:read, with the bank's description and counterparty only with banking:read; otherwise null."
	const gateNote = " Also needs organisation:write (and merchants:write for a merchant object): the server refuses without it."
	return []Tool{
		{Name: "list_suggestions", Title: "List model suggestions", Method: "GET", Path: "/suggestions", Grant: grantDecisionsRead, Kind: KindRead,
			Description: "List the suggestions a model made for categorising an object or labelling it, oldest first, one page at a time." + suggestionNote + " State is pending, accepted, rejected (a correction is a rejection with the person's own answer), superseded or reverted (an auto-applied suggestion that was taken back). Filters combine; a repeated filter accepts any of its values." + txNote,
			Schema: object(pagingArgs(map[string]any{
				"state":       map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []string{"pending", "accepted", "rejected", "superseded", "reverted"}}, "description": "Only these states. accepted excludes reverted ones."},
				"task":        map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []string{"categorisation", "label_suggestion"}}, "description": "Only these tasks."},
				"object_type": map[string]any{"type": "string", "enum": orgObjectTypes(), "description": "Only suggestions about this kind of object."},
				"object_id":   idArg("object"),
			}))},
		{Name: "get_suggestion", Title: "Get a model suggestion", Method: "GET", Path: "/suggestions/{id}", Grant: grantDecisionsRead, Kind: KindRead,
			Description: "Get one suggestion with what the model chose (category or label identifiers and its own confidence, which proves nothing), who said it, its state and any reversal." + suggestionNote + txNote,
			Schema:      object(map[string]any{"id": idArg("suggestion")}, "id")},
		{Name: "accept_suggestion", Title: "Accept a model suggestion", Method: "POST", Path: "/suggestions/{id}/accept", Grant: grantDecisionsWrite, Kind: KindWrite,
			Description: "Apply a pending suggestion as the person's own decision (a user-origin assignment, which no rule, model or refresh replaces) and mark it accepted; it keeps the provider and model that said it. An archived category or label is refused (definition_archived) and the suggestion stays pending; a state moves once (suggestion_not_pending); a suggestion with no choice is refused (nothing_to_apply)." + gateNote,
			Schema:      object(map[string]any{"id": idArg("suggestion")}, "id")},
		{Name: "correct_suggestion", Title: "Correct a model suggestion", Method: "POST", Path: "/suggestions/{id}/correct", Grant: grantDecisionsWrite, Kind: KindWrite,
			Description: "Apply the person's own answer instead of the model's and mark the suggestion rejected; the model is not asked about the object again. For a categorisation give category_id (an active category, or null for no category); for a label suggestion give label_ids (all are added or none)." + gateNote,
			Schema: object(map[string]any{"id": idArg("suggestion"),
				"category_id": map[string]any{"type": []string{"string", "null"}, "pattern": "^[0-9A-HJKMNP-TV-Z]{26}$", "description": "Categorisation only: the category the person chooses, or null for no category. Send null explicitly."},
				"label_ids":   map[string]any{"type": "array", "minItems": 1, "maxItems": 50, "items": idArg("label"), "description": "Label suggestions only: the labels the person adds."},
			}, "id")},
		{Name: "reject_suggestion", Title: "Reject a model suggestion", Method: "POST", Path: "/suggestions/{id}/reject", Grant: grantDecisionsWrite, Kind: KindWrite,
			Description: "Turn a pending suggestion down. Nothing is assigned and the model is not asked about the object again. A state moves once (suggestion_not_pending).",
			Schema:      object(map[string]any{"id": idArg("suggestion")}, "id")},
		{Name: "revert_suggestion", Title: "Revert an auto-applied suggestion", Method: "POST", Path: "/suggestions/{id}/revert", Grant: grantDecisionsWrite, Kind: KindDestructive,
			Description: "Take back a categorisation that was applied automatically: the model-origin category is removed and the reversal recorded, so the suggestion reads reverted and the model is not asked again. Allowed only while the object's category is still exactly the one this suggestion wrote: a later decision by a person or a rule is never undone (not_reversible). A suggestion that was not auto-applied, or was already reverted, is also not_reversible." + gateNote,
			Schema:      object(map[string]any{"id": idArg("suggestion")}, "id")},
		{Name: "list_alert_kinds", Title: "List the kinds of alert", Method: "GET", Path: "/alert-kinds", Grant: grantDecisionsRead, Kind: KindRead,
			Description: "List every kind of alert with when it is raised and when it goes away, its setting (enabled, pulse and its one value), when it was last and is next checked and how many alerts of it are open. A kind with available false watches something that is not there, so it is not checked.",
			Schema:      object(map[string]any{})},
		{Name: "list_alerts", Title: "List in-app alerts", Method: "GET", Path: "/alerts", Grant: grantDecisionsRead, Kind: KindRead,
			Description: "List the alerts Ledger raised itself (list_alert_kinds says what each kind means), oldest first, one page at a time. state says whether an alert is open, dismissed (a person closed it) or resolved (the condition stopped holding). message is Ledger's own text; subject names what it is about (a commitment, shop, budget, bank, account, job or expected income), null without the grant for the name; model_text is optional extra wording from a model, labelled with its provider and model, never a replacement. Amounts, balances and names need the grant that shows them elsewhere (organisation:read for a budget, connections:read for an account or transaction, commitments:read for a commitment or occurrence, banking:read for a proposal or merchant, income:read for an expected income); without it facts is empty and message is neutral.",
			Schema: object(pagingArgs(map[string]any{
				"state":       map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []string{"open", "dismissed", "resolved"}}, "description": "Only these states."},
				"kind":        map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": AlertKinds}, "description": "Only these kinds."},
				"object_type": map[string]any{"type": "string", "enum": []string{"bank_connection", "bank_account", "commitment", "occurrence", "commitment_proposal", "budget", "merchant", "transaction", "job"}, "description": "Only alerts about this kind of object."},
				"object_id":   str("Only alerts about this object (its identifier)."),
			}))},
		{Name: "get_alert", Title: "Get an alert", Method: "GET", Path: "/alerts/{id}", Grant: grantDecisionsRead, Kind: KindRead,
			Description: "Get one alert with its exact facts (amounts as decimal text with their currency), message, optional model_text and state. Amounts, balances and names need the grant that shows them elsewhere (organisation:read for a budget, connections:read for an account or transaction, commitments:read for a commitment or occurrence, banking:read for a proposal or merchant, income:read for an expected income); without it facts is empty and message is neutral.",
			Schema:      object(map[string]any{"id": idArg("alert")}, "id")},
		{Name: "dismiss_alert", Title: "Dismiss an alert", Method: "POST", Path: "/alerts/{id}/dismiss", Grant: grantDecisionsWrite, Kind: KindWrite,
			Description: "Close an open alert as dismissed. A dismissal sticks: the same situation is not raised again. An alert that is already closed is refused (alert_not_open).",
			Schema:      object(map[string]any{"id": idArg("alert")}, "id")},
	}
}

func priorityNames() []any {
	var out []any
	for _, p := range commitments.Priorities() {
		out = append(out, string(p))
	}
	return append(out, nil)
}

func scheduleSchema() map[string]any {
	return map[string]any{
		"description": "When it falls due (ADR-0024). A day past the end of a month falls on that month's last day.",
		"oneOf": []any{
			object(map[string]any{
				"version":   map[string]any{"const": 1},
				"frequency": map[string]any{"const": "monthly"},
				"interval":  map[string]any{"type": "integer", "minimum": 1, "maximum": 120, "description": "Months between due dates (1 = every month, 3 = quarterly)."},
				"day":       map[string]any{"type": "integer", "minimum": 1, "maximum": 31},
			}, "version", "frequency", "interval", "day"),
			object(map[string]any{
				"version":   map[string]any{"const": 1},
				"frequency": map[string]any{"const": "annual"},
				"month":     map[string]any{"type": "integer", "minimum": 1, "maximum": 12},
				"day":       map[string]any{"type": "integer", "minimum": 1, "maximum": 31},
			}, "version", "frequency", "month", "day"),
		},
	}
}

// Tools returns the tool registry, in listing order. The slice is a copy.
func Tools() []Tool { return registry() }

// ToolByName returns the named tool.
func ToolByName(name string) (Tool, bool) {
	for _, t := range registry() {
		if t.Name == name {
			return t, true
		}
	}
	return Tool{}, false
}

// Doc renders the registry as Markdown (docs/mcp.md is generated from it).
func Doc() string {
	var b strings.Builder
	for _, t := range registry() {
		fmt.Fprintf(&b, "### `%s`\n\n%s\n\n- Kind: %s\n- Operation: `%s /api/v1%s`\n- Grant: `%s`\n", t.Name, t.Description, t.Kind, t.Method, t.Path, strings.ReplaceAll(t.grantsText(), " or ", "` or `"))
		for _, ot := range slices.Sorted(maps.Keys(t.ObjectGrants)) {
			fmt.Fprintf(&b, "- %s `%s` when %s is `%s`\n", t.objectGrantLead(), t.ObjectGrants[ot], t.objectGrantArg(), ot)
		}
		schema, _ := json.MarshalIndent(t.Schema, "", "  ")
		fmt.Fprintf(&b, "\n<details><summary>Input schema</summary>\n\n```json\n%s\n```\n\n</details>\n\n", schema)
	}
	return b.String()
}

var (
	grantOrganisationRead  = authz.G(authz.ResourceOrganisation, authz.ActionRead)
	grantOrganisationWrite = authz.G(authz.ResourceOrganisation, authz.ActionWrite)
)

var (
	grantMerchantsRead  = authz.G(authz.ResourceMerchants, authz.ActionRead)
	grantMerchantsWrite = authz.G(authz.ResourceMerchants, authz.ActionWrite)
)

// merchantObjectGrants is the extra grant a tool needs for object_type
// merchant (task O5, ADR-0062): the merchants grant of the route's own gate.
func merchantObjectGrants(g authz.Grant) map[string]authz.Grant {
	return map[string]authz.Grant{string(organisation.ObjectMerchant): g}
}

func orgObjectTypes() []string {
	var out []string
	for _, t := range organisation.ObjectTypes() {
		out = append(out, string(t))
	}
	return out
}
func objectArgs(extra map[string]any, required ...string) map[string]any {
	props := map[string]any{
		"object_type": map[string]any{"type": "string", "enum": orgObjectTypes(), "description": "What the object is: transaction, commitment, account or merchant. A merchant also needs the merchants:read grant (reads) or merchants:write (changes)."},
		"object_id":   idArg("transaction, commitment, account or merchant record"),
	}
	for k, v := range extra {
		props[k] = v
	}
	return object(props, append([]string{"object_type", "object_id"}, required...)...)
}

// organisationTools are categories, labels and buckets and their assignments
// (task O2, ADR-0053): each is a typed call of the Management API route, so
// the HTTP validation, grants, archive and reassign rules and audit apply
// unchanged. Assignments made here are the person's (origin user).
func organisationTools() []Tool {
	var out []Tool
	for _, d := range []struct{ kind, one, many, path, gloss string }{
		{"category", "category", "categories", "/categories", "A category is single-valued per object and has two levels: a top-level category and its children."},
		{"label", "label", "labels", "/labels", "A label is many-valued and flat."},
		{"bucket", "bucket", "buckets", "/buckets", "A bucket groups commitments and accounts to slice the outlook; it holds and allocates no money."},
	} {
		isCat := d.kind == "category"
		listProps := map[string]any{
			"archived":     map[string]any{"type": "boolean", "description": "Only archived (true) or only active (false) ones; omit for both."},
			"name[prefix]": str("Only names starting with this text, ignoring case."),
		}
		if isCat {
			listProps["parent_id"] = str("Only the children of this category (its identifier), or none for the top-level categories.")
		}
		writable := map[string]any{"name": map[string]any{"type": "string", "minLength": 1, "maxLength": organisation.MaxName, "description": "The name: trimmed, unique ignoring case (among siblings for a category), archived ones included. Free text, never an identifier."}}
		if isCat {
			writable["parent_id"] = map[string]any{"type": []string{"string", "null"}, "pattern": "^[0-9A-HJKMNP-TV-Z]{26}$", "description": "The parent category, which must be an active top-level category; null for a top-level category."}
		}
		look := ""
		if d.kind != "bucket" {
			writable["color"] = enum("The palette color it is shown in. Without one a new "+d.one+" gets the color the fewest others have.", organisation.Colors())
			writable["icon"] = map[string]any{"type": []string{"string", "null"}, "maxLength": organisation.MaxIcon, "description": "An Iconify icon as set:name, such as mdi:basket; null for none."}
			look = ", color or icon"
		}
		patch := map[string]any{"id": idArg(d.one), "version": versionArg(d.one)}
		for k, v := range writable {
			patch[k] = v
		}
		item := d.path + "/{id}"
		out = append(out,
			Tool{Name: "list_" + d.many, Title: "List " + d.many, Method: "GET", Path: d.path, Grant: grantOrganisationRead, Kind: KindRead,
				Description: "List " + d.many + ", one page at a time, with their version (needed to change one), whether each is archived and used_by (how many assignments it has: a delete of one with any is refused unless reassigned). " + d.gloss + " Archived ones are included unless archived is false.",
				Schema:      object(pagingArgs(listProps))},
			Tool{Name: "get_" + d.one, Title: "Get a " + d.one, Method: "GET", Path: item, Grant: grantOrganisationRead, Kind: KindRead,
				Description: "Get one " + d.one + " with its version (needed to rename, archive or delete it) and used_by (how many assignments it has).",
				Schema:      object(map[string]any{"id": idArg(d.one)}, "id")},
			Tool{Name: "create_" + d.one, Title: "Create a " + d.one, Method: "POST", Path: d.path, Grant: grantOrganisationWrite, Kind: KindWrite,
				Description: "Create a " + d.one + ". " + d.gloss + " The same validation as the HTTP API applies. Not idempotent for a retry after an unclear answer: list " + d.many + " by name first (a duplicate name is refused as duplicate_name).",
				Schema:      object(writable, "name")},
			Tool{Name: "update_" + d.one, Title: "Change a " + d.one, Method: "PATCH", Path: item, Grant: grantOrganisationWrite, Kind: KindWrite, IfMatchArg: "version",
				Description: "Change the name" + look + " of a " + d.one + (map[bool]string{true: " or move it under another top-level category (parent_id)", false: ""})[isCat] + ". Only the members given change. The identifier never changes, so a rename reaches every assignment. A stale version is refused with a conflict that names the current one.",
				Schema:      object(patch, "id", "version")},
			Tool{Name: "archive_" + d.one, Title: "Archive a " + d.one, Method: "POST", Path: item + "/archive", Grant: grantOrganisationWrite, Kind: KindWrite, IfMatchArg: "version",
				Description: "Archive a " + d.one + ": it and every assignment to it are kept and shown as archived, and nothing new may use it. Reversible with unarchive_" + d.one + "." + (map[bool]string{true: " A category is archived after its children.", false: ""})[isCat],
				Schema:      object(map[string]any{"id": idArg(d.one), "version": versionArg(d.one)}, "id", "version")},
			Tool{Name: "unarchive_" + d.one, Title: "Unarchive a " + d.one, Method: "POST", Path: item + "/unarchive", Grant: grantOrganisationWrite, Kind: KindWrite, IfMatchArg: "version",
				Description: "Make an archived " + d.one + " usable again by the person, rules and models." + (map[bool]string{true: " A child category is unarchived after its parent.", false: ""})[isCat],
				Schema:      object(map[string]any{"id": idArg(d.one), "version": versionArg(d.one)}, "id", "version")},
			Tool{Name: "delete_" + d.one, Title: "Delete a " + d.one, Method: "DELETE", Path: item, Grant: grantOrganisationWrite, Kind: KindDestructive, IfMatchArg: "version",
				Description: "Delete a " + d.one + " that nothing is assigned to. Prefer archive_" + d.one + ", which keeps history. One that is still assigned is refused (definition_in_use, with the count) unless reassign_to names an active " + d.one + " the assignments move to." + (map[bool]string{true: "", false: " Sorting rules that use it count as well and move along; one that then says the same as another is removed."})[d.one == string(organisation.KindBucket)] + (map[bool]string{true: " A category with children is never deleted.", false: ""})[isCat],
				Schema: object(map[string]any{"id": idArg(d.one), "version": versionArg(d.one),
					"reassign_to": withDescription(idArg("active "+d.one+" the assignments move to"), "The active "+d.one+" the assignments move to, in the same transaction.")}, "id", "version")},
		)
	}
	bucketMember := map[string]any{
		"id":          idArg("bucket"),
		"object_type": map[string]any{"type": "string", "enum": []string{string(organisation.ObjectCommitment), string(organisation.ObjectAccount)}, "description": "commitment or account: the only objects a bucket holds."},
		"object_id":   idArg("commitment or account"),
	}
	out = append(out,
		Tool{Name: "list_bucket_members", Title: "List the members of a bucket", Method: "GET", Path: "/buckets/{id}/members", Grant: grantOrganisationRead, Kind: KindRead,
			Description: "List the commitments and accounts in a bucket, one page at a time. An archived bucket keeps its members.",
			Schema:      object(pagingArgs(map[string]any{"id": idArg("bucket")}), "id")},
		Tool{Name: "add_bucket_member", Title: "Put an object in a bucket", Method: "PUT", Path: "/buckets/{id}/members/{object_type}/{object_id}", Grant: grantOrganisationWrite, Kind: KindWrite,
			Description: "Put a commitment or account in an active bucket. Idempotent. A bucket holds no money: this only groups.",
			Schema:      object(bucketMember, "id", "object_type", "object_id")},
		Tool{Name: "remove_bucket_member", Title: "Take an object out of a bucket", Method: "DELETE", Path: "/buckets/{id}/members/{object_type}/{object_id}", Grant: grantOrganisationWrite, Kind: KindDestructive,
			Description: "Take a commitment or account out of a bucket. Reversible with add_bucket_member.",
			Schema:      object(bucketMember, "id", "object_type", "object_id")},
		Tool{Name: "get_object_organisation", Title: "Get what is assigned to an object", Method: "GET", Path: "/organisation/{object_type}/{object_id}", Grant: grantOrganisationRead, ObjectGrants: merchantObjectGrants(grantMerchantsRead), Kind: KindRead,
			Description: "Read the category, labels (and the labels the person removed) and buckets of a transaction, commitment, account or merchant. Every category and label says its origin (user, rule or model: the person's word outranks a rule's, which outranks a model's), who set it, when, and whether it is inherited from the pending transaction this booking superseded.",
			Schema:      objectArgs(nil)},
		Tool{Name: "set_object_category", Title: "Set the category of an object", Method: "PUT", Path: "/organisation/{object_type}/{object_id}/category", Grant: grantOrganisationWrite, ObjectGrants: merchantObjectGrants(grantMerchantsWrite), Kind: KindWrite,
			Description: "Set the category of a transaction, commitment, account or merchant as the person's choice: it is never replaced by a rule, a model or a bank refresh. category_id null records that the person chose no category. An archived category is refused (definition_archived). Last write wins; the audit log keeps the history.",
			Schema: objectArgs(map[string]any{"category_id": map[string]any{"type": []string{"string", "null"}, "pattern": "^[0-9A-HJKMNP-TV-Z]{26}$",
				"description": "The category identifier, or null for no category. Required: send null explicitly."}}, "category_id")},
		Tool{Name: "reset_object_category", Title: "Hand the category back to automatic assignment", Method: "DELETE", Path: "/organisation/{object_type}/{object_id}/category", Grant: grantOrganisationWrite, ObjectGrants: merchantObjectGrants(grantMerchantsWrite), Kind: KindDestructive,
			Description: "Remove the person's category decision (a chosen category or a chosen none), so a rule or model may assign one again. A category that is only inherited from a pending transaction is refused (review_inherited): reset it on the pending transaction.",
			Schema:      objectArgs(nil)},
		Tool{Name: "add_object_label", Title: "Put a label on an object", Method: "PUT", Path: "/organisation/{object_type}/{object_id}/labels/{label_id}", Grant: grantOrganisationWrite, ObjectGrants: merchantObjectGrants(grantMerchantsWrite), Kind: KindWrite,
			Description: "Put an active label on a transaction, commitment, account or merchant (by merchant record id) as the person's choice. Idempotent; it undoes an earlier removal of the same label.",
			Schema:      objectArgs(map[string]any{"label_id": idArg("label")}, "label_id")},
		Tool{Name: "remove_object_label", Title: "Take a label off an object", Method: "DELETE", Path: "/organisation/{object_type}/{object_id}/labels/{label_id}", Grant: grantOrganisationWrite, ObjectGrants: merchantObjectGrants(grantMerchantsWrite), Kind: KindDestructive,
			Description: "Take a label off an object as the person's choice; rules and models do not add it back. Reversible with add_object_label.",
			Schema:      objectArgs(map[string]any{"label_id": idArg("label")}, "label_id")},
	)
	return out
}

// AlertKinds are the kinds of alert (ADR-0125).
var AlertKinds = []string{"consent_expiring", "commitment_amount_changed", "unmatched_overdue", "commitment_due_soon", "bank_refresh_failing", "budget_near", "budget_over", "unusual_payment", "recurring_found", "contract_ending", "assistant_stopped", "low_balance", "charged_twice", "job_failing", "income_late", "income_different"}
