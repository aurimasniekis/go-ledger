// Direction B: "Bento". Cards with big numerals and soft surfaces, icon rail, bottom tabs on phones. Close to the operator's payno/ACRU refs.
import * as D from './data.js';
import { money, icon, spark, status, fresh, match, category, provenance, txStatus, split, fmt, isNeg, initials, shortDate, CAVEAT } from './ui.js';

export const title = 'B · Bento';

const RAIL = [['Home', 'House', 'home'], ['Month', 'CalendarDays'], ['Outlook', 'TrendingUp'], ['Accounts', 'Landmark', 'accounts'], ['Activity', 'ArrowLeftRight', 'transactions'], ['Bills', 'Repeat'], ['Matches', 'Link2', null, 1], ['Organise', 'Tags']];

function rail(active) {
  return `<nav aria-label="Main" class="hidden lg:flex fixed inset-y-3 left-3 w-[76px] flex-col items-center gap-1 py-4 card">
    <span class="size-10 rounded-xl bg-primary text-primary-foreground grid place-items-center mb-4">${icon('CalendarCheck', 'size-5')}</span>
    ${RAIL.map(([l, ic, key, badge]) => { const on = key === active; return `<a class="relative w-[64px] flex flex-col items-center gap-1 py-2 rounded-xl text-[11px] ${on ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground'}" ${on ? 'aria-current="page"' : ''}>${icon(ic, 'size-5')}${l}${badge ? `<span class="absolute top-1 right-2.5 size-4 rounded-full bg-overdue text-surface text-[10px] font-bold grid place-items-center">${badge}</span>` : ''}</a>`; }).join('')}
    <div class="mt-auto flex flex-col items-center gap-1"><a class="w-[64px] flex flex-col items-center gap-1 py-2 text-[11px] text-muted-foreground">${icon('Settings', 'size-5')}Settings</a></div>
  </nav>`;
}
const TABS = [['Home', 'House', 'home'], ['Accounts', 'Landmark', 'accounts'], ['Activity', 'ArrowLeftRight', 'transactions'], ['Month', 'CalendarDays'], ['More', 'Menu']];
function tabbar(active) {
  return `<nav aria-label="Main" class="lg:hidden fixed inset-x-0 bottom-0 z-10 bg-surface border-t border-border grid grid-cols-5 pb-3 pt-1.5">${TABS.map(([l, ic, key]) => `<a class="flex flex-col items-center gap-0.5 py-1 text-[11px] ${key === active ? 'text-primary font-semibold' : 'text-muted-foreground'}">${icon(ic, 'size-5')}${l}</a>`).join('')}</nav>`;
}
function topbar(title, sub) {
  const dark = document.documentElement.dataset.theme === 'dark';
  return `<header class="flex items-center gap-3 mb-5">
    <div class="min-w-0 flex-1"><h1 class="text-[26px] max-lg:text-[22px] leading-8 font-semibold tracking-tight">${title}</h1><p class="text-[13px] text-muted-foreground mt-0.5">${sub}</p></div>
    <div class="hidden lg:flex items-center gap-2 h-10 w-60 px-3 rounded-xl card text-[13px] text-muted-foreground">${icon('Search', 'size-4')}Search</div>
    <a class="flex items-center gap-1.5 h-10 px-3 rounded-xl card text-[12px] max-lg:hidden">${icon('TriangleAlert', 'size-4 text-stale')}1 of 2 banks stale</a>
    <span class="size-10 rounded-xl card grid place-items-center max-lg:hidden">${icon(dark ? 'Moon' : 'Sun', 'size-4 text-muted-foreground')}</span>
    <span class="size-10 rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[13px] font-semibold">${D.user.initials}</span>
  </header>`;
}
function shell(active, title, sub, content) {
  return `${rail(active)}${tabbar(active)}<main id="main" class="lg:pl-[100px] lg:pr-3 overflow-x-hidden"><div class="mx-auto max-w-[1320px] px-4 pt-4 pb-24 lg:px-4 lg:pt-5 lg:pb-6">${topbar(title, sub)}${content}</div></main>`;
}
const cardHead = (t, right = '') => `<div class="flex items-center gap-2 mb-3"><h2 class="text-[15px] font-semibold">${t}</h2><div class="ml-auto flex items-center gap-2 text-[12px]">${right}</div></div>`;
const viewAll = (t = 'View all') => `<a class="text-link font-medium">${t}</a>`;
const chip = (t, cls = 'bg-muted text-muted-foreground') => `<span class="inline-flex items-center gap-1 h-6 px-2 rounded-full text-[11px] font-semibold whitespace-nowrap ${cls}">${t}</span>`;
const big = (amount, ccy, px = 40) => `<span class="num font-semibold tracking-tight whitespace-nowrap" style="font-size:${px}px;line-height:1.1">${fmt(amount)}<span class="text-muted-foreground font-medium" style="font-size:${Math.round(px * 0.42)}px"> ${ccy}</span></span>`;
const avatar = (name, cls = 'size-9') => `<span class="${cls} rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[12px] font-semibold shrink-0">${initials(name) || '·'}</span>`;
const KIND_ICON = { Housing: 'House', Service: 'Smartphone', Server: 'Server', Insurance: 'ShieldCheck', Utility: 'Zap', Subscription: 'Clapperboard', Domain: 'Globe' };

