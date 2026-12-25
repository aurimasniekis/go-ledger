# Backup, restore and upgrade recovery

Ledger keeps everything in one SQLite file (`database.path`, default `data/ledger.db`). This page is the operator procedure; the reasoning is in [ADR-0019](decisions/0019-backup-restore-and-instance-lock.md).

All commands read the same configuration as `ledger serve` (flags, `LEDGER_*` variables, config file, `.env`), so they find the same database.

## Back up

```sh
ledger backup                         # writes <database>.backup-<UTC time>.db
ledger backup --output /safe/place/ledger-2026-11-20.db
```

- The file is flushed to disk (`fsync`) and its directory synced before success is reported; a sync error fails the command.
- Safe while `ledger serve` is running: it copies one consistent snapshot (`VACUUM INTO`) and does not block writes.
- The file is created with `O_EXCL` and mode `0600`: an existing file is never overwritten, and the copy is owner-only whatever the umask.
- The copy is verified before the command reports success (`integrity_check`, `foreign_key_check`, migration ledger). A failed or unverifiable backup is deleted, not left behind.
- A backup holds the same financial data as the database. Store it somewhere with the same protection, and encrypt it before it leaves the machine: Ledger does not encrypt backups.
- Backups are not scheduled by Ledger: run `ledger backup` from cron or a systemd timer and copy the result off the machine.

## The key-encryption key

A backup holds Ledger's sealed secrets (the TOTP secrets of enrolled authenticators and the integration secrets written
through the settings API, such as an OIDC client secret), but **not** the key-encryption key (`kek.value` or `kek.file`)
they are sealed with. Restoring a backup on a host with a different key leaves them unreadable.

- Keep the key stored safely and apart from the backups: a backup with its key is as good as the plain secrets; a backup
  without its key cannot be fully used.
