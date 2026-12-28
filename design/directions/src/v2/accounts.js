// Spec v2 Accounts and Account detail in direction B. Grouped by purpose; purpose control on the detail page.
import { money, icon, spark, fresh, fmt, isNeg, shortDate } from '../ui.js';
import * as V from './data.js';
import { shell, cardHead, viewAll, chip, big, avatar, iconBox, btn, purposeOf, purposeChip, countsChip } from './shell.js';

const bankOf = (id) => V.banks.find((b) => b.id === id);
const fetchLine = (b) => `<span class="inline-flex items-center gap-1">${b.state === 'fresh' ? fresh('fresh', { label: false }) : icon('TriangleAlert', 'size-3.5 text-stale')}fetched ${b.fetched} · bank ${b.bankDate}</span>`;

function summaryTiles() {
  const [eur, gbp] = V.balances;
  const tile = (b) => `<section class="card p-5 flex flex-col"><div class="flex items-center justify-between text-[13px] text-muted-foreground"><span>Balance · ${b.ccy}</span>${b.state === 'fresh' ? fresh('fresh') : chip(icon('TriangleAlert', 'size-3') + 'Stale', 'bg-stale-bg text-stale')}</div><div class="mt-2">${big(b.balance, b.ccy, 32)}</div><div class="mt-1 text-[12px] text-muted-foreground">${b.accounts} day-to-day account${b.accounts > 1 ? 's' : ''} · fetched ${b.fetched}<br/>bank date ${b.bankDate}</div><div class="mt-auto pt-3 -mx-1">${spark(b.spark, { w: 300, h: 36, cls: b.state === 'stale' ? 'text-muted-foreground' : 'text-chart-1', fill: true, strokeW: 2, fluid: true })}</div></section>`;
  return `<div class="grid gap-4 grid-cols-[minmax(0,1fr)] sm:grid-cols-2 lg:grid-cols-4">${tile(eur)}${tile(gbp)}
    <section class="card p-5"><div class="text-[13px] text-muted-foreground flex items-center gap-1.5">${icon('PiggyBank', 'size-4')}Savings and emergency fund</div><div class="mt-2">${big('14590.55', 'EUR', 22)}</div><div class="text-[12px] text-muted-foreground">savings · 2 accounts</div><div class="mt-1.5">${big('5000.00', 'EUR', 22)}</div><div class="text-[12px] text-muted-foreground">emergency fund · 1 account</div></section>
    <section class="card p-5"><div class="text-[13px] text-muted-foreground flex items-center gap-1.5">${icon('CreditCard', 'size-4')}Owed</div><div class="mt-2">${big('-412.37', 'EUR', 32)}</div><div class="mt-1 text-[12px] text-muted-foreground">1 credit card · bank date 2026-11-17<br/>Never added to Balance.</div></section>
  </div>`;
}

