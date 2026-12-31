# First run

This walks through the main journey with a fresh install: sign in, connect a bank, record commitments, read the monthly view and review matches. It assumes you have [installed](/guide/install) Ledger.

## 1. Choose a key and a timezone

Ledger needs a database path, an application key (the key-encryption key) and a reporting timezone on first start. Create the key as a file only you can read:

```sh
umask 077
openssl rand -base64 32 > ledger.kek
export LEDGER_KEK_FILE="$PWD/ledger.kek"
export LEDGER_REPORTING_TIMEZONE=Europe/Vilnius   # an IANA name: due dates and months are classified in this zone
```

The administrator is created with the same key and database, so the next step creates it before the server starts. The server then listens on `127.0.0.1:8080` and keeps its data in `data/ledger.db`. Back the key up separately from the database: a backup without its key cannot be fully used ([backup and restore](/operators/backup-restore)). Every option is described in [configuration](/guide/configuration).

## 2. Create the first user and start the server

Create an administrator on the host (stop the server first if it is running: the command refuses while it holds the database). The password is read from standard input, never from a flag:

```sh
ledger auth set-password --create administrator alice
```

Then start the server:

```sh
ledger serve
```

and open <http://127.0.0.1:8080/>. See [sign in and two-factor](/guide/sign-in).

## 3. Connect a bank

Open **Bank connections** and choose **Connect a bank**. This needs an Enable Banking application, which you register yourself: [connect Enable Banking](/guide/enable-banking) covers both modes. Ledger never asks for your bank credentials; you authorise at your bank.

After consent, choose **Fetch accounts**. The imported accounts and transactions appear under [accounts and transactions](/guide/accounts-transactions), each with where it came from and when it was fetched.

## 4. Record commitments

Under **Commitments**, add what you owe regularly: a name, an amount with its currency and a schedule ([commitments](/guide/commitments)). Ledger builds the occurrences for each month from the schedule.

## 5. Read the month and the outlook

The [monthly view](/guide/monthly-view) shows each occurrence as paid, upcoming or overdue.

The [outlook](/guide/outlook) compares what is still due with the balances Ledger last fetched, and says when those balances are not fresh.

<Shot name="month-hero" full="month" alt="The monthly view for next month, grouped by salary: under each expected salary the payments that fall after it, among them an overdue hosting payment carried in with a planned date and a domain renewal recorded by hand, with the estimate of what stands after each group" />

## 6. Review matches and correct mistakes

Ledger matches imported payments to occurrences. It confirms only an exact, unambiguous match on its own; everything else waits in the review queue. [Payment matches and corrections](/guide/payment-matches) explains what each action does and how to undo it.

::: tip Try it without a bank
The screenshots on this site come from the repository's offline end-to-end harness: the real binary against a simulated bank with invented data. You can run the same thing locally; see the site's README in the repository.
:::

Next: [Connect a bank](/guide/enable-banking).
