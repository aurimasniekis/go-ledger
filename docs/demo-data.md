# Demo data: replace the data with invented data, and go back

This page is for the person who runs a Ledger server in Docker and wants it to show invented data instead of what it
holds now. You build a **new database next to the live one**, check it, and swap it in with `ledger restore`. How
people sign in and how Ledger is set up are kept. The financial data is not. You can go back.

The scripts are in [`demo/`](../demo). They are not part of the Ledger binary or image, use only what Node.js 24
ships with (no npm packages), and why they live outside Ledger is in
[ADR-0115](decisions/0115-demo-data-outside-ledger.md). Restore itself is described in
[backup and restore](backup-restore.md). **Every name, bank, account and payment they create is invented. Never
connect the demo bank to real data.**

The commands were run with the published image `aurimasniekis/ledger:0.1.3` (database schema 44). Use the same
version to build as the server runs: the build refuses a different database version.

## What is kept and what is lost

The lists follow [`demo/tables.json`](../demo/tables.json), which names every table as kept or left out.

**Kept**, copied row for row from your backup:

| What | Tables |
|---|---|
| Users and passwords | `users`, `user_passwords` |
| Two-factor and recovery codes | `user_totp`, `user_recovery_codes` |
| Single sign-on links | `oidc_links` |
| API tokens | `api_tokens` |
| Stored settings and sealed secrets | `settings`, `setting_groups`, `integration_secrets` |
| Bank applications with their keys | `bank_applications` |
| AI consents and usage counts | `decision_consents`, `decision_usage` |
| Which account purposes count towards the balance | `account_purpose_settings` |

**Not in the new database** (all of it stays in your backup):

| What | Tables |
|---|---|
| Bank connections, accounts, balances, transactions, refresh history | `bank_connections`, `bank_accounts`, `bank_balance_snapshots`, `bank_transactions`, `bank_account_sync`, `bank_refresh_runs`, `bank_account_purposes`, `transaction_transfer_marks` |
| Commitments and their occurrences | `commitments`, `commitment_occurrences`, `commitment_occurrence_horizons`, `occurrence_status_overrides` |
| Payments, matches and matching rules | `manual_payments`, `manual_payment_replacements`, `payment_matches`, `payment_match_events`, `payment_match_rules`, `matching_rules`, `matching_rule_runs` |
| Delay plans | `deferral_plans`, `deferral_plan_events`, `deferral_plan_adjustments` |
| Categories, labels, buckets | `categories`, `category_assignments`, `labels`, `label_assignments`, `buckets`, `bucket_members` |
| Merchants | `merchants`, `merchant_aliases`, `merchant_enrichments`, `merchant_reviews` |
| Suggestions and alerts | `decision_suggestions`, `decision_suggestion_reversals`, `alerts` |
| The audit log (a new one starts) | `audit_log` |
| Open sessions, remembered browsers, unused recovery sign-in links: **everyone signs in again** | `sessions`, `device_cookies`, `recovery_sign_ins` |
| Cached exchange rates (fetched again) and unsent events | `fx_rates`, `outbox` |

Anything that refers to an old commitment, category or account by its ID, Terraform included, no longer finds it.
Settings given by the deployment (environment, files) are not part of the database and are not touched.

Two things must stay as they are:

- **The key-encryption key.** The copied secrets can be read only with the same key.
- **The reporting time zone.** The stored one is copied. Do not set `LEDGER_REPORTING_TIMEZONE` for the build, and
  do not change the server's value at the swap.

## Before you start

- A go-ledger checkout that has `demo/`.
- The two images on the server: `docker pull aurimasniekis/ledger:0.1.3` and `docker pull node:24-alpine`. After
  that, building and checking need no network.
- The key-encryption key in `LEDGER_KEK_VALUE`.
- The name of the Docker volume mounted at `/data` in your Ledger.
- Time for one quiet window: what is entered in Ledger after the backup is not in the new database.

Run everything from the folder that holds your Compose file, in one shell. Set these once:

```sh
export LEDGER_IMAGE=aurimasniekis/ledger:0.1.3
export NODE_IMAGE=node:24-alpine
export CHECKOUT=/srv/go-ledger          # your go-ledger checkout
export DATA_VOLUME=ledger-data          # the volume your Ledger mounts at /data
export BANK_VOLUME=ledger-demo-bank     # new: the demo bank's state
export WORK_VOLUME=ledger-demo-work     # new: where the database is built
export TOOLS=/srv/ledger-demo           # new: the scripts and the ledger binary
```

The image user of Ledger is `65532:65532`. If your Ledger runs as another user, use that one in every command
below and in the Compose file.

## 1. Disconnect the old banks (optional)

