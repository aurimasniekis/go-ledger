// Shared parts of the mocks: icons, money, chips, logos and the app's shell. Plain template strings, no framework.
import { readFileSync, existsSync } from 'node:fs'
const cacheFile = new URL('./icons.json', import.meta.url)
export const iconCache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {}
export const wanted = new Set()
export const cx = (...c) => c.filter(Boolean).join(' ')
export const each = (list, fn) => list.map(fn).join('')

/** An Iconify icon by its full name ("lucide:fuel"). The app loads it through Iconify's React component. */
export function icon(name, cls = 'size-4') {
  const id = name.includes(':') ? name : 'lucide:' + name
  wanted.add(id)
  const i = iconCache[id]
  return '<svg aria-hidden="true" class="shrink-0 ' + cls + '" viewBox="0 0 ' + (i?.w ?? 24) + ' ' + (i?.h ?? 24) + '" data-icon="' + id + '">' + (i?.body ?? '') + '</svg>'
}

// ---------- money: exact integer cents in, the app's format out ----------
export function fmt(cents, sign = false) {
  const a = Math.abs(cents)
  const s = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, '&#8239;') + '.' + String(a % 100).padStart(2, '0')
  return (cents < 0 ? '&minus;' : sign && cents > 0 ? '+' : '') + s
}
export const whole = (cents) => fmt(Math.round(cents / 100) * 100).slice(0, -3)
const M = { row: ['text-sm font-semibold', 'text-label'], sm: ['text-small font-medium', 'text-label'], stat: ['text-stat font-semibold', 'text-xs'], tile: ['text-tile font-semibold tracking-tight max-lg:text-tile-sm', 'text-sm'], hero: ['text-hero font-semibold tracking-tight max-lg:text-tile', 'text-base'] }
export function money(cents, size = 'row', { sign = false, cls = '', code = true } = {}) {
  const [v, c] = M[size]
  return '<span class="' + cx('whitespace-nowrap tabular-nums', v, sign && cents > 0 && 'text-status-paid', cls) + '">' + fmt(cents, sign) + (code ? '<span class="ml-1 font-normal text-muted-foreground ' + c + '">EUR</span>' : '') + '</span>'
}

