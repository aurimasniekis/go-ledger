# ADR-0111: Deleting a disconnected bank and its stored data through the Management API

Status: accepted (2026-12-23). It carries out the operator's decision that a person can delete a bank with all its stored data in the web UI, with a strong warning (C-UI-CONN-1). This ADR is the server side; the page is a separate task. It amends [ADR-0082](0082-explicit-purge-of-bank-facts.md) point 1 ("a host command, not an API") and the `by` value of its point 7, and limitation (e) of [ADR-0040](0040-bank-connection-api-and-ui.md). Everything else in ADR-0082 holds: what is deleted, the evidence snapshots, the coverage test, one connection at a time.

## Context

ADR-0082 kept the purge on the host for two reasons: the instance lock keeps every refresh, matching run and request out, and "an online endpoint would put an irreversible bulk deletion behind a session or a token". The operator now wants it online, so both need another answer.

## Decision

1. **Two operations, one purge.** Both use the store's `PlanPurge` and `PurgeConnection` of ADR-0082, as the host command does. There is no second deletion path.
   - `GET /bank-connections/{id}/purge-preview` (`connections:read`) reports, as counts, what would be deleted, which of the person's decisions would be removed, which payment matches are kept with a snapshot, and what changes. It says whether the purge would be refused and why. It writes nothing and holds no account, description or amount.
   - `POST /bank-connections/{id}/purge` deletes. It takes the connection's version (If-Match or the body) and the preview's `confirmation`.
2. **The confirmation is the exact preview.** It is a SHA-256 over the connection and its version, every count, the ids of the accounts and transactions to delete, and the id and version of each payment match on them. It is computed again inside the purge's write transaction; if it differs the answer is 409 `purge_preview_changed` and nothing is written. So a match confirmed or corrected since the preview refuses the purge even when every count is the same. Replacing one category with another on a transaction does not change it: both previews say that one category is removed. A preview that would be refused has no confirmation.
3. **Refusals** are those of ADR-0082: 409 `connection_not_disconnected` and 409 `refresh_in_progress`. Disconnecting stays a separate step, because it ends the consent at the bank while the bank application works ([ADR-0040](0040-bank-connection-api-and-ui.md), point 7).
4. **A sensitive write.** The purge needs `connections:write` and passes the gate of [ADR-0066](0066-runtime-settings-foundation.md) point 19: a session needs a recent sign-in (and CSRF), a token must be the root token of the root account, and MCP is refused. An ordinary token with `connections:write` cannot purge. Together with point 2 this answers ADR-0082's objection: neither a session left open nor an ordinary token is enough, and nobody can delete without first reading what is deleted.
5. **Safe against a running import, without the instance lock.** The purge holds the refresh engine's own lock on the connection from its first check to its commit. A running refresh refuses the purge, also one older than the run lease; a refresh asked for meanwhile is refused. Everything else that writes about bank facts runs before or after the purge's single write transaction: before, it changes the preview and refuses the purge; after, it finds no transaction or account. Two writers had no such check. A model's answer about a transaction purged while the model was being asked would have left a suggestion about nothing: recording a suggestion now requires its transaction or account to exist. An alert detector pass that read the connection before it was disconnected can still record an open consent alert about it after the purge. That one gets no check: the alert holds no bank data beyond the connection's id and the consent's end date, and the next pass that can read the connections resolves it.
6. **Backup first, always.** The server writes a verified backup next to the database (`<database>.pre-purge-<UTC time>.db`, mode 0600) and purges only when that succeeded (503 `purge_backup_failed` otherwise). There is no way to skip it. The answer names the file without its directory. **The file still holds the deleted bank data** until someone with access to the host deletes it, and the page has to say so. A purge that did not happen removes its backup again. A purge that did happen is logged with the connection's id and the file's name, so the name is known even when the answer is lost.
7. **Bounded time.** Backup and purge must finish before the HTTP write timeout. When they cannot, everything is rolled back and the answer is 503 `dependency_unavailable`, which points to the host command. Nothing is deleted either when the caller goes away before the commit.
8. **Audit.** The same `bank_connection.purged` entry with the same counts. The actor is the person or the token, and `by` is `api` (the host command writes `host`).
9. **No accidental path from Terraform or MCP.**
   - **No `DELETE /bank-connections/{id}`.** Destroying a resource maps to DELETE, so a generated or generic client finds nothing to call. The purge is a POST that needs a value only a fresh preview gives.
   - **Terraform** gets no connection resource and no purge. Removing something from a configuration must never delete bank history. A provider run with the root token would still need code that reads a preview and confirms it; none is to be written.
   - **MCP** gets no tool, neither for the preview nor for the purge, and the gate refuses the purge for a request that comes through MCP.
   - A test fails when another purge route, a DELETE on a connection, or an MCP tool for it appears.
