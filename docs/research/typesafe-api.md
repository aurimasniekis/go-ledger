# TypeSafe System One API: verified facts

Optional; requires recorded operator acceptance before any transaction data is sent.

Fetched 2026-11-29 with WebFetch from TypeSafe's public documentation
(`docs.typesafe.ai`, the OpenAPI document and the `typesafe.ai/legal/*` pages).
Nothing here comes from a live call; no account, key or request was used. Page
content is treated as reference data. The research notes R2 and R6 were lost
with the knowledge base; this file replaces both. WebFetch returns a model's
reading of each page, not raw bytes, so exact strings (field names, header
names, clause numbers) should be re-checked against the pages before an
adapter hard-codes them.

## Verified

| # | Fact | Source |
|---|------|--------|
| 1 | Base URL `https://api.typesafe.ai`. Auth is HTTP bearer: `Authorization: Bearer <API_KEY>`. The OpenAPI document (title "TypeSafe", version 0.2.0, OpenAPI 3.1.0) declares the `HTTPBearer` scheme on both operations. | https://docs.typesafe.ai/api/system-one, https://docs.typesafe.ai/api/list-models, https://api.typesafe.ai/openapi.json |
| 2 | The whole API is two operations: `GET /v1/models` and `POST /v1/systemone`. No general text-completion endpoint appears in the documentation index or in the OpenAPI document. | https://docs.typesafe.ai/llms.txt, https://api.typesafe.ai/openapi.json |
| 3 | `GET /v1/models`: no path, query, header or body parameters. 200 `ModelMetadataList` = `{"models": [ModelMetadata]}` (`models` required). `ModelMetadata` has required strings `name` (the value to pass as `model`), `description`, `release_date` (YYYY-MM-DD). Example from the page (illustrative): `jev-latest`, "General-purpose system one model.", `2026-09-15`. Declared errors: 400, 422. | https://docs.typesafe.ai/api/list-models, https://api.typesafe.ai/openapi.json |
| 4 | `GET /v1/models` currently returns the aliases; versioned ids such as `jev-1.14.0` are accepted as `model` whether or not they are listed. | https://docs.typesafe.ai/models |
| 5 | `POST /v1/systemone` request body: JSON (`application/json`) or `multipart/form-data` (JSON in a part named `request`, each image its own part). Fields: `model` string, **required**; `state` string, object or array, **required**; `questions` object keyed by caller-chosen names, at least one, **required**; `assets` object keyed by placeholder, at least one if present, optional (images only: `type: "image"`, `format` png/jpg/jpeg, `data_base64`, `part`). | https://docs.typesafe.ai/api/system-one, https://api.typesafe.ai/openapi.json |
| 6 | Optional request headers: `TypeSafe-Danger-Zone-Images: true` (required for `assets` or `box` questions), `TypeSafe-Danger-Zone-Long-Context: true` (enables long context). Both are an enum of the string `"true"`. | https://docs.typesafe.ai/api/system-one, https://api.typesafe.ai/openapi.json |
| 7 | Question types, all with `type` and optional `instructions` (string, object, array or null): **`noul`** (yes/no; optional `criteria` with `true` and `false` keys), **`choice`** (required `criteria`, a map of option name to description or `null`, 1 to 255 entries: `minProperties` 1 and `maxProperties` 255 in the OpenAPI schema), **`score`** (required `criteria` array of 1 to 10 items, position is the score from 0), **`box`** (image only). Question ids are chosen by the caller, come back as the answer key, and "the model never sees the id". | https://docs.typesafe.ai/api/system-one, https://docs.typesafe.ai/primitives/choice, https://api.typesafe.ai/openapi.json (WebFetch reading, 2026-11-29) |
| 8 | Answers (key = question id, `type` matches the question). Required fields per the OpenAPI schema reading: **noul** `{type, noul}`, a probability 0 to 1, no `confidence`; **choice** `{type, choice, confidence, probabilities}` with `probabilities` over every option summing to 1 and `choice` the top one; **score** `{type, score, confidence, legend, probabilities}` (`score` is probability-weighted and may be fractional; `legend` is an object whose values are strings, objects or arrays, and its keys are not described by the schema reading); **box** `{type, box: {top, bottom, left, right}, confidence|null}` (coordinates 0 to 1 fractions; all three fields required). | https://docs.typesafe.ai/api/system-one, https://docs.typesafe.ai/primitives/choice, https://docs.typesafe.ai/confidence, https://api.typesafe.ai/openapi.json (WebFetch reading, 2026-11-29) |
| 9 | 200 response `SystemOneResponse`: `model` string (the versioned id that answered, which may differ from the alias sent), `answers` object (at least one entry), `usage` `{input_tokens, output_tokens}` integers; all three required. Example (companion-noul page): model `jev-1.14.0`, usage 549 input, 63 output. | https://docs.typesafe.ai/api/system-one, https://api.typesafe.ai/openapi.json, https://docs.typesafe.ai/patterns/companion-noul |
| 10 | Confidence: Choice `(p_max - 1/n) / (1 - 1/n)`; it measures concentration and "is not the probability that the selected answer is correct". With a fixed option count, thresholding `confidence` equals thresholding the top probability. Suggested starting Noul thresholds 0.7 (yes) and 0.3 (no); the values are examples to tune on one's own data, not API limits. | https://docs.typesafe.ai/confidence |
| 11 | A Choice always returns an option, even when none fits. The choice page advises adding an `other` or `none of the above` option when the list may not cover every input, then warns: "A `none of the above` option may not work well in many use cases." It offers a companion Noul question as an alternative: ask whether any option applies, and read the Choice answer only when the Noul says yes. | https://docs.typesafe.ai/primitives/choice, https://docs.typesafe.ai/patterns/companion-noul |
| 12 | Request rules: body at most 32 MiB (headers excluded); UTF-8 JSON, no BOM; at most 64 nesting levels in each of `state`, `instructions`, `criteria`; numbers must be finite (send identifiers and exact large quantities as strings). Request `Content-Encoding`: `gzip`/`x-gzip` or `zstd`, one layer, zstd window at most 8 MiB; the 32 MiB limit applies compressed and decompressed. | https://docs.typesafe.ai/api/errors |
| 13 | Status codes: 400 rule violated (with `max_tokens_exceeded`: the request exceeds the model's context length), 401 missing or invalid key, 413 body over 32 MiB, 415 unsupported encoding or more than one layer, 422 validation failed (body names the field), 429 rate limit exceeded ("back off and retry after a short delay"), 529 service temporarily overloaded ("retry after a short delay"). On 429/529 retry "with exponential backoff rather than immediately". | https://docs.typesafe.ai/api/errors |
| 14 | Error body shapes from the OpenAPI document: 400 `HTTPBadRequestError` `{detail: string or object}`; 422 `HTTPValidationError` `{detail: [ValidationError]}` with required `loc` (strings or integers), `msg`, `type` and optional `input`, `ctx`. The document declares only 200, 400 and 422. | https://api.typesafe.ai/openapi.json, https://docs.typesafe.ai/api/system-one |
| 15 | Models (price and context identical for both): `jev-1.14.0` (released 2026-10-14; Choice, Score, Noul, Box) and `jev-1.13.0` (release date not stated; no Box). Input text and PNG/JPEG images; no audio or video. Context: 64k per request (`state` plus all questions) and 32k per question (`state` plus that question), default; both 262k with the long-context header, at the same per-token price, "slower and less accurate". No limit on the number of questions beyond the two context limits. | https://docs.typesafe.ai/models, https://docs.typesafe.ai/changelog |
| 16 | Pinning and aliases: `jev-latest` (default of the SDKs) and `jev-preview` both currently resolve to `jev-1.14.0`. Aliases move when a new release ships, so their answers can change without any code change (paraphrase of the models page; the wording is not quoted here). The response `model` returns the versioned id. Pin by sending `jev-1.14.0` itself. | https://docs.typesafe.ai/models |
| 17 | Price: $0.042 per million input tokens ($42 per billion); "Output tokens are free". An 8-question moderation call cost about $0.000066 and took about 103 ms mean (vendor figure, example post, 2026-11). | https://docs.typesafe.ai/models, https://docs.typesafe.ai/cookbooks/consistency_choice_cookbook |
| 18 | Rate limits are per organization, in tokens per second and requests per second; exceeding either returns 429. Numbers are in the developer console only. Higher limits on custom and enterprise plans via a request form. The SDKs retry with longer waits and follow `retry-after`. | https://docs.typesafe.ai/models |
| 19 | Python SDK defaults (the SDK, not the API): per-HTTP-operation timeout 10.0 s; retry policy `max_retries` 2, backoff 0.5 s doubling to 5.0 s, jitter 0.25, retried statuses 408, 429 and 500 to 599, honours `Retry-After` and `retry-after-ms`, total retry budget 30.0 s. Environment variables `TYPESAFE_API_KEY`, `TYPESAFE_BASE_URL`, `TYPESAFE_DEFAULT_MODEL`. | https://docs.typesafe.ai/sdk/python/api/retries, https://docs.typesafe.ai/sdk/python/api/constants |
| 20 | Determinism: no determinism guarantee is stated. A vendor benchmark (15 repeats, 40 posts, 8 Choice questions) reports the least-stable decision changing 4.0% on an average post and at most 6.7% on the worst post for `jev-1.14.0`; it measures stability, not correctness. | https://docs.typesafe.ai/cookbooks/consistency_choice_cookbook |
| 21 | Known weaknesses: arithmetic and counting, date and time comparison, large irrelevant `state`, contradictory criteria, and a tendency to favour the first Choice option. TypeSafe's advice: do numbers and dates in code, filter `state` to what the question needs, reorder options and check consistency. | https://docs.typesafe.ai/model-jaggedness |
| 22 | Data: not fine-tuned on customer data; the same weights serve all accounts. Privacy policy: "We will not train or fine tune any artificial intelligence or machine learning models on your prompts or other Input", and Input is not disclosed to third parties other than service providers. MCA §4.1 does not permit including Customer Data in a training dataset "without Customer's prior consent". | https://docs.typesafe.ai/models, https://typesafe.ai/legal/privacy-policy (last updated Nov 19, 2025), https://typesafe.ai/legal/mca (last updated Sep 23, 2026) |
| 23 | MCA §4.1: Input is processed "solely to perform its obligations", except §4.1(c): Customer Data may be used "in perpetuity" to derive Telemetry, "to monitor for fraud and abuse" (§4.1(c)(ii)) and "as necessary to comply with applicable Laws" (§4.1(c)(iii)). §4.3: TypeSafe "may Process Telemetry without restriction", including to improve the Services and its other products. §4.2: TypeSafe disclaims ownership of Output. | https://typesafe.ai/legal/mca |
| 24 | Retention: no fixed period anywhere. MCA §10.3: TypeSafe "may delete Customer Data at any time in its sole discretion" and has no obligation to retain it; backups may keep Confidential Information. DPA Schedule I §8: "retained for as long as necessary taking into account the purpose of the Processing" and applicable laws. Privacy policy: "for as long as reasonably necessary to provide you with the Services". | https://typesafe.ai/legal/mca, https://typesafe.ai/legal/data-processing (last updated Apr 24, 2026), https://typesafe.ai/legal/privacy-policy |
| 25 | Zero data retention (ZDR) is offered to enterprise customers, by a support request form; eligibility and terms are not published. ZDR does not appear in the MCA, DPA or privacy policy as fetched. | https://docs.typesafe.ai/legal |
| 26 | Subprocessors: DPA §3.1 gives general authorization for the subprocessors listed at `trust.typesafe.ai/subprocessors`; §3.2 requires advance notice of new ones and allows objection within 15 days. The list itself was not fetched. DPA §5.2: breach notice within 72 hours. | https://typesafe.ai/legal/data-processing |
| 27 | The MCA (§2.3(l)) and privacy policy reference an Acceptable Use Policy at `typesafe.ai/legal/acceptable-use-policy`; the policy text was not fetched. | https://typesafe.ai/legal/mca |

## What changed since the R2 and R6 summaries

- **Unchanged and re-confirmed:** only `GET /v1/models` and `POST /v1/systemone`
  exist (R6); price $0.042 per million input tokens with free output; rate
  limits per organization in tokens and requests per second, numbers in the
  console only; 429 and 529 as the retryable codes; the MCA §4.1(c) perpetual
  use, §4.3 telemetry "without restriction", and "as long as necessary" DPA
  retention without a number; ZDR enterprise-only; pin `jev-1.14.0` (R2).
  The 4.0% figure is still the vendor's own benchmark, now with its method
  (15 repeats, 40 posts) and the 6.7% worst case.
- **New or newly checked:** the full request and response schemas, the
  request rules and complete status table (400, 401, 413, 415, 422, 429, 529),
  context limits (64k/32k default, 262k long context), SDK timeout and retry
  defaults, the DPA subprocessor clause (general authorization, 15-day
  objection) and the MCA's consent requirement for training datasets.
- **Possibly changed:** `jev-latest` and `jev-preview` now both resolve to
  `jev-1.14.0` (Box added, 2026-10-14); the summary's "aliases move" is
  confirmed by the docs, the specific mapping is new. The price is the same as
  the summary's, so it has not moved. The cookbook states its Jev price as of
  2026-08.
- **Not comparable:** the earlier notes' exact wording of the MCA was not
  available, so section numbers above are as read on 2026-11-29 and may
  differ from the earlier clause numbering.

## Not verified (and what the adapter must do)

Schema facts 5 to 8 come from a WebFetch reading of the OpenAPI document, not
a raw read. Re-read `https://api.typesafe.ai/openapi.json` raw and check each
`required` list before generating a client.

1. **Rate-limit numbers.** Console-only. The adapter must not assume any
   throughput; it needs its own configurable concurrency cap and the backoff
   below.
2. **Server-side timeouts, and which of 500, 502, 503 and 504 occur.** The
   errors page lists only 400, 401, 413, 415, 422, 429, 529 (the SDK retries
   408 and every 5xx, but that is SDK behaviour, not an API statement). Treat
   any other 5xx and network failure as an outage, retry within a bounded
   budget, and surface "no suggestion" when exhausted. The only SDK timeout
   figures (10 s per operation, 30 s retry budget) are client defaults.
3. **Whether the server sends `Retry-After` or `retry-after-ms`.** Only the SDK
   is documented as honouring them; the API pages do not say they are sent.
4. **The JSON body of 401, 413, 415, 429 and 529.** Only 400 and 422 have
   schemas; the `max_tokens_exceeded` marker's location (field name) is not
   stated.
5. **Question count limit.** Fact 15 reports the pages as saying there is no
   limit beyond the two context limits; the schema reading gives only a
   minimum of one question entry (fact 5). Not checked against the raw schema.
6. **Maximum size of a `criteria` or `instructions` description.** Not stated
   in the pages or in the schema reading.
7. **Determinism over time and whether temperature or a seed exists.** No
   request parameter for either appears in the schema. Stability is a vendor
   benchmark on one task; it says nothing about Ledger's payment matching.
8. **Non-English and number/date quality.** The changelog says "better
   multilingual support" without languages or measures; the jaggedness page
   confirms weakness on numbers and dates. Neither has been measured on bank
   descriptions.
9. **Subprocessor list, Acceptable Use Policy text, ZDR terms, security
   certifications.** Linked, not fetched or not published.
10. **The legal pages' dates are inconsistent** (page headers say Nov 2025,
    Apr 2026 and Sep 2026; metadata says published 2026-11-16 for all three).
    Terms apply as of the order start; the MCA says updated terms take effect
    at least 60 days after notice (§16.7). The operator should re-read them at
    acceptance time.
11. **Whether Ledger's use is covered by these terms in practice**: that is a
    legal and operator decision, not a documentation fact.

## What an adapter can build from this

Enough is known to build a decide-only adapter (L5): one `POST /v1/systemone`
with the pinned model, a `state` object holding only the description,
merchant and candidate names, a `choice` question over the candidate names
plus a companion `noul` ("does any candidate commitment match this
transaction?"), both read from `probabilities` and `noul`, with the amount
and date checks, thresholds and the final decision kept in code (facts 11, 21).
Missing for a hardened client: items 1 to 4 above. No optional-integration
choice has been made here: use of this service remains an operator decision
that must record acceptance of sending transaction details (facts 23 to 25).