function group(pid) {
  const p = purposeOf(pid); const accs = V.accounts.filter((a) => a.purpose === pid); const t = V.purposeTotals[pid];
  return `<section class="card p-5" aria-labelledby="g-${pid}">
    <div class="flex items-center gap-3 mb-1 flex-wrap">${iconBox(p.icon)}<div class="min-w-0"><h2 id="g-${pid}" class="text-[15px] font-semibold flex items-center gap-2 flex-wrap">${p.label}${countsChip(p.counts)}</h2><div class="text-[12px] text-muted-foreground">${p.hint}</div></div><div class="ml-auto text-right text-[16px] font-semibold">${t.map((x) => `<div>${money(x.total, x.ccy, { codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div>`).join('')}</div></div>
    <ul>${accs.map((a) => { const b = bankOf(a.bank); return `<li class="flex items-center gap-3 py-3 border-t border-border ${a.id === 'a7' ? 'bg-muted/60 -mx-2 px-2 rounded-xl' : ''}"><span class="size-9 rounded-full bg-muted grid place-items-center text-[11px] font-bold text-muted-foreground shrink-0">${b.name.split(' ').map((w) => w[0]).join('')}</span>
      <div class="min-w-0 flex-1"><a class="text-[14px] font-semibold">${a.name} <span class="text-[12px] text-muted-foreground font-normal">•• ${a.hint}</span></a><div class="text-[12px] text-muted-foreground flex items-center gap-1.5 flex-wrap">${b.name} · bank type ${a.typeLabel} (${a.type})${a.by === 'you' ? purposeChip(a) : ''}</div></div>
      <div class="max-md:hidden">${spark(a.spark, { w: 110, h: 30, cls: 'text-chart-1' })}</div>
      <div class="text-right lg:w-60 shrink-0"><div class="text-[15px] font-semibold">${money(a.balance, a.ccy, { codeCls: 'text-muted-foreground text-[12px] font-medium' })}</div><div class="text-[11px] text-muted-foreground">${fetchLine(b)}</div></div></li>`; }).join('')}</ul>
  </section>`;
}

export function accounts() {
  const counting = V.purposes.map((p) => `<li class="flex items-center gap-2 py-1.5 text-[13px]">${icon(p.icon, 'size-4 text-muted-foreground')}<span class="flex-1">${p.label}</span>${p.counts ? '<span class="text-paid font-semibold text-[12px]">Counts</span>' : '<span class="text-muted-foreground text-[12px]">Not counted</span>'}</li>`).join('');
  return shell('accounts', 'Accounts', 'Grouped by what each account is for. A balance is what the bank reported; it is not money that is safe to spend.', `${summaryTiles()}
    <div class="grid gap-4 mt-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_320px]"><div class="space-y-4 min-w-0">${['day_to_day', 'savings', 'emergency_fund', 'credit_card'].map(group).join('')}</div>
    <aside class="space-y-4">
      <section class="card p-5">${cardHead('Banks', viewAll('Connections'))}${V.banks.map((b) => `<div class="py-2.5 border-t border-border first:border-t-0"><div class="flex items-center justify-between text-[14px] font-semibold">${b.name}${b.state === 'fresh' ? fresh('fresh') : chip(icon('TriangleAlert', 'size-3') + 'Stale', 'bg-stale-bg text-stale')}</div><div class="text-[12px] text-muted-foreground mt-0.5">Fetched ${b.fetched} · bank date ${b.bankDate}</div><div class="text-[12px] ${b.consentDays <= 14 ? 'text-stale font-medium' : 'text-muted-foreground'}">Consent until ${b.consentEnds} (in ${b.consentDays} days)</div></div>`).join('')}${btn(icon('RefreshCw', 'size-4') + 'Refresh all', 'primary', 'w-full mt-2')}</section>
      <section class="card p-5">${cardHead('What counts in Balance')}<ul>${counting}</ul><p class="mt-2 text-[12px] text-muted-foreground">Balance and the outlook count only these purposes. <a class="text-link font-medium">Change in Settings</a></p></section>
    </aside></div>`);
}

export function account() {
  const a = V.accounts.find((x) => x.id === 'a7'); const b = bankOf(a.bank);
  const hist = [3200, 3200, 3600, 3600, 3600, 3600, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4500, 4500, 4500, 4500, 4500, 4500, 4500, 4500, 5000, 5000, 5000, 5000, 5000];
  const opt = (p) => { const on = p.id === a.purpose; return `<li><label class="flex items-center gap-3 rounded-xl px-3 py-2.5 cursor-pointer ${on ? 'border border-dashed border-manual bg-manual-bg' : 'border border-transparent hover:bg-muted'}">
    <span class="size-4 rounded-full border-2 ${on ? 'border-manual grid place-items-center' : 'border-border-control'}">${on ? '<i class="size-2 rounded-full bg-manual"></i>' : ''}</span>
    ${icon(p.icon, 'size-4 ' + (on ? 'text-manual' : 'text-muted-foreground'))}<span class="flex-1 min-w-0"><span class="block text-[13px] font-semibold ${on ? 'text-manual' : ''}">${p.label}${p.id === 'savings' ? ' <span class="font-normal text-muted-foreground">· bank default</span>' : ''}</span><span class="block text-[11.5px] text-muted-foreground">${p.hint}</span></span>
    ${p.counts ? '<span class="text-[11px] text-paid font-semibold">Counts in Balance</span>' : ''}</label></li>`; };
  const kv = (k, v) => `<div class="flex justify-between gap-3 py-2 border-t border-border first:border-t-0 text-[13px]"><dt class="text-muted-foreground">${k}</dt><dd class="text-right">${v}</dd></div>`;
  return shell('accounts', a.name + ' <span class="text-muted-foreground font-normal text-[18px]">•• ' + a.hint + '</span>', 'Example Bank · through Enable Banking · connection active', `
    <div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_380px]">
      <div class="space-y-4 min-w-0">
        <div class="lg:hidden card p-4 flex items-center gap-3"><span class="text-[13px] text-muted-foreground">Purpose</span>${purposeChip(a)}<a class="ml-auto text-link text-[13px] font-medium">Change</a></div>
        <div class="grid gap-4 grid-cols-2 sm:grid-cols-3">
          <section class="card p-5"><div class="text-[13px] text-muted-foreground">Booked balance</div><div class="mt-2">${big(a.balance, a.ccy, 26)}</div><div class="mt-1 text-[12px] text-muted-foreground">bank date 2026-11-17</div></section>
          <section class="card p-5"><div class="text-[13px] text-muted-foreground">Available</div><div class="mt-2">${big(a.available, a.ccy, 26)}</div><div class="mt-1 text-[12px] text-muted-foreground">bank date 2026-11-17</div></section>
          <section class="card p-5 max-sm:col-span-2"><div class="text-[13px] text-muted-foreground flex items-center justify-between">Bank data ${fresh('fresh')}</div><div class="mt-2 text-[22px] font-semibold">18 h ago</div><div class="mt-1 text-[12px] text-muted-foreground">fetched 2026-11-17 13:42 UTC<br/>transactions through 2026-11-17</div></section>
        </div>
        <section class="card p-5">${cardHead('Booked balance, last 90 days', '<span class="inline-flex rounded-lg bg-muted p-0.5 text-[12px]"><span class="px-2 py-1 rounded-md bg-surface font-semibold">Chart</span><span class="px-2 py-1 text-muted-foreground">Table</span></span>')}
          <div class="-mx-1">${spark(hist, { w: 700, h: 190, cls: 'text-chart-1', fill: true, strokeW: 2, fluid: true })}</div>
          <div class="flex justify-between text-[11px] text-muted-foreground mt-1"><span>2026-08-20</span><span>From the balances the bank reported; the table lists each one</span><span>2026-11-17</span></div></section>
        <section class="card p-5">${cardHead('Latest transactions', viewAll())}<ul class="divide-y divide-border">
          ${[['2026-11-16', 'Everyday account', 'STANDING ORDER 0388', '100.00'], ['2026-10-16', 'Everyday account', 'STANDING ORDER 0388', '500.00'], ['2026-09-16', 'Everyday account', 'STANDING ORDER 0388', '500.00']].map(([d, p, t, amt]) => `<li class="flex items-center gap-3 py-2.5">${avatar(p)}<div class="min-w-0 flex-1"><div class="text-[13px] font-semibold">${p}</div><div class="text-[11.5px] text-muted-foreground"><span class="font-mono text-[11px]">${t}</span> · ${shortDate(d)}</div></div><div class="text-[13px] font-semibold text-paid">${money(amt, 'EUR', { signed: true, codeCls: 'text-muted-foreground text-[11px] font-medium' })}</div></li>`).join('')}</ul></section>
      </div>
      <aside class="space-y-4 min-w-0">
        <section class="card p-5" aria-labelledby="purpose-h">
          <h2 id="purpose-h" class="text-[15px] font-semibold">Purpose</h2>
          <p class="text-[12px] text-muted-foreground mt-0.5 mb-3">What this account is for. It sets the group it appears in and whether it counts in Balance and the outlook.</p>
          <fieldset><legend class="sr-only">Purpose of ${a.name}</legend><ul class="space-y-1">${V.purposes.map(opt).join('')}</ul></fieldset>
          <div class="mt-3 rounded-xl bg-muted p-3 text-[12px] space-y-1.5">
            <div class="flex items-start gap-2">${icon('Landmark', 'size-3.5 mt-0.5 text-muted-foreground')}<span>Bank reports <strong>SVGS</strong> (savings account), so the default is Savings.</span></div>
            <div class="flex items-start gap-2 text-manual">${icon('PenLine', 'size-3.5 mt-0.5')}<span>You set <strong>Emergency fund</strong> on 2026-11-02.</span></div>
          </div>
          <div class="mt-3 flex items-center gap-2">${btn(icon('RotateCcw', 'size-4') + 'Use bank default', 'secondary')}<a class="text-link text-[12px] font-medium">History</a></div>
          <p class="mt-3 text-[12px] text-muted-foreground">Emergency fund is not counted in Balance. <a class="text-link font-medium">Change what counts</a></p>
        </section>
        <section class="card p-5">${cardHead('Bank facts')}<dl>${kv('Bank account type', 'SVGS · Savings')}${kv('Product', 'Easy access saver')}${kv('Currency', 'EUR')}${kv('Account', '<span class="font-mono text-[12px]">LT•• •••• •••• 0388</span>')}${kv('Bank', 'Example Bank (LT)')}${kv('Consent until', '2026-12-02 (in 14 days)')}</dl></section>
      </aside>
    </div>`, { crumb: '<a class="text-link">Accounts</a>' + icon('ChevronRight', 'size-3') + '<span>Emergency fund</span>' });
}
