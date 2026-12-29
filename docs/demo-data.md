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
| Budgets, contracts and proposed commitments | `budgets`, `budget_amounts`, `commitment_contracts`, `commitment_contract_amounts`, `commitment_proposals`, `commitment_proposal_transactions` |
| Transaction details, fees and logos | `transaction_details`, `transaction_fee_links`, `merchant_logos` |
| Sorting rules, runs and the assistant | `sorting_rules`, `sorting_rule_labels`, `sorting_runs`, `sorting_changes`, `sorting_created`, `assistant_consents`, `assistant_sessions`, `assistant_answers` |
| Background job runs | `job_runs`, `job_run_lines` |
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

Check these before you change anything. All of them only read:

```sh
c=$(docker compose ps -q ledger)
docker inspect -f 'user={{.Config.User}}{{range .Mounts}} | {{.Type}} {{.Name}} {{.Source}} -> {{.Destination}}{{end}}' "$c"
docker inspect -f '{{json .Config.Entrypoint}} {{json .Config.Cmd}} {{.Config.WorkingDir}}' "$c"
docker inspect -f '{{json .NetworkSettings.Networks}} {{json .HostConfig.PortBindings}}{{range $k, $v := .Config.Labels}} {{$k}}{{end}}' "$c"
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" | cut -d= -f1 | grep '^LEDGER_KEK' || echo 'no key variable'
docker ps --format '{{.Names}} {{.Image}}'
if [ -f .env ]; then grep -nvE '^(#.*|[A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9_./:@,+=-]*)?$' .env | cut -d: -f1; fi
```

- **User and data volume.** The commands below assume user `65532:65532` and a volume mounted at `/data`. If your
  Ledger runs as another user, use that one everywhere. For a bind mount, `DATA_VOLUME` is the folder's absolute path.
- **How your proxy reaches Ledger** (service name, container name, label, networks). Step 6 changes none of it.
- **Whether something updates images automatically.** Exclude `ledger` from it before the swap.
- **Whether the key is a variable or a file** (`LEDGER_KEK_VALUE` or `LEDGER_KEK_FILE`). For a file, see step 3.
- **Whether `.env` holds plain `NAME=value` lines.** The last command prints the numbers of other lines. Going back
  from a new shell loads that file into the shell, which only works when it prints nothing.
- **The image's own entrypoint and command** (`ledger`, `serve`, in `/home/nonroot`). Note any flags you added.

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

Put `DATA_VOLUME`, `BANK_VOLUME` and `TOOLS` in the `.env` file beside your Compose file too: `docker compose` reads
it there. It does not set them for the `docker run` commands, so **in a new shell export all of these again**, and the
key, before you run anything. Do not type the key on a command line, where it stays in the shell history:
`read -rs LEDGER_KEK_VALUE; export LEDGER_KEK_VALUE`.

## 1. Disconnect the old banks (optional)

Disconnecting a bank under **Bank connections** ends its session at the bank provider, while its bank application works (otherwise the page says that it did not). It is worth doing while the old
Ledger can still do it: the new database knows nothing about these connections, so it can never end them. A
connection that already asks to be reconnected can still be disconnected; Ledger counts a session that the provider no
longer knows as ended.

If a disconnect fails (the provider cannot be reached), Ledger changes nothing. You can skip it: a session that is
still open at the provider then stays until its consent ends. Nothing else depends on this step. With test (sandbox)
data only, skipping it puts no real account at risk.

## 2. Back up

```sh
docker compose exec -T ledger ledger backup --output /data/before-demo.db &&
docker compose cp ledger:/data/before-demo.db ./ledger-before-demo.db
```

The first command checks its own copy. The second takes a copy out of the volume: store it off the server, with the
same care as the database, and keep the key apart from it. From here until the swap, do not enter anything in Ledger.
`ledger backup` never overwrites: if `/data/before-demo.db` exists, the first command fails and nothing is copied.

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

