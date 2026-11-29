# Known limitations

Ledger lists what it does not do and what is undecided, rather than hiding it. The full list, with the decision log, is the [verification report](https://github.com/aurimasniekis/go-ledger/blob/main/docs/verification-report.md); this page summarises it.

## Matching and money

- **Matching safeguards are safeguards, not proof.** Automatic confirmation needs the same currency, an exact amount, a booked transaction, a date within three days, one candidate on each side and nothing already assigned. Similar text never proves a payment.
- **Rules and model output only suggest.** Ambiguous matches stay in the review queue. The quality of model suggestions on real bank text is unmeasured.
- **Duplicate payments** (one bill paid twice) are not detected beyond the ambiguity and overpayment checks. Reversal and split transactions have no model beyond one-to-one matching.
- **The outlook is not advice.** It compares balances with recorded commitments only. Balances can be stale and unrecorded commitments are not counted.

## Banks and external services

- Enable Banking behaviour is as documented publicly and **never checked against a live account**. Pricing and quotas are unknown.
- Bank sessions need re-authorisation at the bank's consent limit. Some banks require headers on user-triggered refreshes that Ledger may need to supply.
- Several defaults (decision-task cap, rate-refresh limit, bank and rate staleness, refresh cooldown) are proposals accepted as a group, not measured numbers.

## Security and operations

- Failed sign-ins lock a username for everyone not on a known device, so a person who knows a username can keep it locked.
- OIDC: one provider, no provider logout, no claim-to-role mapping, tested only against a fake provider.
- Token rotation is manual; the management listener is unauthenticated by design; one process per database.
- Accessibility: automated results only; the manual checks are pending a person.

## Delivery

- Container image and release binaries are configured and rehearsed with dry runs; the first signed release, registry publication and the Terraform Registry listing are operator steps.
- Still-open product decisions: whether Ledger stays single-person in practice, retention and split transactions, currencies and rounding, the rate provider, and the detailed requirements behind some named presets.
