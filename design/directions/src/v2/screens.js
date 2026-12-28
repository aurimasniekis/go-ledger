// Spec v2 Transactions, Monthly view and Matches in direction B.
import { money, icon, status, fresh, match, category, split, fmt, isNeg, shortDate } from '../ui.js';
import * as V from './data.js';
import { shell, cardHead, viewAll, chip, big, avatar, iconBox, btn, caveat, kbd } from './shell.js';

const possible = '<span class="inline-flex items-center gap-1 h-5 px-1.5 rounded-full border border-dashed border-border-control text-[11px] text-muted-foreground whitespace-nowrap">Possible own transfer?</span>';
const matchCell = (t) => t.match === 'possible' ? possible : match(t, { size: 'xs' });
const pill = (t, on = false) => `<span class="shrink-0 h-9 px-3.5 rounded-full text-[13px] font-medium grid place-items-center whitespace-nowrap ${on ? 'bg-primary text-primary-foreground' : 'card'}">${t}</span>`;
const sel = (t) => `<span class="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl card text-[13px] whitespace-nowrap">${t}${icon('ChevronDown', 'size-3.5 text-muted-foreground')}</span>`;

// ---------- Transactions ----------
export function transactions() {
  const sel0 = 't2';
  const head = `<thead class="max-lg:hidden"><tr class="text-[11px] uppercase tracking-wider text-muted-foreground"><th class="text-left font-semibold pl-5 py-2.5 w-[108px]"><span class="inline-flex items-center gap-1 text-foreground">Date${icon('ArrowDown', 'size-3')}</span></th><th class="text-left font-semibold py-2.5">Payee and bank text</th><th class="text-left font-semibold py-2.5 w-[150px]">Account</th><th class="text-left font-semibold py-2.5 w-[120px]">Category</th><th class="text-left font-semibold py-2.5 w-[180px]">Matching</th><th class="text-right font-semibold pr-5 py-2.5 w-[130px]"><span class="inline-flex items-center gap-1">Amount${icon('ArrowDownUp', 'size-3')}</span></th></tr></thead>`;
  const rows = V.transactions.map((t) => { const on = t.id === sel0; return `<tr class="border-t border-border max-lg:hidden ${on ? 'bg-secondary/60' : ''}" ${on ? 'aria-selected="true"' : ''}>
    <td class="pl-5 py-2 text-[12.5px] text-muted-foreground whitespace-nowrap ${on ? 'border-l-[3px] border-primary' : ''}">${t.date}</td>
    <td class="py-2 pr-3"><div class="flex items-center gap-2.5 min-w-0">${avatar(t.payee, 'size-8')}<div class="min-w-0"><a class="block text-[13px] font-semibold truncate">${t.payee}</a><div class="font-mono text-[11px] text-muted-foreground truncate">${t.text}</div></div></div></td>
    <td class="py-2 text-[12.5px] text-muted-foreground truncate">${t.account}</td>
    <td class="py-2">${category(t)}</td>
    <td class="py-2">${matchCell(t)}</td>
    <td class="pr-5 py-2 text-right"><div class="text-[13.5px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true, codeCls: 'text-muted-foreground text-[11px] font-medium' })}</div>${t.status === 'pending' ? '<div class="text-[11px] text-stale font-medium">Pending</div>' : ''}</td></tr>`; }).join('');
  // Phone feed
  const days = [...new Set(V.transactions.map((t) => t.date))];
  const feed = days.map((d) => `<div class="px-4 pt-3 pb-1 text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">${shortDate(d)} 2026</div><ul>${V.transactions.filter((t) => t.date === d).map((t) => `<li class="flex items-center gap-3 px-4 py-2.5">${avatar(t.payee, 'size-9')}<div class="min-w-0 flex-1"><div class="text-[14px] font-semibold truncate">${t.payee}</div><div class="text-[12px] text-muted-foreground truncate">${t.account}${t.status === 'pending' ? ' · <span class="text-stale font-medium">Pending</span>' : ''}</div>${t.match !== 'none' || t.catBy === 'you' ? `<div class="mt-1 flex flex-wrap gap-1">${t.match !== 'none' ? matchCell(t) : ''}${t.catBy === 'you' ? category(t) : ''}</div>` : ''}</div><div class="text-right shrink-0 text-[14px] font-semibold ${isNeg(t.amount) ? '' : 'text-paid'}">${money(t.amount, t.ccy, { signed: true, codeCls: 'text-muted-foreground text-[11px] font-medium' })}</div></li>`).join('')}</ul>`).join('');
  const kv = (k, v) => `<div class="flex justify-between gap-3 py-1.5 text-[12.5px]"><dt class="text-muted-foreground shrink-0">${k}</dt><dd class="text-right min-w-0">${v}</dd></div>`;
  const panel = `<aside class="max-lg:hidden min-w-0"><section class="card p-5 sticky top-5" aria-labelledby="det-h">
    <div class="flex items-start gap-3">${avatar('Hosting Provider Ltd', 'size-10')}<div class="min-w-0 flex-1"><h2 id="det-h" class="text-[15px] font-semibold">Hosting Provider Ltd</h2><div class="text-[12px] text-muted-foreground">Bills account · Booked</div></div><button class="size-8 rounded-lg grid place-items-center text-muted-foreground" aria-label="Close details">${icon('X', 'size-4')}</button></div>
    <div class="mt-3">${big('-20.00', 'EUR', 30)}</div>
    <h3 class="mt-4 flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground">${icon('Landmark', 'size-3.5')}What the bank reported</h3>
    <dl class="mt-1 divide-y divide-border">${kv('Booked on', '2026-11-17')}${kv('Value date', '2026-11-17')}${kv('Bank text', '<span class="font-mono text-[11.5px]">HOSTING INVOICE 11/2026</span>')}${kv('Counterparty', 'Hosting Provider Ltd')}${kv('Amount', money('-20.00', 'EUR'))}${kv('Status', 'Booked · still reported')}${kv('Imported', '18 h ago')}</dl>
    <h3 class="mt-4 flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-manual">${icon('PenLine', 'size-3.5')}Your changes</h3>
    <div class="mt-1.5 rounded-xl border border-dashed border-border-control/60 p-3 space-y-2 text-[12.5px]">
      <div class="flex items-center justify-between"><span class="text-muted-foreground">Category</span><span>Software <span class="text-muted-foreground">· by rule Hosting</span></span></div>
      <div class="flex items-center justify-between"><span class="text-muted-foreground">Merchant</span><a class="text-link font-medium">Set merchant</a></div>
      <div class="flex items-center justify-between"><span class="text-muted-foreground">Own transfer</span><a class="text-link font-medium">Mark as own transfer</a></div>
    </div>
    <h3 class="mt-4 flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-upcoming">${icon('Sparkles', 'size-3.5')}Payment match</h3>
    <div class="mt-1.5 rounded-xl border border-dashed border-upcoming/70 p-3 text-[12.5px]"><div class="font-semibold">Server hosting · due 2026-11-12 · 20.00 EUR</div><div class="text-muted-foreground mt-0.5">Suggested: amount equal, booked 5 days after the due date. A similar description is a hint, never proof.</div><div class="mt-2.5 flex gap-2">${btn('Confirm', 'primary')}${btn('Reject')}</div></div>
  </section></aside>`;
  return shell('transactions', 'Transactions', 'Exactly as each bank reported them, in their own currency.', `
    <div class="flex items-center gap-2 mb-3 overflow-x-auto max-lg:-mx-4 max-lg:px-4 pb-1">${pill('All 48', true)}${pill('Pending 1')}${pill('To review 1')}${pill('Not matched 38')}${pill('Own transfers 2')}${pill('Possible transfers 1')}</div>
    <div class="max-lg:hidden flex flex-wrap items-center gap-2 mb-4">${sel('All accounts')}${sel('1 Nov - 18 Nov 2026')}${sel('Any category')}${sel('In and out')}<span class="flex items-center gap-2 h-9 px-3 rounded-xl card text-[13px] text-muted-foreground w-64">${icon('Search', 'size-4')}Payee or bank text</span><a class="text-link text-[13px] font-medium ml-1">Clear</a><span class="ml-auto text-[12px] text-muted-foreground">14 of 48 · newest first</span></div>
    <div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_360px]">
      <section class="card overflow-hidden min-w-0"><table class="w-full table-fixed max-lg:hidden"><caption class="sr-only">Bank transactions</caption>${head}<tbody>${rows}</tbody></table><div class="lg:hidden pb-2">${feed}</div>
        <div class="border-t border-border px-5 py-3 flex items-center justify-between text-[12px] text-muted-foreground max-lg:px-4"><span>50 loaded, more available</span>${btn('Load more')}</div></section>
      ${panel}
    </div>`);
}