With the key in a file instead, replace `-e LEDGER_KEK_VALUE` here, in step 6 and under [Going back](#going-back)
with `-v /path/to/kek:/run/kek:ro -e LEDGER_KEK_FILE=/run/kek`, and drop `"${LEDGER_KEK_VALUE:?}"` from the check
lines there. The file must be readable by user 65532. Your Compose file keeps the way it already passes the key.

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

**If any step up to here fails, throw the new files away and build again.** Nothing is repaired, and the live database
has not been touched. **Never run this command once the demo is live:** it deletes what the running demo bank
uses.

```sh
docker volume rm -f "$WORK_VOLUME" "$BANK_VOLUME" && rm -rf "$TOOLS"
```

(then start again at step 3). If the seed was killed with `SIGKILL`, it could not revoke its token. The token expires
after 30 minutes and is only in the database you are throwing away.

## 6. Swap

The demo bank must keep running beside Ledger, or balances turn stale and refreshes fail. Ledger accepts plain HTTP
only on the loopback address, so **the demo bank runs inside the `ledger` container**. Ports, networks, aliases,
labels and your proxy stay as they are.

Keep a copy of your Compose file first; going back needs it. If yours is not `compose.yaml`, use its name here and
under [Going back](#going-back).

```sh
test -e compose.before-demo.yaml || cp compose.yaml compose.before-demo.yaml
```

In the `ledger` service, set what is shown here and keep the rest:

```yaml
services:
  ledger:
    image: node:24-alpine                  # was aurimasniekis/ledger:0.1.3; the same binary is mounted below
    init: true
    expose: ["8080"]                       # missing in the Node image; label proxies need it
    user: "65532:65532"
    working_dir: /home/nonroot             # as in the Ledger image
    read_only: true
    tmpfs: ["/tmp"]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    command: ["sh", "-c", "while :; do env -u LEDGER_KEK_VALUE node /demo/bank.mjs; sleep 2; done & exec ledger serve"]
    restart: unless-stopped
    environment:                           # add these four to the ones you have
      LEDGER_DATABASE_PATH: /data/ledger.db
      LEDGER_HTTP_LISTEN: ":8080"
      DEMO_BANK_DIR: /bank                 # the volume the seed wrote
      DEMO_BANK_PORT: "8787"               # the port the seed was given
    volumes:                               # add the last three to the ones you have
      - data:/data
      - bank:/bank
      - ${TOOLS:?}/demo:/demo:ro
      - ${TOOLS:?}/ledger:/usr/local/bin/ledger:ro
volumes:                                   # add bank to the ones you have
  bank: { external: true, name: "${BANK_VOLUME:?}" }
```

Flags you had added to Ledger's command go after `exec ledger serve`, and an `entrypoint:` line goes away.

What this costs while the demo runs:

- **A new Ledger image tag does not upgrade Ledger.** The binary comes from `$TOOLS/ledger`. To upgrade, copy the
  binary out of the new image as in step 3.
- **Node.js and a shell are in the same container as Ledger**, and the demo bank runs as Ledger's user, so it could
  read the database and the key. Taking the key variable out of its environment does not isolate it.

The demo bank listens on `127.0.0.1` only, so nothing outside the container can reach it. It refuses ports 8080 and
9090, which Ledger uses, and writes only to its state folder.

Then stop Ledger, restore and start:

```sh
: "${DATA_VOLUME:?}" "${WORK_VOLUME:?}" "${LEDGER_IMAGE:?}" "${LEDGER_KEK_VALUE:?}" &&
docker compose stop ledger &&
docker run --rm --network none --read-only --tmpfs /tmp --user 65532:65532 -e LEDGER_KEK_VALUE \
  -v "$DATA_VOLUME":/data -v "$WORK_VOLUME":/work:ro "$LEDGER_IMAGE" restore --force /work/demo-ready.db &&
docker compose up -d
```

The restore moves the old database aside as `/data/ledger.db.pre-restore-<time>` and does not delete it. If the
restore fails, Ledger stays stopped with its data unchanged: `docker compose start ledger` starts it as it was.

A restart, a crash of Ledger or of the demo bank, a recreate, `docker compose restart` and stop and start need nothing
else, and neither did a reboot of the Docker host (tried on a Docker host running in a container, not on a machine).
After any of them, check that Ledger answers and that a refresh of *Demo Bank* works.

## 7. After the swap

- Sign in again, with the same password and authenticator, or single sign-on.
- **Bank connections** shows *Demo Bank* and *Demo Bank UK* connected and *Demo Old Bank* disconnected: seven
  accounts, six in EUR and one in GBP. Refresh *Demo Bank*: it must succeed. Within five
  minutes of the build or of another refresh, Ledger answers that it was refreshed a moment ago: wait and try again.
- **Every page shows "Reconnect needed · 1 of 3 banks", and the EUR balance says "Disconnected". This is intended:**
  *Demo Old Bank* is disconnected on purpose and cannot be reconnected. It is not a failed swap.
- **The screens show five overdue bills on the first day. This is intended.** *Demo water* is simply unpaid. *Demo
  phone* and *Demo gym* have payments waiting for your review (three of them: one late, two identical), and a bill
  waiting for review still counts as overdue. *Demo furniture instalment* is past its due date and has a delay plan.
  *Demo dentist* is partly paid. The build's check says `overdue: … 4` because it counts the dentist bill as partly
  paid.
- The number depends on the build day. Built on the 11th to 14th there are six, because that month's phone bill is not
  paid until the 15th; built on the 10th, that bill also shows as due that day. Early in a month, some of the overdue
  bills fall in the month before. The banks, accounts, 18 commitments and three payments to review do not depend on it.
- Payments to and from the regular payees have a category, and the commitments have the kind that fits them
  (subscription, server, domain, debt repayment or service). Transfers between the demo's own accounts have no
  category. Payments the demo bank adds after the build have none either: Ledger has no rule that gives a
  payment one, so they show "—" until you choose.
- The salary arrives on the 1st of each month.
- Suggestions stay empty unless you switch an AI provider on.
- Bank applications you had before are still listed under settings, next to `demo-bank`. Delete them if you no
  longer want them.

Then remove the work area, which holds copies of sign-in data:

```sh
docker volume rm "$WORK_VOLUME"
```

Keep `$BANK_VOLUME` and `$TOOLS`: the running demo needs them. If the state file is lost, the demo connections
ask to be reconnected, which cannot be done from the browser; build again.

### Scheduled backups

A scheduled `ledger backup` keeps working while the demo runs (not during the swap). **From the first run on it saves
the demo.** Keep the copy of `before-demo.db` off the server and outside any rotation, or the rotation deletes the
last real backup.

### Building again

**Do not put a newer `demo/` folder under a running demo.** The demo bank would report its payments with other dates
and texts than the ones Ledger has imported. To move to a newer one, build again as below.

As time passes, the demo bank adds payments every month. The late phone bill adds one item to review each month, and
the single unpaid bills of the coming months run out after three. To start fresh, do not reuse anything: in step 2 take
the backup under a **new name** (`before-demo-2.db`, also in step 3), and set a **new** `BANK_VOLUME`, `WORK_VOLUME`
and `TOOLS`, in the shell and in `.env`. Then run steps 2 to 6 with them; the Compose file needs no change. Keep
`compose.before-demo.yaml` and `before-demo.db` as they are: going back uses them. Afterwards remove the previous
bank volume and tools folder.

## Going back

The old database is kept in two places until someone deletes them: `/data/before-demo.db` and
`/data/ledger.db.pre-restore-<time>` in the data volume, besides your copy off the server. Ledger never deletes
them. Keep them for as long as you may want to return.

In a new shell, export the variables of [Before you start](#before-you-start) and the key again first: `.env` serves
`docker compose`, not `docker run`, which would fail on an empty volume name after Ledger has been stopped. With a
`.env` of plain `NAME=value` lines, `set -a; . ./.env; set +a` loads what is in it.

```sh
: "${DATA_VOLUME:?}" "${BANK_VOLUME:?}" "${TOOLS:?}" "${LEDGER_KEK_VALUE:?}" &&
docker compose stop ledger &&
docker run --rm --network none --read-only --tmpfs /tmp --user 65532:65532 -e LEDGER_KEK_VALUE \
  -v "$DATA_VOLUME":/data aurimasniekis/ledger:0.1.3 restore --force /data/before-demo.db &&
cp compose.before-demo.yaml compose.yaml &&
docker compose up -d
```

This is the database as it was at step 2. Everything entered in the demo is gone from the live database (it is in the
new `.pre-restore-<time>` file). A bank you disconnected in step 1 has to be connected again.

When Ledger answers, remove the demo bank's state and tools:

```sh
docker volume rm "$BANK_VOLUME" && rm -rf "$TOOLS"
```

The copies of the old database hold sign-in data and old financial data. Delete them only when you will never want to
go back to them; **this cannot be undone**:

```sh
docker run --rm --network none --read-only --user 65532:65532 -v "$DATA_VOLUME":/data node:24-alpine \
  sh -c 'rm -f /data/before-demo*.db /data/ledger.db.pre-restore-*' &&
rm -f ledger-before-demo*.db
```

Delete your other copies of `ledger-before-demo.db` then too.
