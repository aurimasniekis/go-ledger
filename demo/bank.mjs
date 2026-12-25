// Demo bank: a small helper for a demo installation of Ledger. It answers like the parts of the
// Enable Banking API that Ledger calls, with the invented accounts of bank-data.json. It is not part of
// the Ledger binary or image, and it must never be used with real data: it accepts any token: the signature is not checked.
//
// Everything it serves follows from the build day (the day of its first start, kept in the state file)
// and today's UTC date, so the same day always gives the same data.
//
//   DEMO_BANK_DIR=<writable folder> node demo/bank.mjs
//
//   DEMO_BANK_DIR    required: where bank-state.json is kept (build day and bank sessions)
//   DEMO_BANK_PORT   port on 127.0.0.1 (default 8787)
//   DEMO_BANK_TODAY  YYYY-MM-DD to use instead of today, to try out later days

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const data = JSON.parse(readFileSync(new URL('./bank-data.json', import.meta.url), 'utf8'));
export const accounts = data.banks.flatMap((bank) => bank.accounts.map((account) => ({ ...account, bank: bank.name })));

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const RESERVED_PORTS = [8080, 9090];
const PENDING_DAYS = 4; // a card payment is pending on its day and the three after it
const MAX_BODY = 64 * 1024;

// ---- money: whole cents only

export function cents(amount) {
  const m = /^(-?)(\d+)\.(\d\d)$/.exec(amount);
  if (!m) throw new Error(`not an amount with two decimals: ${amount}`);
  const value = Number(m[2]) * 100 + Number(m[3]);
  return m[1] ? -value : value;
}

