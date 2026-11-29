// Package typesafe is the TypeSafe System One decision-provider adapter (task
// L5, ADR-0073). It implements [decisions.Provider] for decide tasks only, on
// POST /v1/systemone.
//
// The facts it relies on are in docs/research/typesafe-api.md, checked
// against the raw OpenAPI document on 2026-11-29; no live call was made. The
// API has no free-text endpoint, so the adapter serves Decide and never
// Generate.
//
// A System One request is a state (the content) and named questions. The
// adapter puts only the request's already-allowlisted fields in the state and
// the candidates in the questions (opaque keys with the candidate names as
// descriptions), then turns the probabilities back into the decision layer's
// output: the threshold, the "none of the candidates" case and the final
// choice live here in code, never in the model's hands. Amount, currency and
// date checks stay in Ledger (the service is weak at them).
//
// The adapter is off unless an operator selects it for a task and consents.
// The API key travels only in the Authorization header and is never logged
// or put in an error; errors carry a status and a fixed label, never the
// provider's body.
package typesafe
