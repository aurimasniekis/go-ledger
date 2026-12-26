// Offline tests of the demo bank. Run: node --test demo/*.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { accounts, addDays, balance, cents, createBank, data, dayOfMonth, decimal, payments, settings } from './bank.mjs';

const KID = '00000000-0000-4000-8000-000000000001';
const TOKEN = `${Buffer.from(JSON.stringify({ alg: 'RS256', kid: KID })).toString('base64url')}.e30.sig`;

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'demo-bank-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function start(t, dir, date, now) {
  const server = createBank({ dir, today: () => date, now });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const close = () => new Promise((done) => (server.listening ? server.close(done) : done()));
  t.after(close);
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, Connection: 'close' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { call, close, url };
}

async function connect(call, name, validUntil = '2036-01-01T00:00:00Z') {
  const auth = await call('POST', '/auth', {
    aspsp: { name, country: 'FI' },
    state: 'consent-1',
    redirect_url: 'https://ledger.example.com/connections/callback',
    access: { valid_until: validUntil },
  });
  const back = new URL(auth.body.url);
  assert.equal(back.searchParams.get('state'), 'consent-1');
  const session = await call('POST', '/sessions', { code: back.searchParams.get('code') });
  assert.equal(session.status, 200);
  return session.body;
}

test('money stays in whole cents', () => {
  assert.equal(cents('-412.30'), -41230);
  assert.equal(decimal(-41230), '-412.30');
  assert.equal(decimal(cents('0.05')), '0.05');
  assert.equal(decimal(-7), '-0.07');
  for (const bad of ['1', '1.5', '1.005', '1e3', 'x']) assert.throws(() => cents(bad), bad);
});

test('all bank and account names say Demo', () => {
  for (const bank of data.banks) assert.match(bank.name, /\bDemo\b/);
  for (const a of accounts) assert.match(a.name, /\bDemo\b/);
  for (const b of data.bills) assert.match(b.name + (b.payment?.to ?? 'Demo'), /\bDemo\b/);
  for (const p of payments('2026-12-23', '2027-03-01')) assert.match(p.party, /\bDemo\b/);
});

test('the same day gives the same data, and later days only add to it', () => {
  const first = payments('2026-12-23', '2027-02-10');
  assert.deepEqual(payments('2026-12-23', '2027-02-10'), first);
  assert.equal(new Set(first.map((p) => p.ref)).size, first.length, 'references are unique');
  const later = new Map(payments('2026-12-23', '2027-05-10').map((p) => [p.ref, p]));
  for (const p of first) assert.deepEqual({ ...later.get(p.ref), pending: p.pending }, p);
  assert.ok(first[0].date >= addDays('2026-12-23', -data.historyDays));
});

test('a card payment is pending for a few days, and there is one on every date', () => {
  for (let i = 0; i < 400; i++) {
    const today = addDays('2027-06-01', i);
    const pending = payments('2027-06-01', today).filter((p) => p.pending);
    assert.ok(pending.length >= 1 && pending.every((p) => p.account === 'card' && p.date > addDays(today, -4)), today);
  }
});

test('everyday accounts are never overdrawn, whatever the build day', () => {
  const everyday = accounts.filter((a) => a.type !== 'CARD'); // the card owes money on purpose
  for (let i = 0; i < 400; i++) {
    const build = addDays('2026-12-23', i);
    const list = payments(build, dayOfMonth(build, 13, 1)).filter((p) => !p.pending);
    for (const a of everyday) {
      let sum = cents(a.opening);
      // The balance at the end of each day: the order within a day is not shown.
      list.forEach((p, n) => {
        if (p.account === a.id) sum += p.amount;
        if (list[n + 1]?.date !== p.date) assert.ok(sum >= 0, `${a.id} is ${decimal(sum)} on ${p.date}, built ${build}`);
      });
    }
  }
});

