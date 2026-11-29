# OpenRouter API: verified facts (task L2)

Fetched 2026-11-28 from the public OpenRouter documentation with WebFetch. No request was ever sent to OpenRouter and no key was used. The documentation pages are reference data only. The earlier research note (R3) was lost in the knowledge-base move, so nothing here is taken from it; its summary was re-verified below.

Each fact is marked **V** (stated by the cited page) or **U** (not stated: the adapter's behaviour is a conservative choice, listed again at the end).

## Endpoint, authentication, headers

| Fact | Source |
|---|---|
| V. `POST https://openrouter.ai/api/v1/chat/completions`, JSON, non-streaming by default (`stream` default false). | https://openrouter.ai/docs/api-reference/chat-completion |
| V. `Authorization: Bearer <key>` and `Content-Type: application/json`; one credential per request, sent exactly as issued. | https://openrouter.ai/docs/features/structured-outputs, https://openrouter.ai/docs/api-reference/authentication |
| V. API keys are `sk-or-v1-` followed by 64 lowercase hex characters (73 characters). | https://openrouter.ai/docs/api-reference/authentication |
| V. Attribution headers (`HTTP-Referer`, `X-OpenRouter-Title`) are optional. The adapter sends neither. | https://openrouter.ai/docs/api-reference/authentication |
| V. `X-OpenRouter-Metadata` is opt-in (default disabled) and only adds routing metadata. The adapter does not send it. | https://openrouter.ai/docs/api-reference/chat-completion |
| U. No API version header is documented for this endpoint; none is sent. | none |

## Request body

| Fact | Source |
|---|---|
| V. `messages` is required; roles `system`, `user`, `developer`, `assistant`, `tool`. | https://openrouter.ai/docs/api-reference/chat-completion |
| V. `model`, `temperature` (0 to 2), `max_completion_tokens` (`max_tokens` is deprecated; some providers enforce a minimum of 16), `seed`, `stream`. | same |
| V. Structured output: `response_format: {"type":"json_schema","json_schema":{"name":…,"strict":true,"schema":{…}}}`. | https://openrouter.ai/docs/features/structured-outputs |
| V. Support for structured outputs is per endpoint (provider), not per model; `provider.require_parameters: true` routes only to endpoints supporting every parameter sent. | same |
| V. With `strict: true` "enforcement varies": some providers guarantee conformance, others treat the schema as a hint. The adapter therefore never trusts the shape; the decision layer validates the answer. | same |
| V. `provider` object: `only` (array of provider slugs), `allow_fallbacks` (default true), `require_parameters` (default false), `data_collection` (`allow` default, or `deny`; `deny` errors if no provider qualifies), `zdr` (boolean; true routes only to Zero Data Retention endpoints), `ignore`, `order`. | https://openrouter.ai/docs/api-reference/chat-completion, https://openrouter.ai/docs/features/provider-routing |
| V. The request-level `zdr` works as an OR with account and guardrail settings; omitting it does not disable those. | https://openrouter.ai/docs/features/zdr |
| V. Other body members exist that could widen what leaves the process or where it goes (`models`, `plugins`, `route`, `user`, `metadata`, `session_id`, `trace`, `debug`, caching members). The adapter sends none of them. | https://openrouter.ai/docs/api-reference/chat-completion |
| V. Implicit prompt caching in memory is not treated as retaining data. The adapter sends no cache members and never stores headers or presets. | https://openrouter.ai/docs/features/zdr |
| V. ZDR enforcement does not cover plugins or server tools (web search, web fetch); the adapter sends no plugins or tools. | https://openrouter.ai/docs/features/zdr |
| U. No documented `store` flag exists for chat completions: none is sent. Data retention is controlled only by `provider.zdr`, `provider.data_collection` and account privacy settings (https://openrouter.ai/docs/features/zdr names `https://openrouter.ai/settings/privacy`). | none |

## Response

| Fact | Source |
|---|---|
| V. Success is OpenAI-compatible: `id` (`gen-…`), `model` (may differ from the one requested), `choices[].message.content` (string or null), `choices[].finish_reason`, optional `usage`. | https://openrouter.ai/docs/api-reference/overview |
| V. `finish_reason` is normalised to `tool_calls`, `stop`, `length`, `content_filter`, `error`; the raw value is `native_finish_reason`. | same |
| V. A model refusal is not an HTTP error: Chat Completions returns `message.refusal` with `finish_reason: "content_filter"`. | https://openrouter.ai/docs/api-reference/errors |
| V. A reasoning model that exhausts its token budget returns 200 with `finish_reason: "length"` and empty `content`; retrying does not help. | https://openrouter.ai/docs/api-reference/errors |
| U. The chat-completions response schema was only partly shown (the page was truncated); `message.refusal` as a field name is confirmed by the errors page. | none |

## Errors

| Fact | Source |
|---|---|
| V. Error body: `{"error":{"code":<number>,"message":<string>,"metadata"?:{…}}}`. For pre-processing errors the HTTP status equals `error.code`. | https://openrouter.ai/docs/api-reference/errors |
| V. For errors during generation the status is **200** and the error is a top-level `error` or `choices[0].error`; a non-streaming provider failure is 200 with `error` and no `choices`. "Check for `error` even on 200." | same |
| V. Status codes: 400 invalid params, 401 invalid credentials, 402 insufficient credits, 403 permissions, guardrail or moderation, 408 timed out, 413, 422, 429 rate limited, 500, 502 model down or invalid response from it, 503 no provider meets the routing requirements, 524 edge timeout, 529 provider overloaded. | https://openrouter.ai/docs/api-reference/errors, https://openrouter.ai/docs/api-reference/chat-completion |
| V. `error.metadata.error_type` values include `authentication`, `permission_denied`, `payment_required`, `rate_limit_exceeded` (429), `provider_overloaded` (503), `provider_unavailable` (502), `invalid_request`, `context_length_exceeded`, `content_policy_violation`, `refusal`, `timeout` (504), `server` (500). On 500 the message is generic. | https://openrouter.ai/docs/api-reference/errors |
| V. 403 can be a guardrail block or moderation flag; its `error.metadata` can echo the matched patterns or the flagged input (up to 100 characters). The adapter therefore never copies an error message or metadata into its errors. | same |
| V. 403 budget errors carry `metadata.limit_source` (`openrouter_guardrail_budget`, `openrouter_workspace_budget`, `openrouter_key_limit`) and no `Retry-After`; retrying before `resets_at` fails the same way. | https://openrouter.ai/docs/api-reference/errors, https://openrouter.ai/docs/api-reference/limits |
| V. `Retry-After` is sent on 429, on 503 and on 402 when `metadata.limit_source` is `openrouter_in_flight_budget`. A 402 without it is not a wait-and-retry case. Example: `Retry-After: 60`. | https://openrouter.ai/docs/api-reference/errors |
| V. A 429 may come from OpenRouter (free-model, burst or DDoS limits) or from the upstream provider (`metadata.provider_code`); `Retry-After` is sent only when every attempted provider returned a hint. Retry with exponential backoff. | https://openrouter.ai/docs/api-reference/limits |
| V. OpenRouter-generated 429s carry `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; successful inference responses carry no `X-RateLimit-*` headers. The adapter uses `Retry-After` only. | https://openrouter.ai/docs/api-reference/limits |
| V. By default a bring-your-own-key (BYOK) key follows the same ZDR rules as OpenRouter credits. An operator may declare ZDR on a key whose provider agreement includes it, and ZDR enforcement then lets requests through that key even where the shared endpoint retains prompts. A private endpoint with no declaration is treated as retaining data, so it is not eligible for ZDR-required requests. OpenRouter routes on the declaration but does not verify the upstream's contract, an explicit OpenRouter data-policy override takes precedence over it, and ZDR covers inference routing only (not plugins or tools such as web search). The page does not mention `data_collection` for BYOK, so for that field the behaviour is still unconfirmed. | https://openrouter.ai/docs/features/zdr |
| V. Paid models have no platform request cap; `:free` model variants are limited (20 per minute, 50 or 1000 per day). | same |

## Policy fields Ledger sends (decision D13)

Every request carries `provider: {"only": <operator-named upstreams>, "allow_fallbacks": false, "data_collection": "deny", "zdr": true, "require_parameters": true}`. The upstream list comes from `decisions.providers.openrouter.allowed_upstreams`; with none, the adapter refuses to send (the layer already refuses the configuration). Consent for OpenRouter never extends to a downstream provider the operator did not name. `only` takes provider slugs as listed on OpenRouter (for example `google-vertex`); the operator is responsible for naming slugs, and a wrong slug fails with 404 or 503, so no suggestion is made. With `zdr: true` and `data_collection: deny`, a model with no qualifying endpoint fails closed rather than being sent elsewhere.

## What the adapter sends

Only what the decision layer's request holds: the task's fixed instruction, the values of the allowed fields (description, amount, currency, booking date, merchant name, each cut at 500 characters by the layer), and for decide tasks the candidate names with opaque keys `c1`, `c2`…, plus the model name, the static output schema and the bounds below. Never sent: API keys (only in the `Authorization` header), Ledger identifiers, IBANs, account numbers, counterparty names, balances, user names, the `user`, `metadata` and `session_id` members, attribution headers.

## Unverified; the adapter's conservative choice

1. Whether a 502 or 503 can arrive after the upstream began generating. The decision layer treats 408, 429, 502, 503, 529 as retryable (pre-generation); the adapter follows that. 500, 504, 524 and any status not listed in the docs are **not retried** (`unavailable`).
2. Any statement on whether a 408/524 is safe to retry: treated as 408 retryable only (ADR-0060 list) and 524 not.
3. A `Retry-After` in HTTP-date form (the docs show only seconds): both forms are accepted, capped at 5 minutes.
4. Maximum request or response sizes: the adapter caps the response body at 1 MiB and the output at the layer's 16 KiB.
5. Whether strict `pattern`, `minimum`, `maximum`, `uniqueItems` and `maxItems` in a JSON schema are honoured by every endpoint: unknown. `require_parameters` routes only to endpoints supporting `response_format`, and the answer is validated again regardless.
6. How the `only` slugs relate to the provider names a person sees in the account's privacy settings.
7. The `message.content` of a structured answer may be wrapped in a code fence by some endpoints: not documented; the adapter does not repair it, the layer rejects it.
8. Whether a key limit or credit exhaustion (402 without `Retry-After`) clears by itself: treated as `rejected`.
