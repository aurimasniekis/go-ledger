#!/usr/bin/env node
// Builds a demo database that keeps how people sign in and how Ledger is set
// up, and nothing of the financial data.
//
//   node demo/build.mjs build --ledger <ledger binary> --source <backup> --out <new database>
//   node demo/build.mjs check --source <backup> <database>
//
// The source must be a file written by "ledger backup"; a live database is
// refused. "build" asks the ledger binary for an empty database, so the result
// has that version's schema, and copies the tables tables.json lists as kept.
// It needs the deployment's key-encryption key (LEDGER_KEK_VALUE or
// LEDGER_KEK_FILE) to prove that the copied secrets can be read with it. It
// writes only <new database> and a working folder <new database>.partial
// beside it, and opens no network port.
//
// A build ignores Ctrl-C, SIGTERM and SIGHUP until it has finished or failed
// and removed its working folder; it takes seconds. A hard kill can leave the
// folder behind: the next build of the same <new database> removes it and says
// so, and names any other such folder beside it.
//
// "check" prints row counts per table. It fails when the database holds old
// data, or when the kept tables differ from the backup in any column. The only
// differences it accepts are new API tokens that are revoked and, for each
// --added-app <name>, a new bank application of that name with its key.
// Neither command prints a value from a database. Exit status: 0 done, 1 the
// check found something, 2 refused.

import { spawnSync } from 'node:child_process'
import { createDecipheriv, hkdfSync } from 'node:crypto'
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const tables = JSON.parse(readFileSync(new URL('tables.json', import.meta.url), 'utf8'))

// Bookkeeping of the database itself: left out, and not old data.
const BOOKKEEPING = ['schema_migrations', 'sqlite_sequence']
const SIDE_FILES = ['-wal', '-shm', '-journal']
const WORK_DB = 'ledger.db'

export class Refusal extends Error {}

const quote = (name) => '"' + name.replaceAll('"', '""') + '"'

function all(db, sql, ...args) {
  const statement = db.prepare(sql)
  statement.setReadBigInts(true)
  return statement.all(...args)
}

const tableNames = (db) => all(db, "SELECT name FROM sqlite_schema WHERE type = 'table'").map((r) => r.name)
const columns = (db, table) => all(db, 'SELECT name, pk FROM pragma_table_info(?) ORDER BY cid', table)
const rows = (db, table) => all(db, 'SELECT * FROM ' + quote(table))
const count = (db, table) => Number(all(db, 'SELECT count(*) AS n FROM ' + quote(table))[0].n)

// entry is what is at a path itself: unlike existsSync, it does not follow a
// symbolic link, so a link counts even when it leads nowhere.
const entry = (path) => lstatSync(path, { throwIfNoEntry: false })

// openReadOnly leaves no -wal or -shm file beside a database that Ledger has
// served and closed cleanly. With a -wal file present, its content counts.
// SQLite keeps that file beside the database itself, not beside a link to it.
function openReadOnly(path) {
  const real = realpathSync(path)
  const url = pathToFileURL(real)
  if (!existsSync(real + '-wal')) url.search = '?immutable=1'
  return new DatabaseSync(url, { readOnly: true })
}

// openSource opens a backup read-only. A live Ledger database is in
// write-ahead-log mode and a backup is not, which tells them apart even when
// the server is stopped.
function openSource(path) {
  let header
  try {
    path = realpathSync(path) // the side files are beside the database itself
    if (!statSync(path).isFile()) throw new Refusal('the source is not a file')
    header = Buffer.alloc(20)
    const fd = openSync(path, 'r')
    try {
      readSync(fd, header, 0, header.length, 0)
    } finally {
      closeSync(fd)
    }
  } catch (err) {
    if (err instanceof Refusal) throw err
    throw new Refusal('cannot read the source: ' + err.code)
  }
  if (header.toString('latin1', 0, 16) !== 'SQLite format 3\0') throw new Refusal('the source is not a database')
  if (header[18] !== 1 || header[19] !== 1 || SIDE_FILES.some((s) => existsSync(path + s))) {
    throw new Refusal('the source looks like a live database; give a file written by "ledger backup"')
  }
  const db = openReadOnly(path)
  if (all(db, 'PRAGMA quick_check')[0].quick_check !== 'ok') throw new Refusal('the source fails the database integrity check')
  return db
}

