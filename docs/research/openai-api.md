# OpenAI API facts used by the decision adapter

Fetched 2026-11-28 with a web fetch of OpenAI's public documentation (the
`platform.openai.com/docs` URLs redirect to `developers.openai.com`). The
fetch tool summarises pages, so wording below is paraphrase unless quoted. No
request was sent to the API and no key was used. This replaces the lost R4
knowledge-base note (ADR-0069).

## Verified

| Fact | Source |
|---|---|
| `POST /responses` creates a model response (`https://api.openai.com/v1/responses` in the guide's curl example). | https://developers.openai.com/api/reference/resources/responses/methods/create ; https://developers.openai.com/api/docs/guides/structured-outputs |
| Headers: `Authorization: Bearer $OPENAI_API_KEY` and `Content-Type: application/json`. | structured-outputs guide (same URL as above) |
| Structured output: `text: { format: { type: "json_schema", strict: true, schema: ... } }`; it constrains completed, non-refusal output to the schema. | structured-outputs guide |
| Examples use `required`, `additionalProperties: false`, `enum`, `type` arrays including `"null"`. | structured-outputs guide |
| Response status values seen: `completed`, `incomplete`; `incomplete_details.reason` includes `max_output_tokens` (the guide's C# example also names a content-filter reason). | structured-outputs guide |
| Output items include `message`, whose content parts are `output_text` or `refusal` (`refusal` field holds the explanation). Applications must handle refusals, incomplete responses and API errors. | structured-outputs guide; create reference |
| `store` exists; with `store: false` the response is not stored (the reference mentions `store` set to `false` only in the `include` description). | create reference |
| `max_output_tokens` is a request parameter; reaching a max-tokens limit can leave a response incomplete. | structured-outputs guide |
| 429 has several causes: rate limit (`slow_down`, type `rate_limit_error`), and billing or limits (`credit_balance_exhausted`, `organization_spend_limit_exceeded`, `project_spend_limit_exceeded`, `organization_usage_limit_exceeded`, and (re-read 2026-12-28) `api_key_spend_limit_exceeded`, with `model_not_found` as the code of an unknown model; broader type can be `insufficient_quota`). "Retrying billing, spend, or quota errors won't restore API access." | https://developers.openai.com/api/docs/guides/error-codes ; https://developers.openai.com/api/docs/guides/rate-limits |
| 503 `server_is_overloaded` (type `service_unavailable_error`) is temporary; 500 is a server error; 401 bad key; 403 unsupported region. | error-codes guide |
| `Retry-After` (minimum seconds, when present) may accompany a temporary 429 and a 503; without it use exponential backoff with jitter and cap attempts. | rate-limits and error-codes guides |
| `x-ratelimit-{limit,remaining,reset}-{requests,tokens}` headers exist (reset values like `1s`, `6m0s`); project-token variants appear only when a project limit applies. Failed requests still count toward limits; cap attempts and total retry time; do not replay after streamed output started. | rate-limits guide |
| 400 (service_tier not allowed), 401, 403, 429, 500, 503 are the documented statuses; 408, 502 and 504 are not documented. | error-codes guide (re-fetched 2026-11-28) |
| Data retention: application state is kept 30 days "or when the `store` parameter is set to `true`"; under Zero Data Retention `store` is always treated as `false`; abuse-monitoring logs are kept up to 30 days regardless. So `store: false` is sent, but it does not remove abuse-monitoring retention. | https://developers.openai.com/api/docs/guides/your-data |
| Error objects carry `error.code`, `error.type`, `error.param`. | error-codes guide |

## Could not verify

- The "Supported schemas" section of the structured-outputs guide (which keywords strict mode accepts) was cut off in every fetch, including the `.md` URL. **Conservative choice:** the copy sent drops `uniqueItems`, `minLength`, `maxLength`, `minimum`, `maximum`, `minItems`, `maxItems` and `pattern`; candidate keys are sent as an `enum` (shown in the guide's examples); the decision layer enforces every dropped rule on the answer.
- Re-fetched 2026-11-28 with specific prompts: the structured-outputs guide and the create reference were still truncated before "Supported schemas", `store` and the response object; the facts above for those come from the earlier fetch and the your-data guide.
- The top-level response object (`id`, `model`, `status`, `error`) and the exact `store` semantics were not in the fetched text. The adapter reads `id`, `model`, `status`, `error`, `incomplete_details` and `output` defensively and treats anything unexpected as no answer.
- Whether 408, 502, 504 or 529 are returned and whether they precede generation: not documented. **Conservative choice:** they are outages and are not retried.
- The status of `insufficient_quota`: it appears only in sample code; it is treated as non-retryable wherever it appears.
- `x-ratelimit-*` headers are documented but unused.
