// Package anthropic is the Anthropic Messages API adapter of the decision
// layer (task L4, ADR-0069). It implements decisions.Provider and keeps
// everything Anthropic-specific here: the wire format, the structured answer
// (a forced tool call whose input is the task's output schema), the error
// mapping and Retry-After.
//
// What is sent: a fixed instruction, and the permitted fields and candidate
// names the request already carries (decision D13), as one JSON document the
// instruction marks as data. Never sent: the API key anywhere but the
// x-api-key header, Ledger identifiers (candidates are opaque keys), IBANs,
// account numbers, counterparty names, balances, a user or session
// identifier, or anything else from the database.
//
// The adapter does not log, and its errors never carry request content, the
// key or the provider's response body.
//
// Status: the wire shapes follow Anthropic's public Messages API as known when
// this was written; the verified research note (R5) was not available to the
// implementer (see ADR-0069), so nothing here claims to be verified against it.
package anthropic
