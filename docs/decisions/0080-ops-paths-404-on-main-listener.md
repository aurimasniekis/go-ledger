# ADR-0080: Operational paths answer 404 on the main listener

Status: accepted

## Context

[ADR-0009](0009-metrics-and-health.md) puts `/metrics`, `/healthz` and `/readyz` on a separate management listener. The main listener's catch-all serves the web UI, and the UI answers any extension-less path with the single-page shell and status 200. A readiness probe or scraper aimed at the main port therefore always passed, even with the database gone.

## Decision

1. While `http.management_listen` is set, the main listener answers GET and HEAD for `/healthz`, `/readyz` and `/metrics` with 404 and the usual JSON error envelope, not the UI shell. Other methods and paths are unchanged.
2. The guard wraps the UI handler only; the API mux is untouched.
3. When `http.management_listen` is empty the three endpoints are served on the main listener as before, with the startup warning.
4. `docs/operations.md` tells operators to point probes and scrapers at `http.management_listen`.

## Consequences

- A misdirected probe fails loudly instead of passing silently.
- A UI route can never be named `/healthz`, `/readyz` or `/metrics` while the management listener is on.
