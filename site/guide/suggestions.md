# Suggestions and alerts

**Suggestions and alerts** collects what Ledger proposes and what it wants you to look at.

<Shot name="suggestions" alt="The Suggestions and alerts screen with its explanation and the empty list" caption="Empty in the offline demonstration" />

The demonstration has no decision provider configured, so there is nothing to review.

## Suggestions

A suggestion is a model's proposal for a category or labels. It is **never an assignment**: nothing changes until you **Accept** it or **Give my own** answer, and the provider and model behind it stay recorded. Suggestions are not bank facts, payments or matches. They exist only when you have turned on an optional decision task, chosen a provider and recorded consent to send the listed fields; with none configured the list is empty and everything else works as before ([settings and rules](/guide/settings)).

If you switch on automatic application for categorisation, a suggestion is applied by itself only when it has a choice and the model's confidence reaches the floor you set (0.90 by default); otherwise it waits here like any other. A person's own choice always outranks a model's.

A model may also propose which of several commitments a payment belongs to. That is a match suggestion, reviewed with the others in [payment matches](/guide/payment-matches); it is never confirmed automatically.

## Alerts

Alerts have their own tab in the Review row (**Payment matches · Suggestions · Alerts**). They are Ledger's own notices, of three kinds: a bank consent about to expire, a commitment whose amount changed, and an unmatched overdue occurrence. A model may add wording, which is labelled as such. You can dismiss an alert (a dismissal cannot be undone from the screen) or fix its cause.