test('month ends and leap days', () => {
  assert.equal(dayOfMonth('2027-01-15', 1, 31), '2027-02-28');
  assert.equal(dayOfMonth('2028-01-15', 1, 31), '2028-02-29');
  assert.equal(dayOfMonth('2027-11-30', 2, 29), '2028-01-29');
  const dates = (build, today, id) => payments(build, today).filter((p) => p.ref.includes(`:${id}:`)).map((p) => p.date);
  assert.deepEqual(dates('2028-02-01', '2028-04-30', 'server').slice(-4), ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
  assert.deepEqual(dates('2027-02-01', '2027-02-28', 'streaming').slice(-2), ['2027-01-29', '2027-02-28']);
  assert.equal(dates('2028-02-29', '2028-02-29', 'server').at(-1), '2028-02-29');
  // Built on a leap day, run a year later.
  assert.equal(dates('2028-02-29', '2029-02-28', 'server').at(-1), '2029-02-28');
  // Every monthly item appears exactly once a month.
  const months = dates('2027-12-01', '2028-12-31', 'server').map((d) => d.slice(0, 7));
  assert.equal(new Set(months).size, months.length);
});

test('the salary comes on the first of the month, and payments carry bank texts', () => {
  const list = payments('2026-12-23', '2026-12-23');
  assert.deepEqual(list.filter((p) => p.ref.includes(':salary:')).map((p) => p.date), ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
  const text = (ref) => list.find((p) => p.ref === ref).text;
  assert.equal(text('everyday:salary:2026-12-01'), 'SALARY 12/2026');
  assert.equal(text('everyday:groceries-1:2026-12-04'), 'CARD PURCHASE 04.12.2026');
  for (const p of list) assert.ok(p.text && p.text !== p.party && !p.text.includes('{'), p.ref);
  // Every payee has a category: only transfers between the demo's own accounts have none.
  for (const x of [...data.income, ...data.spending]) assert.match(x.category ?? '', /^Demo /, x.id);
});

test('balances equal the opening balance and the booked payments, and do not drift', () => {
  const list = payments('2026-12-23', '2027-12-23');
  for (const a of accounts) {
    let sum = cents(a.opening);
    for (const p of list) if (p.account === a.id && !p.pending) sum += p.amount;
    assert.equal(balance(a, list), sum, a.id);
    // Savings pay the yearly bill, and the history starts part way through a month.
    if (a.id === 'savings') continue;
    const monthly = [];
    for (let m = 0; m < 12; m++) {
      const day = dayOfMonth('2027-01-01', m, 20);
      monthly.push(balance(a, payments('2026-12-23', day)));
    }
    assert.equal(new Set(monthly).size, 1, `${a.id}: ${monthly}`);
  }
});

test('no accidental doubles over 12 months', () => {
  const currencyOf = Object.fromEntries(accounts.map((a) => [a.id, a.currency]));
  // Ledger's candidate rule: same currency, money out, within 7 days and 10% of the bill.
  const near = (p, b) => p.amount < 0 && currencyOf[p.account] === b.currency && Math.abs(-p.amount - cents(b.amount)) * 10 <= cents(b.amount);
  const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
  for (const build of ['2026-12-23', '2027-01-31', '2027-02-28', '2028-02-29', '2027-07-01']) {
    const list = payments(build, addDays(build, 400));
    for (const b of data.bills) {
      const close = list.filter((p) => near(p, b));
      const p = b.payment;
      if (!p) {
        assert.deepEqual(close, [], `${b.id} is never paid by the bank`);
      } else if (p.daysBeforeBuild !== undefined) {
        const due = addDays(build, -p.daysBeforeBuild);
        assert.deepEqual(close.filter((c) => days(c.date, due) <= 7).map((c) => c.date), Array(p.copies).fill(due), b.id);
      } else {
        const every = p.yearlyFromMonth === undefined ? 1 : 12;
        for (let m = p.yearlyFromMonth ?? -2; m <= 12; m += every) {
          const due = dayOfMonth(build, m, b.day);
          const found = close.filter((c) => days(c.date, due) <= 7).map((c) => [c.account, c.date]);
          assert.deepEqual(found, [[p.account, addDays(due, p.lagDays ?? 0)]], `${b.id} due ${due}, built ${build}`);
        }
      }
    }
  }
});

test('the requested date range is respected', async (t) => {
  const bank = await start(t, folder(t), '2027-03-20');
  const { accounts: found } = await connect(bank.call, 'Demo Bank');
  const uid = found.find((a) => a.details === 'Demo Everyday').uid;
  const rows = async (query) => (await bank.call('GET', `/accounts/${uid}/transactions?${query}`)).body.transactions.map((x) => x.booking_date);
  const range = await rows('date_from=2027-03-02&date_to=2027-03-04');
  assert.deepEqual([...new Set(range)], ['2027-03-02', '2027-03-03', '2027-03-04']);
  assert.ok((await rows('date_from=2027-03-02')).every((d) => d >= '2027-03-02' && d <= '2027-03-20'));
  const all = await rows('strategy=longest');
  assert.ok(all.length > range.length && all.every((d) => d <= '2027-03-20'));
  assert.equal((await bank.call('GET', `/accounts/${uid}/transactions?date_from=yesterday`)).status, 422);
});

test('the served accounts, balances and payments agree', async (t) => {
  const bank = await start(t, folder(t), '2027-03-20');
  assert.equal((await bank.call('GET', '/application')).body.kid, KID);
  const banks = (await bank.call('GET', '/aspsps?country=FI')).body.aspsps.map((a) => a.name);
  assert.deepEqual(banks, ['Demo Bank', 'Demo Bank UK', 'Demo Old Bank']);
  for (const name of banks) {
    for (const account of (await connect(bank.call, name)).accounts) {
      const { body } = await bank.call('GET', `/accounts/${account.uid}/balances`);
      const rows = (await bank.call('GET', `/accounts/${account.uid}/transactions?strategy=longest`)).body.transactions;
      let sum = cents(accounts.find((a) => a.name === account.details).opening);
      for (const x of rows) if (x.status === 'BOOK') sum += (x.credit_debit_indicator === 'DBIT' ? -1 : 1) * cents(x.transaction_amount.amount);
      assert.deepEqual(body.balances[0].balance_amount, { currency: account.currency, amount: decimal(sum) }, account.details);
    }
  }
});

test('a new session survives a restart with nothing in between', async (t) => {
  const dir = folder(t);
  const before = await start(t, dir, '2027-03-20');
  const made = await connect(before.call, 'Demo Bank');
  await before.close();

  const after = await start(t, dir, '2027-03-20');
  assert.equal((await after.call('GET', `/sessions/${made.session_id}`)).body.status, 'AUTHORIZED');
});

test('a consent ends at its actual time', async (t) => {
  const end = Date.parse('2027-03-20T15:30:00Z');
  let now = end - 1;
  const bank = await start(t, folder(t), '2027-03-20', () => now);
  const made = await connect(bank.call, 'Demo Bank', new Date(end).toISOString());
  const paths = [`/sessions/${made.session_id}`, `/accounts/${made.accounts[0].uid}/balances`];
  for (const path of paths) assert.equal((await bank.call('GET', path)).status, 200, path);
  for (now of [end, end + 1]) {
    for (const path of paths) assert.equal((await bank.call('GET', path)).body.error, 'EXPIRED_SESSION', path);
  }
});

test('requests without a token, for another bank or too large are refused', async (t) => {
  const bank = await start(t, folder(t), '2027-03-20');
  const made = await connect(bank.call, 'Demo Old Bank');
  const other = (await bank.call('GET', `/accounts/${made.session_id}.everyday/balances`)).body;
  assert.equal(other.error, 'ACCOUNT_DOES_NOT_EXIST');
  const bare = await fetch(`${bank.url}/application`, { headers: { Connection: 'close' } });
  assert.equal(bare.status, 401);
  await assert.rejects(bank.call('POST', '/auth', { state: 'x'.repeat(70_000) }));
});

test('a restart keeps the build day and the sessions', async (t) => {
  const dir = folder(t);
  const before = await start(t, dir, '2027-03-20');
  const kept = await connect(before.call, 'Demo Bank');
  const ended = await connect(before.call, 'Demo Old Bank');
  assert.equal((await before.call('DELETE', `/sessions/${ended.session_id}`)).status, 200);
  const path = `/accounts/${kept.accounts[0].uid}/transactions?date_from=2027-01-01&date_to=2027-03-20`;
  const rows = (await before.call('GET', path)).body;
  await before.close();

  const after = await start(t, dir, '2027-03-21');
  const session = await after.call('GET', `/sessions/${kept.session_id}`);
  assert.equal(session.body.status, 'AUTHORIZED');
  assert.deepEqual(session.body.accounts, kept.accounts.map((a) => a.uid));
  assert.deepEqual((await after.call('GET', path)).body, rows);
  assert.equal((await after.call('GET', `/sessions/${ended.session_id}`)).body.error, 'CLOSED_SESSION');
  assert.equal((await after.call('GET', '/sessions/unknown')).body.error, 'SESSION_DOES_NOT_EXIST');
  assert.equal(JSON.parse(readFileSync(join(dir, 'bank-state.json'), 'utf8')).build, '2027-03-20');
});

test('a damaged state file stops the start', (t) => {
  const dir = folder(t);
  for (const bad of ['{', '{"build":"2027-03-20","sessions":null}']) {
    writeFileSync(join(dir, 'bank-state.json'), bad);
    assert.throws(() => createBank({ dir }), /state file/, bad);
  }
});

test('settings: a folder is required and Ledger ports are refused', () => {
  assert.throws(() => settings({}), /DEMO_BANK_DIR/);
  assert.equal(settings({ DEMO_BANK_DIR: 'd' }).port, 8787);
  for (const port of ['8080', '9090', '0', 'x', '70000']) assert.throws(() => settings({ DEMO_BANK_DIR: 'd', DEMO_BANK_PORT: port }), /DEMO_BANK_PORT/, port);
  assert.throws(() => settings({ DEMO_BANK_DIR: 'd', DEMO_BANK_TODAY: '2027-02-30' }), /DEMO_BANK_TODAY/);
});

test('the program listens on loopback and stops on SIGTERM', async (t) => {
  // A port that was free a moment ago: the program does not take port 0.
  const probe = createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  const env = { DEMO_BANK_DIR: folder(t), DEMO_BANK_PORT: String(port) };
  const child = spawn(process.execPath, [fileURLToPath(new URL('./bank.mjs', import.meta.url))], { env });
  t.after(() => child.kill('SIGKILL'));
  const line = await new Promise((done, fail) => {
    child.stdout.once('data', (d) => done(String(d)));
    child.once('exit', (code) => fail(new Error(`exited with ${code}`)));
  });
  assert.ok(line.includes(`http://127.0.0.1:${port}`), line);
  const exit = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  assert.equal(await exit, 0);
});