Disconnecting a bank under **Bank connections** ends its session at the bank provider. It is worth doing while the old
Ledger can still do it: the new database knows nothing about these connections, so it can never end them. A
connection that already asks to be reconnected can still be disconnected; Ledger counts a session that the provider no
longer knows as ended.

If a disconnect fails (the provider cannot be reached), Ledger changes nothing. You can skip it: a session that is
still open at the provider then stays until its consent ends. Nothing else depends on this step. With test (sandbox)
data only, skipping it puts no real account at risk.

## 2. Back up

```sh
docker compose exec -T ledger ledger backup --output /data/before-demo.db
docker compose cp ledger:/data/before-demo.db ./ledger-before-demo.db
```

The first command checks its own copy. The second takes a copy out of the volume: store it off the server, with the
same care as the database, and keep the key apart from it. From here until the swap, do not enter anything in Ledger.

## 3. Prepare the work area

The scripts and the Ledger binary go into one Node.js container. The Ledger image has no Node.js, and its binary is
static, so copy it out:

```sh
mkdir -p "$TOOLS"
cp -r "$CHECKOUT/demo" "$TOOLS/demo"
cid=$(docker create --network none "$LEDGER_IMAGE")
docker cp "$cid":/usr/local/bin/ledger "$TOOLS/ledger"
docker rm "$cid"
chmod -R a+rX "$TOOLS"                  # the container user must be able to read them

docker volume create "$WORK_VOLUME"
docker volume create "$BANK_VOLUME"
docker run --rm --network none --read-only --user 0:0 \
  -v "$DATA_VOLUME":/data:ro -v "$WORK_VOLUME":/work -v "$BANK_VOLUME":/bank "$NODE_IMAGE" \
  sh -c 'cp /data/before-demo.db /work/backup.db && chown -R 65532:65532 /work /bank && chmod 700 /work /bank'

demo_run() {
  docker run --rm --network none --read-only --tmpfs /tmp --user 65532:65532 \
    --cap-drop ALL --security-opt no-new-privileges -e LEDGER_KEK_VALUE \
    -v "$TOOLS/demo":/demo:ro -v "$TOOLS/ledger":/usr/local/bin/ledger:ro \
    -v "$WORK_VOLUME":/work -v "$BANK_VOLUME":/bank "$NODE_IMAGE" "$@"
}
```

With the key in a file instead, replace `-e LEDGER_KEK_VALUE` here and in step 6 with
`-v /path/to/kek:/run/kek:ro -e LEDGER_KEK_FILE=/run/kek`. The file must be readable by user 65532.

Prove that the backup restores, into a file that is then left alone:

```sh
demo_run env LEDGER_DATABASE_PATH=/work/proof.db ledger restore /work/backup.db
```

## 4. Build

```sh
demo_run node /demo/build.mjs build --ledger /usr/local/bin/ledger --source /work/backup.db --out /work/demo.db
demo_run node /demo/seed.mjs --ledger /usr/local/bin/ledger --bank-dir /bank --bank-port 8787 /work/demo.db
```

The first makes an empty database and copies the kept tables. The second starts its own Ledger and demo bank inside
the container, creates the demo through the API, checks it and revokes the token it used. The token belongs to the
first administrator by name; `--user <name>` picks another.

The demo database is now in SQLite's WAL mode, spread over more than one file. Make the single file to swap in with
`ledger backup`. Keep it outside `demo.db.partial`, the build's own working folder:

```sh
demo_run env LEDGER_DATABASE_PATH=/work/demo.db ledger backup --output /work/demo-ready.db
```

## 5. Check

```sh
demo_run node /demo/build.mjs check --source /work/backup.db --added-app demo-bank /work/demo-ready.db
```

Go on only when the seed ended with `check passed; the seed token is revoked` and this command ends with
`check passed` (exit status 0 for both). The check compares the kept tables with the backup column by column and
looks for any old row in the others.

**If any step fails, throw the new files away and build again.** Nothing is repaired, and the live database has not
been touched:

```sh
docker volume rm "$WORK_VOLUME" "$BANK_VOLUME"
rm -rf "$TOOLS"
```

(then start again at step 3). If the seed was killed with `SIGKILL`, it could not revoke its token. The token expires
after 30 minutes and is only in the database you are throwing away.

## 6. Swap

The demo bank must keep running beside Ledger, or balances turn stale and refreshes fail. Ledger accepts plain HTTP
only on the loopback address, so the two must share one network. **Do not attach the helper to Ledger's own
container** (`network_mode: service:ledger`): when Ledger restarts, the helper is left with no network. Give both a
third, tiny container that only owns the network.

Change your Compose file to this shape. Keep your own environment, ports and proxy settings; ports and network
aliases move from `ledger` to `ledger-net`.

