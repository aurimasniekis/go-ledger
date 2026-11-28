// Package openai is the OpenAI decision-provider adapter (task L3, ADR-0069).
//
// It implements [decisions.Provider] on the Responses API
// (POST {base}/responses). The decision layer has already applied the field
// allowlist, consent, the monthly cap and the retry policy; the adapter only
// maps one filtered [decisions.Request] to one HTTP request, and the answer
// back, and classifies every failure with the layer's error kinds.
//
// What is sent, and nothing else: the model name, a fixed instruction text
// per task, the allowed field values and the candidate keys and names the
// request carries (as one JSON text), the task's static output schema, and
// flags: store=false (the response is not kept by OpenAI for later
// retrieval), a strict json_schema output format, and an output token cap. The
// API key goes only in the Authorization header, to the configured base URL
// (https, or http on a loopback host for tests). No account, organisation or
// project identifiers, user identifiers, tools, files or conversation state
// are sent.
//
// The answer is the text of the response's one message; a refusal, an
// incomplete or failed response, or anything else unexpected is a failure and
// yields no suggestion. The model's output is a suggestion only: validation
// against the schema and the offered candidates happens in the decision layer.
//
// Errors carry a fixed code and never the request, the response body or the
// key. The adapter keeps no log of payloads.
package openai
