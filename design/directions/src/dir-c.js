// Direction C: "Structured hybrid". Night Owl refined; Monarch-style grouped accounts, compact tiles, tables for lists,
// a detail side panel that puts the bank's facts beside your changes.
import * as D from './data.js';
import { money, icon, spark, status, fresh, match, category, provenance, txStatus, split, fmt, isNeg, initials, mmdd, shortDate, CAVEAT } from './ui.js';

export const title = 'C · Structured hybrid';

const NAV = [
  { items: [['Home', 'House', 'home'], ['Monthly view', 'CalendarDays'], ['Outlook', 'TrendingUp']] },
  { label: 'Money', items: [['Accounts', 'Landmark', 'accounts'], ['Transactions', 'ArrowLeftRight', 'transactions'], ['Bank connections', 'PlugZap', null, 'stale']] },
  { label: 'Commitments', items: [['Commitments', 'Repeat'], ['Payment matches', 'Link2', null, 1], ['Suggestions', 'Sparkles']] },
  { label: 'Organise', items: [['Categories & labels', 'Tags'], ['Merchants', 'Store'], ['Matching rules', 'ListFilter']] },
];
const dark = () => document.documentElement.dataset.theme === 'dark';

function sidebar(active) {
  return `<nav aria-label="Main" class="hidden lg:flex fixed inset-y-0 left-0 w-[232px] flex-col bg-sidebar border-r border-border">
    <div class="h-14 flex items-center gap-2.5 px-4"><span class="size-7 rounded-lg bg-primary text-primary-foreground grid place-items-center">${icon('CalendarCheck', 'size-4')}</span><span class="font-semibold text-[15px] tracking-tight">Ledger</span></div>
    <div class="px-3 pb-2"><div class="flex items-center gap-2 h-8 px-2.5 rounded-md border border-border text-[12px] text-muted-foreground">${icon('Search', 'size-3.5')}Search<kbd class="ml-auto text-[10px] font-sans border border-border rounded px-1">/</kbd></div></div>
    <div class="flex-1 overflow-y-auto px-3">${NAV.map((g) => `<div class="pt-3">${g.label ? `<div class="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">${g.label}</div>` : ''}${g.items.map(([l, ic, key, badge]) => { const on = key === active; const b = badge === 'stale' ? `<span class="ml-auto text-stale" title="1 bank stale">${icon('TriangleAlert', 'size-3.5')}</span>` : badge ? `<span class="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-overdue-bg text-overdue text-[11px] font-semibold grid place-items-center">${badge}</span>` : ''; return `<a class="relative flex items-center gap-2.5 h-8 px-2.5 rounded-md text-[13px] ${on ? 'bg-sidebar-active text-foreground font-semibold' : 'text-foreground/80'}" ${on ? 'aria-current="page"' : ''}>${on ? '<i class="absolute -left-3 top-1.5 bottom-1.5 w-[3px] rounded-r bg-primary"></i>' : ''}${icon(ic, 'size-4 ' + (on ? 'text-primary' : 'text-muted-foreground'))}${l}${b}</a>`; }).join('')}</div>`).join('')}
      <div class="pt-3"><a class="flex items-center gap-2.5 h-8 px-2.5 text-[13px] text-foreground/80">${icon('Settings', 'size-4 text-muted-foreground')}Settings${icon('ChevronRight', 'size-3.5 ml-auto text-muted-foreground')}</a></div></div>
    <div class="p-3 border-t border-border flex items-center gap-2.5"><span class="size-8 rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[12px] font-semibold">${D.user.initials}</span><div class="text-[13px] leading-tight"><div class="font-medium">${D.user.name}</div><div class="text-[11px] text-muted-foreground">Administrator</div></div><span class="ml-auto flex rounded-md border border-border p-0.5">${['Sun', 'Moon'].map((i, n) => `<span class="size-6 grid place-items-center rounded ${(dark() ? n === 1 : n === 0) ? 'bg-muted text-foreground' : 'text-muted-foreground'}">${icon(i, 'size-3.5')}</span>`).join('')}</span></div>
  </nav>`;
}
function phoneBar(title) {
  return `<header class="lg:hidden sticky top-0 z-10 h-14 flex items-center gap-2 px-2 bg-sidebar border-b border-border">
    <button class="size-11 grid place-items-center rounded-md" aria-label="Open navigation">${icon('Menu', 'size-5')}</button>
    <span class="size-7 rounded-lg bg-primary text-primary-foreground grid place-items-center">${icon('CalendarCheck', 'size-4')}</span><span class="font-semibold">Ledger</span>
    <a class="ml-auto flex items-center gap-1 h-8 px-2.5 rounded-full border border-border text-[12px]">${icon('TriangleAlert', 'size-3.5 text-stale')}1 stale</a>
    <span class="size-9 rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[12px] font-semibold mr-1">${D.user.initials}</span></header>`;
}
function shell(active, content) {
  return `${sidebar(active)}${phoneBar()}<main id="main" class="lg:pl-[232px]"><div class="mx-auto max-w-[1360px] px-4 py-4 lg:px-7 lg:py-5">${content}</div></main>`;
}
const btn = (label, ic, primary = false, cls = '') => `<button class="inline-flex items-center gap-1.5 h-9 px-3 rounded-md text-[13px] font-medium ${primary ? 'bg-primary text-primary-foreground' : 'border border-border bg-surface'} ${cls}">${ic ? icon(ic, 'size-4') : ''}${label}</button>`;
function header(title, desc, actions = '') {
  return `<div class="flex flex-wrap items-center gap-3 mb-5"><div class="min-w-0 flex-1"><h1 class="text-[24px] max-lg:text-[22px] leading-8 font-semibold tracking-tight">${title}</h1><p class="text-[13px] text-muted-foreground">${desc}</p></div><div class="flex items-center gap-2">${actions}</div></div>`;
}
const freshPill = () => `<a class="max-lg:hidden inline-flex items-center gap-2 h-9 px-3 rounded-md border border-border bg-surface text-[12px]"><span class="flex items-center gap-1">${fresh('fresh', { label: false })}Example Bank 18 h</span><span class="w-px h-4 bg-border"></span><span class="flex items-center gap-1">${fresh('stale', { label: false })}North Bank 3 days</span></a>`;
function card(title, body, { right = '', cls = '', flush = false, ic } = {}) {
  return `<section class="card ${cls}"><div class="flex items-center gap-2 h-12 px-4 ${flush ? 'border-b border-border' : ''}">${ic ? icon(ic, 'size-4 text-muted-foreground') : ''}<h2 class="text-[14px] font-semibold">${title}</h2><div class="ml-auto flex items-center gap-3 text-[12px]">${right}</div></div><div class="${flush ? '' : 'px-4 pb-4'}">${body}</div></section>`;
}
const link = (t) => `<a class="text-link font-medium">${t} →</a>`;
const statLabel = (t) => `<div class="text-[12px] font-medium text-muted-foreground">${t}</div>`;
const delta = (amount, ccy, pct) => `<span class="inline-flex flex-wrap items-center gap-x-1 text-[12px]"><span class="font-semibold text-foreground num">${amount} ${ccy}</span><span class="text-muted-foreground">(${pct}) vs October</span></span>`;
const bankDot = (b) => `<span class="size-8 rounded-full grid place-items-center text-[11px] font-bold ${b === 'north' ? 'bg-upcoming-bg text-upcoming' : 'bg-secondary text-secondary-foreground'}">${b === 'north' ? 'NB' : 'EB'}</span>`;

