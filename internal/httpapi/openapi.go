package httpapi

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"go.yaml.in/yaml/v3"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
	"github.com/aurimasniekis/go-ledger/internal/domain/tokens"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
)

// APIPrefix is the base path of version 1 of the Management API. A
// backwards-incompatible change gets a new prefix (ADR-0011).
const APIPrefix = "/api/v1"

//go:embed openapi.yaml
var openAPIYAML []byte

// OpenAPIYAML returns the OpenAPI document of the API, as written.
func OpenAPIYAML() []byte { return openAPIYAML }

var openAPIJSON = sync.OnceValues(func() ([]byte, error) { return yamlToJSON(openAPIYAML) })

// OpenAPIJSON returns the OpenAPI document converted to JSON.
func OpenAPIJSON() ([]byte, error) { return openAPIJSON() }

func yamlToJSON(doc []byte) ([]byte, error) {
	var v any
	if err := yaml.Unmarshal(doc, &v); err != nil {
		return nil, fmt.Errorf("openapi: parse YAML: %w", err)
	}
	out, err := json.Marshal(v)
	if err != nil {
		return nil, fmt.Errorf("openapi: convert to JSON (keys must be strings): %w", err)
	}
	return out, nil
}

// Deps are what the API handlers call. Every field must be set to serve
// requests; TestOpenAPIContract registers the routes with zero Deps and never
// calls them.
type Deps struct {
	Users       users.Store
	Commitments commitments.Store
	// Occurrences reads materialised commitment occurrences (ADR-0027).
	Occurrences occurrences.Reader
	// Payments stores manual payments and status overrides and reads the
	// facts payment state is derived from (ADR-0031). Grace is the hook for
	// documented grace periods (task DF2); nil means none is known.
	Payments payments.Store
	Grace    payments.GraceFunc
	// Matches stores payment matches between bank transactions and
	// occurrences (ADR-0035).
	Matches matches.Store
	// Merchants stores merchant enrichments and decisions (ADR-0051).
	Merchants merchants.Store
	// Presentation stores how transactions are shown (ADR-0121). AssistantOn
	// says whether the assistant reads transactions (ADR-0122); nil means no.
	Presentation presentation.Store
	AssistantOn  func() bool
	// Logos looks up, serves and removes merchant logos (ADR-0121).
	Logos LogoService
	// IconsOn is the appearance.icons setting, read per request; nil means on.
	IconsOn func() bool
	// MerchantSources describes the merchant-identification sources (ADR-0054).
	MerchantSources []MerchantSourceInfo
	// MerchantSourcesFunc, when set, replaces MerchantSources and is read per
	// request: the remote source is live (ADR-0066 point 16).
	MerchantSourcesFunc func() []MerchantSourceInfo
	// Organisation stores categories, labels, buckets and their assignments
	// (ADR-0053).
	Organisation organisation.Store
	// Sorting keeps the sorting rules and what the runs did, Sorter runs the
	// rules and the assistant (ADR-0122, ADR-0123).
	Sorting SortingStore
	Sorter  Sorter
	// Suggestions, SuggestionActions and Alerts serve the decision-task routes
	// (L6c, ADR-0065): model suggestions to review and in-app alerts.
	Suggestions       SuggestionReader
	SuggestionActions SuggestionActions
	Alerts            AlertStore
	// AlertKinds reports each kind of alert for GET /alert-kinds (ADR-0125).
	AlertKinds AlertKindReader
	Jobs       *JobsDeps
	// Attention counts what needs attention for GET /attention; nil in tests
	// that never call it.
	Attention AttentionSource
	// Deferrals stores deferral plans (DF1, ADR-0050); nil leaves the
	// monthly view without plans (the plan routes are registered regardless,
	// like the other stores').
	Deferrals deferrals.Store
	// Banking is the bank connection service (ADR-0040); nil in tests that
	// never call the routes.
	Banking *bankconnect.Service
	// BankFacts reads imported accounts, balance snapshots and transactions
	// for the bank-data lists (ADR-0081); nil in tests that never call them.
	BankFacts banking.Reader
	// CashFlow reads the facts of the cash flow and keeps transfer marks
	// (task B6a, ADR-0088); nil in tests that never call its routes.
	CashFlow cashflow.Store
	// Spending is what the spending, budget, recurring-cost, contract and
	// proposal routes need (ADR-0124).
	Spending *SpendingDeps
	// Income is expected income (ADR-0126); its Today is replaced per request.
	// Nil answers its routes with 503.
	Income *income.Service
	// BankApplications serves the bank-application routes (task S7, ADR-0066
	// point 8); nil in tests that do not wire it.
	BankApplications BankApplicationsService
	// Matching runs the automatic payment matching (ADR-0039).
	Matching MatchingRunner
	// SuggestionRuns asks the category and label tasks about stored
	// transactions (ADR-0120); nil answers its routes with 503.
	SuggestionRuns SuggestionRunner
	// Rules stores the optional matching rules (ADR-0072).
	Rules rules.Store
	// Audit reads the audit log.
	Audit audit.Reader
	// Auth is sign-in, sessions and passwords.
	Auth *auth.Service
	// Tokens is API tokens.
	Tokens *tokens.Service
	// OIDC is single sign-on (ADR-0033), read for each request (a
	// [LiveOIDC] changes with the oidc settings group); nil when it is not
	// configured.
	OIDC OIDCSource
	// MCP serves POST /mcp (internal/mcpserver); nil means MCP is turned off.
	MCP http.Handler
	// Banks reads stored bank facts for the outlook (ADR-0044); nil means no
	// balance is available. Rates converts for the outlook's secondary
	// aggregate; nil means only the reporting currency itself converts.
	// ReportingCurrency returns that aggregate's default currency, read per
	// request (zero or nil: none unless a request asks). BankStaleAfter is
	// the bank-data staleness
	// threshold (zero: banking.DefaultStaleAfter).
	Banks outlook.Banks
	// Purposes reads the per-purpose counting settings for the outlook's
	// Balance (ADR-0093). Nil means the defaults: only day_to_day counts.
	Purposes outlook.PurposeSettings
	Rates    outlook.Converter
	// RateCache serves the exchange-rate routes (FX2c, ADR-0048); nil answers
	// them with 503.
	RateCache *RatesDeps
	// Consents serves the decision-consent routes (task S9, ADR-0066); nil
	// answers them with 503.
	Consents ConsentService
	// Settings serves the runtime settings routes (task S1, ADR-0066); nil
	// answers them with 503.
	Settings SettingsService
	// ConvertTimeout bounds the outlook's conversion phase (see
	// [outlook.Service.ConvertTimeout]); zero means unbounded.
	ConvertTimeout    time.Duration
	ReportingCurrency func() money.Currency
	BankStaleAfter    time.Duration
	// BankStaleAfterFunc, when set, is read per request and overrides
	// BankStaleAfter (the banking.stale_after runtime setting, ADR-0066).
	BankStaleAfterFunc func() time.Duration
	// Zone returns the reporting time zone (D5) in force: it decides "today"
	// for default effective dates and the materialisation horizon. The zone
	// can change while the server runs (ADR-0066 point 6a), so each request
	// asks once, at its start, and keeps that zone (see
	// [calendar.WithZone]). Now defaults to time.Now.
	Zone calendar.ZoneFunc
	Now  func() time.Time
}

