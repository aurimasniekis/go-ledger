// Spec v2 shell and shared pieces, direction B (Bento). Demo data only.
import { money, icon, fmt, isNeg, initials, shortDate } from '../ui.js';
import * as V from './data.js';

export const dark = () => document.documentElement.dataset.theme === 'dark';

// Rail: one item per top-level area. Labels match page titles (WCAG 2.5.3). Review = matches, suggestions, alerts.
const RAIL = [
  ['Home', 'House', 'home'], ['Month', 'CalendarDays', 'month'], ['Outlook', 'TrendingUp', 'outlook'],
  ['Accounts', 'Landmark', 'accounts'], ['Transactions', 'ArrowLeftRight', 'transactions'], ['Commitments', 'Repeat', 'commitments'],
  ['Review', 'Inbox', 'matches', 4], ['Organise', 'Tags', 'organise'],
];
export function rail(active) {
  return `<nav aria-label="Main" class="hidden lg:flex fixed inset-y-3 left-3 w-[88px] flex-col items-center gap-0.5 py-4 card z-10">
    <a class="size-10 rounded-xl bg-primary text-primary-foreground grid place-items-center mb-4" aria-label="Ledger home">${icon('CalendarCheck', 'size-5')}</a>
    ${RAIL.map(([l, ic, key, badge]) => { const on = key === active; return `<a class="relative w-[76px] flex flex-col items-center gap-1 py-2 rounded-xl text-[11px] leading-4 ${on ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground hover:bg-muted'}" ${on ? 'aria-current="page"' : ''}>${icon(ic, 'size-5')}${l}${badge ? `<span class="absolute top-1 right-3 min-w-4 h-4 px-1 rounded-full bg-overdue text-surface text-[10px] font-bold grid place-items-center" aria-label="${badge} to review">${badge}</span>` : ''}</a>`; }).join('')}
    <div class="mt-auto flex flex-col items-center gap-1"><a class="w-[76px] flex flex-col items-center gap-1 py-2 rounded-xl text-[11px] ${active === 'settings' ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground'}">${icon('Settings', 'size-5')}Settings</a></div>
  </nav>`;
}
const TABS = [['Home', 'House', 'home'], ['Accounts', 'Landmark', 'accounts'], ['Transactions', 'ArrowLeftRight', 'transactions'], ['Month', 'CalendarDays', 'month'], ['More', 'Menu', 'more', 4]];
export function tabbar(active) {
  const act = TABS.some(([, , k]) => k === active) ? active : 'more';
  return `<nav aria-label="Main" class="lg:hidden fixed inset-x-0 bottom-0 z-20 bg-surface border-t border-border grid grid-cols-5 pb-3 pt-1.5">${TABS.map(([l, ic, key, badge]) => `<a class="relative flex flex-col items-center gap-0.5 py-1 text-[11px] ${key === act ? 'text-primary font-semibold' : 'text-muted-foreground'}" ${key === act ? 'aria-current="page"' : ''}>${icon(ic, 'size-5')}${l}${badge ? `<span class="absolute top-0 left-1/2 ml-2 min-w-4 h-4 px-1 rounded-full bg-overdue text-surface text-[10px] font-bold grid place-items-center">${badge}</span>` : ''}</a>`).join('')}</nav>`;
}

// Two clocks: our fetch, and the bank's own date. "Fresh" only when the fetch is fresh AND the bank date lag is 3 days or less.
export function freshPill({ compact = false } = {}) {
  return `<a class="flex items-center gap-1.5 h-10 max-lg:h-8 px-3 rounded-xl card text-[12px] whitespace-nowrap" aria-label="Bank data: 1 of 2 banks stale. Oldest bank date 2026-11-14. Open bank connections.">${icon('TriangleAlert', 'size-4 text-stale')}<span>1 of 2 banks stale</span>${compact ? '' : '<span class="text-muted-foreground">· oldest bank date 2026-11-14</span>'}</a>`;
}
export function topbar(title, sub, { crumb = '', actions = '' } = {}) {
  return `<header class="mb-5">
    <div class="flex items-start gap-3">
      <div class="min-w-0 flex-1">${crumb ? `<div class="text-[12px] text-muted-foreground mb-0.5 flex items-center gap-1">${crumb}</div>` : ''}<h1 class="text-[26px] max-lg:text-[22px] leading-8 font-semibold tracking-tight">${title}</h1><p class="text-[13px] text-muted-foreground mt-0.5">${sub}</p></div>
      <div class="hidden lg:flex items-center gap-2 h-10 w-64 px-3 rounded-xl card text-[13px] text-muted-foreground">${icon('Search', 'size-4')}<span class="flex-1">Search or jump to</span><kbd class="kbd">Ctrl K</kbd></div>
      <span class="max-lg:hidden">${freshPill()}</span>
      <span class="size-10 rounded-xl card grid place-items-center max-lg:hidden" aria-label="Theme">${icon(dark() ? 'Moon' : 'Sun', 'size-4 text-muted-foreground')}</span>
      <span class="size-10 max-lg:size-9 rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[13px] font-semibold shrink-0" aria-label="Account menu">${V.user.initials}</span>
    </div>
    <div class="lg:hidden mt-3 flex flex-wrap items-center gap-2">${freshPill({ compact: true })}</div>
    ${actions ? `<div class="mt-3 flex flex-wrap items-center gap-2">${actions}</div>` : ''}
  </header>`;
}
export function shell(active, title, sub, content, opts = {}) {
  return `${rail(active)}${tabbar(active)}<main id="main" class="lg:pl-[108px] lg:pr-3 overflow-x-hidden"><div class="mx-auto max-w-[1320px] px-4 pt-4 pb-24 lg:px-4 lg:pt-5 lg:pb-6">${topbar(title, sub, opts)}${content}</div></main>${opts.overlay || ''}`;
}

