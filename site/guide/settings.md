# Settings and rules

## Settings

**Settings** (administrators) groups the runtime settings: banking, rates, sign-in, OIDC, decision providers, events and more. Each shows its effective value and where it comes from.

<Shot name="settings" alt="The settings screen with the settings pages in three cards" />

- **Pinned values.** A value set by a flag, the environment or the YAML file is pinned: shown as text with its layer. Change it where it is set.
- **Unsaved changes** are marked and counted in a bar with Discard and Save changes. Leaving the page or signing out with unsaved changes asks first, as on every page with a form.
- **Secrets are write-only.** A secret can be set, replaced or cleared, and is never shown again.
- **Sensitive changes** ask for confirmation and a recent sign-in, and a change that cannot be applied reports a stable failure code instead of pretending.
- **Concurrent edits** are refused with the current version, never overwritten.

## Matching rules

Optional rules tell Ledger which transactions probably pay which commitment. A rule is an expression over a transaction and an occurrence, checked when you save it (errors name the line and column) and tried with a dry run. A rule **only suggests**; a rule marked confirming can only let Ledger confirm matches that rule made, through the same safeguards.

<Shot name="rules" alt="The matching rules screen before any rule exists" />

The expression language, its limits and examples are in the [rules reference](https://github.com/aurimasniekis/go-ledger/blob/main/docs/rules.md).
