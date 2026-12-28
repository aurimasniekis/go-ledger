import * as L from 'lucide-static';

const NNBSP = String.fromCharCode(0x202f);
const MINUS = String.fromCharCode(0x2212);

/** Groups a decimal string with narrow no-break spaces; never parses money as a float. */
export function fmt(amount, { signed = false } = {}) {
  let s = String(amount).trim();
  let neg = false;
  if (s.startsWith('-') || s.startsWith(MINUS)) { neg = true; s = s.slice(1); }
  else if (s.startsWith('+')) s = s.slice(1);
  const [int, frac = ''] = s.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP);
  const body = frac ? grouped + '.' + frac : grouped;
  const isZero = /^[0.]+$/.test(s);
  if (neg) return MINUS + body;
  if (signed && !isZero) return '+' + body;
  return body;
}
export const isNeg = (a) => String(a).trim().startsWith('-') || String(a).trim().startsWith(MINUS);

/** Amount with its ISO code. size: row | hero | big | xl */
export function money(amount, ccy, { signed = false, cls = '', codeCls = 'text-muted-foreground', size = 'row' } = {}) {
  const codeSize = { row: '', hero: 'text-[13px] font-medium', big: 'text-base font-medium', xl: 'text-lg font-medium' }[size] ?? '';
  return `<span class="num whitespace-nowrap ${cls}">${fmt(amount, { signed })}<span class="${codeCls} ${codeSize}">${NNBSP}${ccy}</span></span>`;
}

export function icon(name, cls = 'size-4') {
  const svg = L[name];
  if (!svg) throw new Error('no icon ' + name);
  return `<span class="icon inline-block shrink-0 ${cls}" aria-hidden="true">${svg.replace(/width="24"|height="24"/g, '')}</span>`;
}

/** Hand-drawn sparkline; geometry only (values are numbers for drawing, never shown). */
export function spark(values, { w = 96, h = 28, cls = 'text-chart-1', fill = false, dash = false, strokeW = 1.75, fluid = false } = {}) {
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [ (i / (values.length - 1)) * (w - 2) + 1, h - 2 - ((v - min) / span) * (h - 4) ]);
  const flat = max === min;
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + (flat ? h / 2 : p[1]).toFixed(1)).join(' ');
  const area = fill ? `<path d="${d} L ${w - 1} ${h} L 1 ${h} Z" fill="currentColor" opacity="0.10"/>` : '';
  return `<svg class="${cls} shrink-0 ${fluid ? 'block w-full' : ''}" ${fluid ? 'preserveAspectRatio="none"' : `width="${w}"`} height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${area}<path d="${d}" fill="none" stroke="currentColor" stroke-width="${strokeW}" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round" ${dash ? 'stroke-dasharray="3 3"' : ''}/></svg>`;
}

const STATUS = {
  paid: { label: 'Paid', icon: 'CircleCheck', cls: 'bg-paid-bg text-paid' },
  upcoming: { label: 'Upcoming', icon: 'Clock', cls: 'bg-upcoming-bg text-upcoming' },
  overdue: { label: 'Overdue', icon: 'TriangleAlert', cls: 'bg-overdue-bg text-overdue' },
  deferred: { label: 'Deferred', icon: 'Hourglass', cls: 'bg-deferred-bg text-deferred' },
};
export function status(s, { size = 'sm' } = {}) {
  const t = STATUS[s];
  const pad = size === 'xs' ? 'h-5 px-1.5 text-[11px] gap-1' : 'h-6 px-2 text-xs gap-1';
  return `<span class="inline-flex items-center ${pad} rounded-full font-medium whitespace-nowrap ${t.cls}">${icon(t.icon, 'size-3.5')}${t.label}</span>`;
}

const FRESH = {
  fresh: { label: 'Fresh', icon: 'CircleCheck', cls: 'text-paid' },
  stale: { label: 'Stale', icon: 'TriangleAlert', cls: 'text-stale' },
  failed: { label: 'Refresh failed', icon: 'OctagonX', cls: 'text-error' },
};
/** Data state (our fetch), always shown separately from the bank's own date. */
export function fresh(state, { label = true, cls = '' } = {}) {
  const f = FRESH[state];
  return `<span class="inline-flex items-center gap-1 whitespace-nowrap ${f.cls} ${cls}">${icon(f.icon, 'size-3.5')}${label ? `<span>${f.label}</span>` : `<span class="sr-only">${f.label}</span>`}</span>`;
}