// ---------- categories and labels ----------
export const CATS = {
  home: ['Home', 'lucide:house', 'blue'],
  groceries: ['Groceries', 'lucide:shopping-basket', 'green'],
  car: ['Car', 'lucide:car', 'violet'],
  fuel: ['Fuel and charging', 'lucide:fuel', 'orange'],
  eating: ['Eating out', 'lucide:utensils', 'pink'],
  snacks: ['Snacks and drinks', 'lucide:cup-soda', 'amber'],
  servers: ['Servers', 'lucide:server', 'cyan'],
  domains: ['Domains', 'lucide:globe', 'teal'],
  software: ['Software', 'lucide:app-window', 'indigo'],
  streaming: ['Film and music', 'lucide:clapperboard', 'red'],
  utilities: ['Utilities', 'lucide:plug-zap', 'lime'],
  insurance: ['Insurance', 'lucide:shield-check', 'slate'],
  clothes: ['Clothes', 'lucide:shirt', 'indigo'],
  health: ['Health', 'lucide:heart-pulse', 'red'],
  transport: ['Public transport', 'lucide:tram-front', 'teal'],
  cash: ['Cash', 'lucide:hand-coins', 'slate'],
  fees: ['Bank fees', 'lucide:receipt', 'slate'],
  gift: ['Gifts', 'lucide:gift', 'pink'],
  salary: ['Salary', 'lucide:banknote', 'green'],
  transfer: ['Own transfer', 'lucide:arrow-left-right', 'slate'],
}
export const LABELS = {
  weekly: ['weekly shop', 'lucide:calendar-sync', 'green'],
  party: ['new year party', 'lucide:party-popper', 'pink'],
  work: ['work', 'lucide:briefcase', 'blue'],
  side: ['side project', 'lucide:rocket', 'violet'],
  monthly: ['subscription', 'lucide:repeat', 'cyan'],
  yearly: ['yearly', 'lucide:calendar-range', 'amber'],
  trip: ['coast trip', 'lucide:tent-tree', 'teal'],
  shared: ['shared with Bob', 'lucide:users', 'orange'],
  refund: ['to be refunded', 'lucide:undo-2', 'red'],
  homelab: ['home server', 'lucide:hard-drive', 'cyan'],
  tax: ['tax deductible', 'lucide:percent', 'lime'],
  review: ['review or cancel', 'lucide:scissors', 'red'],
  dev: ['development tools', 'lucide:wrench', 'indigo'],
  contract: ['contract', 'lucide:file-signature', 'violet'],
}
export const catPill = (k, { cls = '', more = false, size = 'md' } = {}) => {
  const [n, i, c] = CATS[k]
  return '<span data-chip class="c-' + c + ' ' + cx('inline-flex max-w-full items-center gap-1.5 rounded-chip bg-(--cb) font-semibold whitespace-nowrap text-(--c)', size === 'md' ? 'h-7 px-2.5 text-small' : 'h-6 px-2 text-label', cls) + '">' + icon(i, size === 'md' ? 'size-4' : 'size-3.5') + n + (more ? icon('chevron-down', 'size-3.5 opacity-80') : '') + '</span>'
}
export const catTile = (k, cls = 'size-9 rounded-xl', ic = 'size-4.5') => '<span aria-hidden="true" class="c-' + CATS[k][2] + ' grid shrink-0 place-items-center bg-(--cb) text-(--c) ' + cls + '">' + icon(CATS[k][1], ic) + '</span>'
export const label = (k, { x = false } = {}) => {
  const [n, i, c] = LABELS[k]
  return '<span data-chip class="c-' + c + ' inline-flex h-6 items-center gap-1 rounded-chip border border-border bg-surface px-2 text-xs font-medium whitespace-nowrap text-foreground">' + icon(i, 'size-3.5 text-(--c)') + n + (x ? '<button aria-label="Remove label ' + n + '" class="-mr-1 grid size-4 place-items-center rounded-full text-muted-foreground">' + icon('x', 'size-3') + '</button>' : '') + '</span>'
}
export const chip = (text, { ic, tone = 'none', cls = '' } = {}) => {
  const T = { none: 'bg-muted text-muted-foreground', paid: 'bg-status-paid-bg text-status-paid', upcoming: 'bg-status-upcoming-bg text-status-upcoming', overdue: 'bg-status-overdue-bg text-status-overdue', stale: 'bg-status-stale-bg text-status-stale', error: 'bg-status-error-bg text-status-error', manual: 'border border-dashed border-manual text-manual', suggest: 'border border-dashed border-status-upcoming text-status-upcoming' }
  return '<span data-chip class="' + cx('inline-flex h-6 shrink-0 items-center gap-1 rounded-chip px-2 text-label font-semibold whitespace-nowrap', T[tone], cls) + '">' + (ic ? icon(ic, 'size-3.5') : '') + text + '</span>'
}

