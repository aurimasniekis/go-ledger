// Spec v2 Home in direction B. Attention strip on top, Balance counts day-to-day accounts only, caveat beside it.
import { money, icon, spark, status, fresh, match, split, fmt, isNeg, shortDate } from '../ui.js';
import * as V from './data.js';
import { shell, cardHead, viewAll, chip, big, avatar, iconBox, btn, caveat, purposeOf, countsChip } from './shell.js';

const TONE = { error: 'bg-error-bg text-error', overdue: 'bg-overdue-bg text-overdue', upcoming: 'bg-upcoming-bg text-upcoming', stale: 'bg-stale-bg text-stale', neutral: 'bg-muted text-muted-foreground' };
const KIND_ICON = { Housing: 'House', Service: 'Smartphone', Server: 'Server', Insurance: 'ShieldCheck', Utility: 'Zap', Subscription: 'Clapperboard', Domain: 'Globe' };

function attentionStrip() {
  return `<section aria-labelledby="att-h" class="card p-2.5 lg:col-span-12 max-lg:order-3 max-lg:p-4">
    <div class="flex items-center gap-2 lg:flex-row max-lg:flex-col max-lg:items-stretch">
      <h2 id="att-h" class="flex items-center gap-2 text-[13px] font-semibold px-2 shrink-0 max-lg:px-0 max-lg:text-[15px] max-lg:mb-1">Needs attention <span class="min-w-5 h-5 px-1.5 rounded-full bg-overdue text-surface text-[11px] font-bold grid place-items-center">${V.attention.length}</span></h2>
      <ul class="flex flex-wrap gap-1.5 min-w-0 max-lg:flex-col max-lg:gap-1">${V.attention.map((a) => `<li><a class="flex items-center gap-2 h-9 max-lg:h-11 pl-1 pr-2.5 rounded-xl bg-muted text-[12.5px] font-medium whitespace-nowrap hover:ring-1 hover:ring-border-control">
        <span class="size-7 rounded-lg grid place-items-center ${TONE[a.tone]}">${icon(a.icon, 'size-3.5')}</span>${a.text}${icon('ChevronRight', 'size-3.5 text-muted-foreground max-lg:ml-auto')}</a></li>`).join('')}</ul>
    </div>
  </section>`;
}

function balanceCard() {
  const [eur, gbp] = V.balances;
  return `<section aria-labelledby="bal-h" class="card p-5 lg:col-span-5 max-lg:order-1 flex flex-col">
    ${cardHead(`<span id="bal-h" class="flex items-center gap-2">${iconBox('WalletCards', 'bg-secondary text-secondary-foreground', 'size-8')}Balance<span class="text-[12px] font-normal text-muted-foreground">day-to-day accounts</span></span>`, viewAll('Accounts'))}
    <div>${big(eur.balance, 'EUR', 44)}</div>
    <p class="mt-1.5 text-[12.5px] text-foreground/90 flex items-start gap-1.5">${icon('Info', 'size-3.5 mt-0.5 text-muted-foreground')}<span>As each bank last reported · <strong class="font-semibold">not money that is safe to spend</strong></span></p>
    <p class="mt-1 text-[12px] text-muted-foreground flex flex-wrap items-center gap-x-1.5">2 accounts · bank date 2026-11-17 · fetched 18 h ago · ${fresh('fresh')}</p>
    <div class="mt-4 rounded-xl bg-muted p-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <div>${big(gbp.balance, 'GBP', 22)}</div>
      ${chip(icon('TriangleAlert', 'size-3') + 'Stale · fetched 3 days ago', 'bg-stale-bg text-stale')}
      <div class="basis-full text-[11.5px] text-muted-foreground">1 account · bank date 2026-11-14</div>
    </div>
    <div class="mt-2 rounded-xl border border-dashed border-border-control/60 px-3 py-2 text-[11.5px] text-muted-foreground"><span class="text-foreground font-semibold num">≈ ${fmt(V.converted.total)} EUR</span> both currencies, converted for reference at ${V.converted.rateDate} rates · includes the stale GBP balance</div>
    <p class="mt-auto pt-3 text-[11.5px] text-muted-foreground">Savings, emergency fund and cards are not counted. <a class="text-link font-medium">Change what counts</a></p>
  </section>`;
}

