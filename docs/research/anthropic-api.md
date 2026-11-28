# Anthropic Messages API: verified facts

Fetched 2026-11-28 with WebFetch from Anthropic's public documentation. The old
`docs.claude.com` URLs redirect (301/302) to `platform.claude.com`; the final
URLs are cited. Nothing here comes from a live call, and no key was used.
The research note R5 was lost with the knowledge base; this file replaces it
for the adapter (`internal/providers/anthropic`, ADR-0070).

## Verified

| # | Fact | Source |
|---|------|--------|
| 1 | The API is at `https://api.anthropic.com`; the Messages API is `POST /v1/messages`. | https://platform.claude.com/docs/en/api/overview, https://platform.claude.com/docs/en/build-with-claude/structured-outputs (curl examples) |
| 2 | Headers: `anthropic-version` (required), `content-type: application/json` (required), and a key: `x-api-key` is shown as the "legacy fallback" for `Authorization: Bearer <token>`, "still supported"; all curl examples use `x-api-key`. `anthropic-workspace-id` is needed only for keys not scoped to one workspace. | https://platform.claude.com/docs/en/api/overview, https://platform.claude.com/docs/en/api/migration-2026-10-21 |
| 3 | `anthropic-version` values: `2023-06-01` and the latest, `2026-10-21`. "Anthropic recommends using the latest API version whenever possible." In `2026-10-21` the `temperature`, `top_p` and `top_k` request parameters are removed and any of them returns 400 on every model. The same page's curl example for a non-SDK client sets `2026-10-21`. | https://platform.claude.com/docs/en/api/versioning, https://platform.claude.com/docs/en/api/migration-2026-10-21 |
| 4 | Request body fields used by the adapter: `model`, `max_tokens`, `system` (string or text blocks), `messages` (`{role, content}`, content a string or blocks), `tools` (`name` matching `^[a-zA-Z0-9_-]{1,128}$`, `description`, `input_schema` a JSON Schema object), `tool_choice`. | https://platform.claude.com/docs/en/api/messages, https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools |
| 5 | `tool_choice` is `{"type":"auto"}`, `{"type":"any"}`, `{"type":"tool","name":"…"}` or `{"type":"none"}`. Claude Fable 5.2, Mythos 5.2, Opus 5.5, Sonnet 5.5 (and others in that list) "don't support forced tool use": `any` and `tool` fail, `auto` and `none` are accepted. | https://platform.claude.com/docs/en/api/messages, https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools |
| 6 | A tool call is a response content block `{"type":"tool_use","id","name","input"}`; the response has `id` (`msg_…`), `model`, `stop_reason`. | https://platform.claude.com/docs/en/api/messages, https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools |
| 7 | `stop_reason` values: `end_turn`, `max_tokens`, `stop_sequence`, `tool_use`, `pause_turn`, `refusal`, `model_context_window_exceeded`. A refusal "is not an HTTP error": it is a normal 200 with `stop_reason: refusal` and a `stop_details` object. | https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons |
| 8 | Optional `metadata.user_id` (an opaque id, used for abuse detection) exists; the adapter never sends it. `stream` is optional and off by default; the adapter never streams. | https://platform.claude.com/docs/en/api/messages |
| 9 | Structured outputs exist as `output_config.format = {"type":"json_schema","schema":{…}}` (objects need `additionalProperties: false`; unsupported schema features return 400; the answer arrives in a `text` block). The adapter does **not** use it: see "Not verified" 2. | https://platform.claude.com/docs/en/build-with-claude/structured-outputs |
| 10 | Errors are JSON `{"type":"error","error":{"type","message"[,"details":{"error_code"}]},"request_id"}`; every response has a `request-id` header. | https://platform.claude.com/docs/en/api/errors |
| 11 | Status and type: 400 `invalid_request_error` (also other 4xx not listed, and a self-set spend limit), 401 `authentication_error`, 402 `billing_error`, 403 `permission_error`, 404 `not_found_error`, 409 `conflict_error`, 413 `request_too_large`, 429 `rate_limit_error`, 500 `api_error`, 504 `timeout_error` (which can also come with other statuses, such as a 500), 529 `overloaded_error` ("can occur when the API experiences high traffic across all users"). | https://platform.claude.com/docs/en/api/errors |
| 12 | Retry guidance: a client without the SDK should "follow `x-should-retry` and `retry-after` in your own code and use backoff and a retry limit". The SDK follows `x-should-retry` (`true`/`false`) when present; otherwise it retries connection errors, timeouts and 408, 409, 429 and 500 and above. For 500 `api_error`: "Retry only if the response's `x-should-retry` header isn't `false`". | https://platform.claude.com/docs/en/api/errors |
| 13 | A 429 can be the monthly spend cap: type `rate_limit_error`, `error.details.error_code = "enforced_spend_limit_reached"`, **no** `retry-after`, and it "keeps failing until access resumes". A 429 can also follow a sharp usage increase while under the limits. | https://platform.claude.com/docs/en/api/rate-limits, https://platform.claude.com/docs/en/api/errors |
| 14 | Rate-limit response headers: `retry-after` (seconds; not on every 429), `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}` (reset in RFC 3339), Priority Tier `anthropic-priority-*`. Token buckets, so capacity replenishes continuously. | https://platform.claude.com/docs/en/api/rate-limits |
| 15 | Request size limit for the Messages API is 128 MB (413 `request_too_large`, returned by Cloudflare). | https://platform.claude.com/docs/en/api/errors |
| 16 | The structured-outputs page's zero-data-retention note says prompts and outputs are "not stored" for eligible organizations (an organization arrangement, not a request flag). | https://platform.claude.com/docs/en/build-with-claude/structured-outputs |
| 17 | Model ids `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5` are listed as supporting tool use. | https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools |

## Not verified (and what the adapter does)

1. **Whether 502, 503 and 504 are retryable, and whether a failed call
   generated anything.** The errors page lists neither 502 nor 503 and says
   only that 504/`timeout_error` may need streaming. Conservative: 500, 502,
   503 and 504 are retried only when the response has `x-should-retry: true`
   (a documented header); otherwise the outage is not retried. 408 is retried
   (the SDK's documented behaviour; the page does not list 408 as an API error).
2. **Whether `output_config.format` accepts Ledger's task schemas.** They use
   `anyOf`, `pattern`, `minimum`/`maximum`, `uniqueItems`, `maxItems` and
   `minLength`; the page truncated before the list of supported features, so the
   adapter uses a tool call (`tool_choice: auto`) and the decision service
   re-validates the input against the schema and the offered candidates.
3. **Whether `claude-haiku-5-5` supports forced tool use.** The fetched list
   names other models; `auto` is accepted everywhere, so it is used. The model
   may then answer in text, which the adapter treats as an outage with no
   suggestion (not yet measured: no live call).
4. **Any request flag for storage, retention or training.** None was found in
   the Messages request reference; none is set. Retention follows the
   organization's arrangement (fact 16); Ledger cannot enforce or detect it.
5. **Whether `2023-06-01` is still accepted for the 5.x models, and for how
   long.** Not stated; the adapter sends `2026-10-21`.
6. **The refusal body, `stop_details` fields and `usage` fields.** Not
   fetched; the adapter ignores them and treats `refusal` as no answer.
7. **The complete `tool_choice` support list** (the page text was cut).
8. **Behaviour under a real network** (timeouts, connection resets, 529 under
   load): no live call was made.