export const cardHead = (t, right = '') => `<div class="flex items-center gap-2 mb-3 min-w-0"><h2 class="text-[15px] font-semibold min-w-0">${t}</h2><div class="ml-auto flex items-center gap-2 text-[12px] shrink-0">${right}</div></div>`;
export const viewAll = (t = 'View all') => `<a class="text-link font-medium inline-flex items-center gap-0.5">${t}${icon('ChevronRight', 'size-3.5')}</a>`;
export const chip = (t, cls = 'bg-muted text-muted-foreground') => `<span class="inline-flex items-center gap-1 h-6 px-2 rounded-full text-[11px] font-semibold whitespace-nowrap ${cls}">${t}</span>`;
export const big = (amount, ccy, px = 40, { signed = false } = {}) => `<span class="num font-semibold tracking-tight whitespace-nowrap" style="font-size:${px}px;line-height:1.1">${fmt(amount, { signed })}<span class="text-muted-foreground font-medium" style="font-size:${Math.max(11, Math.round(px * 0.4))}px"> ${ccy}</span></span>`;
export const avatar = (name, cls = 'size-9') => `<span class="${cls} rounded-full bg-secondary text-secondary-foreground grid place-items-center text-[12px] font-semibold shrink-0" aria-hidden="true">${initials(name) || '·'}</span>`;
export const iconBox = (ic, cls = 'bg-secondary text-secondary-foreground', size = 'size-9') => `<span class="${size} rounded-xl grid place-items-center shrink-0 ${cls}">${icon(ic, 'size-4')}</span>`;
export const btn = (t, kind = 'secondary', extra = '') => {
  const k = { primary: 'bg-primary text-primary-foreground', secondary: 'card', ghost: 'text-link', danger: 'card text-error' }[kind];
  return `<button class="inline-flex items-center justify-center gap-1.5 h-9 max-lg:h-11 px-3.5 rounded-xl text-[13px] font-semibold whitespace-nowrap ${k} ${extra}">${t}</button>`;
};
export const caveat = (cls = '') => `<p class="flex items-start gap-1.5 text-[12px] text-muted-foreground ${cls}">${icon('Info', 'size-3.5 mt-0.5')}<span>Recorded commitments only. Not a forecast, and not money that is safe to spend.</span></p>`;
export const kbd = (k) => `<kbd class="kbd">${k}</kbd>`;
export const purposeOf = (id) => V.purposes.find((p) => p.id === id);
// A user-set purpose reads as a correction: dashed violet, pen icon, the bank type kept beside it.
export function purposeChip(a) {
  const p = purposeOf(a.purpose);
  if (a.by === 'you') return `<span class="inline-flex items-center gap-1 h-6 px-2 rounded-full border border-dashed border-manual text-manual text-[11px] font-semibold whitespace-nowrap" title="Set by you; the bank reports ${a.type}">${icon('PenLine', 'size-3')}${p.label}<span class="sr-only"> (set by you)</span></span>`;
  return `<span class="text-[12px] text-muted-foreground whitespace-nowrap">${p.label}</span>`;
}
export const countsChip = (counts) => counts
  ? chip(icon('Check', 'size-3') + 'Counts in Balance', 'bg-paid-bg text-paid')
  : chip('Not in Balance', 'bg-muted text-muted-foreground');