function savingsCard() {
  const row = (pid) => { const p = purposeOf(pid); const t = V.purposeTotals[pid][0]; return `<li class="flex items-center gap-3 py-2.5 border-t border-border first:border-t-0 first:pt-0">${iconBox(p.icon, 'bg-muted text-foreground', 'size-8')}<div class="min-w-0 flex-1"><div class="text-[13px] font-semibold">${p.label}</div><div class="text-[11.5px] text-muted-foreground">${t.count} account${t.count > 1 ? 's' : ''}</div></div><div class="text-[17px] font-semibold">${money(t.total, t.ccy, { codeCls: 'text-muted-foreground text-[11px] font-medium' })}</div></li>`; };
  return `<section aria-labelledby="sav-h" class="card p-5 lg:col-span-3 max-lg:order-2 flex flex-col">
    ${cardHead(`<span id="sav-h" class="flex items-center gap-2">${iconBox('PiggyBank', 'bg-secondary text-secondary-foreground', 'size-8')}Savings</span>`, viewAll('Accounts'))}
    <ul>${row('savings')}${row('emergency_fund')}</ul>
    <div class="mt-auto pt-3 border-t border-border flex items-center justify-between text-[12px]"><span class="flex items-center gap-1.5 text-muted-foreground">${icon('CreditCard', 'size-3.5')}Owed on cards</span>${money('-412.37', 'EUR', { cls: 'font-semibold' })}</div>
    <p class="mt-2 text-[11.5px] text-muted-foreground">Bank date 2026-11-17 · ${fresh('fresh')} · not in Balance</p>
  </section>`;
}

function flowCard(kind) {
  const [e, g] = V.flows; const isIn = kind === 'in';
  const bars = isIn ? e.inSpark : e.outSpark; const mx = Math.max(...bars) || 1;
  return `<section aria-labelledby="flow-${kind}" class="card p-5 lg:col-span-2 max-lg:order-5 flex flex-col">
    <h2 id="flow-${kind}" class="flex items-center gap-2 text-[13px] text-muted-foreground font-medium">${iconBox(isIn ? 'ArrowDownLeft' : 'ArrowUpRight', isIn ? 'bg-paid-bg text-paid' : 'bg-muted text-foreground', 'size-8')}<span>Money ${isIn ? 'in' : 'out'}<br/><span class="text-[11.5px]">Nov so far</span></span></h2>
    <div class="mt-3">${big(isIn ? e.inn : e.out, 'EUR', 26)}</div>
    <div class="mt-1 text-[11.5px] text-muted-foreground">1-18 Oct: ${money(isIn ? e.innPrev : e.outPrev, 'EUR', { cls: 'text-foreground' })}</div>
    <div class="mt-3 flex items-end gap-1 h-8" aria-hidden="true">${bars.map((v, i) => `<i class="flex-1 rounded-sm ${i === bars.length - 1 ? 'bg-chart-1' : 'bg-chart-track'}" style="height:${Math.max(8, (v / mx) * 100)}%"></i>`).join('')}</div>
    <div class="mt-3 pt-2.5 border-t border-border text-[12px] text-muted-foreground flex justify-between"><span>GBP</span>${money(isIn ? g.inn : g.out, 'GBP', { cls: 'text-foreground' })}</div>
    <p class="pt-2 text-[11px] text-muted-foreground">${isIn ? 'Booked only · 1 own transfer you marked is left out' : '<a class="text-link font-medium">1 possible own transfer</a> still counted'}</p>
  </section>`;
}

function monthCard() {
  const items = V.month.items;
  const overdue = items.filter((i) => i.status === 'overdue');
  const next = items.filter((i) => i.status === 'upcoming').slice(0, 3);
  const stat = (l, v, dot, sub) => `<div class="min-w-0"><div class="flex items-center gap-1.5 text-[12px] text-muted-foreground"><i class="size-2 rounded-full ${dot}"></i>${l}</div><div class="mt-0.5 text-[20px] font-semibold">${money(v, 'EUR', { codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div><div class="text-[11px] text-muted-foreground">${sub}</div></div>`;
  const row = (i) => `<li class="flex items-center gap-2.5 rounded-xl p-2 ${i.status === 'overdue' ? 'bg-overdue-bg/60' : 'bg-muted'}">
      <span class="size-8 rounded-lg bg-surface grid place-items-center ${i.status === 'overdue' ? 'text-overdue' : 'text-muted-foreground'}">${icon(KIND_ICON[i.kind] || 'Repeat', 'size-4')}</span>
      <div class="min-w-0 flex-1"><div class="text-[13px] font-semibold truncate">${i.name}</div><div class="text-[11px] text-muted-foreground truncate">${i.plan ? 'From October · planned ' + i.plan : i.status === 'overdue' ? 'Due ' + shortDate(i.date) + ' · suggestion waiting' : 'Due ' + shortDate(i.date)}</div></div>
      <div class="text-right shrink-0"><div class="text-[13px] font-semibold">${money(i.amount, i.ccy, { codeCls: 'text-muted-foreground font-medium text-[11px]' })}</div><div class="mt-0.5">${status(i.status, { size: 'xs' })}</div></div></li>`;
  const e = V.month.totals[0];
  return `<section aria-labelledby="mon-h" class="card p-5 lg:col-span-7 max-lg:order-4">
    ${cardHead('<span id="mon-h">November commitments</span>', viewAll('Monthly view'))}
    <div class="grid grid-cols-3 gap-3">${stat('Paid', e.paid, 'bg-paid', '2 of 6 this month')}${stat('Upcoming', '92.29', 'bg-chart-1', '3 not yet due · next 22 Nov')}${stat('Overdue', '65.00', 'bg-overdue', '2 · since 2026-10-15')}</div>
    <div class="mt-3">${split({ paid: e.paid, overdue: '65.00', upcoming: '92.29', ccy: 'EUR' }, { h: 'h-2.5' })}</div>
    <p class="mt-2 text-[11.5px] text-muted-foreground">Also 34.00 GBP upcoming. Currencies are never added together.</p>
    <div class="mt-3 grid md:grid-cols-2 gap-3">
      <div><h3 class="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground mb-1.5">Overdue</h3><ul class="space-y-1.5">${overdue.map(row).join('')}</ul></div>
      <div><h3 class="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground mb-1.5">Next due</h3><ul class="space-y-1.5">${next.map(row).join('')}</ul></div>
    </div>
  </section>`;
}