- After restoring on a host with another key, or after changing the key, run `ledger settings reseal --old-kek-file <file
  holding the previous key>` with `ledger serve` stopped, or write the integration secrets again through the API. An
  unreadable integration secret shows as `unreadable` in its settings group and does not stop startup
  ([settings.md](settings.md#secrets)).
- TOTP secrets are not resealed: users sign in with a recovery code and enrol again, or the host runs
  `ledger auth reset-2fa` ([auth.md](auth.md)).

## Automatic backup before a migration

When any ledger command that opens the database for writing (for example `ledger serve`, `ledger token`, `ledger auth` or `ledger oidc`) starts a binary whose migrations are newer than the database, it first writes `<database>.pre-vNNNN-<UTC time>.bak` (NNNN is the schema version being left, `<UTC time>` looks like `20261128T153000.123456789Z`; mode `0600`). The copy is taken while the migration holds the database's write lock, so it holds exactly version NNNN. If that backup fails, the migrations do not run and startup fails. A new database is not backed up (there is nothing to lose).

These files are never deleted automatically. Remove old ones with:

```sh
ledger backup prune --keep 3          # keeps the 3 newest .pre-v*.bak files; touches nothing else
```

## Restore

1. Stop `ledger serve`. Restore refuses to run while a Ledger process holds the instance lock.
2. Restore:

   ```sh
   ledger restore --force /path/to/backup.db     # flags first, then the file
   ```

   `ledger restore` needs the key-encryption key too: set `LEDGER_KEK_FILE` (or `LEDGER_KEK_VALUE`), or it exits 1 with `kek: required`.

   The backup is verified, copied to a private staging file next to the database and verified again. Only then is the current database moved aside to `<database>.pre-restore-<UTC time>` (with its `-wal`/`-shm` files, so stale WAL frames cannot be replayed into the restored data) and the copy renamed into place. Any `-wal`, `-shm` or `-journal` file next to the database path is moved aside too, even when there is no database file, so leftovers can never be replayed into the restored data or rolled back into it. When there was no database, those leftovers are reported separately as moved aside (no previous database is reported). If anything fails before that point the current database is untouched; if a move or the final rename fails afterwards, restore tries to put the previous files back and the error says what happened. If the restored database is in place but the sync of its directory fails, the error says the restore completed and the sync failed, and the moved-aside path is still printed. Without `--force` restore refuses to replace an existing database. The moved-aside database is never deleted by Ledger: delete it yourself once you are satisfied.
3. Start `ledger serve`. If the backup is from an older version, the pending migrations are applied (with an automatic pre-migration backup). A backup from a **newer** binary than the one you run is refused (`schema is newer than this binary`): use the newer binary.

A backup may have its own `-wal` file (a `.pre-restore-*` file that was a live database keeps its WAL next to it as `.pre-restore-*-wal`). Keep the two together: when `<backup>-wal` exists and is not empty, restore (and verification) copies both to a private temporary directory, lets SQLite replay the WAL there and restores that result, so data that was only in the WAL is not lost. The original files are never modified. The private copy is made in the database's directory when a backup is created or restored, and in the system temporary directory for a stand-alone verification. Only a missing or empty WAL selects the plain read-only open; any other error reading the WAL fails the verification rather than silently dropping its data.

What a restore does not do: it does not merge, it replaces the whole database. Anything written after the backup is gone from the active database (it stays in the moved-aside file). Data freshness after a restore is that of the backup: bank data shows its original "last updated" times and is refreshed by the next sync.

## Upgrade recovery

Upgrading means starting a newer binary on an existing database. Migrations only go forward (there are no down migrations), so recovery always means restoring a copy.

**Before upgrading:** run `ledger backup` yourself (the automatic pre-migration backup is a second line of defence, not a replacement) and keep the old binary.

**Key needed for restore.** `ledger restore` (and so every rollback below) needs the key-encryption key configured: set `LEDGER_KEK_FILE` (or `LEDGER_KEK_VALUE`) to the same key the server uses. Without it, the command exits 1 with `kek: required`.

**Migration 0043 (v0.1.3) needs temporary space.** It rebuilds the match history table by copying its rows, and SQLite writes that copy to the temporary directory. In one measurement by someone who ran the container, with 400,000 added history rows, about 70 MB was used in `/tmp`, which does not fit a 64 MB tmpfs. Give the temporary directory enough room before you upgrade from an earlier version. A failed migration is rolled back and the database stays at the previous version (see below).

**If startup fails with a migration error** (for example `migration 0005_...: ...`): each migration runs in its own transaction, so the failed one is rolled back and the database is still at the previous schema version and valid. The pre-migration backup is next to it. Options, in order:

1. Run the old binary again on the same database: it works, nothing was applied that it does not know.
2. If a *previous* migration of this upgrade already committed and you want the old binary back, it will refuse the database (`schema is newer than this binary`). Restore the pre-migration backup: `ledger restore --force <database>.pre-vNNNN-<time>.bak` (with the old binary), then start the old binary.
3. Report the migration error (it names the migration and the SQLite error; it contains no row data).

**If the upgrade succeeded but the new version misbehaves:** stop it, restore the pre-migration backup with the **old** binary, start the old binary. Data written since the upgrade is not in the backup; it stays in the `.pre-restore-*` file.

**Other startup refusals and what they mean:**

| Message | Meaning | Action |
|---|---|---|
| `schema is newer than this binary` | The database was migrated by a newer Ledger. | Use that newer binary, or restore an older backup. |
| `applied migration has changed` | A migration file differs from the one applied (modified build or database). | Use the matching binary; do not edit the database. |
| `applied migrations are out of order` | The migration ledger is not contiguous from 0001. | Restore a backup. |
| `database has tables but no schema_migrations` | Not a Ledger database. | Check `database.path`. |
| `another Ledger process is using this database` | Another `serve` or `restore` holds `<database>.lock`. | Stop it. The lock is released by the kernel when its process exits; a leftover `.lock` file is harmless. |

## Purge a bank connection's facts

Ledger keeps bank facts (accounts, balances, transactions) indefinitely; the only way to delete them is the explicit purge
of one connection ([ADR-0082](decisions/0082-explicit-purge-of-bank-facts.md)). A purge cannot be undone except by
restoring a backup. The steps below are for the host command; "In the web UI" and "Through the Management API" follow
them.

1. **Take a backup** and keep it somewhere safe: `ledger backup --output /safe/place/ledger-before-purge.db`. The purge
   also writes its own verified backup next to the database (`<database>.pre-purge-<UTC time>.db`, mode `0600`)
   unless you pass `--no-backup` (not recommended); like every backup it holds the bank data you are about to delete,
   so delete it yourself once you no longer need the way back.
2. **Disconnect** the connection while `ledger serve` runs (`ledger bank disconnect <connection-id>` or the web UI).
   This ends access at the bank while the bank application works. When it is turned off, removed or not working, Ledger
   cannot end the access: the disconnect says so, and you can end it at your bank. The purge refuses a connection that is not disconnected, and one with a refresh still
   running.
3. **Stop `ledger serve`**. The purge takes the instance lock and refuses while the server holds it.
4. **Dry run**: `ledger purge connection <connection-id>`. It changes nothing and prints, as counts:
   - what would be **deleted**: accounts, balance snapshots, transactions, refresh runs, and derived rows (merchant
     enrichment, categories and labels a rule or a model set, payment-match suggestions only automation touched);
   - which payment matches would be **kept with an evidence snapshot**: paid evidence (with how many were confirmed
     within a tolerance or replace a manual payment), other match history (reversed, rejected, confirmed but not
     counting), and suggestions you had acted on, which are closed as rejected; and how many occurrences they belong to;
   - which of **your decisions** on the purged facts would be **removed**: merchant decisions, categories and labels you
     set, accounts in your buckets, own-transfer marks, account purposes you chose;
   - what would **change**: pending decision suggestions become superseded, open alerts about the connection are
     resolved.

   Exit status 0 means it can be purged, 1 that it would be refused.
5. **Purge**: `ledger purge connection --confirm <connection-id> <connection-id>` (the id twice, on purpose). It writes
   the backup, then does everything in one transaction with the audit entry `bank_connection.purged`, which records
   the counts (never an account, a description or an amount).

**Paid history stays paid.** Every payment match on a purged transaction that is not a machine suggestion is kept,
detached from the transaction, with a minimal snapshot: the transaction's amount and currency, its booking date, the
provider, whether it counted as money moved, and "bank evidence purged on `<UTC date>`". The description, counterparty
and provider identifiers are not kept. The occurrence keeps its payment status; the monthly view, the outlook and the
match list show it as paid with the purged-evidence note. Such a match can no longer be unmatched, corrected or reversed.
Your merchant decisions, categories, labels and bucket memberships on the purged transactions and accounts are removed
with them. One account cannot be purged on its own, and there is no MCP tool or Terraform resource for this. After a purge the
outlook no longer shows the purged accounts' balances; commitments, occurrences, their payment status and manual
payments are unchanged, and the audit log keeps its entries. No Pulse event is published.

### In the web UI

An administrator can delete a disconnected bank while `ledger serve` runs. It is the same purge through the Management API,
with the same backup file:

1. Under **Bank connections**, disconnect the bank if it still is connected.
2. Under **Not connected**, open the bank's ⋯ menu and choose **Delete bank and data…**. The panel says what is deleted, what
   changes and what stays.
3. Type the bank's name, choose **Delete bank and data** and confirm your password (or sign in again at your identity provider,
   and then start again: nothing is deleted by coming back).
4. The result names the backup file. **It still holds the bank's data** until someone deletes it on the host.

If the panel says **Not confirmed**, the answer was lost and the bank may or may not be deleted: choose **Check now**. It
deletes nothing. If it says that this has to be done on the host, nothing was deleted; the panel shows the commands. A bank
whose application is turned off, removed or not working has to be disconnected first: choose **Disconnect** in the bank's ⋯
menu, then delete it. **Ledger does not end the access at your bank then**, and does not try again later. If it is still open, it ends on its end date
unless you end it at your bank. If you can turn the application on again, do that before you
disconnect, so that Ledger can end the access.

### Through the Management API

An administrator can purge while `ledger serve` runs ([ADR-0111](decisions/0111-purge-through-the-management-api.md)). It
is the same purge with the same results:

1. **Disconnect** the connection.
2. **Preview**: `GET /api/v1/bank-connections/{id}/purge-preview` returns the counts of the dry run and a `confirmation`.
   When the purge would be refused, `refusals` says why and `confirmation` is null.
3. **Purge**: `POST /api/v1/bank-connections/{id}/purge` with that `confirmation` and the connection's version
   (`If-Match` or `version`). If anything the preview covers has changed, it answers 409 `purge_preview_changed`: read a
   new preview. It needs a recent sign-in, or the root token of the root account.

The server always writes the backup first and names it in `backup_file`. It is next to the database, on the host. **It
still holds the bank data you just deleted: delete the file yourself once you no longer need the way back.** The server
log names the file too, in case the answer is lost. If the server is killed during a purge, the backup can be left next to
the database, possibly partial and with a `-journal` file. Those files can hold bank data: look for
`<database>.pre-purge-*`, check whether the connection is still there (a complete backup is the only way back if it is
not), and delete what you no longer need. On 503
`purge_backup_failed` or `dependency_unavailable` nothing was deleted. The second means the backup and the purge did not
fit in the time a request has (`http.write_timeout`): use the host command.

## File permissions

- `ledger serve` creates the database directory with mode `0700` and the database, lock file and backups with `0600`. SQLite gives the `-wal` and `-shm` files the database's mode.
- At startup, `ledger serve` logs a warning (`database file permissions`) for any database, WAL, lock, pre-migration backup, `ledger backup` output or `.pre-restore-*` file (and their WAL/SHM files) that group or others can access, and for a database directory that others can write to. It does not change modes itself. An existing file keeps its mode, so a database created by hand with a loose umask needs `chmod 600`.
- Mode bits are not meaningful on Windows; no check is made there (release targets are Linux and macOS).

## Limits

- One Ledger process per database, enforced with an advisory `flock` on `<database>.lock` on Unix. It stops Ledger processes only, not other programs, and is not checked on platforms without `flock`.
- `ledger backup` does not require stopping the server; `ledger restore` does.
- Restoring a backup taken on a network file system, or across file systems, is not tested; keep the backup and the database on local disks, or copy the backup locally first.
- External tools (Litestream and similar) were the rejected alternative in D17; nothing here prevents running one, but it is not tested or supported.
