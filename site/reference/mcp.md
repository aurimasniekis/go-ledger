# MCP server

Ledger serves the [Model Context Protocol](https://modelcontextprotocol.io) so an agent can read the monthly view and manage commitments with the same permissions as the Management API. The endpoint is enabled by default (`mcp.enabled: true`) but every call needs an API token; set `mcp.enabled: false` to remove it (it then answers 404).

## Connect

- **HTTP (streamable):** `POST /api/v1/mcp` on the main listener with `Authorization: Bearer <API token>`. The transport is stateless.
- **stdio**, for a local agent that starts a command: `ledger mcp stdio`. It calls a running Ledger with `LEDGER_URL` (default `http://127.0.0.1:8080`) and a token from `--token-file` or `LEDGER_TOKEN`.

```json
{ "mcpServers": { "ledger": { "command": "ledger", "args": ["mcp", "stdio"],
  "env": { "LEDGER_URL": "http://127.0.0.1:8080", "LEDGER_TOKEN": "<token>" } } } }
```

Prefer `--token-file` over a token in a configuration file other people can read.

## What a call can do

A tool runs one API operation **as the token**: same authentication, grants, validation and version checks. Create the token with the grants the agent needs and nothing more; revoking it stops the agent at its next request. Writes and destructive calls are audited. The tool list, with every input and output, is in the [MCP reference](https://github.com/aurimasniekis/go-ledger/blob/main/docs/mcp.md).