export function decimal(value) {
  const abs = Math.abs(value);
  return `${value < 0 ? '-' : ''}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// ---- dates: "YYYY-MM-DD" strings in UTC

export function isDate(s) {
  return /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
}

export function addDays(date, days) {
  return new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);
}

// dayOfMonth is the given day in the month "months" after date's month, clamped to that month's length.
export function dayOfMonth(date, months, day) {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7)) - 1 + months;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}

// ---- payments

// payments lists every payment of every account from the start of the history up to today.
export function payments(build, today) {
  const start = addDays(build, -data.historyDays);
  const out = [];
  const add = (account, id, date, amount, party, extra = {}) => {
    if (date < start || date > today) return;
    const pending = extra.card === true && date > addDays(today, -PENDING_DAYS);
    // The bank's own wording of the payment, with its day or month where it has one.
    const text = extra.text.replace('{date}', date.split('-').reverse().join('.')).replace('{month}', `${date.slice(5, 7)}/${date.slice(0, 4)}`);
    out.push({ ref: `${account}:${id}:${date}${extra.copy ? `:${extra.copy}` : ''}`, account, date, amount, party, text, pending });
  };
  const months = (Number(today.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(start.slice(5, 7));
  // One month earlier too: a late payment can fall into the first month of the history.
  for (let m = -1; m <= months; m++) {
    const on = (day) => dayOfMonth(start, m, day);
    for (const b of data.bills) {
      const p = b.payment;
      if (!p || p.daysBeforeBuild !== undefined) continue;
      if (p.yearlyFromMonth !== undefined) {
        const first = dayOfMonth(build, p.yearlyFromMonth, 1);
        const gap = (Number(on(1).slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(on(1).slice(5, 7)) - Number(first.slice(5, 7));
        if (gap % 12 !== 0) continue;
      }
      add(p.account, b.id, addDays(on(b.day), p.lagDays ?? 0), -cents(b.amount), p.to, { text: p.text });
    }
    for (const i of data.income) add(i.account, i.id, on(i.day), cents(i.amount), i.from, { text: i.text });
    for (const s of data.spending) add(s.account, s.id, on(s.day), -cents(s.amount), s.to, { card: s.card, text: s.text });
    for (const t of data.transfers) {
      const name = (id) => accounts.find((a) => a.id === id).name;
      add(t.from, t.id, on(t.day), -cents(t.amount), name(t.to), { text: t.text });
      add(t.to, t.id, on(t.day), cents(t.amount), name(t.from), { text: t.text });
    }
  }
  for (const b of data.bills) {
    const p = b.payment;
    if (p?.daysBeforeBuild === undefined) continue;
    for (let copy = 1; copy <= p.copies; copy++) add(p.account, b.id, addDays(build, -p.daysBeforeBuild), -cents(b.amount), p.to, { copy, text: p.text });
  }
  return out.sort((a, b) => (a.date + a.ref < b.date + b.ref ? -1 : 1));
}

// balance is the booked balance in cents: the opening balance and every booked payment so far.
export function balance(account, list) {
  return list.filter((p) => p.account === account.id && !p.pending).reduce((sum, p) => sum + p.amount, cents(account.opening));
}

function wireTransaction(p, currency) {
  const out = p.amount < 0;
  return {
    entry_reference: p.ref,
    transaction_amount: { currency, amount: decimal(Math.abs(p.amount)) },
    credit_debit_indicator: out ? 'DBIT' : 'CRDT',
    status: p.pending ? 'PDNG' : 'BOOK',
    booking_date: p.date,
    value_date: p.date,
    [out ? 'creditor' : 'debtor']: { name: p.party },
    remittance_information: [p.text],
  };
}

// ---- state

// openState reads the state file, or creates it with today as the build day. An unreadable file is an
// error: starting over would silently end every bank session and move the data.
export function openState(dir, today) {
  const file = join(dir, 'bank-state.json');
  const save = (state) => {
    writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  mkdirSync(dir, { recursive: true });
  let state;
  try {
    state = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error('the state file cannot be read', { cause: err });
    state = { build: today, sessions: {} };
    save(state);
  }
  if (!isDate(state.build) || typeof state.sessions !== 'object' || state.sessions === null) throw new Error('the state file is not valid');
  return { state, save: () => save(state) };
}

// ---- HTTP

class Refusal extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const accountResource = (session, a) => ({
  account_id: { iban: a.iban },
  details: a.name,
  product: a.name,
  currency: a.currency,
  cash_account_type: a.type,
  uid: `${session}.${a.id}`,
  identification_hash: `demo-${a.id}`,
});

// today decides the data; now (in milliseconds) decides when a consent has ended.
export function createBank({ dir, today = () => new Date().toISOString().slice(0, 10), now = Date.now }) {
  const { state, save } = openState(dir, today());

  function session(id) {
    const s = Object.hasOwn(state.sessions, id) ? state.sessions[id] : undefined;
    if (!s) throw new Refusal(404, 'SESSION_DOES_NOT_EXIST');
    if (s.closed) throw new Refusal(401, 'CLOSED_SESSION');
    if (Date.parse(s.validUntil) <= now()) throw new Refusal(401, 'EXPIRED_SESSION');
    return s;
  }

  function route(method, url, body, kid) {
    const path = url.pathname;
    if (method === 'GET' && path === '/application') {
      return { name: 'Demo Bank', kid, environment: 'SANDBOX', active: true, redirect_urls: [], countries: [], services: ['AIS'] };
    }
    if (method === 'GET' && path === '/aspsps') {
      const country = url.searchParams.get('country') ?? '';
      return { aspsps: data.banks.map((b) => ({ name: b.name, country, psu_types: ['personal'], maximum_consent_validity: 315360000 })) };
    }
    // Consent needs no person: the returned address is the redirect back to Ledger, with the code.
    // The code itself says which bank and until when, so it survives a restart.
    if (method === 'POST' && path === '/auth') {
      const { aspsp, state: consent, redirect_url: redirect, access } = body;
      if (!data.banks.some((b) => b.name === aspsp?.name) || Number.isNaN(Date.parse(access?.valid_until)) || !URL.canParse(redirect)) {
        throw new Refusal(422, 'WRONG_REQUEST_PARAMETERS');
      }
      const target = new URL(redirect);
      target.searchParams.set('state', consent);
      target.searchParams.set('code', Buffer.from(JSON.stringify([aspsp.name, access.valid_until])).toString('base64url'));
      return { url: target.href, authorization_id: randomUUID() };
    }
    if (method === 'POST' && path === '/sessions') {
      let name, validUntil;
      try {
        [name, validUntil] = JSON.parse(Buffer.from(body.code, 'base64url').toString());
      } catch {
        throw new Refusal(422, 'WRONG_AUTHORIZATION_CODE');
      }
      const own = accounts.filter((a) => a.bank === name);
      if (own.length === 0) throw new Refusal(422, 'WRONG_AUTHORIZATION_CODE');
      const id = randomUUID();
      state.sessions[id] = { bank: name, validUntil };
      save();
      return { session_id: id, accounts: own.map((a) => accountResource(id, a)), aspsp: { name }, psu_type: 'personal', access: { valid_until: validUntil } };
    }
    let m = /^\/sessions\/([^/]+)$/.exec(path);
    if (m && (method === 'GET' || method === 'DELETE')) {
      const s = session(m[1]);
      if (method === 'DELETE') {
        s.closed = true;
        save();
        return { message: 'OK' };
      }
      const own = accounts.filter((a) => a.bank === s.bank).map((a) => accountResource(m[1], a));
      return {
        status: 'AUTHORIZED',
        accounts: own.map((a) => a.uid),
        accounts_data: own.map((a) => ({ uid: a.uid, identification_hash: a.identification_hash })),
        access: { valid_until: s.validUntil },
      };
    }
    m = /^\/accounts\/([^/.]+)\.([^/]+)\/(details|balances|transactions)$/.exec(path);
    if (m && method === 'GET') {
      const s = session(m[1]);
      const account = accounts.find((a) => a.id === m[2] && a.bank === s.bank);
      if (!account) throw new Refusal(404, 'ACCOUNT_DOES_NOT_EXIST');
      if (m[3] === 'details') return accountResource(m[1], account);
      const day = today();
      const list = payments(state.build, day);
      if (m[3] === 'balances') {
        const amount = { currency: account.currency, amount: decimal(balance(account, list)) };
        return { balances: [{ name: 'Booked', balance_type: 'CLBD', balance_amount: amount, reference_date: day }] };
      }
      const from = url.searchParams.get('date_from');
      const to = url.searchParams.get('date_to');
      if ((from !== null && !isDate(from)) || (to !== null && !isDate(to))) throw new Refusal(422, 'WRONG_DATE_INTERVAL');
      const rows = list.filter((p) => p.account === account.id && (from === null || p.date >= from) && (to === null || p.date <= to));
      return { transactions: rows.map((p) => wireTransaction(p, account.currency)), continuation_key: null };
    }
    throw new Refusal(404, 'NOT_FOUND');
  }

  return createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) req.destroy();
      else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        // Ledger names its application in the token's header. The signature is not checked.
        let kid;
        try {
          kid = JSON.parse(Buffer.from(req.headers.authorization.split(' ')[1].split('.')[0], 'base64url').toString()).kid;
        } catch {
          throw new Refusal(401, 'UNAUTHORIZED');
        }
        let body = {};
        if (size > 0) {
          try {
            body = JSON.parse(Buffer.concat(chunks).toString()) ?? {};
          } catch {
            throw new Refusal(400, 'WRONG_REQUEST_PARAMETERS');
          }
        }
        reply(200, route(req.method, new URL(req.url, `http://${HOST}`), body, kid));
      } catch (err) {
        if (err instanceof Refusal) return reply(err.status, { code: err.status, message: err.code, error: err.code });
        console.error('demo bank:', err.message);
        reply(500, { code: 500, message: 'demo bank failure', error: 'INTERNAL' });
      }
    });
  });
}

export function settings(env) {
  if (!env.DEMO_BANK_DIR) throw new Error('DEMO_BANK_DIR is not set: name a writable folder for the state file');
  const port = Number(env.DEMO_BANK_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || RESERVED_PORTS.includes(port)) {
    throw new Error(`DEMO_BANK_PORT must be a port from 1 to 65535 other than ${RESERVED_PORTS.join(' and ')}`);
  }
  const fixed = env.DEMO_BANK_TODAY;
  if (fixed && !isDate(fixed)) throw new Error('DEMO_BANK_TODAY must be YYYY-MM-DD');
  return { dir: env.DEMO_BANK_DIR, port, today: fixed ? () => fixed : undefined };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { dir, port, today } = settings(process.env);
    const server = createBank({ dir, today });
    server.on('error', (err) => {
      console.error('demo bank:', err.message);
      process.exit(1);
    });
    server.listen(port, HOST, () => console.log(`demo bank listening on http://${HOST}:${port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
  } catch (err) {
    console.error('demo bank:', err.message);
    process.exit(1);
  }
}