/** Match state of a bank transaction. */
export function match(t, { size = 'sm' } = {}) {
  const pad = size === 'xs' ? 'h-5 px-1.5 text-[11px]' : 'h-6 px-2 text-xs';
  switch (t.match) {
    case 'confirmed': return `<span class="inline-flex items-center gap-1 ${pad} rounded-full bg-paid-bg text-paid font-medium whitespace-nowrap">${icon('Link2', 'size-3.5')}${t.matchTo}</span>`;
    case 'suggested': return `<span class="inline-flex items-center gap-1 ${pad} rounded-full border border-dashed border-upcoming text-upcoming font-medium whitespace-nowrap">${icon('Sparkles', 'size-3.5')}Review: ${t.matchTo}?</span>`;
    case 'transfer': return `<span class="inline-flex items-center gap-1 ${pad} rounded-full bg-muted text-muted-foreground font-medium whitespace-nowrap">${icon('ArrowLeftRight', 'size-3.5')}Own transfer</span>`;
    default: return `<span class="inline-flex items-center gap-1 ${pad} text-muted-foreground whitespace-nowrap">${icon('Minus', 'size-3.5')}Not matched</span>`;
  }
}

/** Category: rule-set reads as plain text; a user correction carries the pen marker and keeps the bank text beside it. */
export function category(t) {
  if (t.catBy === 'you') return `<span class="inline-flex items-center gap-1 rounded-md border border-dashed border-manual px-1.5 h-6 text-xs text-manual font-medium whitespace-nowrap" title="Changed by you from ${t.was}">${icon('PenLine', 'size-3.5')}${t.category}<span class="sr-only"> (changed by you)</span></span>`;
  return `<span class="text-[13px] text-muted-foreground whitespace-nowrap">${t.category}</span>`;
}

export function provenance(src) {
  if (src === 'bank') return `<span class="inline-flex items-center gap-1 text-[12px] text-muted-foreground whitespace-nowrap">${icon('Landmark', 'size-3.5')}Bank match</span>`;
  if (src === 'manual') return `<span class="inline-flex items-center gap-1 text-[12px] text-manual whitespace-nowrap">${icon('Hand', 'size-3.5')}Recorded by you</span>`;
  return '';
}

export function txStatus(s) {
  return s === 'pending'
    ? `<span class="inline-flex items-center gap-1 h-5 px-1.5 rounded-sm text-[11px] font-medium bg-stale-bg text-stale whitespace-nowrap">${icon('Hourglass', 'size-3')}Pending</span>`
    : `<span class="text-[12px] text-muted-foreground">Booked</span>`;
}

/** Paid / overdue / upcoming split bar for one currency (geometry only). */
export function split(t, { h = 'h-2', rounded = 'rounded-full' } = {}) {
  const n = (x) => Number(x);
  const total = n(t.paid) + n(t.overdue) + n(t.upcoming) || 1;
  const pc = (x) => ((n(x) / total) * 100).toFixed(2) + '%';
  return `<div class="flex ${h} w-full overflow-hidden ${rounded} bg-chart-track gap-0.5" role="img" aria-label="Paid ${fmt(t.paid)}, overdue ${fmt(t.overdue)}, upcoming ${fmt(t.upcoming)} ${t.ccy}">
    <div class="bg-paid" style="width:${pc(t.paid)}"></div><div class="bg-overdue" style="width:${pc(t.overdue)}"></div><div class="bg-chart-1" style="width:${pc(t.upcoming)}"></div></div>`;
}

export const initials = (s) => s.split(/\s+/).filter((w) => /[A-Za-z]/.test(w[0])).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
export const mmdd = (d) => d.slice(5);
export const shortDate = (d) => { const m = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+d.slice(5, 7) - 1]; return `${+d.slice(8)} ${m}`; };
export const CAVEAT = 'Recorded commitments only. Not a forecast, and not money that is safe to spend.';