```yaml
services:
  ledger-net:                              # owns the network and does nothing else
    image: node:24-alpine
    command: ["sleep", "infinity"]
    init: true
    user: "65532:65532"
    read_only: true
    ports: ["127.0.0.1:8080:8080"]
    networks: { default: { aliases: [ledger] } }
    restart: unless-stopped
  ledger:
    image: aurimasniekis/ledger:0.1.3
    network_mode: service:ledger-net
    depends_on: [ledger-net]
    environment:
      LEDGER_KEK_VALUE: ${LEDGER_KEK_VALUE:?}
      LEDGER_REPORTING_TIMEZONE: Europe/Vilnius      # keep the value you have
    volumes: ["data:/data"]
    restart: unless-stopped
  demo-bank:
    image: node:24-alpine
    network_mode: service:ledger-net
    depends_on: [ledger-net]
    user: "65532:65532"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    environment:
      DEMO_BANK_DIR: /bank                 # the volume the seed wrote
      DEMO_BANK_PORT: "8787"               # the port the seed was given
    volumes: ["${TOOLS:?}/demo:/demo:ro", "bank:/bank"]
    command: ["node", "/demo/bank.mjs"]
    restart: unless-stopped
volumes:
  data: { external: true, name: "${DATA_VOLUME:?}" }
  bank: { external: true, name: "${BANK_VOLUME:?}" }
```

The helper listens on `127.0.0.1` only, so nothing outside that shared network can reach it. It refuses ports 8080
and 9090, which Ledger uses. It writes only to its state folder. Keep `TOOLS`, `DATA_VOLUME` and `BANK_VOLUME`
set for later `docker compose` commands, for example in a `.env` file beside the Compose file.

Then stop Ledger, restore and start:

```sh
docker compose stop ledger
docker run --rm --network none --read-only --tmpfs /tmp --user 65532:65532 -e LEDGER_KEK_VALUE \
  -v "$DATA_VOLUME":/data -v "$WORK_VOLUME":/work:ro "$LEDGER_IMAGE" restore --force /work/demo-ready.db
docker compose up -d
```

The restore moves the old database aside as `/data/ledger.db.pre-restore-<time>` and does not delete it.

Restarting, stopping or recreating `ledger` or `demo-bank` needs nothing else. If `ledger-net` restarts **on its own**,
the other two keep its old network and Ledger cannot be reached: run `docker compose restart ledger demo-bank`. A
reboot of the whole host was not tried; check that Ledger answers and a refresh works after the first one.

## 7. After the swap

- Sign in again, with the same password and authenticator, or single sign-on.
- **Bank connections** shows *Demo Bank* and *Demo Bank UK* connected and *Demo Old Bank* disconnected: seven
  accounts, six in EUR and one in GBP. Refresh *Demo Bank*: it must succeed.
- **Four bills are overdue on the first day. This is intended.** *Demo water* is simply unpaid. *Demo phone* and *Demo
  gym* have payments waiting for your review (three of them: one late, two identical), and a bill waiting for review
  still counts as overdue. *Demo furniture instalment* is past its due date and has a delay plan. Early in a month, some
  of the four fall in the month before.
- Suggestions stay empty unless you switch an AI provider on.
- Bank applications you had before are still listed under settings, next to `demo-bank`. Delete them if you no
  longer want them.

Then remove the work area, which holds copies of sign-in data:

```sh
docker volume rm "$WORK_VOLUME"
```

Keep `$BANK_VOLUME` and `$TOOLS`: the running helper needs them. If the state file is lost, the demo connections
ask to be reconnected, which cannot be done from the browser; build again.

As time passes, the demo bank adds payments every month. The late phone bill adds one item to review each month, and
the single unpaid bills of the coming months run out after three. Building again with the same steps starts fresh.

## Going back

The old database is kept in two places until someone deletes them: `/data/before-demo.db` and
`/data/ledger.db.pre-restore-<time>` in the data volume, besides your copy off the server. Ledger never deletes
them. Keep them for as long as you may want to return.

```sh
docker compose stop ledger demo-bank
docker run --rm --network none --read-only --tmpfs /tmp --user 65532:65532 -e LEDGER_KEK_VALUE \
  -v "$DATA_VOLUME":/data "$LEDGER_IMAGE" restore --force /data/before-demo.db
docker compose up -d ledger
```

This is the database as it was at step 2. Everything entered in the demo is gone from the live database (it is in the
new `.pre-restore-<time>` file). A bank you disconnected in step 1 has to be connected again. To remove the demo
helper for good, put your old Compose file back, run `docker compose up -d --remove-orphans`, then
`docker volume rm "$BANK_VOLUME"` and `rm -rf "$TOOLS"`.
