# Known limitations

Ledger lists what it does not do and what is undecided, rather than hiding it. The full list, with the decision log, is the [verification report](https://github.com/aurimasniekis/go-ledger/blob/main/docs/verification-report.md); this page summarises it.

## Matching and money

- **Matching safeguards are safeguards, not proof.** Automatic confirmation needs the same currency, an exact amount, a booked transaction, a date within three days, one candidate on each side and nothing already assigned. Similar text never proves a payment.
- **Rules and model output only suggest.** Ambiguous matches stay in the review queue. The quality of model suggestions on real bank text is unmeasured.
- **The "needs review" state is reserved, not built.** Ambiguous matches use the existing badges; a dedicated visual state for them does not exist yet ([design system](https://github.com/aurimasniekis/go-ledger/blob/main/docs/design-system.md)).
- **Duplicate payments** (one bill paid twice) are not detected beyond the ambiguity and overpayment checks. Reversal and split transactions have no model beyond one-to-one matching.
- **The outlook is not advice.** It compares balances with recorded commitments only. Balances can be stale and unrecorded commitments are not counted.
- **The estimate leaves out everyday spending.** It is worked out from recorded commitments and expected income only, so the real balance will be lower. It is not a forecast of spending. Budgets are not taken off, a bucket has no estimate, and money still pending at the bank is not counted, apart from the payments you confirmed while they were pending.
- **Expected income has no days before it was recorded**, so earlier salaries are not linked to it. Public holidays are not known.
- **Changing a salary between monthly and weekly can leave one expected day too many or too few** near the change, and **the last salary of an income that ends on that same day is never reported late**. The other limits of expected income are in [operations](https://aurimasniekis.github.io/go-ledger/operators/operations).
- **A contract has no minimum term and no notice period**, and a service without an end has no contract kind of its own. Ledger cannot remind you of the last day to give notice.

## Banks and external services

- Enable Banking behaviour is as documented publicly and **never checked against a live account**. Pricing and quotas are unknown. The optional decision providers were also exercised only with fixtures and test doubles.
- **Rate limits are unknown** for Enable Banking, the decision providers and Frankfurter. Ledger's own caps (a decision-task monthly cap of 500, a manual rate-refresh limit of one a minute, a bank refresh cooldown of five minutes) are proposals, not measured numbers.
- **Enable Banking's Terms of Service "Restriction of Use" section was not read**, so the limits on developer-mode use are unconfirmed.
- Bank sessions need re-authorisation at the bank's consent limit. Some banks require headers on user-triggered refreshes that Ledger may need to supply.
- Several defaults (decision-task cap, rate-refresh limit, bank and rate staleness, refresh cooldown) are proposals accepted as a group, not measured numbers.
- **TypeSafe System One** is optional and off by default. It is used for decide tasks only, and only to suggest. Its quality on bank descriptions, its rate limits and its retention are not verified. Selecting it sends the transaction description and candidate commitment names to a third party, so read its retention and training terms before you consent ([TypeSafe notes](https://github.com/aurimasniekis/go-ledger/blob/main/docs/typesafe.md)).

## Security and operations

- Failed sign-ins lock a username for everyone not on a known device, so a person who knows a username can keep it locked.
- **The Terraform provider keeps a generated API token in its state.** Protect the state like a secret.
- **Anyone who can push a `v*` tag starts the release workflow.** There is no approval gate.
- OIDC: one provider, no provider logout, no claim-to-role mapping, tested only against a fake provider.
- Token rotation is manual, and the host command cannot list or revoke tokens. The management listener is unauthenticated by design. Run one process per database.
- In-memory state (the last rate-run status, the matching-assist queue and in-memory rate limits) is lost on restart. Stored data and bank refresh history are not.
- Accessibility: automated results only (axe-core, responsive runs); the manual keyboard and screen-reader pass has not been done.

## Delivery

- Releases 0.1.0 to 0.1.9 are published on GitHub (archives, checksums and SBOMs) and as container images on Docker Hub; 0.1.9 is the current published release; 0.1.10 is being prepared and is not published yet. Releases 0.1.0 to 0.1.9 are **not signed or attested**. The Terraform provider has a **signed** v0.1.4 GitHub release, but its listing on the Terraform Registry is **not done yet**, so `terraform init` cannot fetch it from the Registry.
- The Terraform provider cannot manage bank connections, matches, merchant merges, sessions or two-factor set-up. Each of these exceptions has its reason in the provider's coverage inventory. Expected income and which salary pays what need provider 0.1.4 or newer and Ledger 0.1.9 or newer. The single days of a salary and the choice for one payment are not managed.
- The presets named in the original brief were available as titles only. Whether the build meets their original texts is unknown.
- Still-open product decisions: whether Ledger stays single-person in practice, retention and split transactions, currencies and rounding, the rate provider, and the detailed requirements behind some named presets.

## Not verified

The verification report covers 0.1.0; there is no separate verification record for 0.1.1, 0.1.2, 0.1.3, 0.1.4, 0.1.5, 0.1.6, 0.1.7, 0.1.8 or 0.1.9, or for 0.1.10, which is being prepared. The 0.1.0 release was checked offline: with fixtures, test doubles, a simulated bank and the end-to-end suite against the real binary. These were **not** checked, and nothing here is inferred from the checks that were run ([verification report](https://github.com/aurimasniekis/go-ledger/blob/main/docs/verification-report.md) §3):

- **Live Enable Banking** in either mode, and the "Restriction of Use" section of its terms.
- **Live decision providers** (OpenAI, OpenRouter, Anthropic, TypeSafe): answer quality, rate limits and retention.
- **A live exchange-rate service.** The Frankfurter tests use fixtures recorded by hand from one observed response.
- **A real identity provider.** OIDC was tested against a fake provider.
- **A manual keyboard and screen-reader pass.** Only automated accessibility checks have run.
- **Real browsers and devices beyond Chromium.** Viewports at 320 and 640 px were emulated.
- **A deployment behind real proxies or TLS terminators.**
- **Load, soak and large-database behaviour**, and behaviour under large clock jumps.
- **Backup and restore on network file systems.** The backup guide documents this as untested.
- **Release signing and attestation**, and the **Terraform Registry** listing of the provider.