// sameSchema refuses two databases that were not made by the same Ledger
// version, or that hold a table tables.json does not list.
function sameSchema(source, other) {
  const migrations = (db) => {
    if (!tableNames(db).includes('schema_migrations')) throw new Refusal('not a Ledger database')
    return all(db, 'SELECT version, name, checksum FROM schema_migrations ORDER BY version')
  }
  const from = migrations(source)
  const to = migrations(other)
  const key = (list) => list.map((m) => m.version + ' ' + m.name + ' ' + m.checksum).join('\n')
  if (key(from) !== key(to)) {
    throw new Refusal('different database version: the source is at migration ' + (from.at(-1)?.version ?? 0) + ', the other database at ' + (to.at(-1)?.version ?? 0) + ' (or a migration differs)')
  }
  // tables.json may name tables that only a later Ledger version has.
  const listed = new Set([...tables.kept, ...tables.leftOut])
  const have = tableNames(source).sort()
  const unlisted = have.filter((t) => !listed.has(t))
  if (unlisted.length) throw new Refusal('tables.json lists these tables neither as kept nor as left out: ' + unlisted.join(', '))
  if (have.join() !== tableNames(other).sort().join()) throw new Refusal('the two databases do not hold the same tables')
  return { kept: tables.kept.filter((t) => have.includes(t)), leftOut: tables.leftOut.filter((t) => have.includes(t)) }
}

function readKey(env) {
  const value = env.LEDGER_KEK_VALUE ?? ''
  const path = env.LEDGER_KEK_FILE ?? ''
  if (value && path) throw new Refusal('set only one of LEDGER_KEK_VALUE and LEDGER_KEK_FILE')
  if (value) return { key: value, childEnv: { LEDGER_KEK_VALUE: value } }
  if (!path) throw new Refusal('the key-encryption key is missing: set LEDGER_KEK_VALUE or LEDGER_KEK_FILE')
  let key
  try {
    key = readFileSync(path, 'utf8').replace(/[\r\n]+$/, '')
  } catch (err) {
    throw new Refusal('cannot read LEDGER_KEK_FILE: ' + err.code)
  }
  if (!key) throw new Refusal('LEDGER_KEK_FILE is empty')
  return { key, childEnv: { LEDGER_KEK_FILE: resolve(path) } }
}

// opens reports whether a sealed value of Ledger ("v1." + base64url of nonce,
// ciphertext and tag; AES-256-GCM under an HKDF-SHA256 key) opens with the
// key. The plain value is discarded.
function opens(key, purpose, aad, sealed) {
  if (!sealed.startsWith('v1.')) return false
  const raw = Buffer.from(sealed.slice(3), 'base64url')
  if (raw.length < 28) return false
  const derived = Buffer.from(hkdfSync('sha256', key, '', purpose, 32))
  const decipher = createDecipheriv('aes-256-gcm', derived, raw.subarray(0, 12))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(raw.subarray(-16))
  try {
    decipher.update(raw.subarray(12, -16)).fill(0)
    decipher.final()
    return true
  } catch {
    return false
  }
}

function checkKey(source, key) {
  let total = 0
  let unreadable = 0
  const test = (purpose, aad, sealed) => {
    total++
    if (!opens(key, purpose, aad, sealed)) unreadable++
  }
  for (const r of all(source, 'SELECT user_id, secret FROM user_totp WHERE secret IS NOT NULL')) {
    test('ledger totp secret v1', 'totp:' + r.user_id, r.secret)
  }
  for (const r of all(source, 'SELECT owner_type, owner_key, secret_name, sealed FROM integration_secrets')) {
    test('ledger integration secret v1 ' + r.owner_type, [r.owner_type, r.owner_key, r.secret_name].join('|'), r.sealed)
  }
  if (unreadable) throw new Refusal(unreadable + ' of ' + total + ' stored secrets do not open with this key-encryption key')
  return total
}

// removeWork removes the working folder of a build. It holds sign-in data.
// Never through a symbolic link: a Ledger data folder holds files of the same
// names.
function removeWork(dir) {
  const found = entry(dir)
  if (!found) return
  if (!found.isDirectory()) throw new Refusal('the working folder ' + dir + ' is not a folder')
  const ours = ['', '.lock', ...SIDE_FILES].map((s) => WORK_DB + s)
  if (readdirSync(dir).some((f) => !ours.includes(f))) throw new Refusal('the working folder ' + dir + ' holds files this script did not write')
  for (const f of readdirSync(dir)) unlinkSync(join(dir, f))
  rmdirSync(dir)
}

