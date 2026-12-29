// Invented shops, categories, labels and payments, with their icons and logos, shared by the browser tests
// (readable-data.ts) and site/scripts/screenshots.mjs.

export const GROUPS = {
  living: ['Home and living', 'lucide:house', 'blue'],
  daily: ['Every day', 'lucide:shopping-basket', 'green'],
  car_: ['Getting around', 'lucide:car', 'violet'],
  work_: ['Servers and work', 'lucide:server', 'cyan'],
  fun: ['Free time', 'lucide:clapperboard', 'pink'],
}
export const CATEGORIES = {
  home: ['Home', 'lucide:house', 'blue', 'living'],
  groceries: ['Groceries', 'lucide:shopping-basket', 'green', 'daily'],
  car: ['Car', 'lucide:car', 'violet', 'car_'],
  fuel: ['Fuel and charging', 'lucide:fuel', 'orange', 'car_'],
  eating: ['Eating out', 'lucide:utensils', 'pink', 'daily'],
  snacks: ['Snacks and drinks', 'lucide:cup-soda', 'amber', 'daily'],
  servers: ['Servers', 'lucide:server', 'cyan', 'work_'],
  domains: ['Domains', 'lucide:globe', 'teal', 'work_'],
  software: ['Software', 'lucide:app-window', 'indigo', 'work_'],
  streaming: ['Film and music', 'lucide:clapperboard', 'red', 'fun'],
  utilities: ['Utilities', 'lucide:plug-zap', 'lime', 'living'],
  insurance: ['Insurance', 'lucide:shield-check', 'slate', 'living'],
  clothes: ['Clothes', 'lucide:shirt', 'indigo', 'daily'],
  health: ['Health', 'lucide:heart-pulse', 'red', 'daily'],
  transport: ['Public transport', 'lucide:tram-front', 'teal', 'car_'],
  cash: ['Cash', 'lucide:hand-coins', 'slate'],
  fees: ['Bank fees', 'lucide:receipt', 'slate'],
  gift: ['Gifts', 'lucide:gift', 'pink', 'fun'],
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
export const SHOPS = {
  greenbasket: 'Greenbasket',
  voltra: 'Voltra',
  noodleyard: 'Noodle Yard',
  nimbusrack: 'Nimbus Rack',
  dotpantry: 'Dot Pantry',
  tidewave: 'Tidewave',
  lindenpharm: 'Linden Pharmacy',
  cornerfield: 'Cornerfield',
  stridewear: 'Stridewear',
  juniper: 'Juniper Labs',
  brightgrid: 'Brightgrid',
  northlease: 'Northlease',
}
// prettier-ignore
export const ROWS = [
  ['t01', '2026-12-28', null, 'Ltd Ornvik Studio 44', null, [], '-11.50', 'Everyday', 'waiting', 'purchase', '', 'CARD-7702118 Card transaction of 11.50 EUR issued by Ltd Ornvik Studio 44 HARBOURTON'],
  ['t02', '2026-12-28', 'greenbasket', 'Groceries at Greenbasket', 'groceries', ['party', 'shared'], '-84.15', 'Everyday', 'model', 'purchase', 'Harbour Road', 'CARD-7702096 Card transaction of 84.15 EUR issued by Ltd Greenbasket Baltic, X-142 HARBOURTON'],
  ['t03', '2026-12-27', 'voltra', 'Fuel at Voltra', 'fuel', ['trip'], '-58.20', 'Everyday', 'rule', 'purchase', 'Riverside Avenue', 'CARD-7701873 Card transaction of 58.20 EUR issued by Voltra Riverside Aven HARBOURTON'],
  ['t04', '2026-12-27', 'voltra', 'Snacks at Voltra', 'snacks', ['trip'], '-8.40', 'Everyday', 'rule', 'purchase', 'Riverside Avenue', 'CARD-7701871 Card transaction of 8.40 EUR issued by Voltra Riverside Aven HARBOURTON'],
  ['t05', '2026-12-26', 'noodleyard', 'Dinner at Noodle Yard', 'eating', ['shared'], '-34.60', 'Everyday', 'model', 'purchase', 'Old Town', 'CARD-7701640 Card transaction of 34.60 EUR issued by Paytap *Noodleyard.example HARBOURTON'],
  ['t06', '2026-12-24', 'nimbusrack', 'Server rent, December', 'servers', ['homelab', 'monthly'], '-41.28', 'Business', 'rule', 'purchase', 'Two servers', 'CARD-7701322 Card transaction of 41.28 EUR issued by Www.nimbusrack.example NORDHAVEN'],
  ['t07', '2026-12-24', 'dotpantry', 'Domain renewal, example.org', 'domains', ['side', 'yearly'], '-18.50', 'Business', 'user', 'purchase', 'Online', 'CARD-7701309 Card transaction of 18.50 EUR issued by bill.example/help DOTPANTRY.EXAMPLE'],
  ['t08', '2026-12-24', null, 'Card fee for the domain renewal', 'fees', [], '-0.19', 'Business', 'model', 'fee', '', 'FEE-CARD-7701309'],
  ['t09', '2026-12-23', null, 'Money from F. Tamm', null, [], '45.00', 'Everyday', 'asked', 'transfer', '', 'TRANSFER-550218 for the tickets'],
  ['t10', '2026-12-22', 'tidewave', 'Music, December', 'streaming', ['monthly'], '-10.99', 'Everyday', 'rule', 'purchase', 'Online', 'CARD-7700951 Card transaction of 10.99 EUR issued by Tidewave P31ce90ab2 Nordhaven'],
  ['t11', '2026-12-22', 'lindenpharm', 'Pharmacy', 'health', [], '-14.35', 'Everyday', 'model', 'purchase', 'Station Square', 'CARD-7700934 Card transaction of 14.35 EUR issued by Linden Pharmacy, 12 HARBOURTON'],
  ['t12', '2026-12-21', 'cornerfield', 'Groceries at Cornerfield', 'groceries', ['weekly'], '-52.60', 'Everyday', 'model', 'purchase', 'Mill Lane', 'CARD-7700702 Card transaction of 52.60 EUR issued by Cornerfield Mill Ln 0077 HARBOURTON'],
  ['t13', '2026-12-20', null, 'Cash withdrawal', 'cash', [], '-60.00', 'Everyday', 'model', 'cash', '', 'CARD-7700518 Cash withdrawal of 60.00 EUR HARBOURTON'],
  ['t14', '2026-12-19', null, 'Moved to Savings', 'transfer', [], '-200.00', 'Everyday', 'user', 'own_transfer', '', 'BALANCE-88120 Savings'],
  ['t15', '2026-12-18', 'stridewear', 'Winter jacket', 'clothes', ['refund'], '-89.00', 'Everyday', 'user', 'purchase', 'Online', 'CARD-7700127 Card transaction of 89.00 EUR issued by Pay*Stridewear HARBOURTON'],
  ['t16', '2026-12-15', 'juniper', 'Salary, December', 'salary', ['work'], '3250.00', 'Everyday', 'rule', 'income', '', 'TRANSFER-549007 Juniper Labs payroll 2026-12'],
  ['t17', '2026-12-14', 'brightgrid', 'Electricity, November', 'utilities', ['monthly'], '-84.30', 'Everyday', 'rule', 'purchase', 'Home', 'CARD-7699350 Card transaction of 84.30 EUR issued by Www.brightgrid.example HARBOURTON'],
  ['t18', '2026-12-05', 'northlease', 'Car lease, payment 14 of 48', 'car', ['contract'], '-312.40', 'Everyday', 'rule', 'purchase', 'Contract until 2029-10-05', 'CARD-7697264 Card transaction of 312.40 EUR issued by Northlease Finance 88 NORDHAVEN'],
]
// prettier-ignore
export const ICONS = {
  'coffee': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M10 2v2"/><path d="M14 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/><path d="M6 2v2"/></g>',
  'plane': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/></g>',
  'book-open': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 5v16"/><path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"/></g>',
  'graduation-cap': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></g>',
  'music': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></g>',
  'house': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></g>',
  'shopping-basket': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m15 11l-1 9m5-9l-4-7M2 11h20M3.5 11l1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.7-7.4M4.5 15.5h15M5 11l4-7m0 7l1 9"/>',
  'car': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/></g>',
  'fuel': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5m-4 16V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16m-1 0h13M3 9h11"/>',
  'utensils': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20m14-7V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2zm0 0v7"/>',
  'cup-soda': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m6 8l1.75 12.28a2 2 0 0 0 2 1.72h4.54a2 2 0 0 0 2-1.72L18 8M5 8h14"/><path d="M7 15a6.47 6.47 0 0 1 5 0a6.47 6.47 0 0 0 5 0m-5-7l1-6h2"/></g>',
  'server': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><path d="M6 6h.01M6 18h.01"/></g>',
  'globe': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20a14.5 14.5 0 0 0 0-20M2 12h20"/></g>',
  'app-window': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M14 4v4m4-4v4M2 8h20"/></g>',
  'clapperboard': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m12.296 3.464l3.02 3.956M20.2 6L3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3zM3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm3.18-5.724l3.1 3.899"/>',
  'plug-zap': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6l-2.3 2.3a2.4 2.4 0 0 0 0 3.4ZM2 22l3-3m2.5-5.5L10 11m.5 5.5L13 14m5-11l-4 4h6l-4 4"/>',
  'shield-check': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12l2 2l4-4"/></g>',
  'shirt': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.38 3.46L16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23"/>',
  'heart-pulse': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676a.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"/><path d="M3.22 13H9.5l.5-1l2 4.5l2-7l1.5 3.5h5.27"/></g>',
  'tram-front': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="16" height="16" x="4" y="3" rx="2"/><path d="M4 11h16m-8-8v8m-4 8l-2 3m12 0l-2-3m-8-4h.01M16 15h.01"/></g>',
  'hand-coins': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17"/><path d="m7 21l1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9M2 16l6 6"/><circle cx="16" cy="9" r="2.9"/><circle cx="6" cy="5" r="3"/></g>',
  'receipt': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 17V7m4 1h-6a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H8"/><path d="M4 3a1 1 0 0 1 1-1a1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1a1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2a1 1 0 0 1-1-1z"/></g>',
  'gift': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 7v14m8-10v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8m3.5-4a1 1 0 0 1 0-5A4.8 8 0 0 1 12 7a4.8 8 0 0 1 4.5-5a1 1 0 0 1 0 5"/><rect width="18" height="4" x="3" y="7" rx="1"/></g>',
  'banknote': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/></g>',
  'arrow-left-right': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 3L4 7l4 4M4 7h16m-4 14l4-4l-4-4m4 4H4"/>',
  'calendar-sync': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M11 10v4h4"/><path d="m11 14l1.535-1.605a5 5 0 0 1 8 1.5M16 2v3m5 13l-1.535 1.605a5 5 0 0 1-8-1.5"/><path d="M21 22v-4h-4m4-9.483V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.517M3 9h4m1-7v3"/></g>',
  'party-popper': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 2.015a3 3 0 0 1 .836 3.216m3.694 3.618c0-.798.37-1.596 1.755-1.596c1.126 0 1.855-.515 1.855-1.684C18.153 2.948 20.6 2 22 2m-7 0h.01M21 16h.01m.99-4.236a3 3 0 0 0-4.246.247M22 7h.01M3.828 15.828L8.13 20.13m-2.67-8.668l7.001 7M6 3h.01m.581 5.465a1 1 0 0 1 1.585-.249l7.595 7.454a1 1 0 0 1-.341 1.646l-12.134 4.68A1 1 0 0 1 2 20.713L6.54 8.579z"/>',
  'briefcase': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/></g>',
  'rocket': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09"/><path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05"/></g>',
  'repeat': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m17 2l4 4l-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4l4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></g>',
  'calendar-range': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M16 2v3M3 9h18M8 2v3m9 8h-6m2 4H7m0-4h.01M17 17h.01"/></g>',
  'tent-tree': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="4" cy="4" r="2"/><path d="m14 5l3-3l3 3m-6 5l3-3l3 3m-3 4V2m0 12H7l-5 8h20Zm-9 0v8m1-8l5 8"/></g>',
  'users': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/></g>',
  'undo-2': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/></g>',
  'hard-drive': '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 16h.01m-7.798-4.423a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11zm19.734.436H2.054M6 16h.01"/>',
  'percent': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M19 5L5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></g>',
  'scissors': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="6" cy="6" r="3"/><path d="M8.12 8.12L12 12m8-8L8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8L20 20"/></g>',
  'wrench': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/></g>',
  'file-signature': '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14.364 13.634a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506l4.013-4.009a1 1 0 0 0-3.004-3.004zm.123-5.776A1 1 0 0 1 14 7V2"/><path d="M20 19.645V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l2.516 2.516M8 18h1"/></g>',
}
// prettier-ignore
export const LOGOS = {
  greenbasket: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#1f7a4d"/><path d="M9 17h18l-2.4 10H11.4zM13 17l3-7M23 17l-3-7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  voltra: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#ffc53d"/><path d="M20 7 10 20h7l-2 9 11-14h-7z" fill="#17233b"/></svg>',
  noodleyard: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#a3315f"/><path d="M8 18h20a10 10 0 0 1-20 0zM14 14c0-3 2-3 2-6M20 14c0-3 2-3 2-6" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  nimbusrack: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#0e6f8f"/><rect x="9" y="9" width="18" height="5" rx="1.5" fill="#fff"/><rect x="9" y="16" width="18" height="5" rx="1.5" fill="#fff" opacity=".8"/><rect x="9" y="23" width="18" height="5" rx="1.5" fill="#fff" opacity=".6"/></svg>',
  dotpantry: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#176b62"/><circle cx="12" cy="24" r="3" fill="#fff"/><path d="M19 26V12h3a7 7 0 0 1 0 14z" fill="none" stroke="#fff" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  tidewave: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#7b3fc4"/><path d="M8 18c3-7 5-7 7 0s4 7 6 0 4-7 7 0" fill="none" stroke="#fff" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  lindenpharm: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#2c8a57"/><path d="M15 9h6v6h6v6h-6v6h-6v-6H9v-6h6z" fill="#fff"/></svg>',
  cornerfield: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#9a3b2f"/><path d="M8 26c5-8 15-8 20 0M11 20c4-6 10-6 14 0M14 14c2-3 6-3 8 0" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  stridewear: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#33383f"/><path d="m13 9-6 5 3 4 2-1v10h12V17l2 1 3-4-6-5c-2 3-8 3-10 0z" fill="#fff"/></svg>',
  juniper: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#3d5a45"/><path d="M10 26c0-11 6-16 17-16 0 11-6 16-15 14m-2 3c2-6 6-9 10-11" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  brightgrid: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#b6d94c"/><path d="M18 8v8m-4-8v5a4 4 0 0 0 8 0V8m-4 12v8" fill="none" stroke="#1c2b16" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  northlease: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#26356b"/><path d="M10 26 18 9l8 17-8-4z" fill="#fff"/></svg>',
}

/** What api.iconify.design answers for the icons above, for a page that must not reach it. */
export function iconify(address) {
  const url = new URL(address)
  if (url.pathname === '/search') {
    const q = (url.searchParams.get('query') ?? '').toLowerCase()
    const found = Object.keys(ICONS).filter((k) => k.includes(q)).map((k) => 'lucide:' + k)
    return { icons: found, total: found.length, limit: 64, start: 0, collections: { lucide: { name: 'Lucide' } } }
  }
  const names = (url.searchParams.get('icons') ?? '').split(',')
  return { prefix: 'lucide', width: 24, height: 24, icons: Object.fromEntries(names.filter((n) => ICONS[n]).map((n) => [n, { body: ICONS[n] }])), not_found: names.filter((n) => !ICONS[n]) }
}
