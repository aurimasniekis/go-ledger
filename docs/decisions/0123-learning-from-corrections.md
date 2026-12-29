# ADR-0123: Corrections become rules

Status: Proposed (2026-12-28). Takes the place of the "categorisation rules" that [ADR-0072](0072-matching-rules.md)
left open.

## Context

Ledger forgets a correction: the next payment at the same shop is wrong again. Most shops always have one category. Some
depend on the amount: at a filling station a small payment is a snack and a large one is fuel.

## Decision

1. **A rule** (`sorting_rules`) says when and what. When: a merchant, or words of the bank's text; optionally in or out;
   optionally an amount from (included) and below (not included) in one currency. What: category, labels, title, and for
   a text rule the merchant. Amounts are exact and compared without their sign, never across currencies.
2. **Order of who decides**, for each field: the person on that transaction, a rule, the assistant, the fallback.
   Between two rules the more specific one wins: words before merchant, with an amount range before without, with a
   direction before without, then the longer words, then the older rule. Labels of all matching rules are added
   together.
3. **Conflicts.** A rule that has the same condition strength, can match the same payment and sets another value for the
   same field is refused on saving (409 `sorting_rule_conflict`) with the other rule named. The page offers to change
   that rule or to move the amount limit.
4. **Learning.** When a person sets or corrects the category of a transaction whose merchant is known:
   - no other category set by the person at this merchant: Ledger makes a rule for later payments and says so in place,
     with Undo, "Only this one" and "Depends on the amount";
   - another category exists there: no rule by itself. If a limit separates the amounts, Ledger proposes two rules with
     that limit; otherwise the correction is only an example for the assistant. `learning.mode` is automatic (default),
     ask or off.
5. **What counts as a choice.** A category accepted as proposed has the origin `user`, like one set by hand. The reader
   `sorting.Choices` tells them apart: *accepted* (an accepted suggestion or the assistant's value kept), *corrected*
   (an earlier automatic value differs) and *by hand*. Corrected and by hand make rules; accepted ones are examples and
   support for a proposal, never a rule by themselves.
6. **Preview first.** A rule, saved or not, can be tried: how many stored transactions it would change, how many already
   fit, how many stay because a person set them, and the payments themselves in order of amount with today's and the new
   category. A payment the person set differently inside the range is pointed out. Moving the limit recounts.
7. **Old transactions** change only after that count: the start carries the confirmed number, which is a ceiling (as in
   [ADR-0120](0120-ask-for-suggestions.md)). The run is recorded in `sorting_changes` and can be undone.
8. **Undo** writes the earlier value back only where the field still holds what the run wrote. A later choice stays, and
   the answer says how many were left.
9. **Rules from earlier choices.** On first use Ledger lists the merchants with at least two agreeing choices and none
   against, as ready rules with counts. One press makes them all; each can be left out.
10. **A confirmed payment of a commitment** takes the commitment's category when nobody set one: origin `rule`, source
    `commitment:<id>`.
11. A category given to a merchant record (ADR-0053) was never used for its payments. The merchant page offers to make a
    rule of it.

## Why

- Typed conditions, not expressions: a person must see, move and compare them, and conflicts must be found.
- Half-open ranges: "below 20" and "from 20" meet without a gap.
- One correction is enough because the notice is right there and the undo is one press.
- Rejected: letting the assistant write rules. A model's mistake would then outrank later answers.

## Consequences

- Merging two merchants moves their rules; if that makes a conflict, the merge says so and changes nothing.
- Deleting a category or label that a rule uses is refused with the rules named, unless a replacement is given
  (`reassign_to`). Its rules then move to the replacement in the same transaction with a new version, and one that then
  says the same as another is removed. If that makes a conflict, the other rule is named and nothing changes.
- Deleting a merchant that a rule uses is refused with the rules named: merging moves them.
- Two text rules with different words can still match one payment. That is not refused; the order above decides, and the
  preview shows it.
- Matching rules (ADR-0072) stay as they are, for payment matching only.