// RegisterAPI registers every route of the Management API under [APIPrefix].
// ledger serve calls it, and TestOpenAPIContract compares what it registers
// with openapi.yaml, so every /api/v1 route must be registered here.
//
// Every route declares its access (ADR-0021) and openapi.yaml documents it as
// x-ledger-access. The API description is public: it is the same document as
// in the source repository.
func RegisterAPI(s *Server, d Deps) {
	// Pin the reporting zone of each request before any route is registered,
	// so every route gets it (middleware is applied at registration).
	if d.Zone != nil {
		s.apiMW = append(s.apiMW, pinZone(d.Zone))
	}
	s.HandleAPI("GET "+APIPrefix+"/openapi.json", Public(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, err := OpenAPIJSON()
		if err != nil {
			WriteError(w, r, Internal(err))
			return
		}
		writeDoc(w, "application/json", doc)
	}))
	s.HandleAPI("GET "+APIPrefix+"/openapi.yaml", Public(), http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeDoc(w, "application/yaml", OpenAPIYAML())
	}))
	registerAuthz(s, d.Users, d.Zone, d.ReportingCurrency, d.IconsOn, d.Now)
	registerUsers(s, d.Users)
	registerUserPassword(s, d.Auth)
	registerSessions(s, d.Auth)
	registerTwoFactor(s, d.Auth)
	registerOIDC(s, d.Auth, d.OIDC)
	registerAudit(s, d.Audit)
	registerTokens(s, d.Tokens)
	todayFn := newToday(d.Zone, d.Now)
	registerCommitments(s, d.Commitments, d.Organisation, todayFn, newNextDue(d.Occurrences, d.Payments), d.Occurrences, d.Payments)
	var plans deferrals.Reader
	if d.Deferrals != nil {
		plans = d.Deferrals
	}
	// A nil *Service must stay a nil interface.
	var monthBanks bankViews
	if d.Banking != nil {
		monthBanks = d.Banking
	}
	months := monthview.Service{Occurrences: d.Occurrences, Payments: d.Payments, Grace: d.Grace, Deferrals: plans}
	// The base Today is not dead: outlook.Service.Build refuses a nil Today, and
	// registerOutlook replaces it with the request-pinned zone only when d.Zone
	// is set. Without a zone function it is the only source of today.
	olSvc := outlook.Service{
		Months:      months,
		Commitments: d.Commitments, Banks: d.Banks, Pending: d.Payments, Purposes: d.Purposes, Buckets: d.Organisation, Rates: d.Rates, ConvertTimeout: d.ConvertTimeout, Today: func() (calendar.Date, error) { return todayFn(context.Background()) }, Now: d.Now, BankStaleAfter: d.BankStaleAfter, BankStaleAfterFunc: d.BankStaleAfterFunc,
	}
	inc := incomes{d: d, today: todayFn, ol: olSvc, months: months}
	registerIncome(s, inc)
	registerEstimate(s, inc)
	registerOccurrences(s, d.Organisation, d.Occurrences, d.Payments, d.Commitments, plans, todayFn, d.Grace, d.Now, monthBanks, inc.month)
	registerPayments(s, d.Occurrences, d.Payments, todayFn, d.Grace)
	registerMatches(s, sortAfterMatch(d.Matches, d.Sorter), d.Organisation)
	registerMerchants(s, d.Merchants)
	registerMerchantRecords(s, d.Merchants, d.Organisation, d.Presentation)
	registerLogos(s, d.Logos)
	sources := d.MerchantSourcesFunc
	if sources == nil {
		static := d.MerchantSources
		sources = func() []MerchantSourceInfo { return static }
	}
	registerMerchantSources(s, sources)
	registerOrganisation(s, d.Organisation, d.Sorting, d.Sorter)
	registerSorting(s, d.Sorting, d.Sorter, todayFn)
	registerAssistant(s, d.Sorting, d.Sorter)
	registerRules(s, d.Rules)
	registerDecisions(s, d.Suggestions, d.SuggestionActions, d.Alerts, d.BankFacts, d)
	registerAlertKinds(s, d.AlertKinds, d.Alerts)
	registerDecisionConsents(s, d.Consents)
	registerDeferrals(s, d.Deferrals, d.Occurrences, d.Payments, todayFn, d.Grace)
	registerBankConnections(s, d.Banking)
	show := presenter{details: d.Presentation, org: d.Organisation, mer: d.Merchants, assistant: d.AssistantOn}
	registerBankData(s, d.Banking, d.BankFacts, d.Organisation, d.Merchants, show, d.Now)
	registerPresentation(s, show, d.BankFacts)
	registerCashFlow(s, d.Banking, d.CashFlow, todayFn)
	registerBankApplications(s, d.BankApplications, d.Banking)
	registerMatching(s, d.Matching)
	registerJobs(s, d.Jobs)
	registerSuggestionRuns(s, d.SuggestionRuns)
	registerRates(s, d.RateCache, d.Now)
	registerSettings(s, d.Settings)
	registerOutlook(s, olSvc, d.Zone, d.ReportingCurrency, d.Now)
	// Attention reads overdue through a copy of the outlook builder that is
	// given no balances and no rates.
	attSvc := olSvc
	attSvc.Banks, attSvc.Rates = nil, nil
	// GET /attention must not write (ADR-0087): its occurrences come from a
	// reader that plans the not-yet-stored ones in memory instead of storing
	// them. A reader without that capability (a test double) is used as is.
	if ro, ok := d.Occurrences.(interface{ ReadOnly() occurrences.Reader }); ok {
		attSvc.Months = monthview.Service{Occurrences: ro.ReadOnly(), Payments: d.Payments, Grace: d.Grace, Deferrals: plans}
	}
	var questions func(context.Context) (int, error)
	if d.Income != nil {
		questions = inc.questions
	}
	registerAttention(s, d.Attention, attSvc, d.Banking, questions, d.Zone, d.Now)
	registerSpending(s, d, todayFn)
	registerMCP(s, d.MCP)
}