// ---------- merchants: every name and mark is invented ----------
const L = (d, w = 2.6) => '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="' + w + '" stroke-linejoin="round" stroke-linecap="round"/>'
const G = {
  basket: L('M9 17h18l-2.4 10H11.4zM13 17l3-7M23 17l-3-7'), bolt: '<path d="M20 7 10 20h7l-2 9 11-14h-7z" fill="#17233b"/>',
  field: L('M8 26c5-8 15-8 20 0M11 20c4-6 10-6 14 0M14 14c2-3 6-3 8 0'), fox: '<path d="M9 10l5 3h8l5-3-1 11-8 7-8-7z" fill="#fff"/><path d="M14 19h2M20 19h2" stroke="#b3541e" stroke-width="2.4" stroke-linecap="round"/>',
  rack: '<rect x="9" y="9" width="18" height="5" rx="1.5" fill="#fff"/><rect x="9" y="16" width="18" height="5" rx="1.5" fill="#fff" opacity=".8"/><rect x="9" y="23" width="18" height="5" rx="1.5" fill="#fff" opacity=".6"/>',
  dot: '<circle cx="12" cy="24" r="3" fill="#fff"/>' + L('M19 26V12h3a7 7 0 0 1 0 14z', 2.8), wave: L('M8 18c3-7 5-7 7 0s4 7 6 0 4-7 7 0', 2.8), play: '<path d="M14 10v16l13-8z" fill="#fff"/>',
  key: L('M9 26V13l9-5 9 5v13M15 26v-7h6v7'), leaf: L('M10 26c0-11 6-16 17-16 0 11-6 16-15 14m-2 3c2-6 6-9 10-11'), arrow: '<path d="M10 26 18 9l8 17-8-4z" fill="#fff"/>',
  grid: L('M18 8v8m-4-8v5a4 4 0 0 0 8 0V8m-4 12v8', 2.8).replace('#fff', '#1c2b16'), net: L('M9 16a13 13 0 0 1 18 0M13 21a7.5 7.5 0 0 1 10 0') + '<circle cx="18" cy="26" r="2" fill="#fff"/>',
  bowl: L('M8 18h20a10 10 0 0 1-20 0zM14 14c0-3 2-3 2-6M20 14c0-3 2-3 2-6'), cross: '<path d="M15 9h6v6h6v6h-6v6h-6v-6H9v-6h6z" fill="#fff"/>', loaf: L('M9 25V16a5 5 0 0 1 3-6h12a5 5 0 0 1 3 6v9zM15 15v5M21 15v5'),
  tram: L('M10 9h16v14H10zM10 17h16M14 27l-2 2M22 27l2 2'), coat: '<path d="m13 9-6 5 3 4 2-1v10h12V17l2 1 3-4-6-5c-2 3-8 3-10 0z" fill="#fff"/>',
  hex: L('m18 8 9 5v10l-9 5-9-5V13z') + '<circle cx="18" cy="18" r="3" fill="#fff"/>', harbour: L('M18 9v18M11 20c0 4 3 7 7 7s7-3 7-7M13 14h10'), braces: L('M15 9c-5 0-1 8-6 9 5 1 1 9 6 9M21 9c5 0 1 8 6 9-5 1-1 9-6 9'),
}
export const SHOPS = {
  greenbasket: ['Greenbasket', '#1f7a4d', 'basket'], voltra: ['Voltra', '#ffc53d', 'bolt'], cornerfield: ['Cornerfield', '#9a3b2f', 'field'],
  smallfox: ['Small Fox Coffee', '#c9652a', 'fox'], nimbusrack: ['Nimbus Rack', '#0e6f8f', 'rack'], dotpantry: ['Dot Pantry', '#176b62', 'dot'],
  tidewave: ['Tidewave', '#7b3fc4', 'wave'], cinelo: ['Cinelo', '#b3203f', 'play'], maplecourt: ['Maple Court Housing', '#48607f', 'key'],
  northlease: ['Northlease', '#26356b', 'arrow'], brightgrid: ['Brightgrid', '#b6d94c', 'grid'], fibrelane: ['Fibrelane', '#2b62c9', 'net'],
  noodleyard: ['Noodle Yard', '#a3315f', 'bowl'], lindenpharm: ['Linden Pharmacy', '#2c8a57', 'cross'], crumb: ['Crumb and Daughters', '#8a5a2b', 'loaf'],
  citytram: ['City Tram', '#1c7f86', 'tram'], stridewear: ['Stridewear', '#33383f', 'coat'], juniper: ['Juniper Labs', '#3d5a45', 'leaf'],
  hexmail: ['Hexmail', '#5b45c9', 'hex'], anchorcover: ['Anchor Cover', '#3b5872', 'harbour'], quillpad: ['Quillpad', '#1d2b45', 'braces'],
}
export function logo(k, cls = 'size-9') {
  const s = SHOPS[k]
  if (!s) return '<span aria-hidden="true" class="grid shrink-0 place-items-center rounded-xl bg-secondary text-small font-semibold text-secondary-foreground ' + cls + '">' + (({ self: icon('arrow-left-right'), fee: icon('receipt'), cash: icon('hand-coins'), '?': icon('hourglass') })[k] ?? k) + '</span>'
  return '<svg aria-hidden="true" viewBox="0 0 36 36" class="shrink-0 rounded-xl ' + cls + '"><rect width="36" height="36" fill="' + s[1] + '"/>' + G[s[2]] + '</svg>'
}

