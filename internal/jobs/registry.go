// Package jobs is Ledger's stored job runner (ADR-0125): the list of jobs, one
// run of a job with its history and log lines, and starting a job by hand. The
// names and the Runner interface the work sees are in internal/domain/jobs.
package jobs

import (
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
)

// Definition is what a person is told about a job. The list is code.
type Definition struct {
	Name     domjobs.Name
	Title    string
	Sentence string
	// When says when the job runs, in words.
	When string
	// Startable says whether a person may start it.
	Startable bool
	// NeedsCount says that starting it needs the number of items the person
	// accepted, because the run may cost money or change many records.
	NeedsCount bool
	// Grants are what starting it needs besides jobs:write: the grants of the
	// route that does the same work.
	Grants []authz.Grant
}

func writes(rs ...authz.Resource) []authz.Grant {
	gs := make([]authz.Grant, len(rs))
	for i, r := range rs {
		gs[i] = authz.G(r, authz.ActionWrite)
	}
	return gs
}

var definitions = []Definition{
	{Name: domjobs.BankRefresh, Title: "Bank refresh", Sentence: "Fetches balances and transactions from each bank.",
		When: "On the refresh interval, for each bank", Startable: true, Grants: writes(authz.ResourceConnections)},
	{Name: domjobs.Assistant, Title: "Assistant", Sentence: "Names, categories and merchants for new transactions.",
		When: "After a bank refresh that stored new transactions", Startable: true, NeedsCount: true, Grants: writes(authz.ResourceSorting, authz.ResourceIntegrations)},
	{Name: domjobs.SortingRules, Title: "Sorting rules", Sentence: "Applies your sorting rules to new transactions.",
		When: "After a bank refresh", Startable: true, NeedsCount: true, Grants: writes(authz.ResourceSorting)},
	{Name: domjobs.PaymentMatching, Title: "Payment matching", Sentence: "Finds the payments that settle your commitments.",
		When: "After a bank refresh", Startable: true, Grants: writes(authz.ResourceCommitments)},
	{Name: domjobs.MerchantLookup, Title: "Merchant lookup", Sentence: "Works out who a transaction was with.",
		When: "After a bank refresh and at start", Startable: true, Grants: writes(authz.ResourceMerchants)},
	{Name: domjobs.Logos, Title: "Logos", Sentence: "Fetches the logos of your merchants.",
		When: "Every few minutes, for merchants without one", Startable: true, Grants: writes(authz.ResourceMerchants)},
	{Name: domjobs.ExchangeRates, Title: "Exchange rates", Sentence: "Fetches today's reference rates.",
		When: "On the rates interval", Startable: true, Grants: writes(authz.ResourceRates)},
	{Name: domjobs.Alerts, Title: "Alerts", Sentence: "Checks every alert and raises or clears what it finds.",
		When: "After a bank refresh and on the alert interval", Startable: true},
	{Name: domjobs.AssistantProgram, Title: "Assistant program download", Sentence: "Fetches the program the assistant runs.",
		When: "When it is needed"},
	{Name: domjobs.EventPublishing, Title: "Event publishing", Sentence: "Sends events to Pulse.",
		When: "All the time while Pulse is on"},
	{Name: domjobs.CleanUp, Title: "Clean-up", Sentence: "Removes old events and old job history.",
		When: "Every hour"},
}

// Definitions lists the jobs in the order they are shown.
func Definitions() []Definition { return append([]Definition(nil), definitions...) }

// Lookup returns the definition of a job.
func Lookup(name domjobs.Name) (Definition, bool) {
	for _, d := range definitions {
		if d.Name == name {
			return d, true
		}
	}
	return Definition{}, false
}
