package assistant

// ConsentText is the version of the words around the list of what is sent. It
// goes up when they change in a way a person must read.
const ConsentText = 1

// Sent is one thing that leaves Ledger.
type Sent struct {
	// ID is stored in the consent, so it never changes its meaning.
	ID string
	// ByProgram marks what Claude Code adds by itself.
	ByProgram bool
}

// Sends lists what the assistant's sessions send to Anthropic (ADR-0122
// points 21 and 22). The person agrees to exactly this list.
func Sends(counterparty, commitments bool) []Sent {
	out := []Sent{
		{ID: "bank_text"}, {ID: "amount"}, {ID: "date"}, {ID: "current_values"},
		{ID: "category_names"}, {ID: "label_names"}, {ID: "merchant_names"},
		{ID: "earlier_transactions"}, {ID: "corrections"},
	}
	if commitments {
		out = append(out, Sent{ID: "commitments"})
	}
	if counterparty {
		out = append(out, Sent{ID: "counterparty"})
	}
	return append(out, Sent{ID: "account_email", ByProgram: true}, Sent{ID: "directory_name", ByProgram: true})
}
