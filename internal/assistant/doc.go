// Package assistant runs the assistant that reads transactions (ADR-0122): one
// Claude Code process per batch, started without any built-in tool, that can
// only call the few tools of this package. Those tools see the transactions of
// one batch and nothing else of Ledger.
//
// The package holds no money logic and never writes: [Desk] is what the tools
// reach, and it is implemented on top of the stores. Bank text is untrusted
// input here (ADR-0122, point 21): it is sent as data, and what a session can
// do with it is limited by the tools and by the checks in check.go, not by the
// wording of the prompt.
package assistant