// ---------- Monthly view ----------
const KIND_ICON = { Housing: 'House', Service: 'Smartphone', Server: 'Server', Insurance: 'ShieldCheck', Utility: 'Zap', Subscription: 'Clapperboard', Domain: 'Globe' };
export function month() {
  const it = V.month.items;
  const tile = (l, v, sub, dot) => `<section class="card p-5"><div class="flex items-center gap-1.5 text-[13px] text-muted-foreground">${dot ? `<i class="size-2 rounded-full ${dot}"></i>` : ''}${l}</div><div class="mt-2">${big(v, 'EUR', 28)}</div><div class="mt-1 text-[12px] text-muted-foreground">${sub}</div></section>`;
  const row = (i) => {
    const src = i.source === 'bank' ? `<span class="inline-flex items-center gap-1 text-[11.5px] text-muted-foreground">${icon('Landmark', 'size-3.5')}Bank match</span>` : i.source === 'manual' ? `<span class="inline-flex items-center gap-1 text-[11.5px] text-manual">${icon('Hand', 'size-3.5')}Recorded by you</span>` : '';
    const sub = i.carried ? 'Carried in from October · planned for ' + i.plan : i.status === 'overdue' ? 'Due ' + i.date : i.status === 'paid' ? (i.source === 'bank' ? 'Paid 2026-11-03 by RENT NOVEMBER REF 2211' : 'Recorded 2026-11-09') : 'Due ' + i.date;
    const action = i.status === 'paid' ? '' : btn(i.status === 'overdue' ? 'Record payment' : 'Record', i.status === 'overdue' ? 'secondary' : 'ghost', 'max-sm:hidden');
    return `<li class="border-t border-border first:border-t-0 ${i.source === 'manual' ? 'border-l-2 border-l-manual border-dashed' : ''}"><div class="flex items-center gap-3 px-5 py-3 max-lg:px-4">
      <span class="w-11 text-center shrink-0"><span class="block text-[17px] font-semibold leading-5">${+i.date.slice(8)}</span><span class="block text-[10.5px] uppercase tracking-wider text-muted-foreground">${shortDate(i.date).split(' ')[1]}</span></span>
      <span class="size-9 rounded-xl grid place-items-center shrink-0 ${i.status === 'overdue' ? 'bg-overdue-bg text-overdue' : 'bg-muted text-muted-foreground'}">${icon(KIND_ICON[i.kind] || 'Repeat', 'size-4')}</span>
      <div class="min-w-0 flex-1"><a class="text-[14px] font-semibold">${i.name}</a><div class="text-[12px] text-muted-foreground flex flex-wrap items-center gap-x-2">${sub}${src}</div></div>
      <div class="max-sm:hidden">${status(i.status)}</div>
      <div class="text-right w-28 shrink-0"><div class="text-[14px] font-semibold">${money(i.amount, i.ccy, { codeCls: 'text-muted-foreground text-[11px] font-medium' })}</div><div class="sm:hidden mt-0.5">${status(i.status, { size: 'xs' })}</div></div>
      <div class="w-36 text-right max-sm:hidden">${action}</div>
      <button class="size-8 rounded-lg grid place-items-center text-muted-foreground shrink-0" aria-label="More actions for ${i.name}">${icon('Ellipsis', 'size-4')}</button></div>
      ${i.name === 'Server hosting' ? `<a class="flex items-center gap-2 mx-5 mb-3 ml-[124px] max-lg:ml-4 rounded-lg border border-dashed border-upcoming/70 px-3 py-1.5 text-[12px] text-upcoming">${icon('Sparkles', 'size-3.5')}A bank transaction may pay this: HOSTING INVOICE 11/2026, −20.00 EUR. Review it before recording by hand.${icon('ChevronRight', 'size-3.5 ml-auto')}</a>` : ''}</li>`;
  };
  const grp = (t, list) => `<h3 class="px-5 max-lg:px-4 pt-4 pb-1 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground">${t} · ${list.length}</h3><ul>${list.map(row).join('')}</ul>`;
  const e = V.month.totals[0];
  return shell('month', 'November 2026', 'Statuses as of 2026-11-18 · bank data fetched 18 h ago · 1 commitment paid by a bank match', `
    <div class="grid gap-4 grid-cols-2 lg:grid-cols-4">${tile('Scheduled this month', e.scheduled, '6 commitments in EUR')}${tile('Paid', e.paid, '2 of 6', 'bg-paid')}${tile('Still due', e.due, 'includes 20.00 overdue', 'bg-chart-1')}${tile('Carried in', '45.00', '1 from October, overdue', 'bg-overdue')}</div>
    <section class="card p-5 mt-4"><div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px]"><span class="font-semibold">EUR</span><span class="flex-1 min-w-[200px]">${split({ paid: e.paid, overdue: '65.00', upcoming: '92.29', ccy: 'EUR' }, { h: 'h-2.5' })}</span><span class="text-muted-foreground">Planned this month <strong class="text-foreground num">157.29 EUR</strong> · deferred out 0.00 ${icon('Info', 'size-3.5 inline')}</span></div>
      <div class="mt-2 flex flex-wrap items-center gap-x-6 text-[12.5px]"><span class="font-semibold">GBP</span><span class="text-muted-foreground">34.00 GBP upcoming · nothing paid yet</span></div></section>
    <div class="flex items-center gap-2 mt-4 mb-3 overflow-x-auto max-lg:-mx-4 max-lg:px-4 pb-1">${pill('All 8', true)}${pill('Overdue 2')}${pill('Upcoming 4')}${pill('Paid 2')}${pill('Not recorded 0')}</div>
    <section class="card pb-2 overflow-hidden" aria-label="Commitments in November">${grp('Overdue', it.filter((i) => i.status === 'overdue'))}${grp('Upcoming', it.filter((i) => i.status === 'upcoming'))}${grp('Paid', it.filter((i) => i.status === 'paid'))}</section>`,
    { crumb: '', actions: `<span class="inline-flex items-center gap-1"><button class="size-9 rounded-xl card grid place-items-center" aria-label="Previous month, October 2026">${icon('ChevronLeft', 'size-4')}</button><button class="size-9 rounded-xl card grid place-items-center" aria-label="Next month, December 2026">${icon('ChevronRight', 'size-4')}</button></span>${btn(icon('RefreshCw', 'size-4') + 'Refresh')}${btn(icon('Plus', 'size-4') + 'Record a payment', 'primary')}` });
}

