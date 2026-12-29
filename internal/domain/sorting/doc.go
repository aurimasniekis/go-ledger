// Package sorting holds the person's sorting rules (task B, ADR-0123): when a
// rule matches a transaction, which of several rules decides, which rules
// contradict each other, what a person's corrections teach, and what a rule
// would change.
//
// A rule names a merchant or words of the bank's text, optionally a direction
// and an amount range in one currency, and sets a category, labels, a title or
// (for words) the merchant. It never changes a bank fact, an amount or a
// payment, and never replaces what the person set on a transaction
// ([organisation.CanReplace]).
//
// Amounts are exact and compared without their sign, and never across
// currencies. The package is pure: persistence is in internal/store/sorting.
package sorting
