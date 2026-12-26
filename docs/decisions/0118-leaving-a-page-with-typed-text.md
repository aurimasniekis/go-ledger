# ADR-0118: Every form that is part of a page asks before it is left

Status: accepted. Extends the leave guard of [ADR-0108](0108-settings-screens-bento.md), point 5, from the settings group pages to every other form that is part of a page, and adds signing out to what it asks about.

## Context

Text typed into a commitment, a matching rule, an alias or a match was lost without a word when the person followed a link, went Back, reloaded or signed out. Forms in a side sheet already asked ([ADR-0109](0109-settings-integrations-bento.md), [ADR-0116](0116-offline-reports-and-signing-out.md)).

## Decision

1. **One guard** (`useLeaveGuard`). It is on: the new and edit commitment pages, the new and edit rule pages, the settings group pages, the alias field of a merchant, the merchant correction of a transaction, and the reason and amount forms on the matches page, "Reject both" among them. It asks on a link, Back, reload, close and **Sign out**. The matches page also asks on another view's pill, which changes no address; a save that waits is dropped with the form there too. Nothing is asked of an untouched or just saved form, after a session ends, or about a navigation the form makes itself once it is done.
2. **Cancel does not ask**, as in a sheet: it is the person's explicit choice. It does ask when a save was sent and has no answer.
3. **The words are true of the save.** An alias or a merchant correction that got no answer is asked about also once its field is emptied. Words that change under an open question are announced. Typed or waiting to be sent: "Leave without saving?", the changes will be lost. A save that waits for the network is then dropped and never sent. Sent and not answered, or answered with a lost connection or a 5xx: "Leave this page?", it may be saved, leaving does not take it back, and what was not sent is lost. A value put back after such a save counts as unsaved.
4. A create that is answered after the person left does not take them to the new record. Deleting the record of a page (a commitment, a rule, a merchant) leaves it without a question, whatever was typed on it.
5. **End and Delete** of a commitment are disabled within the keystroke that makes the form dirty: the page is told in a layout effect. In an effect, both stayed enabled until a later task.
6. **One way out, one question.** A dialog or side sheet can lie over a page that also holds typed text. All guards, of pages and of sheets and dialogs, are in one register. For a departure it picks the one that asks: the sheet or dialog on top when it has something to lose, otherwise the page. When the departure drops more than one text, the question has the page's words (point 3), "Leave this page?" as soon as any of the saves may be stored, and its answer counts for all of them: each waiting save is dropped, and a sheet's or dialog's sent save is let go with its notice. Staying keeps every text and gives the focus back to the field. Closing only the sheet or dialog asks only about that. The browser's prompt on reload and close, and the notice after a session ends, already speak for the whole page.

## Not covered

- Fields that are never saved: the sample pair of a rule's dry run, search boxes and filters.
- Choices made only with selects or checkboxes on a card (a suggestion's correction, replacing manual records) and in Organise opened inline (a merchant's page, a match card), which holds no typed text.
- Closing an inline form with its own button: the person's explicit choice.
- Leaving while a commitment or rule save is out: its refusal is not reported on the next page. The question says to check.
