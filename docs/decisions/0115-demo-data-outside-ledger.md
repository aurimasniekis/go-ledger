# ADR-0115: Demo data is built outside Ledger and swapped in with restore

Status: Accepted (2026-12-23)

## Context

A person who runs Ledger may want it to show believable invented data for a while, without losing how they sign in,
and to go back afterwards. Ledger has no "delete everything", a purge keeps paid history, and a past bill recorded
today shows as "not recorded", not "overdue".

## Decision

1. Demo data is not a Ledger feature. There is no demo mode, no fake bank provider and no demo endpoint in the binary
   or the image.
2. Three scripts in `demo/`, using only what Node.js ships with, do the work: a demo bank that answers like the parts of
   the Enable Banking API Ledger calls; a build that makes an empty database with the server's own `ledger` binary and
   copies only the tables that `demo/tables.json` lists as kept; and a seed that creates the demo through the
   Management API of a Ledger it starts itself.
3. The new database is built beside the live one, checked, and swapped in with `ledger restore`. Going back is another
   restore. The procedure is [docs/demo-data.md](../demo-data.md).
4. The demo bank stays running in Ledger's own container, as an ordinary bank application stored in that one database.
   The container then runs a Node.js image with the unchanged Ledger binary mounted into it.

## Why

- A fake bank inside Ledger would ship in every production build of a finance app, where invented balances could be
  mistaken for real ones.
- Seeding the live database would mix invented and old data, and cannot remove the old.
- An empty database set up by hand loses the account, two-factor authentication, single sign-on link, settings and tokens.
- Without a running bank, balances turn stale after a day and no new payment arrives.
- The provider's own sandbox was not tried: its data is not ours to control.

## Consequences

- The scripts write two things past the API: the build copies rows between databases, and the seed moves the creation
  date of the demo commitments back, only in the database being built. Both depend on the schema. A test fails when a
  new table is not listed in `demo/tables.json`, and the build refuses a database version other than its source's.
- Running it needs Node.js 24 next to the Ledger binary, which the Ledger image does not have.
- The person running it must change how Ledger's container is run: a second process, Node.js and a shell are in it, and
  the demo bank can read what Ledger can. A new Ledger image tag does not upgrade Ledger while the demo runs.
- A separate container that shares Ledger's network was tried and rejected: it was left without a network, or stopped
  Ledger from starting again, after ordinary restarts.
- The demo goes stale in places: one payment to review is added each month, and the unpaid bills of the coming months
  run out after three. Building again starts fresh.