// ---------- Home ----------
function balanceHero() {
  const [eur, gbp] = D.balances;
  return `<section class="card p-5 lg:col-span-6 lg:row-span-2 flex flex-col">
    ${cardHead(`<span class="flex items-center gap-2"><span class="size-8 rounded-lg bg-secondary text-secondary-foreground grid place-items-center">${icon('Landmark', 'size-4')}</span>Bank balances</span>`, viewAll('Accounts'))}
    <div class="flex flex-wrap items-end gap-x-4 gap-y-1">${big(eur.balance, 'EUR', 44)}<span class="mb-1.5 text-[12px] text-muted-foreground">5 accounts · ${fresh('fresh')} · fetched 18 hours ago · bank date 2026-11-17</span></div>
    <div class="mt-3 -mx-1 max-lg:hidden">${spark(eur.spark, { w: 600, h: 150, cls: 'text-chart-1', fill: true, strokeW: 2, fluid: true })}</div>
    <div class="flex justify-between text-[11px] text-muted-foreground max-lg:hidden"><span>19 Oct</span><span>EUR balance, last 30 days (geometry only)</span><span>18 Nov</span></div>
    <div class="mt-auto pt-4 grid sm:grid-cols-2 gap-3">
      <div class="rounded-xl bg-muted p-3"><div class="flex items-center justify-between text-[12px] text-muted-foreground"><span>GBP</span>${chip(icon('TriangleAlert', 'size-3') + 'Stale · 3 days', 'bg-stale-bg text-stale')}</div><div class="mt-1">${big(gbp.balance, 'GBP', 22)}</div><div class="text-[11px] text-muted-foreground mt-0.5">1 account · bank date 2026-11-14</div></div>
      <div class="rounded-xl border border-dashed border-border-control/50 p-3"><div class="text-[12px] text-muted-foreground">Converted, for reference</div><div class="mt-1">≈ ${big(D.converted.total, 'EUR', 22)}</div><div class="text-[11px] text-muted-foreground mt-0.5">${D.converted.rate} · rate date ${D.converted.rateDate}</div></div>
    </div>
  </section>`;
}
function flowCard(kind) {
  const f = D.flows[0], g = D.flows[1];
  const isIn = kind === 'in';
  const bars = (isIn ? f.inSpark : f.outSpark);
  const mx = Math.max(...bars) || 1;
  return `<section class="card p-5 lg:col-span-3">
    <div class="flex items-center gap-2 text-[13px] text-muted-foreground"><span class="size-8 rounded-lg grid place-items-center ${isIn ? 'bg-paid-bg text-paid' : 'bg-muted text-foreground'}">${icon(isIn ? 'ArrowDownLeft' : 'ArrowUpRight', 'size-4')}</span>Money ${isIn ? 'in' : 'out'} · November</div>
    <div class="mt-3">${big(isIn ? f.inn : f.out, 'EUR', 30)}</div>
    <div class="mt-2 flex items-center gap-2 text-[12px]">${chip((isIn ? '↑ ' + f.innPct : '↓ ' + f.outPct.replace('−', '')), 'bg-muted text-foreground')}<span class="text-muted-foreground">${isIn ? f.innDelta : f.outDelta} vs October</span></div>
    <div class="mt-4 text-[11px] text-muted-foreground">Weekly, last 8 weeks</div><div class="mt-1 flex items-end gap-1.5 h-10" aria-hidden="true">${bars.map((v, i) => `<i class="flex-1 rounded-sm ${i === bars.length - 1 ? 'bg-chart-1' : 'bg-chart-track'}" style="height:${Math.max(6, (v / mx) * 100)}%"></i>`).join('')}</div>
    <div class="mt-3 pt-3 border-t border-border text-[12px] text-muted-foreground flex justify-between"><span>GBP</span>${money(isIn ? g.inn : g.out, 'GBP', { cls: 'text-foreground' })}</div>
  </section>`;
}
function monthCard() {
  const e = D.month.totals[0];
  const stat = (l, v, dot) => `<div><div class="flex items-center gap-1.5 text-[12px] text-muted-foreground"><i class="size-2 rounded-full ${dot}"></i>${l}</div><div class="mt-0.5 text-[17px] font-semibold">${money(v, 'EUR', { codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div></div>`;
  return `<section class="card p-5 lg:col-span-6">
    ${cardHead('November commitments', viewAll('Monthly view'))}
    <div class="flex items-baseline gap-2"><span class="text-[30px] font-semibold leading-none">2</span><span class="text-muted-foreground text-[14px]">of 6 paid in EUR · 1 GBP still to come</span></div>
    <div class="mt-3">${split(e, { h: 'h-3' })}</div>
    <div class="mt-3 grid grid-cols-3 gap-3">${stat('Paid', e.paid, 'bg-paid')}${stat('Overdue', '65.00', 'bg-overdue')}${stat('Upcoming', e.upcoming, 'bg-chart-1')}</div>
    <p class="mt-2 text-[11px] text-muted-foreground">Overdue includes 45.00 EUR carried in from October.</p>
  </section>`;
}
function upcomingCard(n = 5) {
  const open = D.month.items.filter((i) => i.status !== 'paid').sort((a, b) => (a.status === 'overdue' ? 0 : 1) - (b.status === 'overdue' ? 0 : 1) || a.date.localeCompare(b.date)).slice(0, n);
  return `<section class="card p-5 lg:col-span-4">
    ${cardHead('Upcoming and overdue', viewAll())}
    <ul class="space-y-2">${open.map((i) => `<li class="flex items-center gap-3 rounded-xl p-2.5 ${i.status === 'overdue' ? 'bg-overdue-bg/60' : 'bg-muted'}">
      <span class="size-9 rounded-lg bg-surface grid place-items-center ${i.status === 'overdue' ? 'text-overdue' : 'text-muted-foreground'}">${icon(KIND_ICON[i.kind] || 'Repeat', 'size-4')}</span>
      <div class="min-w-0 flex-1"><div class="text-[13px] font-semibold truncate">${i.name}</div><div class="text-[11px] text-muted-foreground">${i.status === 'overdue' ? (i.plan ? 'Planned for ' + i.plan : 'Due ' + i.date) : 'Due ' + shortDate(i.date)}</div></div>
      <div class="text-right"><div class="text-[13px] font-semibold">${money(i.amount, i.ccy, { codeCls: 'text-muted-foreground font-medium text-[11px]' })}</div><div class="mt-0.5">${status(i.status, { size: 'xs' })}</div></div></li>`).join('')}</ul>
  </section>`;
}
function kindsCard() {
  const groups = D.kinds.map((k) => ({ k, t: D.groupTotals[k.id] }));
  const ic = { current: 'WalletCards', savings: 'PiggyBank', credit: 'CreditCard' };
  return `<section class="card p-5 lg:col-span-4">
    ${cardHead('Accounts by kind', viewAll())}
    <ul class="divide-y divide-border">${groups.map(({ k, t }) => `<li class="py-2.5 flex items-center gap-3"><span class="size-9 rounded-lg bg-secondary text-secondary-foreground grid place-items-center">${icon(ic[k.id], 'size-4')}</span><div class="flex-1 min-w-0"><div class="text-[13px] font-semibold">${k.label}</div><div class="text-[11px] text-muted-foreground">${t.reduce((s, x) => s + x.count, 0)} account${t.reduce((s, x) => s + x.count, 0) > 1 ? 's' : ''} · ${t.map((x) => (isNeg(x.change) ? '' : '+') + fmt(x.change) + ' ' + x.ccy).join(' · ')} this month</div></div><div class="text-right text-[14px] font-semibold space-y-0.5">${t.map((x) => `<div>${money(x.total, x.ccy, { codeCls: 'text-muted-foreground font-medium text-[11px]' })}</div>`).join('')}</div></li>`).join('')}</ul>
  </section>`;
}
function txCard(n = 5) {
  return `<section class="card p-5 lg:col-span-4">
    ${cardHead('Latest bank transactions', viewAll())}
    <ul class="space-y-1">${D.transactions.slice(0, n).map((t) => `<li class="flex items-center gap-3 py-1.5">${avatar(t.payee)}<div class="min-w-0 flex-1"><div class="text-[13px] font-semibold truncate">${t.payee}</div><div class="text-[11px] text-muted-foreground flex items-center gap-1">${shortDate(t.date)} · ${t.account}${t.status === 'pending' ? ' · ' + txStatus('pending') : ''}</div></div><div class="text-right"><div class="text-[13px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true, codeCls: 'text-muted-foreground font-medium text-[11px]' })}</div><div class="text-[11px] mt-0.5">${t.match === 'none' ? '<span class="text-muted-foreground">Not matched</span>' : match(t, { size: 'xs' })}</div></div></li>`).join('')}</ul>
  </section>`;
}
function attentionCard() {
  const tone = { overdue: 'bg-overdue-bg text-overdue', upcoming: 'bg-upcoming-bg text-upcoming', stale: 'bg-stale-bg text-stale', neutral: 'bg-muted text-muted-foreground' };
  return `<section class="card p-5 lg:col-span-7">
    ${cardHead('Needs your attention <span class="ml-1 text-muted-foreground font-medium">5</span>')}
    <ul class="grid sm:grid-cols-2 gap-2">${D.attention.map((a) => `<li class="flex items-start gap-3 rounded-xl bg-muted p-3"><span class="size-8 rounded-lg grid place-items-center ${tone[a.tone]}">${icon(a.icon, 'size-4')}</span><div class="min-w-0 flex-1"><div class="text-[13px] font-semibold">${a.text}</div><div class="text-[11px] text-muted-foreground">${a.sub}</div></div></li>`).join('')}</ul>
  </section>`;
}
function outlookCard() {
  return `<section class="card p-5 lg:col-span-5">
    ${cardHead('Outlook through November', viewAll('Open'))}
    <div class="grid grid-cols-2 gap-3">${D.balances.map((b) => `<div class="rounded-xl bg-muted p-3 text-[12px]"><div class="font-semibold mb-1.5 flex items-center justify-between">${b.ccy}${fresh(b.state)}</div>
      <div class="flex justify-between text-muted-foreground"><span>Balance</span><span class="text-foreground">${money(b.balance, b.ccy, { codeCls: '' })}</span></div>
      <div class="flex justify-between text-muted-foreground"><span>Still due</span><span class="text-foreground">${money('-' + b.stillDue, b.ccy, { codeCls: '' })}</span></div>
      <div class="flex justify-between text-muted-foreground border-t border-border mt-1 pt-1"><span>Balance − due</span><span class="text-foreground">${money(b.less, b.ccy, { codeCls: '' })}</span></div></div>`).join('')}</div>
    <p class="mt-3 text-[12px] text-muted-foreground flex gap-1.5">${icon('Info', 'size-3.5 mt-0.5')}${CAVEAT}</p>
  </section>`;
}
function home() {
  return shell('home', 'Home', 'Wednesday 18 November 2026 · bank data from 2 banks', `<div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-12 [&>*]:min-w-0">
    ${balanceHero()}${flowCard('in')}${flowCard('out')}${monthCard()}
    <div class="contents max-lg:flex max-lg:flex-col max-lg:gap-4">${upcomingCard()}${kindsCard()}${txCard()}${attentionCard()}${outlookCard()}</div>
  </div>`);
}

// ---------- Accounts ----------
function accounts() {
  const bank = (id) => D.banks.find((b) => b.id === id);
  const ic = { current: 'WalletCards', savings: 'PiggyBank', credit: 'CreditCard' };
  const summary = D.balances.map((b) => `<section class="card p-5"><div class="flex items-center justify-between text-[13px] text-muted-foreground"><span>${b.ccy} balance</span>${fresh(b.state)}</div><div class="mt-2">${big(b.balance, b.ccy, 34)}</div><div class="mt-1 text-[12px] text-muted-foreground">${b.accounts} account${b.accounts > 1 ? 's' : ''} · fetched ${b.fetched}<br/>bank date ${b.bankDate}</div><div class="mt-3 -mx-1">${spark(b.spark, { w: 360, h: 44, cls: b.state === 'stale' ? 'text-muted-foreground' : 'text-chart-1', fill: true, strokeW: 2, fluid: true })}</div></section>`).join('');
  const groups = D.kinds.map((k) => { const accs = D.accounts.filter((a) => a.kind === k.id); return `<section class="card p-5">
    <div class="flex items-center gap-3 mb-2"><span class="size-9 rounded-lg bg-secondary text-secondary-foreground grid place-items-center">${icon(ic[k.id], 'size-4')}</span><div><h2 class="text-[15px] font-semibold">${k.label}</h2><div class="text-[12px] text-muted-foreground">${D.groupTotals[k.id].map((t) => (isNeg(t.change) ? '' : '+') + fmt(t.change) + ' ' + t.ccy).join(' · ')} this month</div></div><div class="ml-auto text-right text-[16px] font-semibold">${D.groupTotals[k.id].map((t) => `<div>${money(t.total, t.ccy, { codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div>`).join('')}</div></div>
    <ul>${accs.map((a) => { const b = bank(a.bank); return `<li class="flex items-center gap-3 py-3 border-t border-border"><span class="size-9 rounded-full bg-muted grid place-items-center text-[11px] font-bold text-muted-foreground">${b.name.split(' ').map((w) => w[0]).join('')}</span><div class="min-w-0 flex-1"><div class="text-[14px] font-semibold">${a.name} <span class="text-[12px] text-muted-foreground font-normal">•• ${a.hint}</span></div><div class="text-[12px] text-muted-foreground">${b.name} · ${a.kind === 'credit' ? 'Credit card' : k.short}</div></div><div class="max-md:hidden">${spark(a.spark, { w: 110, h: 30, cls: isNeg(a.change) ? 'text-muted-foreground' : 'text-chart-2' })}</div><div class="text-right lg:w-60 shrink-0"><div class="text-[15px] font-semibold">${money(a.balance, a.ccy, { codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div><div class="text-[11px] text-muted-foreground flex items-center justify-end gap-1">${fresh(b.state, { label: false })}${b.fetched} · bank ${b.bankDate}</div></div></li>`; }).join('')}</ul></section>`; }).join('');
  return shell('accounts', 'Accounts', 'A balance is what the bank reported; it is not money that is safe to spend.', `<div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-3">${summary}
    <section class="card p-5 border-dashed"><div class="text-[13px] text-muted-foreground">Converted, for reference</div><div class="mt-2">≈ ${big(D.converted.total, 'EUR', 34)}</div><div class="mt-1 text-[12px] text-muted-foreground">${D.converted.rate} · rate date ${D.converted.rateDate}<br/>Includes a stale GBP balance. Never used for the outlook.</div></section></div>
    <div class="grid gap-4 mt-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px]"><div class="space-y-4 min-w-0">${groups}</div>
    <aside class="space-y-4"><section class="card p-5">${cardHead('Banks')}${D.banks.map((b) => `<div class="py-2.5 border-t border-border first:border-t-0"><div class="flex items-center justify-between text-[14px] font-semibold">${b.name}${fresh(b.state)}</div><div class="text-[12px] text-muted-foreground mt-0.5">Fetched ${b.fetched} · bank date ${b.bankDate}</div><div class="text-[12px] text-muted-foreground">Consent until ${b.consentEnds} (in ${b.consentDays} days)</div></div>`).join('')}<button class="mt-2 w-full h-10 rounded-xl bg-primary text-primary-foreground text-[13px] font-semibold">Refresh all</button></section></aside></div>`);
}

// ---------- Transactions ----------
function transactions() {
  const days = [...new Set(D.transactions.map((t) => t.date))];
  const pills = ['All 48', 'Pending 1', 'Needs review 1', 'Not matched 38', 'Own transfers 2'];
  const body = days.map((d) => `<div class="px-5 pt-4 pb-1 text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">${shortDate(d)} 2026</div>
    <ul>${D.transactions.filter((t) => t.date === d).map((t) => `<li class="flex items-center gap-3 px-5 py-2.5">${avatar(t.payee, 'size-10')}<div class="min-w-0 flex-1"><div class="text-[14px] font-semibold truncate">${t.payee}</div><div class="text-[12px] text-muted-foreground truncate"><span class="font-mono text-[11px]">${t.text}</span> · ${t.account}</div>${t.match !== 'none' || t.catBy === 'you' ? `<div class="lg:hidden mt-1 flex flex-wrap gap-1">${t.match !== 'none' ? match(t, { size: 'xs' }) : ''}${t.catBy === 'you' ? category(t) : ''}</div>` : ''}</div><div class="max-lg:hidden w-40">${category(t)}</div><div class="max-lg:hidden w-48">${match(t, { size: 'xs' })}</div><div class="text-right w-36 max-lg:w-auto shrink-0"><div class="text-[15px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true, codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div><div class="mt-0.5 flex justify-end gap-1">${t.status === 'pending' ? txStatus('pending') : '<span class="text-[11px] text-muted-foreground">Booked</span>'}</div></div></li>`).join('')}</ul>`).join('');
  return shell('transactions', 'Transactions', 'Exactly as each bank reported them, in their own currency.', `
    <div class="flex flex-wrap items-center gap-2 mb-4">${pills.map((p, i) => `<span class="h-9 px-3.5 rounded-full text-[13px] font-medium grid place-items-center ${i === 0 ? 'bg-primary text-primary-foreground' : 'card'}">${p}</span>`).join('')}
      <span class="ml-auto max-lg:hidden flex items-center gap-2 h-9 px-3 rounded-full card text-[13px]">${icon('SlidersHorizontal', 'size-4')}Account, dates, category</span></div>
    <div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_300px]"><section class="card pb-3">${body}</section>
    <aside class="space-y-4 max-lg:hidden"><section class="card p-5">${cardHead('This month, booked')}${D.flows.map((f) => `<div class="py-2 border-t border-border first:border-t-0 text-[13px]"><div class="font-semibold mb-1">${f.ccy}</div><div class="flex justify-between"><span class="text-muted-foreground">In</span>${money(f.inn, f.ccy)}</div><div class="flex justify-between"><span class="text-muted-foreground">Out</span>${money(f.out, f.ccy)}</div></div>`).join('')}<p class="text-[11px] text-muted-foreground mt-2">Transfers between your own accounts are left out.</p></section>
      <section class="card p-5">${cardHead('How to read a row')}<ul class="space-y-2 text-[12px] text-muted-foreground"><li class="flex gap-2">${icon('Landmark', 'size-4')}Text and amount exactly as the bank sent them</li><li class="flex gap-2 text-manual">${icon('PenLine', 'size-4')}Dashed and violet: changed by you</li><li class="flex gap-2">${icon('Sparkles', 'size-4 text-upcoming')}Dashed blue: a suggestion, never a payment until you confirm</li></ul></section></aside></div>`);
}

export function render(s) { return s === 'accounts' ? accounts() : s === 'transactions' ? transactions() : home(); }