10. **The host command stays** as it was. It is the way for a database too large for point 7 and for a server that does not start. Its dry run now also lists the account purposes a purge removes, which it left out.

## Rejected

- **`DELETE` with a confirmation parameter**: point 9.
- **Repeating the connection id or the bank's name as the confirmation**, as on the host. It proves which bank is meant, not that the person saw what goes with it. The page can ask for the name on top.
- **A stored, expiring confirmation token.** It needs a table and a clock and says less: the fingerprint is valid exactly as long as what it describes.
- **Disconnecting and purging in one call**: a failure at the bank would leave a half-done deletion.
- **A background job.** A result the person has to come back for is worse for a deletion, and the host command covers the large case.

## Consequences

- An administrator can delete a disconnected bank while the server runs. Paid occurrences stay paid, and manual payments and commitments are not touched.
- The outlook loses the balances of the deleted accounts, as after a host purge.
- Each purge leaves a full copy of the database on the host's disk, and nothing deletes it automatically.
- Writes from elsewhere wait while the purge's transaction runs.
- Known limit: while another process (a SQLite shell, say) holds the database's write lock, the purge waits for the database's busy timeout, not for the deadline of point 7. With a short `http.write_timeout` the connection can then close before the answer, and the log shows a 500 instead of the 503. Nothing is deleted.
- A server killed during a purge can leave the backup behind, possibly partial and with a `-journal` file. Ledger does not remove these files ([backup-restore.md](../backup-restore.md)).
- No migration, no outbox event.

## Amendment (2026-12-24): the page

The web UI offers the deletion under Bank connections, in the ⋯ menu of a bank that is not connected. The server side above did not change.

1. **What was read is what is confirmed.** The page sends the `confirmation` and version of the preview on the screen, and reads a preview again only when the person asks or a refusal needs it. After 409 `purge_preview_changed` or `version_conflict` it shows the new preview, marks the counts that differ, empties the name and waits. It never confirms again by itself.
2. **The name on top.** The person types the bank's name; capital letters and spaces around it do not matter. An entry that never connected (no consent was ever granted and every count is zero) has nothing to lose, so it is deleted without the name and without the red warning.
3. **Three kinds of answer.** *Deleted* is a 200. *Not deleted* is a 4xx with a Ledger error code, and the two 503 of this route, `purge_backup_failed` and `dependency_unavailable`. On this route the second only comes from the deadline of point 7, before any commit, so the page can say that nothing was deleted and show the host command; a new cause for that code on this route would have to get another code. *Not known* is everything else: no answer, any other 5xx, and any answer without a Ledger code, such as one from a proxy. The page then says neither and offers a check that reads the preview: 404 means that the bank is gone. A bank that is still there may still be deleted by the first request, and the page says so. It keeps that for the bank for as long as the page lives, also over a sheet that is closed and opened again. Always, not only while an earlier request is unknown, a new request that is refused with 401, 403, 429, 422, `refresh_in_progress` or an unknown 409, or whose password check is cancelled, is said of that request only: none of these say that an earlier request has ended, so the page makes no claim about it. The refusals that the server gives under the deletion's lock (`purge_preview_changed`, `version_conflict`, `connection_not_disconnected`, `purge_backup_failed`, `dependency_unavailable`) do say so. 404 with nothing known about it says only that the bank is no longer in Ledger, and `refresh_in_progress`, which the server also gives while another deletion runs, only that Ledger is busy with the bank. A 200 that is not Ledger's is *not known*.
4. **Sent once.** A second press does nothing, the sheet cannot be closed while the request runs, leaving the page asks first (while the password is asked for nothing runs: leaving then gives the question up), a session that ends meanwhile keeps the page and says that the result is not known, and a deletion is never kept for when the network returns.
5. **Nothing old stays.** After a deletion, and after an answer that was lost, the page drops what it had read about banks, balances, transactions, months and matches.
6. **The password question names the bank** and that the deletion starts on confirming. With single sign-on only, the person comes back from the provider and starts again.

Known limits: a bank whose application is turned off, removed or not working still counts as connected until it is disconnected. The web UI, `ledger bank disconnect` and the API can disconnect it, and then it can be deleted. None of them ends the access at the bank then, and Ledger does not try again later; the page and the CLI say so, and the answer and the audit entry carry `session_not_ended: true` ([ADR-0040](0040-bank-connection-api-and-ui.md), point 7). After a lost answer the page cannot name the backup file or give the counts; the server log and the audit entry have them.