// ---------- Home ----------
function balanceTile() {
  const [e, g] = D.balances;
  return `<section class="card p-4 lg:col-span-2">
    <div class="flex items-center gap-2">${statLabel('Bank balances')}<span class="ml-auto text-[12px] text-muted-foreground">as each bank last reported</span></div>
    <div class="mt-2 grid sm:grid-cols-2 gap-4 sm:divide-x divide-border">
      <div><div class="flex items-center justify-between gap-2"><div class="text-[28px] max-lg:text-[24px] leading-9 font-semibold tracking-tight">${money(e.balance, 'EUR', { size: 'big' })}</div>${spark(e.spark, { w: 72, h: 28, cls: 'text-chart-2', fill: true })}</div>
        <div class="text-[12px] text-muted-foreground mt-1 flex flex-wrap items-center gap-x-1.5">5 accounts · ${fresh('fresh')} · fetched 18 h ago</div><div class="text-[12px] text-muted-foreground">bank date 2026-11-17</div></div>
      <div class="sm:pl-4 max-sm:pt-3 max-sm:border-t max-sm:border-border"><div class="flex items-center justify-between gap-2"><div class="text-[28px] max-lg:text-[24px] leading-9 font-semibold tracking-tight">${money(g.balance, 'GBP', { size: 'big' })}</div>${spark(g.spark, { w: 72, h: 28, cls: 'text-muted-foreground', dash: true })}</div>
        <div class="text-[12px] text-muted-foreground mt-1 flex flex-wrap items-center gap-x-1.5">1 account · ${fresh('stale')} · fetched 3 days ago</div><div class="text-[12px] text-muted-foreground">bank date 2026-11-14</div></div>
    </div>
    <div class="mt-3 pt-2.5 border-t border-border text-[12px] text-muted-foreground">Converted, for reference: <span class="text-foreground font-medium">≈ ${money(D.converted.total, 'EUR', { codeCls: '' })}</span> at ${D.converted.rate}, rate date ${D.converted.rateDate}</div>
  </section>`;
}
function flowTile(kind) {
  const [e, g] = D.flows; const isIn = kind === 'in';
  return `<section class="card p-4">
    <div class="flex items-center gap-2">${statLabel('Money ' + (isIn ? 'in' : 'out') + ' · November')}<span class="ml-auto size-7 rounded-md grid place-items-center ${isIn ? 'bg-paid-bg text-paid' : 'bg-muted text-muted-foreground'}">${icon(isIn ? 'ArrowDownLeft' : 'ArrowUpRight', 'size-4')}</span></div>
    <div class="mt-1.5 text-[28px] max-lg:text-[20px] leading-9 font-semibold tracking-tight">${money(isIn ? e.inn : e.out, 'EUR', { size: 'big' })}</div>
    <div class="mt-1">${delta(isIn ? e.innDelta : e.outDelta, 'EUR', isIn ? e.innPct : e.outPct)}</div>
    <div class="mt-3 pt-2.5 border-t border-border text-[12px] flex justify-between"><span class="text-muted-foreground">GBP</span><span>${money(isIn ? g.inn : g.out, 'GBP')}</span></div>
  </section>`;
}
const KIND_IC = { current: 'WalletCards', savings: 'PiggyBank', credit: 'CreditCard' };
function accountGroups({ big = false } = {}) {
  const bank = (id) => D.banks.find((b) => b.id === id);
  return D.kinds.map((k) => {
    const accs = D.accounts.filter((a) => a.kind === k.id); const tot = D.groupTotals[k.id];
    return `<div class="border-t border-border first:border-t-0">
      <div class="flex items-center gap-2 px-4 h-11 bg-surface-raised">${icon('ChevronDown', 'size-4 text-muted-foreground')}${icon(KIND_IC[k.id], 'size-4 text-muted-foreground')}<span class="text-[13px] font-semibold">${k.label}</span><span class="text-[12px] text-muted-foreground max-sm:hidden">· ${tot.map((t) => (isNeg(t.change) ? '' : '+') + fmt(t.change) + ' ' + t.ccy).join(' · ')} this month</span><span class="ml-auto text-[13px] font-semibold flex gap-3">${tot.map((t) => money(t.total, t.ccy)).join('')}</span></div>
      ${accs.map((a) => { const b = bank(a.bank); return `<div class="flex items-center gap-3 px-4 ${big ? 'h-16' : 'h-14'} border-t border-border/60">${bankDot(a.bank)}<div class="min-w-0 flex-1"><div class="text-[13px] font-medium truncate">${a.name} <span class="text-muted-foreground font-normal text-[12px]">•• ${a.hint}</span></div><div class="text-[12px] text-muted-foreground">${b.name}${big ? ' · ' + (k.id === 'credit' ? 'Credit card' : k.short) + ' · ' + a.ccy : ''}</div></div>
        <div class="max-md:hidden">${spark(a.spark, { w: big ? 120 : 90, h: 26, cls: b.state === 'stale' ? 'text-muted-foreground' : 'text-chart-2', dash: b.state === 'stale' })}</div>
        ${big ? `<div class="w-44 max-lg:hidden text-[12px]"><div>${fresh(b.state)}</div><div class="text-muted-foreground">fetched ${b.fetched}</div></div>` : ''}
        <div class="text-right ${big ? 'w-40' : 'w-48'}"><div class="text-[14px] font-semibold">${money(a.balance, a.ccy)}</div><div class="text-[11px] text-muted-foreground flex items-center justify-end gap-1 whitespace-nowrap">${big ? '' : fresh(b.state, { label: false }) + b.fetched.replace(' hours', ' h') + ' · '}bank date ${big ? b.bankDate : mmdd(b.bankDate)}</div></div></div>`; }).join('')}
    </div>`;
  }).join('');
}
function attention() {
  const tone = { overdue: 'text-overdue', upcoming: 'text-upcoming', stale: 'text-stale', neutral: 'text-muted-foreground' };
  return `<ul>${D.attention.map((a) => `<li class="flex items-center gap-3 px-4 py-2 border-t border-border/60 first:border-t-0">${icon(a.icon, 'size-4 ' + tone[a.tone])}<div class="min-w-0 flex-1"><div class="text-[13px] font-medium truncate">${a.text}</div><div class="text-[11px] text-muted-foreground truncate">${a.sub}</div></div>${icon('ChevronRight', 'size-4 text-muted-foreground')}</li>`).join('')}</ul>`;
}
function monthCard() {
  const e = D.month.totals[0];
  const stat = (l, v, dot, sub) => `<div><div class="flex items-center gap-1.5 text-[12px] text-muted-foreground"><i class="size-2 rounded-full ${dot}"></i>${l}</div><div class="text-[15px] font-semibold mt-0.5">${money(v, 'EUR')}</div><div class="text-[11px] text-muted-foreground">${sub}</div></div>`;
  return `<div class="px-4 pb-4"><div class="flex items-baseline justify-between text-[13px] mb-2"><span><strong>2 of 6</strong> paid</span><span class="text-muted-foreground text-[12px]">EUR · GBP 34.00 upcoming</span></div>${split(e, { h: 'h-2.5' })}
    <div class="grid grid-cols-3 gap-2 mt-3">${stat('Paid', e.paid, 'bg-paid', '2 items')}${stat('Overdue', '65.00', 'bg-overdue', '2 · since 10-15')}${stat('Upcoming', e.upcoming, 'bg-chart-1', '3 · next 11-22')}</div></div>`;
}
function dueTable() {
  const open = D.month.items.filter((i) => i.status !== 'paid').sort((a, b) => (a.status === 'overdue' ? 0 : 1) - (b.status === 'overdue' ? 0 : 1) || a.date.localeCompare(b.date));
  return `<table class="w-full"><tbody>${open.map((i) => `<tr class="border-t border-border/60 first:border-t-0"><td class="pl-4 pr-2 py-2 w-16 text-[12px] text-muted-foreground num align-top pt-2.5">${mmdd(i.date)}</td><td class="px-2 py-2"><div class="text-[13px] font-medium">${i.name}</div><div class="text-[11px] text-muted-foreground">${i.plan ? '⧗ Carried in · planned for ' + i.plan : i.kind}</div></td><td class="px-2">${status(i.status, { size: 'xs' })}</td><td class="px-2 text-right text-[13px] font-medium">${money(i.amount, i.ccy)}</td><td class="pr-3 pl-1 w-24 text-right max-sm:hidden">${i.status === 'overdue' ? '<button class="h-7 px-2 rounded-md border border-border text-[12px] font-medium">Record</button>' : `<span class="text-muted-foreground inline-block">${icon('Ellipsis', 'size-4')}</span>`}</td></tr>`).join('')}</tbody></table>`;
}
function outlookCard() {
  return `<div class="px-4 pb-3 space-y-3">${D.balances.map((b) => `<div><div class="flex items-center justify-between text-[12px] mb-1"><span class="font-semibold">${b.ccy}</span>${fresh(b.state)}</div>
    <dl class="text-[13px] space-y-0.5"><div class="flex justify-between"><dt class="text-muted-foreground">Bank balance</dt><dd>${money(b.balance, b.ccy)}</dd></div><div class="flex justify-between"><dt class="text-muted-foreground">Commitments still due</dt><dd>${money('-' + b.stillDue, b.ccy)}</dd></div><div class="flex justify-between border-t border-border/60 pt-0.5"><dt class="text-muted-foreground">Balance minus still due</dt><dd>${money(b.less, b.ccy)}</dd></div></dl></div>`).join('')}
    <p class="text-[12px] text-muted-foreground flex gap-1.5 pt-1">${icon('Info', 'size-3.5 mt-0.5 shrink-0')}${CAVEAT}</p></div>`;
}
function txRows(list, { detail = false } = {}) {
  return `<table class="w-full table-fixed hidden md:table"><colgroup><col class="w-[72px]"/><col/><col class="w-[124px]"/><col class="w-[196px]"/><col class="w-[132px]"/></colgroup><thead><tr class="text-[12px] text-muted-foreground text-left">${['Date', 'Payee · account', 'Category', 'Matching'].map((h) => `<th class="font-medium h-9 px-3 first:pl-4 border-b border-border">${h}</th>`).join('')}<th class="font-medium h-9 px-4 text-right border-b border-border">Amount</th></tr></thead><tbody>
    ${list.map((t) => { const sel = detail && t.catBy === 'you'; return `<tr class="border-b border-border/60 last:border-b-0 ${sel ? 'bg-secondary/60' : ''}"><td class="pl-4 px-3 h-12 text-[12px] text-muted-foreground num whitespace-nowrap">${mmdd(t.date)}</td><td class="px-3"><div class="flex items-center gap-2.5"><span class="size-7 rounded-full bg-muted grid place-items-center text-[10px] font-bold text-muted-foreground shrink-0">${initials(t.payee)}</span><div class="min-w-0"><div class="text-[13px] font-medium truncate">${t.payee}</div><div class="text-[11px] text-muted-foreground truncate">${t.account} · <span class="font-mono">${t.text}</span></div></div></div></td><td class="px-3">${category(t)}</td><td class="px-3">${match(t, { size: 'xs' })}</td><td class="px-4 text-right"><div class="text-[13px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true })}</div>${t.status === 'pending' ? `<div class="mt-0.5">${txStatus('pending')}</div>` : ''}</td></tr>`; }).join('')}
  </tbody></table>
  <ul class="md:hidden">${list.map((t) => `<li class="flex items-start gap-3 px-4 py-3 border-t border-border/60 first:border-t-0"><span class="size-8 rounded-full bg-muted grid place-items-center text-[10px] font-bold text-muted-foreground shrink-0 mt-0.5">${initials(t.payee)}</span><div class="min-w-0 flex-1"><div class="flex justify-between gap-2"><span class="text-[14px] font-medium truncate">${t.payee}</span><span class="text-[14px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true })}</span></div><div class="text-[12px] text-muted-foreground">${shortDate(t.date)} · ${t.account}</div><div class="flex flex-wrap gap-1.5 mt-1">${t.status === 'pending' ? txStatus('pending') : ''}${t.match !== 'none' ? match(t, { size: 'xs' }) : ''}${t.catBy === 'you' ? category(t) : ''}</div></div></li>`).join('')}</ul>`;
}
function home() {
  return shell('home', header('Home', `Wednesday 2026-11-18 · ${D.zone}`, freshPill() + btn('Refresh', 'RefreshCw', false, 'max-lg:hidden') + btn('Record a payment', 'Plus', true)) +
    `<div class="grid gap-3 lg:gap-4 grid-cols-2 lg:grid-cols-4 [&>*]:min-w-0 [&>*:first-child]:col-span-2">${balanceTile()}${flowTile('in')}${flowTile('out')}</div>
    <div class="grid gap-4 mt-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_380px] [&>*]:min-w-0">
      <div class="space-y-4 max-lg:order-2">${card('Accounts', accountGroups(), { right: link('All accounts'), flush: true, ic: 'Landmark' })}
        ${card('Upcoming and overdue', dueTable(), { right: `<span class="text-muted-foreground">November</span>` + link('Monthly view'), flush: true, ic: 'CalendarDays' })}
        ${card('Latest bank transactions', txRows(D.transactions.slice(0, 5)), { right: link('All transactions'), flush: true, ic: 'ArrowLeftRight' })}</div>
      <div class="space-y-4 max-lg:order-1">${card('Needs attention', attention(), { right: '<span class="h-5 px-1.5 rounded-full bg-overdue-bg text-overdue text-[11px] font-semibold grid place-items-center">5</span>', flush: true, ic: 'Flag' })}
        ${card('November 2026', monthCard(), { ic: 'CalendarCheck', right: link('Open') })}
        ${card('Outlook through November', outlookCard(), { ic: 'TrendingUp', right: link('Open') })}</div>
    </div>`);
}

// ---------- Accounts ----------
function historyChart() {
  const v = D.balances[0].spark; const w = 640, h = 150;
  const min = 13500, max = 18000;
  const pts = v.map((x, i) => [44 + (i / (v.length - 1)) * (w - 52), 8 + (1 - (x - min) / (max - min)) * (h - 30)]);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const grid = [14000, 16000, 18000].map((y) => { const yy = 8 + (1 - (y - min) / (max - min)) * (h - 30); return `<line x1="44" x2="${w}" y1="${yy}" y2="${yy}" stroke="currentColor" class="text-border" stroke-dasharray="2 3"/><text x="38" y="${yy + 4}" text-anchor="end" class="fill-muted-foreground" font-size="10">${y / 1000}k</text>`; }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" class="w-full h-[150px]" role="img" aria-label="EUR balance from 13 750 to 17 473.56 over the last 30 days">${grid}<path d="${d} L ${w - 8} ${h - 22} L 44 ${h - 22} Z" class="text-chart-2" fill="currentColor" opacity="0.08"/><path d="${d}" fill="none" stroke="currentColor" class="text-chart-2" stroke-width="2"/>
    <text x="44" y="${h - 6}" font-size="10" class="fill-muted-foreground">2026-10-19</text><text x="${w - 8}" y="${h - 6}" font-size="10" text-anchor="end" class="fill-muted-foreground">2026-11-17 (bank date)</text></svg>`;
}
function accounts() {
  const byKind = (ccy) => D.kinds.map((k) => ({ k, t: D.groupTotals[k.id].find((x) => x.ccy === ccy) })).filter((x) => x.t);
  const summary = `<section class="card p-4"><div class="flex flex-wrap items-start gap-6">
      <div>${statLabel('EUR balance')}<div class="text-[28px] leading-9 font-semibold tracking-tight">${money(D.balances[0].balance, 'EUR', { size: 'big' })}</div><div class="text-[12px] text-muted-foreground">5 accounts · ${fresh('fresh')} · bank date 2026-11-17</div></div>
      <div>${statLabel('GBP balance')}<div class="text-[28px] leading-9 font-semibold tracking-tight">${money(D.balances[1].balance, 'GBP', { size: 'big' })}</div><div class="text-[12px] text-muted-foreground">1 account · ${fresh('stale')} · bank date 2026-11-14</div></div>
      <div class="ml-auto flex rounded-md border border-border p-0.5 text-[12px] max-sm:hidden">${['1M', '3M', '6M', '1Y'].map((x, i) => `<span class="px-2.5 h-7 grid place-items-center rounded ${i === 0 ? 'bg-muted font-semibold' : 'text-muted-foreground'}">${x}</span>`).join('')}</div></div>
    <div class="mt-3">${historyChart()}</div><div class="flex justify-between text-[11px] text-muted-foreground"><span>EUR only: each currency has its own chart.</span><a class="text-link">Show as table</a></div></section>`;
  const side = `<section class="card p-4"><h2 class="text-[14px] font-semibold mb-3">By kind</h2>${['EUR', 'GBP'].map((c) => `<div class="mb-3"><div class="text-[12px] font-semibold mb-1.5">${c}</div>${byKind(c).map(({ k, t }) => `<div class="flex items-center gap-2 text-[13px] py-1"><span class="flex items-center gap-2 flex-1">${icon(KIND_IC[k.id], 'size-4 text-muted-foreground')}${k.short}</span>${money(t.total, c)}</div>`).join('')}</div>`).join('')}
    <div class="pt-3 border-t border-border text-[12px] text-muted-foreground">≈ ${money(D.converted.total, 'EUR', { codeCls: '' })} converted at ${D.converted.rate}, rate date ${D.converted.rateDate}.</div></section>`;
  const banks = card('Banks', D.banks.map((b) => `<div class="flex items-start gap-3 py-2.5 border-t border-border/60 first:border-t-0">${bankDot(b.id)}<div class="flex-1 text-[12px]"><div class="flex items-center justify-between text-[13px] font-medium">${b.name}${fresh(b.state)}</div><div class="text-muted-foreground">Fetched ${b.fetched} · bank date ${b.bankDate}</div><div class="${b.consentDays < 20 ? 'text-stale' : 'text-muted-foreground'}">Consent until ${b.consentEnds} (in ${b.consentDays} days)</div></div></div>`).join(''), { right: link('Connections') });
  return shell('accounts', header('Accounts', 'A balance is what the bank reported; it is not money that is safe to spend.', freshPill() + btn('Refresh all', 'RefreshCw', false, 'max-lg:hidden') + btn('Connect a bank', 'Plus', true)) +
    `<div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px] [&>*]:min-w-0">${summary}${side}</div>
    <div class="grid gap-4 mt-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px] [&>*]:min-w-0"><section class="card overflow-hidden">${accountGroups({ big: true })}</section><div class="space-y-4">${banks}</div></div>`);
}

