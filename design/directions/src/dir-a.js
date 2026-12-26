// Direction A: "Ledger Desk". Calm, dense, Night Owl dark-first; one KPI strip, then tables. Same family as the sibling apps.
import * as D from './data.js';
import { money, icon, spark, status, fresh, match, category, provenance, txStatus, split, fmt, isNeg, mmdd, CAVEAT } from './ui.js';

export const title = 'A · Ledger Desk';

const NAV = [
  { items: [['Home', 'House', 'home'], ['Monthly view', 'CalendarDays'], ['Outlook', 'TrendingUp']] },
  { label: 'Money', items: [['Accounts', 'Landmark', 'accounts'], ['Transactions', 'ArrowLeftRight', 'transactions'], ['Bank connections', 'PlugZap', null, 'stale']] },
  { label: 'Commitments', items: [['Commitments', 'Repeat'], ['Payment matches', 'Link2', null, 1], ['Suggestions', 'Sparkles']] },
  { label: 'Organise', items: [['Categories & labels', 'Tags'], ['Merchants', 'Store'], ['Matching rules', 'ListFilter']] },
];

function sidebar(active) {
  const groups = NAV.map((g) => `
    <div class="pt-3">
      ${g.label ? `<div class="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">${g.label}</div>` : ''}
      ${g.items.map(([label, ic, key, badge]) => {
        const on = key === active;
        const b = badge === 'stale' ? `<span class="ml-auto text-stale">${icon('TriangleAlert', 'size-3.5')}</span>` : badge ? `<span class="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-overdue-bg text-overdue text-[11px] font-semibold grid place-items-center">${badge}</span>` : '';
        return `<a class="flex items-center gap-2.5 h-8 px-3 rounded-md text-[13px] ${on ? 'bg-sidebar-active text-foreground font-medium' : 'text-foreground/85 hover:bg-muted'}" ${on ? 'aria-current="page"' : ''}>${icon(ic, 'size-4 ' + (on ? 'text-primary' : 'text-muted-foreground'))}<span>${label}</span>${b}</a>`;
      }).join('')}
    </div>`).join('');
  return `<nav aria-label="Main" class="hidden lg:flex fixed top-12 bottom-0 left-0 w-56 flex-col bg-sidebar border-r border-border px-2 pb-3 overflow-y-auto">
    ${groups}
    <div class="pt-3"><a class="flex items-center gap-2.5 h-8 px-3 rounded-md text-[13px] text-foreground/85">${icon('Settings', 'size-4 text-muted-foreground')}Settings${icon('ChevronRight', 'size-3.5 ml-auto text-muted-foreground')}</a></div>
    <div class="mt-auto"><a class="flex items-center gap-2.5 h-8 px-3 text-[13px] text-muted-foreground">${icon('PanelLeftClose', 'size-4')}Collapse</a></div>
  </nav>`;
}

function topbar() {
  return `<header class="fixed inset-x-0 top-0 z-10 h-12 flex items-center gap-3 px-3 lg:px-4 bg-surface border-b border-border">
    <button class="lg:hidden size-10 grid place-items-center -ml-1 rounded-md" aria-label="Open navigation">${icon('Menu', 'size-5')}</button>
    <a class="flex items-center gap-2 font-semibold text-[15px]"><span class="size-6 rounded-md bg-primary text-primary-foreground grid place-items-center">${icon('CalendarCheck', 'size-3.5')}</span>Ledger</a>
    <div class="ml-auto flex items-center gap-2">
      <a class="flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-border text-[12px]" title="Worst state across 2 banks">${icon('TriangleAlert', 'size-3.5 text-stale')}<span class="hidden sm:inline">Bank data: 1 of 2 banks stale</span><span class="sm:hidden">1 stale</span></a>
      <div class="hidden lg:flex items-center rounded-md border border-border p-0.5">
        ${['Sun', 'Moon', 'Monitor'].map((i, n) => `<span class="size-7 grid place-items-center rounded ${(document.documentElement.dataset.theme === 'dark' ? n === 1 : n === 0) ? 'bg-muted text-foreground' : 'text-muted-foreground'}">${icon(i, 'size-3.5')}</span>`).join('')}
      </div>
      <span class="size-7 rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[11px] font-semibold">${D.user.initials}</span>
    </div>
  </header>`;
}

function shell(active, content) {
  return `${topbar()}${sidebar(active)}<main id="main" class="pt-12 lg:pl-56"><div class="mx-auto max-w-[1280px] px-4 py-4 lg:px-6 lg:py-5">${content}</div></main>`;
}

