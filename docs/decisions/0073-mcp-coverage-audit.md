# ADR-0073: MCP coverage audit (task P-MCP2)

## Context

ADR-0038 made every MCP tool a typed call of a Management API route and left "the rest" to P-MCP2. Tools had landed with their slices; this audit compared the OpenAPI routes with the registry.

## Decision

1. Added the reads and safe writes that were missing: `update_commitment` (merge patch with `version`, `effective_from`), `list_manual_payments`, `get_manual_payment`, `set_occurrence_status_override`, `undo_occurrence_status_override` (destructive annotation: it removes the person's override), and the merchant reads `list_merchants`, `get_merchant`, `list_merchant_sources`, `get_transaction_merchant`.
2. Left out on purpose and documented in the coverage table of `docs/mcp.md`: users, sessions, sign-in, second factor, OIDC linking and API tokens (identity changes); the audit log (names actors and tokens); the exchange-rate refresh and bank connect, reconnect and disconnect (provider calls and consent are the person's); mcp transport, OpenAPI and grants (resources).
3. Not done, kept visible: merchant writes (records, aliases, merge, per-transaction decisions). They are administrator-only and change grouping only; they need a decision on whether a model-driven client may rename or merge merchants.
4. Payment-matching run tools and rules tools are untouched (X2e and the rules slice own them).

## Consequences

- `docs/mcp.md` tool sections stay generated from the registry; the coverage table is hand-written and must be updated when a route is added.
- The grant-parity test covers the new tools for every kind of token, including new `merchants:read` and `merchants:write` subjects.