// ---------- controls ----------
export const btn = (text, { v = 'outline', ic, sm = true, cls = '', after = '' } = {}) => {
  const V = { default: 'bg-primary text-primary-foreground', secondary: 'bg-secondary text-secondary-foreground', outline: 'border border-border-control', soft: 'border border-border bg-surface shadow-card', ghost: 'text-link' }
  return '<button class="' + cx('inline-flex items-center justify-center gap-2 rounded-xl text-sm font-medium whitespace-nowrap max-lg:min-h-11', sm ? 'min-h-8 px-3 py-1' : 'min-h-9 px-4 py-1.5', V[v], cls) + '">' + (ic ? icon(ic) : '') + text + after + '</button>'
}
export const iconBtn = (name, ic, cls = '') => '<button aria-label="' + name + '" class="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground max-lg:size-11 ' + cls + '">' + icon(ic) + '</button>'
export const pillSelect = (text, { ic, on = false, cls = '' } = {}) => '<button class="' + cx('inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-small font-medium whitespace-nowrap max-lg:h-11', on ? 'border-primary bg-secondary text-secondary-foreground' : 'border-border bg-surface', cls) + '">' + (ic ? icon(ic, 'size-4 text-muted-foreground') : '') + text + icon('chevron-down', 'size-3.5 text-muted-foreground') + '</button>'
export const field = (value, { ic, cls = '', drop = false, muted = false } = {}) => '<span class="' + cx('inline-flex h-9 items-center gap-2 rounded-xl border border-border-control bg-surface px-3 text-sm max-lg:h-11', cls) + '">' + (ic ? icon(ic, 'size-4 text-muted-foreground') : '') + '<span class="' + cx('min-w-0 flex-1 truncate', muted && 'text-muted-foreground') + '">' + value + '</span>' + (drop ? icon('chevron-down', 'size-3.5 text-muted-foreground') : '') + '</span>'
export const toggle = (on, name) => '<span role="switch" aria-checked="' + on + '" aria-label="' + name + '" tabindex="0" class="' + cx('inline-flex h-6 w-10 shrink-0 items-center rounded-full border p-0.5', on ? 'justify-end border-primary bg-primary text-primary' : 'border-border-control bg-surface text-surface') + '"><span class="' + cx('grid size-4.5 place-items-center rounded-full', on ? 'bg-primary-foreground' : 'bg-border-control') + '">' + (on ? icon('check', 'size-3') : '') + '</span></span>'
export const segmented = (items, on, cls = '') => '<div class="inline-flex max-w-full gap-1 rounded-xl border border-border bg-surface p-1 shadow-card ' + cls + '">' + each(items, (t) => '<button aria-pressed="' + (t === on) + '" class="' + cx('flex min-h-8 items-center rounded-lg px-3 text-small whitespace-nowrap max-lg:min-h-10', t === on ? 'bg-secondary font-semibold text-secondary-foreground' : 'text-muted-foreground') + '">' + t + '</button>') + '</div>'
export const card = (body, cls = 'p-4 sm:p-5', tag = 'section') => '<' + tag + ' class="min-w-0 rounded-card border border-border bg-surface shadow-card ' + cls + '">' + body + '</' + tag + '>'
export const h2 = (t, right = '', sub = '') => '<div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1"><div class="min-w-0"><h2 class="text-heading font-semibold">' + t + '</h2>' + (sub ? '<p class="text-small text-muted-foreground">' + sub + '</p>' : '') + '</div>' + (right ? '<div class="ml-auto flex items-center gap-2">' + right + '</div>' : '') + '</div>'
export const over = (t, cls = '') => '<p class="text-label font-semibold tracking-wider text-muted-foreground uppercase ' + cls + '">' + t + '</p>'
export const link = (t, ic = 'chevron-right') => '<a href="#" class="inline-flex min-h-6 items-center ' + (ic === 'chevron-right' ? 'gap-0.5' : 'gap-1.5') + ' rounded-sm text-small font-medium whitespace-nowrap text-link">' + t + icon(ic, 'size-3.5') + '</a>'

