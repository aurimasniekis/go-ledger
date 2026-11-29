# ADR-0076: MCP merchant write tools (task P-MCP3)

Status: accepted

## Context

[ADR-0075](0075-mcp-coverage-audit.md) added the merchant reads and left the merchant writes open, asking whether a model-driven client may rename or merge merchants. The initial build covers every configurable object through MCP, so the writes are in scope.

## Decision

1. Added ten tools, each a typed call of an existing route ([ADR-0038](0038-mcp-server-core.md)) with the route's grant, `merchants:write` (administrator-only, because merchant names derive from bank counterparty text): `create_merchant`, `update_merchant` (display name, with `version`), `archive_merchant`, `unarchive_merchant`, `delete_merchant`, `add_merchant_alias`, `remove_merchant_alias`, `merge_merchants`, `set_transaction_merchant_decision` and `clear_transaction_merchant_decision`.
2. A merchant is a grouping label: none of the tools changes a bank fact, an amount or a payment state. The routes' audit entries (`merchant.*`) record every change, plus the usual `mcp.tool_called` entry.
3. Tools that remove or overwrite something carry the destructive annotation and say so in their descriptions: `merge_merchants` (cannot be undone), `delete_merchant`, `remove_merchant_alias` and `clear_transaction_merchant_decision`. Every description tells the client to act only on the person's instruction; the decision tool says never to decide from a similarity score.
4. Versions follow the routes: record changes take the record's `version` (`merge_merchants` takes the version of the record that stays); alias changes and transaction decisions are last-write-wins as the routes are.
5. No new route, grant or error code. `TestMCPHTTPGrantParity` covers the tools for every kind of token.

## Consequences

- The merchant row of the coverage table in `docs/mcp.md` is "covered"; the tool sections are generated from the registry.
- Same commit also tightens the `update_commitment` description (a currency change should come with the amount) and adds a negative-path test for the frequency switch.