// clearLeftovers removes the working folder a killed build of this target left,
// and names those of other targets in the same folder.
function clearLeftovers(target, warn) {
  const work = target + '.partial'
  if (entry(work)) {
    removeWork(work)
    warn('removed the working folder an interrupted build left: ' + work)
  }
  const dir = dirname(target)
  if (!existsSync(dir)) return
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const other = join(dir, item.name)
    if (item.isDirectory() && item.name.endsWith('.partial') && existsSync(join(other, WORK_DB))) {
      warn('an interrupted build left a working folder that holds sign-in data; remove it: ' + other)
    }
  }
}

// emptyDatabase has the ledger binary create the schema: a host command
// migrates the empty file it is given, without starting a server.
function emptyDatabase(ledger, dir, keyEnv, env) {
  const path = join(dir, WORK_DB)
  closeSync(openSync(path, 'wx', 0o600))
  const run = spawnSync(resolve(ledger), ['settings', 'show'], {
    cwd: dir,
    env: { PATH: env.PATH ?? '', HOME: dir, TMPDIR: dir, SQLITE_TMPDIR: dir, LEDGER_DATABASE_PATH: path, ...keyEnv },
    encoding: 'utf8',
    timeout: 60_000, // the build ignores signals, so it must not hang
  })
  if (run.error) throw new Refusal('cannot run the ledger binary: ' + run.error.code)
  if (run.status !== 0) throw new Refusal('the ledger binary could not make an empty database:\n' + run.stderr.trim())
  return path
}

function copyKept(source, target, kept) {
  target.exec('PRAGMA foreign_keys = OFF')
  target.exec('BEGIN')
  const copied = {}
  for (const table of kept) {
    const names = columns(source, table).map((c) => c.name)
    target.exec('DELETE FROM ' + quote(table))
    const insert = target.prepare('INSERT INTO ' + quote(table) + ' (' + names.map(quote).join(', ') + ') VALUES (' + names.map(() => '?').join(', ') + ')')
    const list = rows(source, table)
    for (const row of list) insert.run(...names.map((n) => row[n]))
    copied[table] = list.length
  }
  if (all(target, 'PRAGMA foreign_key_check').length) throw new Refusal('the copied rows break a foreign key')
  target.exec('COMMIT')
  return copied
}

// build writes the new database. It returns the number of rows copied per kept
// table and the number of sealed values the key was tested on.
export function build({ ledger, source, out, env = process.env, warn = (message) => console.error('demo/build: ' + message) }) {
  const target = resolve(out)
  // First, so that no refusal below leaves such a folder unmentioned.
  clearLeftovers(target, warn)
  const { key, childEnv } = readKey(env)
  if (SIDE_FILES.concat('').some((s) => entry(target + s))) throw new Refusal('the target already exists: ' + target)
  const from = openSource(source)
  const work = target + '.partial'
  try {
    mkdirSync(work, { mode: 0o700 })
    try {
      const path = emptyDatabase(ledger, work, childEnv, env)
      const to = new DatabaseSync(path)
      let copied
      let secretsTested
      try {
        const { kept } = sameSchema(from, to)
        secretsTested = checkKey(from, key)
        copied = copyKept(from, to, kept)
        // One self-contained file, like a backup.
        to.exec('PRAGMA journal_mode = DELETE')
      } finally {
        to.close()
      }
      try {
        linkSync(path, target) // unlike a rename, never replaces a file
      } catch (err) {
        throw new Refusal('cannot create the target: ' + err.code)
      }
      return { copied, secretsTested }
    } finally {
      removeWork(work)
    }
  } finally {
    from.close()
  }
}

const replacer = (_, v) => (typeof v === 'bigint' ? v.toString() : v)

// identity tells whether a row of one database is a row of the other: by its
// id where it has one, otherwise by every column.
function identity(db, table) {
  const pk = columns(db, table).filter((c) => c.pk > 0).map((c) => c.name)
  const by = pk.length === 1 && pk[0] === 'id' ? pk : null
  return (row) => JSON.stringify(by ? row.id : row, replacer)
}