// ---------- shell ----------
const NAV = [['Home', 'house'], ['Month', 'calendar-days'], ['Outlook', 'trending-up'], ['Spending', 'chart-column'], ['Accounts', 'landmark'], ['Transactions', 'arrow-left-right'], ['Commitments', 'repeat'], ['Review', 'inbox'], ['Organise', 'tags']]
const TABS = [['Home', 'house'], ['Spending', 'chart-column'], ['Transactions', 'arrow-left-right'], ['Month', 'calendar-days'], ['More', 'menu']]
export function page({ area, title, sub = '', after = '', body, overlay = '', back = '' }) {
  const item = ([n, i]) => '<a href="#" ' + (n === area ? 'aria-current="page" ' : '') + 'class="' + cx('relative flex w-[4.75rem] flex-col items-center gap-1 rounded-xl py-2 text-center text-[0.6875rem] leading-4', n === area ? 'bg-primary font-semibold text-primary-foreground' : 'text-muted-foreground') + '">' + icon(i, 'size-5') + n + (n === 'Review' ? '<span class="absolute top-1 right-3 grid h-4 min-w-4 place-items-center rounded-full bg-status-upcoming px-1 text-[0.625rem] font-bold text-surface ring-2 ring-surface">7</span>' : '') + '</a>'
  const tabOn = TABS.some(([n]) => n === area) ? area : 'More'
  return '<nav aria-label="Main" class="fixed inset-y-3 left-3 z-20 hidden w-[5.5rem] flex-col items-center gap-0.5 rounded-card border border-border bg-surface py-4 shadow-card lg:flex"><span class="mb-3 grid size-10 place-items-center rounded-xl bg-primary text-primary-foreground">' + icon('calendar-check', 'size-5') + '</span>' + each(NAV, item) + '<div class="mt-auto">' + item(['Settings', 'settings']) + '</div></nav>' +
    '<div class="lg:pr-3 lg:pl-[6.75rem]"><div class="mx-auto max-w-[1760px] px-4 pt-4 pb-24 lg:pt-5 lg:pb-8"><header class="float-right mb-2 ml-3 flex items-center gap-2"><span class="hidden h-10 w-64 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-small text-muted-foreground shadow-card xl:flex">' + icon('search') + 'Find a page or action<kbd class="ml-auto rounded-md border border-border px-1.5 font-sans text-label">Ctrl K</kbd></span><span class="hidden h-10 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-small font-medium shadow-card lg:flex">' + icon('circle-check', 'size-4 text-status-paid') + 'Bank data fetched 2 h ago</span><button aria-label="Theme" class="hidden size-10 place-items-center rounded-xl border border-border bg-surface text-muted-foreground shadow-card lg:grid">' + icon('sun-moon') + '</button><span class="grid size-11 place-items-center rounded-full bg-secondary text-small font-semibold text-secondary-foreground lg:size-10">A</span></header>' +
    '<main>' + back + '<h1 class="text-page-sm font-semibold tracking-tight lg:text-page">' + title + '</h1>' + (sub ? '<p class="mt-0.5 text-small text-muted-foreground">' + sub + '</p>' : '') + (after ? '<div class="mt-3">' + after + '</div>' : '') + '<div class="clear-both pt-4">' + body + '</div></main></div></div>' +
    '<nav aria-label="Tabs" class="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-border bg-surface px-2 lg:hidden">' + each(TABS, ([n, i]) => '<a href="#" ' + (n === tabOn ? 'aria-current="page" ' : '') + 'class="' + cx('flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] leading-4', n === tabOn ? 'font-semibold text-primary' : 'text-muted-foreground') + '">' + icon(i, 'size-5') + n + '</a>') + '</nav>' + overlay
}
export const backLink = (t) => '<a href="#" class="mb-1 inline-flex min-h-6 items-center gap-1 text-small font-medium text-link max-lg:min-h-8">' + icon('arrow-left', 'size-3.5') + t + '</a>'
export const sheet = (body, w = 'lg:max-w-[46rem]') => '<div class="fixed inset-0 z-40 bg-scrim/50"></div><div role="dialog" aria-modal="true" aria-label="Dialog" class="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-[20px] border border-border bg-surface shadow-card lg:inset-auto lg:top-1/2 lg:left-1/2 lg:w-[calc(100vw-4rem)] lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-card ' + w + '">' + body + '</div>'
export const SCREENS = {}
export const screen = (name, fn) => (SCREENS[name] = fn)