function outlookCard() {
  const r = (l, f) => `<tr class="border-t border-border"><th scope="row" class="py-1.5 text-left font-normal text-muted-foreground">${l}</th>${V.balances.map((b) => `<td class="py-1.5 text-right">${money(f(b), b.ccy, { codeCls: 'text-muted-foreground text-[11px]' })}</td>`).join('')}</tr>`;
  return `<section aria-labelledby="out-h" class="card p-5 lg:col-span-5 max-lg:order-6">
    ${cardHead('<span id="out-h">Outlook through November</span>', viewAll('Outlook'))}
    <table class="w-full text-[13px]"><thead><tr><th class="sr-only">Figure</th>${V.balances.map((b) => `<th scope="col" class="pb-1 text-right text-[11px] uppercase tracking-wider font-semibold text-muted-foreground">${b.ccy}</th>`).join('')}</tr></thead><tbody>
      ${r('Balance, day-to-day', (b) => b.balance)}${r('Commitments still due', (b) => b.stillDue)}${r('Balance minus still due', (b) => b.less)}
    </tbody></table>
    ${caveat('mt-3')}
    <p class="mt-1.5 text-[11.5px] text-muted-foreground flex items-center gap-1.5">${icon('TriangleAlert', 'size-3.5 text-stale')}The GBP balance is 3 days old.</p>
  </section>`;
}

function accountsCard() {
  const rows = ['day_to_day', 'savings', 'emergency_fund', 'credit_card'].map((pid) => { const p = purposeOf(pid); const t = V.purposeTotals[pid]; const n = t.reduce((s, x) => s + x.count, 0);
    return `<li class="py-2.5 flex items-center gap-3 border-t border-border first:border-t-0">${iconBox(p.icon, 'bg-secondary text-secondary-foreground')}<div class="flex-1 min-w-0"><div class="text-[13px] font-semibold flex items-center gap-2">${pid === 'credit_card' ? 'Owed on cards' : p.label}${pid === 'day_to_day' ? countsChip(true) : ''}</div><div class="text-[11.5px] text-muted-foreground">${n} account${n > 1 ? 's' : ''}</div></div><div class="text-right text-[14px] font-semibold space-y-0.5">${t.map((x) => `<div>${money(x.total, x.ccy, { codeCls: 'text-muted-foreground font-medium text-[11px]' })}</div>`).join('')}</div></li>`; }).join('');
  return `<section aria-labelledby="acc-h" class="card p-5 lg:col-span-5 max-lg:order-7">${cardHead('<span id="acc-h">Accounts by purpose</span>', viewAll())}<ul>${rows}</ul></section>`;
}

function txCard(n = 5) {
  return `<section aria-labelledby="tx-h" class="card p-5 lg:col-span-7 max-lg:order-8">
    ${cardHead('<span id="tx-h">Latest bank transactions</span>', viewAll())}
    <ul class="divide-y divide-border">${V.transactions.slice(0, n).map((t) => `<li class="flex items-center gap-3 py-2">${avatar(t.payee)}<div class="min-w-0 flex-1"><div class="text-[13px] font-semibold truncate">${t.payee}</div><div class="text-[11.5px] text-muted-foreground truncate">${shortDate(t.date)} · ${t.account}${t.status === 'pending' ? ' · Pending' : ''}</div></div><div class="max-md:hidden">${(t.match === 'possible' ? '<span class="inline-flex items-center gap-1 h-5 px-1.5 rounded-full border border-dashed border-border-control text-[11px] text-muted-foreground whitespace-nowrap">Possible own transfer?</span>' : match(t, { size: 'xs' }))}</div><div class="text-right w-28 shrink-0 text-[13px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true, codeCls: 'text-muted-foreground font-medium text-[11px]' })}</div></li>`).join('')}</ul>
  </section>`;
}

export function home() {
  const actions = '';
  return shell('home', 'Home', 'Wednesday 18 November 2026 · bank data from 2 banks', `<div class="flex flex-col gap-4 lg:grid lg:grid-cols-12 [&>*]:min-w-0">
    ${attentionStrip()}${balanceCard()}${savingsCard()}${flowCard('in')}${flowCard('out')}${monthCard()}${outlookCard()}${accountsCard()}${txCard()}
  </div>`, { actions });
}
