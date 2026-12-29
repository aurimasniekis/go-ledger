package assistant

import "github.com/aurimasniekis/go-ledger/internal/domain/sorting"

// ConsentText is the version of the words around the list of what is sent. It
// goes up when they change in a way a person must read.
const ConsentText = 2

// Sends lists what the assistant's sessions send to Anthropic (ADR-0122
// points 21 and 22). The person agrees to exactly this list.
func Sends(counterparty, commitments bool) []sorting.Sent {
	out := []sorting.Sent{
		{ID: "bank_text"}, {ID: "amount"}, {ID: "date"}, {ID: "current_values"},
		{ID: "category_names"}, {ID: "label_names"}, {ID: "merchant_names"},
		{ID: "earlier_transactions"}, {ID: "corrections"},
	}
	if commitments {
		out = append(out, sorting.Sent{ID: "commitments"})
	}
	if counterparty {
		out = append(out, sorting.Sent{ID: "counterparty"})
	}
	return append(out, sorting.Sent{ID: "account_email", ByProgram: true}, sorting.Sent{ID: "system_info", ByProgram: true}, sorting.Sent{ID: "directory_name", ByProgram: true})
}