function header(title, desc, actions = '') {
  return `<div class="flex flex-wrap items-start gap-3 mb-4">
    <div class="min-w-0 flex-1"><h1 class="text-[22px] leading-7 font-semibold tracking-tight">${title}</h1><p class="text-[13px] text-muted-foreground mt-0.5">${desc}</p></div>
    <div class="flex items-center gap-2">${actions}</div></div>`;
}
const btn = (label, ic, primary = false, cls = '') => `<button class="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[13px] font-medium ${primary ? 'bg-primary text-primary-foreground' : 'border border-border-control/60 bg-surface'} ${cls}">${ic ? icon(ic, 'size-3.5') : ''}${label}</button>`;

function section(title, ic, body, { link, count, cls = '', flush = false } = {}) {
  return `<section class="card ${cls}">
    <div class="flex items-center gap-2 h-10 px-4 border-b border-border">${icon(ic, 'size-4 text-muted-foreground')}<h2 class="text-[13px] font-semibold">${title}</h2>${count != null ? `<span class="h-5 px-1.5 rounded-full bg-muted text-[11px] font-semibold grid place-items-center">${count}</span>` : ''}${link ? `<a class="ml-auto text-[12px] text-link">${link} →</a>` : ''}</div>
    <div class="${flush ? '' : 'p-4'}">${body}</div></section>`;
}
const label = (t) => `<div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">${t}</div>`;
const th = 'h-8 px-3 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground bg-muted/50';

// ---------- Home ----------
function kpis() {
  const [eur, gbp] = D.balances;
  const [fe, fg] = D.flows;
  const cell = (lab, value, sub, sub2 = '') => `<div class="p-3 lg:px-4 lg:py-3 min-w-0">${label(lab)}<div class="mt-1 text-[20px] leading-7 font-semibold">${value}</div><div class="text-[12px] text-muted-foreground mt-0.5">${sub}</div>${sub2 ? `<div class="text-[12px] text-muted-foreground">${sub2}</div>` : ''}</div>`;
  return `<div class="card grid grid-cols-2 lg:grid-cols-6 divide-border [&>*]:border-border lg:divide-x max-lg:[&>*:nth-child(odd)]:border-r max-lg:[&>*:nth-child(n+3)]:border-t mb-4">
    ${cell('EUR balance', money(eur.balance, 'EUR', { size: 'hero' }), `5 accounts · ${fresh('fresh')}`, 'bank date 2026-11-17')}
    ${cell('GBP balance', money(gbp.balance, 'GBP', { size: 'hero' }), `1 account · ${fresh('stale')}`, 'bank date 2026-11-14')}
    ${cell('Money in · Nov', money(fe.inn, 'EUR', { size: 'hero' }), `<span class="text-foreground num">+70.00</span> vs October`, `+ ${money(fg.inn, 'GBP')}`)}
    ${cell('Money out · Nov', money(fe.out, 'EUR', { size: 'hero' }), `<span class="text-foreground num">−199.65</span> vs October`, `+ ${money(fg.out, 'GBP')}`)}
    ${cell('Still due · Nov', money('112.29', 'EUR', { size: 'hero' }), '4 items · next 11-22', `+ ${money('34.00', 'GBP')}`)}
    <div class="p-3 lg:px-4 lg:py-3 border-l-[3px] !border-l-overdue">${label('Overdue')}<div class="mt-1 text-[20px] leading-7 font-semibold">${money('65.00', 'EUR', { size: 'hero' })}</div><div class="text-[12px] text-muted-foreground mt-0.5 flex items-center gap-1">${icon('TriangleAlert', 'size-3.5 text-overdue')}2 items · oldest 10-15</div></div>
  </div>`;
}

