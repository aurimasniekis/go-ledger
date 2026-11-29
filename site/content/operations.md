# Operations, metrics and health

How Ledger behaves when its data is old or something it depends on is down, and what to watch. The complete reference, with every key, endpoint and metric, is [docs/operations.md](https://github.com/aurimasniekis/go-ledger/blob/main/docs/operations.md).

## The principle: local data stays, external trouble is shown

Everything Ledger shows comes from its own SQLite database. Bank data, exchange rates, decision-provider suggestions and event publishing run in the background or on request, and a failure of any of them never deletes or hides what is stored. What changes is the label: stale, failed or disconnected, with the last success time. Commitments, manual payments, corrections and matches live only in the database, so they stay readable and editable through any outage.

## Freshness states

| State | Meaning |
| --- | --- |
| fresh | The last refresh succeeded within `banking.stale_after` (24 hours by default). |
| stale | The last success is older. Balances and transactions are still shown, with their age. |
| failed | The latest attempt failed; the data shown is from the last success. |
| reconnect_required | The bank consent ended or was withdrawn. Only you can fix it, by reconnecting. |
| disconnected | The connection is not active. No refresh will happen; its data stays. |
| never_refreshed | No refresh of the account has succeeded yet. |

The connections, monthly view and outlook screens show the same states. A stale or failed bank never fails readiness.

## Health, readiness and metrics

| Endpoint | Meaning |
| --- | --- |
| `GET /healthz` | Liveness: the process can answer. |
| `GET /readyz` | Readiness: 200, or 503 when the database check fails. The only check is the database; optional integrations never affect it. |
| `GET /metrics` | Prometheus text format. |

These are served on the **management listener** (`http.management_listen`, default `127.0.0.1:9090`). **It is unauthenticated by design: keep it on loopback or a private network, never on a public interface.** Point probes and scrapers at it. Setting it to an empty string serves the endpoints on the main listener instead.

## Limits and shutdown

Timeouts, retries, cooldowns and request limits are configurable and listed with their defaults in the [reference](https://github.com/aurimasniekis/go-ledger/blob/main/docs/operations.md). A refresh on request is refused for five minutes after the previous one finished (`429 refresh_cooldown`). On SIGTERM the server stops accepting connections and drains in-flight requests before exiting.

## One process per database

Run one Ledger process per database; an advisory lock enforces it on Unix. In-memory state (the last rate-run status, the matching-assist queue) is forgotten on restart; stored data and bank refresh history are not.
