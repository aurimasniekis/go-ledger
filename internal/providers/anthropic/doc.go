// Package anthropic is the Anthropic Messages API adapter of the decision
// layer (task L4, ADR-0070). It implements decisions.Provider and keeps
// everything Anthropic-specific here: the wire format, the structured answer
// (a tool call, asked for with tool_choice auto, whose input is the task's output schema), the error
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
// Status: the wire shapes and error semantics were checked against
// Anthropic's public documentation on 2026-11-28; each fact, its source and
// what could not be verified are in docs/research/anthropic-api.md and
// ADR-0070. Nothing was checked against a live API.
package anthropic