func writeDoc(w http.ResponseWriter, contentType string, doc []byte) {
	w.Header().Set("Content-Type", contentType+"; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = w.Write(doc)
}

var httpMethods = []string{"get", "put", "post", "delete", "options", "head", "patch", "trace"}

var pathParam = regexp.MustCompile(`\{([^}]*)\}`)

// CheckContract compares an OpenAPI document with registered routes. It
// returns one line per problem: a route the document lacks, a documented
// operation with no route, an unresolvable $ref, a missing or duplicate
// operationId, an undeclared path parameter, an operation without the
// shared error response, or an x-ledger-access that differs from the route's
// access rule (ADR-0021). Routes must lie under the document's first server URL.
func CheckContract(doc []byte, routes []Route) []string {
	var problems []string
	var root map[string]any
	if err := yaml.Unmarshal(doc, &root); err != nil {
		return []string{"document does not parse: " + err.Error()}
	}
	if _, err := yamlToJSON(doc); err != nil {
		problems = append(problems, err.Error())
	}
	if v, _ := root["openapi"].(string); !strings.HasPrefix(v, "3.") {
		problems = append(problems, fmt.Sprintf("openapi version %q is not 3.x", v))
	}
	base := ""
	if servers, _ := root["servers"].([]any); len(servers) > 0 {
		if s, _ := servers[0].(map[string]any); s != nil {
			base, _ = s["url"].(string)
		}
	}
	if base == "" {
		problems = append(problems, "servers[0].url is missing")
	}

	// $ref targets.
	walk(root, func(ref string) {
		if _, ok := resolve(root, ref); !ok {
			problems = append(problems, "unresolved $ref "+ref)
		}
	})

	documented := map[string]bool{}
	access := map[string]string{}
	recent := map[string]bool{}
	enrollment := map[string]bool{}
	rootToken := map[string]any{}
	sensitive := map[string]map[string][]string{}
	opIDs := map[string]string{}
	paths, _ := root["paths"].(map[string]any)
	for p, item := range paths {
		pi, _ := item.(map[string]any)
		for _, m := range httpMethods {
			op, ok := pi[m].(map[string]any)
			if !ok {
				continue
			}
			key := strings.ToUpper(m) + " " + base + p
			documented[key] = true
			access[key], _ = op["x-ledger-access"].(string)
			recent[key], _ = op["x-ledger-recent-auth"].(bool)
			enrollment[key], _ = op["x-ledger-during-enrollment"].(bool)
			rootToken[key] = op["x-ledger-root-token"]
			if m, err := sensitiveMembersDoc(op["x-ledger-sensitive-members"]); err != nil {
				problems = append(problems, key+": "+err.Error())
			} else {
				sensitive[key] = m
			}
			id, _ := op["operationId"].(string)
			switch {
			case id == "":
				problems = append(problems, key+": no operationId")
			case opIDs[id] != "":
				problems = append(problems, fmt.Sprintf("%s: operationId %q is also used by %s", key, id, opIDs[id]))
			default:
				opIDs[id] = key
			}
			declared := map[string]bool{}
			for _, list := range []any{pi["parameters"], op["parameters"]} {
				params, _ := list.([]any)
				for _, prm := range params {
					pm, _ := prm.(map[string]any)
					if ref, ok := pm["$ref"].(string); ok {
						r, _ := resolve(root, ref)
						pm, _ = r.(map[string]any)
					}
					if in, _ := pm["in"].(string); in == "path" {
						name, _ := pm["name"].(string)
						declared[name] = true
					}
				}
			}
			for _, sm := range pathParam.FindAllStringSubmatch(p, -1) {
				if !declared[sm[1]] {
					problems = append(problems, fmt.Sprintf("%s: path parameter %q is not declared", key, sm[1]))
				}
			}
			resp, _ := op["responses"].(map[string]any)
			def, _ := resp["default"].(map[string]any)
			if ref, _ := def["$ref"].(string); ref != "#/components/responses/Error" {
				problems = append(problems, key+": default response is not #/components/responses/Error")
			}
		}
	}

	registered := map[string]bool{}
	for _, r := range routes {
		if strings.Contains(r.Path, "...}") || strings.HasSuffix(r.Path, "{$}") || strings.HasSuffix(r.Path, "/") {
			problems = append(problems, r.String()+": API routes must not use {name...} or {$} wildcards or end in / (a trailing slash matches every deeper path)")
		}
		registered[r.String()] = true
		if !documented[r.String()] {
			problems = append(problems, r.String()+": registered but not documented in the OpenAPI document")
		} else if got, want := access[r.String()], r.Access.String(); got != want {
			problems = append(problems, fmt.Sprintf("%s: x-ledger-access is %q, the route requires %q", r, got, want))
		} else if recent[r.String()] != r.Access.RecentAuth() {
			problems = append(problems, fmt.Sprintf("%s: x-ledger-recent-auth is %v, the route's is %v", r, recent[r.String()], r.Access.RecentAuth()))
		} else if enrollment[r.String()] != r.Access.AllowedDuringEnrollment() {
			problems = append(problems, fmt.Sprintf("%s: x-ledger-during-enrollment is %v, the route's is %v", r, enrollment[r.String()], r.Access.AllowedDuringEnrollment()))
		} else if got, want := rootToken[r.String()], r.Access.RootToken(); got != want {
			problems = append(problems, fmt.Sprintf("%s: x-ledger-root-token is %v, the route's is %v", r, got, want))
		} else if got, want := sensitive[r.String()], r.Access.SensitiveMembers(); !sameMembers(got, want) {
			problems = append(problems, fmt.Sprintf("%s: x-ledger-sensitive-members is %v, the route's is %v", r, got, want))
		}
	}
	for key := range documented {
		if !registered[key] {
			problems = append(problems, key+": documented in the OpenAPI document but not registered")
		}
	}
	slices.Sort(problems)
	return problems
}

// sensitiveMembersDoc reads x-ledger-sensitive-members: an array of member
// names (keyed [AnyKey]) or an object from a path parameter value to arrays.
func sensitiveMembersDoc(v any) (map[string][]string, error) {
	names := func(x any) ([]string, bool) {
		list, ok := x.([]any)
		if !ok {
			return nil, false
		}
		out := make([]string, 0, len(list))
		for _, it := range list {
			s, ok := it.(string)
			if !ok {
				return nil, false
			}
			out = append(out, s)
		}
		return out, true
	}
	switch t := v.(type) {
	case nil:
		return nil, nil
	case []any:
		l, ok := names(t)
		if !ok {
			return nil, fmt.Errorf("x-ledger-sensitive-members must list member names")
		}
		return map[string][]string{AnyKey: l}, nil
	case map[string]any:
		out := make(map[string][]string, len(t))
		for k, x := range t {
			l, ok := names(x)
			if !ok {
				return nil, fmt.Errorf("x-ledger-sensitive-members.%s must list member names", k)
			}
			out[k] = l
		}
		return out, nil
	}
	return nil, fmt.Errorf("x-ledger-sensitive-members must be an array or an object of arrays")
}

// sameMembers compares two sensitive-member maps, ignoring order.
func sameMembers(a, b map[string][]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, x := range a {
		y, ok := b[k]
		if !ok || len(x) != len(y) {
			return false
		}
		x, y = slices.Clone(x), slices.Clone(y)
		slices.Sort(x)
		slices.Sort(y)
		if !slices.Equal(x, y) {
			return false
		}
	}
	return true
}

// walk calls fn for every $ref value in v.
func walk(v any, fn func(string)) {
	switch t := v.(type) {
	case map[string]any:
		for k, x := range t {
			if s, ok := x.(string); ok && k == "$ref" {
				fn(s)
				continue
			}
			walk(x, fn)
		}
	case []any:
		for _, x := range t {
			walk(x, fn)
		}
	}
}

// resolve follows a local JSON pointer ("#/a/b").
func resolve(root map[string]any, ref string) (any, bool) {
	rest, ok := strings.CutPrefix(ref, "#/")
	if !ok {
		return nil, false
	}
	var cur any = root
	for _, part := range strings.Split(rest, "/") {
		part = strings.ReplaceAll(strings.ReplaceAll(part, "~1", "/"), "~0", "~")
		m, ok := cur.(map[string]any)
		if !ok {
			return nil, false
		}
		if cur, ok = m[part]; !ok {
			return nil, false
		}
	}
	return cur, true
}
