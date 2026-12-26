# API and OpenAPI

Everything the web UI does goes through the **Management API**, which is also the way to automate Ledger. It covers every configurable object, with stable identifiers, structured errors, cursor pagination and filtering.

## The OpenAPI description

A running Ledger serves its own description of the API, matching the version you run:

- `GET /api/v1/openapi.json`
- `GET /api/v1/openapi.yaml`

The same file is in the repository: [internal/httpapi/openapi.yaml](https://github.com/aurimasniekis/go-ledger/blob/main/internal/httpapi/openapi.yaml). Every route registered under `/api/v1` is documented in it, and tests fail when they differ. Paste it into any OpenAPI viewer or generator.

## Conventions

- **Authentication.** A session cookie (with a CSRF header on writes) for the web UI, or `Authorization: Bearer <token>` for automation. Each operation needs a grant, for example `commitments:read`.
- **Lists** return `{"items": [...], "next_cursor": "<opaque>" | null}`. `limit` is 1 to 200 (default 50); pass `cursor` from the previous page. A cursor is refused when the filters change mid-walk.
- **Errors** are structured, with a stable machine-readable `code`.
- **Concurrent edits.** Changes use ETag and `If-Match`; a stale write is refused with `409` and the current version. A version does not start again when a record is removed and made again.
- **Money** is an exact decimal string with its currency, never a number.

## From the command line

Most of the API is also a CLI against a running server with a token, for example `ledger commitments list`; `ledger <command> help` lists the verbs.

Related: [Terraform provider](/reference/terraform) and [MCP server](/reference/mcp) are built on the same API. Design: [ADR-0011](https://github.com/aurimasniekis/go-ledger/blob/main/docs/decisions/0011-api-conventions-and-openapi.md).
