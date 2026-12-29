// Package presentation models what Ledger shows for a bank transaction instead
// of the bank's own text (ADR-0121): a readable title, the branch, the kind of
// payment, and the payment a bank fee was charged for.
//
// Nothing here is a bank fact and nothing here changes one: the details live
// in rows of their own, so a refresh never touches them, and the amounts of a
// fee and its payment stay apart.
//
// Every detail records its [organisation.Origin] with its source, and
// [organisation.CanReplace] decides what may replace what: a person's word
// always stands. A booked transaction inherits the details of the pending one
// it superseded, like its category and labels do.
//
// How a category or label looks (its color and icon) belongs to its
// definition: see [organisation.Color] and [organisation.ValidIcon].
//
// The package is pure: persistence is the [Store] interface.
package presentation