// ---------- Transactions ----------
function detailPanel() {
  const t = D.transactions.find((x) => x.catBy === 'you');
  const kv = (k, v) => `<div class="flex justify-between gap-3 py-1.5 border-b border-border/60 last:border-b-0 text-[13px]"><dt class="text-muted-foreground">${k}</dt><dd class="text-right">${v}</dd></div>`;
  return `<aside class="card hidden xl:block self-start sticky top-5"><div class="flex items-center gap-2 h-12 px-4 border-b border-border"><h2 class="text-[14px] font-semibold">Transaction</h2><span class="ml-auto text-muted-foreground">${icon('X', 'size-4')}</span></div>
    <div class="p-4"><div class="text-[24px] font-semibold">${money(t.amount, t.ccy, { size: 'big', signed: true })}</div><div class="text-[13px] mt-0.5">${t.payee}</div><div class="text-[12px] text-muted-foreground">${t.date} · ${t.account} · Booked</div></div>
    <div class="px-4"><div class="flex items-center gap-1.5 text-[12px] font-semibold mb-1">${icon('Landmark', 'size-3.5 text-muted-foreground')}What the bank reported</div><dl class="rounded-md border border-border px-3">${kv('Amount', money(t.amount, t.ccy, { signed: true }))}${kv('Bank text', `<span class="font-mono text-[11px]">${t.text}</span>`)}${kv('Booking date', t.date)}${kv('Bank category', t.was)}${kv('Imported', '18 hours ago')}</dl></div>
    <div class="px-4 mt-4"><div class="flex items-center gap-1.5 text-[12px] font-semibold mb-1 text-manual">${icon('PenLine', 'size-3.5')}Your changes</div><dl class="rounded-md border border-dashed border-manual px-3">${kv('Category', category(t))}${kv('Changed', '2026-11-13 by you')}</dl><button class="mt-2 text-[12px] text-link font-medium">Undo my change</button></div>
    <div class="px-4 mt-4 pb-4"><div class="text-[12px] font-semibold mb-1">Matching</div><p class="text-[12px] text-muted-foreground">Not matched to a commitment. A similar description is a hint, never proof.</p><div class="flex gap-2 mt-2">${btn('Find a match', 'Link2')}${btn('', 'Ellipsis')}</div></div></aside>`;
}
function transactions() {
  const tabs = [['All', 48], ['Needs review', 1], ['Not matched', 38], ['Pending', 1], ['Own transfers', 2]];
  const sel = (l) => `<button class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border bg-surface text-[12px] whitespace-nowrap">${l}${icon('ChevronDown', 'size-3.5 text-muted-foreground')}</button>`;
  return shell('transactions', header('Transactions', 'Exactly as each bank reported them: source amounts, never converted.', freshPill() + btn('Export', 'Download', false, 'max-lg:hidden')) +
    `<div class="flex gap-1 border-b border-border mb-3 overflow-x-auto">${tabs.map(([l, n], i) => `<a class="flex items-center gap-1.5 h-9 px-3 text-[13px] whitespace-nowrap ${i === 0 ? 'border-b-2 border-primary font-semibold' : 'text-muted-foreground'}">${l}<span class="h-5 px-1.5 rounded-full text-[11px] grid place-items-center ${i === 1 ? 'bg-overdue-bg text-overdue font-semibold' : 'bg-muted'}">${n}</span></a>`).join('')}</div>
    <div class="flex flex-wrap items-center gap-2 mb-3"><div class="flex items-center gap-2 h-8 px-2.5 rounded-md border border-border bg-surface text-[12px] text-muted-foreground w-full sm:w-60">${icon('Search', 'size-3.5')}Search payee or bank text</div>${sel('All accounts')}${sel('November 2026')}<span class="max-md:hidden contents">${sel('Category')}${sel('More filters')}</span><span class="ml-auto text-[12px] text-muted-foreground max-md:hidden">12 of 48 · newest first</span></div>
    <div class="grid gap-4 grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_340px]"><section class="card overflow-hidden">${txRows(D.transactions, { detail: true })}<div class="flex items-center justify-between px-4 h-11 border-t border-border text-[12px] text-muted-foreground"><span>${fresh('fresh', { label: false })} Example Bank fetched 18 hours ago · ${fresh('stale', { label: false })} North Bank 3 days ago</span><button class="h-7 px-2.5 rounded-md border border-border text-foreground font-medium">Load more</button></div></section>${detailPanel()}</div>`);
}

export function render(s) { return s === 'accounts' ? accounts() : s === 'transactions' ? transactions() : home(); }
