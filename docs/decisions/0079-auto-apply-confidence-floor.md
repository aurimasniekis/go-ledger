# ADR-0079: Auto-apply minimum confidence floor (task AA1)

Status: accepted

## Context

[ADR-0060](0060-decision-provider-layer.md) lets a categorisation task opt in to auto-apply (decision D13), and [ADR-0065](0065-decision-tasks.md) applies a suggestion as a reversible, model-origin assignment. Until now that applied every categorisation the model chose, however unsure. The model's confidence is its own estimate and proves nothing, but a cheap floor keeps its least certain picks in front of a person. The operator chose option B of decision C-AA: one floor per task, the same for every provider.

## Decision

1. New task setting `auto_apply_min_confidence` (configuration key `decisions.tasks.<task>.auto_apply_min_confidence`, environment `LEDGER_DECISIONS_TASKS_<TASK>_AUTO_APPLY_MIN_CONFIDENCE`), an exact decimal string above 0 and at most 1 with up to 6 decimals (the precision a model confidence has). The default is `0.90`, applied when it is unset (`null` on the settings API resets it to the default). An empty string is not "unset": it is refused like any other malformed value. Anything else is refused with the configuration key named: at startup, in `ledger config check`, and as `400 validation_failed` from the settings API. Surrounding space, exponents and floats-as-numbers are refused too.
2. A suggestion is marked for auto-apply only when the task's `auto_apply` is on, the answer has a non-null choice, **and** the confidence is at least the floor. The comparison uses `math/big` rationals: no binary floating point (0.8999 is below 0.90, 0.90 and 0.9001 are not). It is the same check for the primary route and for any fallback route that answered; a below-floor primary answer is not retried on a fallback, because a fallback is for outages only.
3. Otherwise the suggestion is an ordinary pending suggestion for review. A null choice stays a null choice: it is never applied and never reported as blocked by the floor.
4. Each suggestion records the floor used (`auto_apply_floor`, null when the task's auto-apply was off) and whether the floor blocked it (`auto_apply_blocked`: auto-apply on, a choice, confidence below the floor). They are stored as two members of the immutable `decision` document, so no migration is needed: suggestions stored before this change read as no floor and not blocked. `auto_apply` keeps its meaning, "applied automatically", so an existing reader of it is unaffected.
5. Only categorisation allows auto-apply, so the floor is offered in the UI for that task. The key exists for every task (the configuration shape is shared) and is validated everywhere, but has no effect where auto-apply is not allowed.
6. The runtime settings API (`decision_tasks.<task>` group), the OpenAPI document, the CLI member list, the example configuration and `docs/settings.md` carry the member; it is a sensitive member like its siblings. The review card says "below the auto-apply floor 0.90" for a pending suggestion that the floor blocked.

## Consequences

- Raising the floor never reverses an assignment already made; lowering it never applies an older pending suggestion. It applies to answers made after the change, and each answer records the floor it met.
- The default makes existing auto-apply deployments stricter: answers between 0 and 0.90 now wait for review. This is intended.
- The Terraform provider does not yet expose the attribute; that is a separate, tracked follow-up task.
- The TypeSafe adapter renders a probability as decimal text by truncation to six decimals, never rounding (it used to round half up, which could lift 0.8999996 onto the 0.90 floor). A float artefact such as 1 - 0.55 therefore renders as 0.449999, the cautious side.
- The floor is not a safety guarantee: a model can be confidently wrong. Auto-applied assignments remain reversible and never replace a person's or a rule's choice.
