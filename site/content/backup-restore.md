# Backup and restore

Ledger keeps everything in one SQLite file. The full procedure, including upgrade recovery and purging a bank connection's facts, is [docs/backup-restore.md](https://github.com/aurimasniekis/go-ledger/blob/main/docs/backup-restore.md).

## Back up

```sh
ledger backup                                   # writes <database>.backup-<UTC time>.db
ledger backup --output /safe/place/ledger.db
```

- Safe while `ledger serve` runs: it copies one consistent snapshot without blocking writes.
- The file is created owner-only and never overwrites another; it is verified (`integrity_check`, `foreign_key_check`, migration ledger) before success is reported, and a failed backup is deleted.
- Ledger does **not** schedule or encrypt backups. Run the command from cron or a systemd timer, and encrypt the copy before it leaves the machine.

## Keep the key apart

A backup holds sealed secrets (TOTP secrets, integration secrets written through the settings API) but **not** the key-encryption key that seals them. Without the same key, a restored database leaves them unreadable. Store the key safely and separately; after restoring with a different key, run `ledger settings reseal --old-kek-file <previous key file>` with the server stopped, and users re-enrol two-factor with a recovery code.

## Restore

```sh
# stop ledger serve first
ledger restore --force /path/to/backup.db
```

The backup is verified and staged, the current database is moved aside (never deleted by Ledger), and the copy is renamed into place. A backup from a newer binary is refused. After a restore, data freshness is that of the backup; the next refresh brings it up to date.

## Before a migration

When a newer binary has migrations to apply, Ledger first writes `<database>.pre-vNNNN-<UTC time>.bak`. If that backup fails, the migrations do not run. Remove old ones with `ledger backup prune --keep 3`.