function accountsTable(compact = false) {
  const bank = (id) => D.banks.find((b) => b.id === id);
  const rows = D.kinds.map((k) => {
    const accs = D.accounts.filter((a) => a.kind === k.id);
    const tot = D.groupTotals[k.id].map((t) => money(t.total, t.ccy, { cls: 'font-semibold' })).join('<span class="text-muted-foreground"> · </span>');
    return `<tr class="bg-muted/40"><td colspan="${compact ? 3 : 4}" class="px-3 h-8 text-[12px] font-semibold">${k.label} <span class="font-normal text-muted-foreground">· ${accs.length}</span></td><td colspan="2" class="px-3 text-right text-[13px]">${tot}</td></tr>` +
      accs.map((a) => { const b = bank(a.bank); return `<tr class="border-t border-border/70">
        <td class="px-3 h-10"><div class="text-[13px] font-medium">${a.name} <span class="font-mono text-[11px] text-muted-foreground">••${a.hint}</span></div></td>
        <td class="px-3 text-[13px] text-muted-foreground">${b.name}</td>
        ${compact ? '' : `<td class="px-3 text-[12px]">${fresh(b.state)} <span class="text-muted-foreground">· ${b.fetched}</span></td>`}
        <td class="px-3 text-[12px] text-muted-foreground num">${b.bankDate}</td>
        <td class="px-3 w-[96px]">${spark(a.spark, { w: 80, h: 22, cls: isNeg(a.change) ? 'text-muted-foreground' : 'text-chart-2' })}</td>
        <td class="px-3 text-right text-[13px]">${money(a.balance, a.ccy)}</td></tr>`; }).join('');
  }).join('');
  return `<table class="w-full hidden lg:table"><thead><tr><th class="${th}">Account</th><th class="${th}">Bank</th>${compact ? '' : `<th class="${th}">Freshness</th>`}<th class="${th}">Bank date</th><th class="${th}">30 days</th><th class="${th} text-right">Balance</th></tr></thead><tbody>${rows}</tbody></table>
  <ul class="lg:hidden">${D.kinds.map((k) => `<li class="px-3 py-1.5 bg-muted/40 text-[12px] font-semibold flex justify-between"><span>${k.label}</span><span>${D.groupTotals[k.id].map((t) => money(t.total, t.ccy)).join(' · ')}</span></li>` + D.accounts.filter((a) => a.kind === k.id).map((a) => { const b = bank(a.bank); return `<li class="px-3 py-2 border-t border-border/70 flex items-center gap-3"><div class="min-w-0 flex-1"><div class="text-[14px] font-medium truncate">${a.name}</div><div class="text-[12px] text-muted-foreground flex items-center gap-1.5">${fresh(b.state, { label: false })}${b.name} · bank date ${b.bankDate}</div></div><div class="text-right text-[14px]">${money(a.balance, a.ccy)}</div></li>`; }).join('')).join('')}</ul>`;
}

function attention() {
  const tone = { overdue: 'text-overdue', upcoming: 'text-upcoming', stale: 'text-stale', neutral: 'text-muted-foreground' };
  return `<ul>${D.attention.map((a) => `<li class="flex items-start gap-3 px-4 py-2.5 border-t border-border/70 first:border-t-0">${icon(a.icon, 'size-4 mt-0.5 ' + tone[a.tone])}<div class="min-w-0 flex-1"><div class="text-[13px] font-medium">${a.text}</div><div class="text-[12px] text-muted-foreground">${a.sub}</div></div>${icon('ChevronRight', 'size-4 text-muted-foreground mt-0.5')}</li>`).join('')}</ul>`;
}

function monthBlock() {
  const open = D.month.items.filter((i) => i.status !== 'paid').sort((a, b) => (a.status === 'overdue' ? 0 : 1) - (b.status === 'overdue' ? 0 : 1) || a.date.localeCompare(b.date));
  const eur = D.month.totals[0];
  return `<div class="p-4 pb-3"><div class="flex items-baseline justify-between text-[13px] mb-2"><span><strong class="font-semibold">2 of 6</strong> EUR commitments paid</span><span class="text-muted-foreground">${money(eur.paid, 'EUR')} paid of ${money(eur.scheduled, 'EUR')}</span></div>${split(eur)}
    <div class="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[12px] text-muted-foreground"><span class="flex items-center gap-1.5"><i class="size-2 rounded-full bg-paid"></i>Paid ${fmt(eur.paid)}</span><span class="flex items-center gap-1.5"><i class="size-2 rounded-full bg-overdue"></i>Overdue ${fmt(eur.overdue)}</span><span class="flex items-center gap-1.5"><i class="size-2 rounded-full bg-chart-1"></i>Upcoming ${fmt(eur.upcoming)} EUR</span><span>· GBP: 34.00 upcoming</span></div></div>
    <table class="w-full"><thead class="hidden lg:table-header-group"><tr><th class="${th}">Due</th><th class="${th}">Commitment</th><th class="${th}">Status</th><th class="${th} text-right">Amount</th><th class="${th} w-10"></th></tr></thead><tbody>
    ${open.map((i) => `<tr class="border-t border-border/70"><td class="px-3 h-10 text-[12px] num text-muted-foreground max-lg:hidden">${mmdd(i.date)}</td><td class="px-3 py-1.5"><div class="text-[13px] font-medium">${i.name}</div>${i.plan ? `<div class="text-[12px] text-muted-foreground flex items-center gap-1">${icon('Hourglass', 'size-3')}Carried in · planned for ${i.plan}</div>` : `<div class="text-[12px] text-muted-foreground lg:hidden">Due ${i.date}</div>`}</td><td class="px-3">${status(i.status, { size: 'xs' })}</td><td class="px-3 text-right text-[13px]">${money(i.amount, i.ccy)}</td><td class="pr-2 text-muted-foreground max-lg:hidden">${icon('Ellipsis', 'size-4')}</td></tr>`).join('')}
    </tbody></table>`;
}

