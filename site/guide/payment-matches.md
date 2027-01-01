# Payment matches and corrections

Ledger proposes which imported bank transaction paid which commitment occurrence. It treats a match as a claim to check, never as proof.

<Shot name="matches-hero" alt="The payment matches review queue: two identical hosting payments offered for one occurrence, with the reason shown" caption="Two identical payments, one invoice" />

Ledger cannot tell whether two identical payments are separate payments, a duplicate or a reversal, so it only suggests and asks you to choose.

## The review queue

**To review** puts integrity first: a confirmed match whose payment the bank changed or no longer reports comes at the top, in the error tone. What you can do depends on what happened; for a payment confirmed while it was pending, see [below](#payments-still-pending-at-the-bank). For one the bank no longer reports there are these ways out: **Choose the payment…** (another one paid it), **Open transaction**, **Unmatch…** (it asks first, and has no Undo) and **Keep, it was paid** (records a manual payment for the same amount and date, with Undo; it records once, and is not offered when the occurrence already has a manual record, which you change in the Monthly view instead). Suggestions follow, one card per occurrence; when several bank transactions could pay it they are a choice, and you confirm the one that is the payment.

A card you decide stays where it is and says what was decided, with **Undo**, so a double click or a key pressed twice cannot decide the next suggestion. The list does not close up: scroll to the next card, or press **J**. Decided cards go when you leave or reload the page. New suggestions are added at the end.

You can undo your latest confirmation or rejection until you decide another match or something else changes its occurrence, such as a payment you record by hand. **Undo** is on the card, in the notification, under **Recently decided** and in the **Confirmed** and **Closed** lists, and puts the match back as a suggestion. On a transaction's page the Undo is in the notification; once that closes, use **Recently decided** in Review. **Reject both** is one decision: it rejects both or none, and **Undo both** brings both back. To say why you reject one, choose **Reject with a reason…** in the card's **⋯** menu. Unmatch and Reverse have no Undo. When Undo is over, or after an unmatch, you can still [choose the payment yourself](#choosing-the-payment-yourself).

On a computer the keyboard works the queue: **J** and **K** move between the cards still to decide, **↑** and **↓** change the chosen transaction, **C** confirms and **X** rejects (with several transactions it opens **Reject both**, which asks first). Each key presses a visible button, so nothing happens on a card that is still saving or inside a text field. Press **?** for every shortcut of Ledger; the letters can be switched off there.

**Confirmed** and **Closed** list what was decided as a table: open a row's **Details** to correct, unmatch or reverse it, and see its history.

## Choosing the payment yourself

What you rejected or unmatched is not suggested again, but you can still match it. So can a payment Ledger never suggested.

- **From the occurrence**: **Choose the payment…** in the Monthly view, in an occurrence's **⋯** menu or **Details**, and in Review when it is opened for one occurrence. It lists the bank's outgoing transactions in that currency: the same amount first, then nearly the same, then the rest, each from the nearest date. Search finds one by its shop or bank text. A transaction you rejected before says so and when. One that is no longer reported or already assigned is shown with the reason and cannot be chosen. One that is still pending at the bank says so and can be chosen.
- **From a closed match**: **Match it after all…** in the **Closed** list and on the transaction's page, once Undo is over. When the pair was matched again, the occurrence is paid, or the bank's payment can no longer be used, the **Closed** list says that instead.
- **From a transaction**: **Paid a commitment…** on its page. Choose the commitment, then the due date, within half a year of the payment.

Before you save, Ledger says whether the amounts are equal and, if not, by how much they differ. A payment larger than what is still due needs its own tick. The tick is to the amounts on the screen: if they changed meanwhile, nothing is sent and Ledger shows the new ones.

When part of it is already recorded by hand, Ledger names each record, because the bank payment may be the very one you recorded. If it is, take the record back first (**Take back the record of…** in the same dialog); the payment then counts once. Match both only when they are two payments, which needs its own tick. A record taken back this way does not come back if you unmatch later. (On a suggestion, **This is the payment I recorded** replaces the record instead, and unmatching brings it back.)

A status you set to unpaid by hand stays as it is: the payment is added, and the dialog says so.

Saving makes a new confirmed match; the earlier rejection stays in the history. To take it back, use **Unmatch…** in the **Confirmed** list.

If the save is refused, the dialog says why and keeps what you chose. If no answer arrives, Ledger looks up whether the match was saved before it sends anything again, so a payment is never matched twice.

## When Ledger confirms on its own

Only when **all** of these hold: the same currency, the exact amount (or your tolerance, short only), a **booked** transaction, a date within three days, exactly one candidate on each side, and nothing already assigned. Otherwise it files a suggestion with the reason it could not confirm. A description that merely looks similar never proves a payment, pending transactions only suggest, and an optional model's answer is never a confirmation.

## Payments still pending at the bank

Ledger never confirms a pending payment on its own; you can: in Review, with **Choose the payment…**, or on the transaction's page. The occurrence is then paid and not overdue, and **pending at the bank** stands beside **Paid** wherever the payment shows. What happens next is up to the bank:

- **It books the payment.** The match becomes an ordinary one by itself, also when the bank sends the booked payment as a new entry.
- **It books another amount.** The occurrence is paid as far as that amount reaches, and the match needs review. The card says how much counts: **Keep** with that amount accepts it, or correct the amount, or choose **Not for this…**.
- **It drops the payment.** The occurrence is due again, and the match needs review. When the booked payment arrived without anything that says it is the same one, Ledger matches it by the ordinary checks above, or suggests it and names it on the dropped match. You can also choose another payment, or press **Keep, it was paid**: that records the payment by hand, and your record is then what counts.
- **It brings a dropped payment back after you recorded it by hand** or confirmed another. Your record stays and the returned payment does not count, so the occurrence is not paid twice. The match needs review: **This is the payment I recorded** puts it in place of your record, **Both were paid** counts both, and **Not for this…** takes the match away.

If you say that a pending payment does not pay a commitment, Ledger does not suggest it again when the bank books it.

If you delete the bank's data while a payment is pending, the payment stays in the history and says so. It is then in no outlook or estimate.

## What you can do with a match

| Action | Effect |
| --- | --- |
| Confirm | Records that the transaction paid the occurrence, as your decision. |
| Reject | Closes the suggestion; automatic matching does not suggest it again, but you can still choose it yourself. The person who rejected it can undo that until they decide another match or something else changes the occurrence. Several suggestions for one occurrence can be rejected, and undone, together. |
| Correct | Changes a match, for example its allocated amount, as your decision. |
| Replace | Confirms one candidate in place of another already confirmed. |
| Unconfirm, unmatch, reverse | Undo a decision; the history keeps it. |
| Record a manual payment | For a payment Ledger cannot see; marked as yours, not a bank fact. |

Every action says what it changed. While a save is in flight the card shows **Not confirmed yet**. A refusal says **Not saved** and keeps what you typed. If no answer arrives, or the server fails, it says **Not confirmed**: the change was sent, so it may be saved. Check before you try again. If the match changed elsewhere, Ledger refuses to overwrite it and offers the current version. Closed matches stay readable, with how they came about.

A payment Ledger cannot see is recorded by hand instead: see [correcting an occurrence](/guide/monthly-view#correcting-an-occurrence).

## Rules

Administrators can add [matching rules](/guide/settings#matching-rules) that suggest more pairs. A rule only suggests; it never relaxes the checks above.