// compare counts the backup's rows of a kept table that the database does not
// hold with every column equal, and the database's rows that the backup does
// not hold and that `allowed` does not accept.
function compare(from, db, table, allowed = () => false) {
  const key = (row) => JSON.stringify(row, replacer)
  const before = rows(from, table)
  const after = rows(db, table)
  const had = new Set(before.map(key))
  const have = new Set(after.map(key))
  const missing = before.filter((r) => !have.has(key(r))).length
  const unexpected = after.filter((r) => !had.has(key(r)) && !allowed(r)).length
  return { table, rows: after.length, missing, unexpected }
}

// additions says which new rows of the kept tables are expected after demo data
// was added: a revoked API token, and the named new bank applications with
// their keys.
function additions(from, db, apps) {
  const ids = (database, table) => new Set(all(database, 'SELECT id FROM ' + quote(table)).map((r) => r.id))
  const knownTokens = ids(from, 'api_tokens')
  const knownApps = ids(from, 'bank_applications')
  const added = new Set(
    all(db, 'SELECT id, name FROM bank_applications')
      .filter((r) => apps.includes(r.name) && !knownApps.has(r.id))
      .map((r) => r.id),
  )
  return {
    api_tokens: (r) => !knownTokens.has(r.id) && r.revoked_at !== null,
    bank_applications: (r) => added.has(r.id),
    integration_secrets: (r) => r.owner_type === 'bank_application' && added.has(r.owner_key),
  }
}

// check compares a database with the backup it was built from. It returns row
// counts only: per kept table how many of the backup's rows are missing or
// changed and how many rows are unexpected, per left out table how many rows of
// the backup are present.
export function check({ source, database, addedApps = [] }) {
  const from = openSource(source)
  let db
  try {
    if (!existsSync(database)) throw new Refusal('there is no database at ' + database)
    db = openReadOnly(database)
    const present = sameSchema(from, db)
    const allowed = additions(from, db, addedApps)
    const kept = present.kept.map((table) => compare(from, db, table, allowed[table]))
    const leftOut = present.leftOut.filter((t) => !BOOKKEEPING.includes(t)).map((table) => {
      const before = new Set(rows(from, table).map(identity(from, table)))
      const old = rows(db, table).map(identity(db, table)).filter((k) => before.has(k)).length
      return { table, rows: count(db, table), old }
    })
    const ok = kept.every((t) => t.missing === 0 && t.unexpected === 0) && leftOut.every((t) => t.old === 0)
    return { ok, kept, leftOut }
  } finally {
    db?.close()
    from.close()
  }
}

const USAGE = `usage: node demo/build.mjs build --ledger <ledger binary> --source <backup> --out <new database>
       node demo/build.mjs check --source <backup> [--added-app <name>]... <database>`

function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ledger: { type: 'string' }, source: { type: 'string' }, out: { type: 'string' }, 'added-app': { type: 'string', multiple: true } } })
  const [command, ...rest] = positionals
  if (command === 'build' && values.ledger && values.source && values.out && !values['added-app'] && rest.length === 0) {
    // With a listener, a signal waits for the synchronous build, and so for the
    // removal of the working folder, instead of ending the process.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {})
    const { copied, secretsTested } = build(values)
    for (const [table, n] of Object.entries(copied)) console.log('kept ' + table + ': ' + n)
    if (secretsTested === 0) console.log('the backup holds no sealed value, so the key-encryption key was NOT tested')
    console.log('built the new database')
    return 0
  }
  if (command === 'check' && values.source && !values.ledger && !values.out && rest.length === 1) {
    const result = check({ source: values.source, database: rest[0], addedApps: values['added-app'] })
    for (const t of result.kept) console.log('kept ' + t.table + ': ' + t.rows + ' rows, ' + t.missing + ' missing or changed, ' + t.unexpected + ' unexpected')
    for (const t of result.leftOut) console.log('left out ' + t.table + ': ' + t.rows + ' rows, ' + t.old + ' old')
    console.log(result.ok ? 'check passed' : 'check FAILED')
    return result.ok ? 0 : 1
  }
  console.error(USAGE)
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (err) {
    console.error('demo/build: ' + err.message)
    process.exitCode = 2
  }
}