function outlook() {
  return D.balances.map((b) => `<div class="px-4 py-3 border-t border-border/70 first:border-t-0">
    <div class="flex items-center justify-between mb-1.5"><span class="text-[12px] font-semibold">${b.ccy}</span><span class="text-[12px] text-muted-foreground">bank date ${b.bankDate} · ${fresh(b.state)}</span></div>
    <dl class="text-[13px] space-y-1">
      <div class="flex justify-between"><dt class="text-muted-foreground">Bank balance</dt><dd>${money(b.balance, b.ccy)}</dd></div>
      <div class="flex justify-between"><dt class="text-muted-foreground">Commitments still due</dt><dd>${money('-' + b.stillDue, b.ccy)}</dd></div>
      <div class="flex justify-between border-t border-border/70 pt-1"><dt class="text-muted-foreground">Balance minus still due</dt><dd>${money(b.less, b.ccy)}</dd></div>
    </dl></div>`).join('') + `<p class="px-4 pb-3 pt-1 text-[12px] text-muted-foreground flex gap-1.5">${icon('Info', 'size-3.5 mt-0.5')}${CAVEAT}</p>`;
}

function txTable(list, { full = false } = {}) {
  return `<table class="w-full hidden lg:table"><thead><tr><th class="${th}">Date</th><th class="${th}">Bank text</th><th class="${th}">Account</th>${full ? `<th class="${th}">Category</th>` : ''}<th class="${th}">Status</th><th class="${th}">Matching</th><th class="${th} text-right">Amount</th></tr></thead><tbody>
    ${list.map((t) => `<tr class="border-t border-border/70 h-10"><td class="px-3 text-[12px] num text-muted-foreground whitespace-nowrap">${t.date}</td><td class="px-3"><div class="text-[13px] font-medium">${t.payee}</div>${full ? `<div class="text-[11px] font-mono text-muted-foreground">${t.text}</div>` : ''}</td><td class="px-3 text-[13px] text-muted-foreground">${t.account}</td>${full ? `<td class="px-3">${category(t)}</td>` : ''}<td class="px-3">${txStatus(t.status)}</td><td class="px-3">${match(t, { size: 'xs' })}</td><td class="px-3 text-right text-[13px] ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true })}</td></tr>`).join('')}
  </tbody></table>
  <ul class="lg:hidden">${list.map((t) => `<li class="px-3 py-2.5 border-t border-border/70 first:border-t-0"><div class="flex justify-between gap-3"><span class="text-[14px] font-medium truncate">${t.payee}</span><span class="text-[14px] ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true })}</span></div><div class="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-[12px] text-muted-foreground"><span class="num">${t.date}</span>·<span>${t.account}</span>${t.status === 'pending' ? txStatus('pending') : ''}${match(t, { size: 'xs' })}${full && t.catBy === 'you' ? category(t) : ''}</div></li>`).join('')}</ul>`;
}

function home() {
  return shell('home', header('Home', `Today 2026-11-18<span class="max-lg:hidden"> (${D.zone}) · Example Bank fetched 18 hours ago · North Bank 3 days ago</span>`, btn('Refresh', 'RefreshCw', false, 'max-lg:hidden') + btn('Record a payment', 'Plus', true)) +
    kpis() +
    `<div class="grid gap-4 lg:grid-cols-3">
      ${section('Accounts', 'Landmark', accountsTable(true), { link: 'All accounts', cls: 'lg:col-span-2 max-lg:order-2', flush: true })}
      ${section('Needs attention', 'Flag', attention(), { count: 5, flush: true, cls: 'max-lg:order-1' })}
      ${section('November 2026', 'CalendarDays', monthBlock(), { link: 'Monthly view', cls: 'lg:col-span-2 max-lg:order-3', flush: true })}
      ${section('Outlook through November', 'TrendingUp', outlook(), { link: 'Outlook', flush: true, cls: 'max-lg:order-4' })}
      ${section('Latest bank transactions', 'ArrowLeftRight', txTable(D.transactions.slice(0, 5)), { link: 'All transactions', cls: 'lg:col-span-3 max-lg:order-5', flush: true })}
    </div>`);
}

// ---------- Accounts ----------
function accounts() {
  const conv = D.converted;
  const tiles = D.balances.map((b) => `<div class="card p-4 ${b.state === 'stale' ? 'border-l-[3px] border-l-stale' : ''}">${label(b.ccy + ' balance')}<div class="mt-1 text-[22px] font-semibold">${money(b.balance, b.ccy, { size: 'hero' })}</div><div class="text-[12px] text-muted-foreground mt-1 flex flex-wrap gap-x-2">${b.accounts} account${b.accounts > 1 ? 's' : ''} · ${fresh(b.state)} · fetched ${b.fetched} · bank date ${b.bankDate}</div></div>`).join('');
  return shell('accounts', header('Accounts', 'A balance is what the bank reported; it is not money that is safe to spend.', btn('All transactions', 'ArrowLeftRight', false, 'max-lg:hidden') + btn('Bank connections', 'PlugZap')) +
    `<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 mb-2">${tiles}
      <div class="card p-4 bg-muted/40">${label('Converted, for reference')}<div class="mt-1 text-[16px] font-semibold">≈ ${money(conv.total, 'EUR')}</div><div class="text-[12px] text-muted-foreground mt-1">All currencies converted to EUR at ${conv.rate}, rate date ${conv.rateDate}. Includes a stale GBP balance.</div></div></div>
    <p class="text-[12px] text-muted-foreground mb-4 flex items-center gap-1.5">${icon('Info', 'size-3.5')}Totals are per currency. The converted figure is secondary and never used for the outlook.</p>
    ${section('All accounts', 'Landmark', accountsTable(false), { count: 6, flush: true })}
    <label class="flex items-center gap-2 mt-3 text-[13px] text-muted-foreground"><span class="w-8 h-4.5 rounded-full bg-chart-track inline-block relative"><i class="absolute left-0.5 top-0.5 size-3.5 rounded-full bg-surface border border-border"></i></span>Show accounts no longer reported (0)</label>`);
}

// ---------- Transactions ----------
function filters() {
  const sel = (l) => `<button class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border-control/60 bg-surface text-[13px] whitespace-nowrap">${l}${icon('ChevronDown', 'size-3.5 text-muted-foreground')}</button>`;
  return `<div class="flex flex-wrap items-center gap-2 mb-3">
    <div class="flex items-center gap-2 h-8 px-2.5 rounded-md border border-border-control/60 bg-surface text-[13px] text-muted-foreground w-full lg:w-64">${icon('Search', 'size-3.5')}Search bank text or payee</div>
    ${sel('Account: All')}${sel('2026-11-01 → 2026-11-18')}<span class="max-lg:hidden contents">${sel('Status: All')}</span>${sel('Matching: All')}<span class="max-lg:hidden contents">${sel('More')}</span>
    <span class="inline-flex items-center gap-1 h-7 px-2 rounded-full bg-secondary text-secondary-foreground text-[12px]">November${icon('X', 'size-3')}</span>
  </div>`;
}
function transactions() {
  return shell('transactions', header('Transactions', 'Exactly as each bank reported them: source amounts, never converted.', btn('Export CSV', 'Download', false, 'max-lg:hidden')) + filters() +
    `<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground mb-2"><span>12 of 48 shown · newest first</span><span class="max-lg:hidden">·</span><span class="flex items-center gap-1">${fresh('fresh')} Example Bank, fetched 18 hours ago</span><span class="flex items-center gap-1">${fresh('stale')} North Bank, fetched 3 days ago</span><span class="ml-auto max-lg:hidden flex items-center gap-3"><span class="flex items-center gap-1">${icon('PenLine', 'size-3.5 text-manual')}changed by you</span><span class="flex items-center gap-1">${icon('Landmark', 'size-3.5')}as the bank sent it</span></span></div>
    <section class="card overflow-hidden">${txTable(D.transactions, { full: true })}</section>
    <div class="flex justify-center mt-3">${btn('Load more', 'ChevronDown')}</div>`);
}

export function render(s) { return s === 'accounts' ? accounts() : s === 'transactions' ? transactions() : home(); }
