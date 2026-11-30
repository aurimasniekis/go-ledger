# Exchange rates

Rates are optional. When enabled, Ledger caches currency-conversion rates locally (from the Frankfurter reference-rate service) so converted totals work offline, and every converted figure shows the rate, its date and its age.

<Shot name="rates" alt="The exchange rates screen" caption="Rates with the provider off" />

In the offline demonstration the rate provider is off. The screen says so, and says amounts in other currencies are left out of converted totals.

- **Exact.** Rates are exact decimals with their ISO date and retrieval time.
- **Stale after 5 days** by default (`rates.stale_after`), measured from retrieval and rate date. A stale rate is labelled and is never used in a converted total.
- **No rate, no sum.** A currency without an acceptable rate is excluded from a converted total and listed, never silently mixed in.
- **Refresh.** Administrators can refresh on demand (once a minute at most). A failed or rate-limited refresh shows when to retry.

Which rate service to use, and the rounding and conversion policy, are product decisions that are still open; see [known limitations](/development/limitations).