// ---------- Matches (Review) ----------
export function matches() {
  const txRow = (on, d, text, acct, amt, id, radio = true) => `<label class="flex items-center gap-3 rounded-xl px-3 py-2.5 ${on ? 'bg-secondary/70 ring-1 ring-primary' : 'bg-muted'}">${radio ? `<span class="size-4 rounded-full border-2 shrink-0 ${on ? 'border-primary grid place-items-center' : 'border-border-control'}">${on ? '<i class="size-2 rounded-full bg-primary"></i>' : ''}</span>` : ''}<div class="min-w-0 flex-1"><div class="text-[13px] font-semibold truncate">${text}</div><div class="text-[11.5px] text-muted-foreground">${d} · ${acct} · booked · id …${id}</div></div><div class="text-[13.5px] font-semibold">${money(amt, 'EUR', { codeCls: 'text-muted-foreground text-[11px] font-medium' })}</div></label>`;
  const integrity = `<section class="card p-5 border-l-4 border-l-error" aria-labelledby="m0"><div class="flex items-start gap-3 flex-wrap">${iconBox('Link2Off', 'bg-error-bg text-error')}<div class="min-w-0 flex-1 max-sm:basis-[calc(100%-3rem)]"><h2 id="m0" class="text-[15px] font-semibold">Rent · confirmed match lost its bank transaction</h2><p class="text-[12.5px] text-muted-foreground mt-0.5">The bank no longer reports RENT NOVEMBER REF 2211 (−950.00 EUR, 2026-11-03). Rent shows as paid because of this match.</p></div>${chip(icon('OctagonX', 'size-3') + 'Needs review', 'bg-error-bg text-error')}</div>
    <div class="mt-3 flex flex-wrap gap-2 sm:pl-12">${btn('Open transaction')}${btn('Unmatch…', 'danger')}${btn('Keep, it was paid', 'ghost')}</div></section>`;
  const competing = `<section class="card p-5 ring-2 ring-primary/60" aria-labelledby="m1" aria-current="true"><div class="flex items-start gap-3 flex-wrap">${iconBox('Server', 'bg-overdue-bg text-overdue')}<div class="min-w-0 flex-1 max-sm:basis-[calc(100%-3rem)]"><h2 id="m1" class="text-[15px] font-semibold">Server hosting · due 2026-11-12 · 20.00 EUR</h2><p class="text-[12.5px] text-muted-foreground mt-0.5">Two bank transactions could pay this. Choose one; the other stays unmatched.</p></div>${chip(icon('TriangleAlert', 'size-3') + '2 compete', 'bg-stale-bg text-stale')}</div>
    <fieldset class="mt-3 space-y-1.5 sm:pl-12"><legend class="sr-only">Transaction that pays Server hosting</legend>${txRow(true, '2026-11-17', 'HOSTING INVOICE 11/2026', 'Bills account', '-20.00', '7VC')}${txRow(false, '2026-11-11', 'CARD 9917 HOSTINGPRO', 'Example card', '-20.00', '7VD')}</fieldset>
    <p class="mt-2 sm:pl-12 text-[12px] text-muted-foreground flex items-center gap-1.5">${icon('ListFilter', 'size-3.5')}Found by the rule "Hosting" · amount equal · description 62% similar, a hint, not proof</p>
    <div class="mt-3 flex flex-wrap items-center gap-2 sm:pl-12">${btn('Confirm selected <span class="max-lg:hidden opacity-80">' + kbd('C') + '</span>', 'primary')}${btn('Reject both <span class="max-lg:hidden">' + kbd('X') + '</span>')}${btn('Correct amount', 'ghost')}<button class="size-9 rounded-xl grid place-items-center text-muted-foreground" aria-label="More actions">${icon('Ellipsis', 'size-4')}</button></div></section>`;
  const single = `<section class="card p-5" aria-labelledby="m2"><div class="flex items-start gap-3 flex-wrap">${iconBox('Zap', 'bg-muted text-muted-foreground')}<div class="min-w-0 flex-1 max-sm:basis-[calc(100%-3rem)]"><h2 id="m2" class="text-[15px] font-semibold">Electricity · due 2026-11-22 · 64.30 EUR</h2><p class="text-[12px] text-muted-foreground mt-0.5">Suggested by the engine: amount equal, booked 6 days before the due date.</p></div></div>
    <div class="mt-3 sm:pl-12">${txRow(false, '2026-11-16', 'DIRECT DEBIT GRIDPOWER', 'Bills account', '-64.30', '81A', false)}</div>
    <div class="mt-3 flex flex-wrap gap-2 sm:pl-12">${btn('Confirm', 'primary')}${btn('Reject')}</div></section>`;
  const toast = `<div role="status" class="fixed z-30 bottom-6 right-6 max-lg:bottom-24 max-lg:left-4 max-lg:right-4 flex items-center gap-3 rounded-2xl bg-foreground text-background px-4 py-3 shadow-card text-[13px]">${icon('CircleCheck', 'size-4')}<span>Confirmed: Gym membership paid by GYM CLUB LONDON, −34.00 GBP</span><button class="ml-2 font-semibold underline underline-offset-2">Undo</button></div>`;
  const decided = [['Gym membership', 'Confirmed by you', 'just now', true], ['Streaming service', 'Rejected by you', '2 h ago', true], ['Rent', 'Confirmed by the engine', '2026-11-04', false]];
  return shell('matches', 'Payment matches', 'A suggestion is a proposal: a similar description or amount is a hint, never proof.', `
    <div class="flex flex-wrap items-center gap-2 mb-4"><span class="inline-flex rounded-xl card p-1 text-[13px] font-medium"><span class="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground">Payment matches 3</span><span class="px-3 py-1.5 text-muted-foreground">Suggestions 1</span><span class="px-3 py-1.5 text-muted-foreground">Alerts 2</span></span>
      <span class="inline-flex gap-1 ml-2 max-sm:ml-0">${pill('To review 3', true)}${pill('Confirmed 14')}${pill('Closed 3')}</span>
      <span class="ml-auto max-lg:hidden flex items-center gap-1.5 text-[12px] text-muted-foreground">${kbd('J')}${kbd('K')} move ${kbd('C')} confirm ${kbd('X')} reject</span>${btn(icon('RefreshCw', 'size-4') + 'Run matching', 'secondary', 'max-lg:hidden')}</div>
    <div class="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_320px]"><div class="space-y-3 min-w-0">${integrity}${competing}${single}</div>
      <aside class="space-y-4 min-w-0"><section class="card p-5">${cardHead('Recently decided')}<ul>${decided.map(([n, w, t, undo]) => `<li class="flex items-center gap-2 py-2 border-t border-border first:border-t-0 text-[12.5px]"><div class="flex-1 min-w-0"><div class="font-semibold">${n}</div><div class="text-muted-foreground">${w} · ${t}</div></div>${undo ? '<a class="text-link font-medium">Undo</a>' : ''}</li>`).join('')}</ul></section>
        <section class="card p-5">${cardHead('How matches become payments')}<ul class="space-y-2 text-[12.5px] text-muted-foreground"><li class="flex gap-2">${icon('Sparkles', 'size-4 text-upcoming shrink-0')}A suggestion is never a payment until you confirm it.</li><li class="flex gap-2">${icon('Landmark', 'size-4 shrink-0')}A confirmed match makes the bank transaction the evidence of payment.</li><li class="flex gap-2">${icon('RotateCcw', 'size-4 shrink-0')}Undo works while nothing later depends on it. Unmatch is final.</li></ul></section></aside></div>`, { overlay: toast });
}
