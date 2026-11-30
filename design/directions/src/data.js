// Demo data only: invented banks, accounts and payees. Nothing here comes from a real Ledger instance.
// Amounts are decimal strings, as the API returns them. "Today" is fixed so the month has paid, due and overdue items.

export const today = '2026-11-18';
export const monthName = 'November';
export const monthLabel = 'November 2026';
export const zone = 'Europe/Amsterdam';

export const banks = [
  { id: 'example', name: 'Example Bank', country: 'LT', state: 'fresh', fetched: '18 hours ago', fetchedAt: '2026-11-17 13:42 UTC', bankDate: '2026-11-17', consentEnds: '2026-12-02', consentDays: 14 },
  { id: 'north', name: 'North Bank', country: 'GB', state: 'stale', fetched: '3 days ago', fetchedAt: '2026-11-15 08:05 UTC', bankDate: '2026-11-14', consentEnds: '2027-03-01', consentDays: 103 },
];

export const kinds = [
  { id: 'current', label: 'Current accounts', short: 'Current' },
  { id: 'savings', label: 'Savings', short: 'Savings' },
  { id: 'credit', label: 'Credit cards', short: 'Credit' },
];

export const accounts = [
  { id: 'a1', name: 'Everyday account', hint: '4821', bank: 'example', kind: 'current', ccy: 'EUR', balance: '2431.18', available: '2581.18', change: '-318.40', spark: [2749.58, 2690.1, 2655.4, 2810.2, 2602.9, 2540.3, 2611.0, 2480.7, 2420.2, 2455.9, 2431.18] },
  { id: 'a2', name: 'Bills account', hint: '7310', bank: 'example', kind: 'current', ccy: 'EUR', balance: '864.20', available: '864.20', change: '-102.50', spark: [966.7, 966.7, 1920.0, 1920.0, 970.0, 950.2, 950.2, 884.2, 884.2, 864.2, 864.2] },
  { id: 'a3', name: 'Rainy-day savings', hint: '0094', bank: 'example', kind: 'savings', ccy: 'EUR', balance: '12650.00', available: '12650.00', change: '250.00', spark: [12400, 12400, 12400, 12400, 12400, 12400, 12400, 12400, 12650, 12650, 12650] },
  { id: 'a4', name: 'Holiday savings', hint: '5532', bank: 'example', kind: 'savings', ccy: 'EUR', balance: '1940.55', available: '1940.55', change: '0.00', spark: [1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55] },
  { id: 'a5', name: 'Example card', hint: '9917', bank: 'example', kind: 'credit', ccy: 'EUR', balance: '-412.37', available: '1587.63', change: '-88.12', spark: [-324.25, -330.1, -341.0, -360.4, -360.4, -377.25, -377.25, -395.1, -412.37, -412.37, -412.37] },
  { id: 'a6', name: 'UK current account', hint: '2206', bank: 'north', kind: 'current', ccy: 'GBP', balance: '1284.90', available: '1284.90', change: '-118.40', spark: [1403.3, 1403.3, 1395.0, 1395.0, 1293.3, 1293.3, 1284.9, 1284.9, 1284.9, 1284.9, 1284.9] },
];

// Per-kind, per-currency group totals (server figures in the real app; written out here).
export const groupTotals = {
  current: [{ ccy: 'EUR', total: '3295.38', change: '-420.90', count: 2 }, { ccy: 'GBP', total: '1284.90', change: '-118.40', count: 1 }],
  savings: [{ ccy: 'EUR', total: '14590.55', change: '250.00', count: 2 }],
  credit: [{ ccy: 'EUR', total: '-412.37', change: '-88.12', count: 1 }],
};

// GET /outlook per currency (balance uses booked, then expected, then available).
export const balances = [
  { ccy: 'EUR', balance: '17473.56', accounts: 5, banks: 1, state: 'fresh', fetched: '18 hours ago', bankDate: '2026-11-17', stillDue: '157.29', overdue: '65.00', overdueCount: 2, upcoming: '92.29', less: '17316.27', spark: [15946, 15939.97, 15933.93, 14969.9, 14963.86, 14929.23, 14915.2, 14909.16, 14903.13, 14834.99, 14828.96, 14822.92, 14802.69, 14796.66, 14773.77, 14759.74, 14753.7, 14747.67, 14713.64, 14707.6, 14289.57, 14275.53, 14269.5, 14263.46, 14188.13, 14182.1, 14087.66, 17485.63, 17479.59, 17473.56] },
  { ccy: 'GBP', balance: '1284.90', accounts: 1, banks: 1, state: 'stale', fetched: '3 days ago', bankDate: '2026-11-14', stillDue: '34.00', overdue: '0.00', overdueCount: 0, upcoming: '34.00', less: '1250.90', spark: [1403.3, 1403.3, 1395.0, 1395.0, 1293.3, 1293.3, 1284.9, 1284.9, 1284.9, 1284.9, 1284.9] },
];

export const converted = { ccy: 'EUR', total: '18939.89', rate: '1 GBP = 1.1412 EUR', rateDate: '2026-11-17', source: 'ECB reference rates' };

// B6a: booked money in / out this month, own-account transfers excluded. Mocked: the backend field does not exist yet.
export const flows = [
  { ccy: 'EUR', inn: '3412.00', innPrev: '3342.00', innDelta: '+70.00', innPct: '+2.1%', out: '2186.45', outPrev: '2386.10', outDelta: '−199.65', outPct: '−8.4%', inSpark: [3342, 0, 0, 0, 3342, 20, 0, 3412], outSpark: [512, 488, 1390, 430, 520, 1203, 441, 492] },
  { ccy: 'GBP', inn: '0.00', innPrev: '0.00', innDelta: '0.00', innPct: '—', out: '118.40', outPrev: '96.20', outDelta: '+22.20', outPct: '+23.1%', inSpark: [0, 0, 0, 0, 0, 0, 0, 0], outSpark: [12, 40, 8, 36, 0, 110, 8.4, 0] },
];

// GET /occurrences/summary for November (EUR) + GBP.
export const month = {
  totals: [
    { ccy: 'EUR', scheduled: '1082.28', paid: '969.99', due: '112.29', overdue: '20.00', upcoming: '92.29', paidCount: 2, count: 6 },
    { ccy: 'GBP', scheduled: '34.00', paid: '0.00', due: '34.00', overdue: '0.00', upcoming: '34.00', paidCount: 0, count: 1 },
  ],
  items: [
    { date: '2026-11-01', name: 'Rent', kind: 'Housing', status: 'paid', source: 'bank', amount: '950.00', ccy: 'EUR', note: 'Matched to RIVERSIDE LETTINGS on 2026-11-03' },
    { date: '2026-11-08', name: 'Mobile plan', kind: 'Service', status: 'paid', source: 'manual', amount: '19.99', ccy: 'EUR', note: 'Recorded by you on 2026-11-09' },
    { date: '2026-11-12', name: 'Server hosting', kind: 'Server', status: 'overdue', amount: '20.00', ccy: 'EUR', note: 'A bank suggestion is waiting for review' },
    { date: '2026-10-15', name: 'Home insurance', kind: 'Insurance', status: 'overdue', amount: '45.00', ccy: 'EUR', carried: true, plan: '2026-11-25', note: 'Carried in from October · planned for 2026-11-25' },
    { date: '2026-11-22', name: 'Electricity', kind: 'Utility', status: 'upcoming', amount: '64.30', ccy: 'EUR' },
    { date: '2026-11-24', name: 'Gym membership', kind: 'Subscription', status: 'upcoming', amount: '34.00', ccy: 'GBP' },
    { date: '2026-11-27', name: 'Streaming service', kind: 'Subscription', status: 'upcoming', amount: '12.99', ccy: 'EUR' },
    { date: '2026-11-29', name: 'Domain renewal', kind: 'Domain', status: 'upcoming', amount: '15.00', ccy: 'EUR' },
  ],
};

export const attention = [
  { tone: 'overdue', icon: 'TriangleAlert', text: '2 overdue commitments', sub: 'Oldest due 2026-10-15', count: 2 },
  { tone: 'upcoming', icon: 'Link2', text: '1 payment match to review', sub: 'Server hosting · 20.00 EUR', count: 1 },
  { tone: 'stale', icon: 'CalendarClock', text: 'Example Bank: consent ends 2026-12-02', sub: 'In 14 days · reconnect to keep importing' },
  { tone: 'stale', icon: 'RefreshCwOff', text: 'North Bank: last fetch 3 days ago', sub: 'GBP balance is stale' },
  { tone: 'neutral', icon: 'ArrowLeftRight', text: '6 bank payments not matched', sub: 'Last 30 days · not every payment is a commitment', count: 6 },
];

// Bank transactions (bank facts). match: confirmed | suggested | none | transfer. correction: a user-set category beside the bank text.
export const transactions = [
  { date: '2026-11-18', payee: 'Corner Grocer', text: 'CARD 9917 CORNER GROCER', account: 'Example card', status: 'pending', match: 'none', amount: '-23.40', ccy: 'EUR', category: 'Groceries', catBy: 'rule' },
  { date: '2026-11-17', payee: 'Hosting Provider Ltd', text: 'HOSTING INVOICE 11/2026', account: 'Bills account', status: 'booked', match: 'suggested', matchTo: 'Server hosting', amount: '-20.00', ccy: 'EUR', category: 'Software', catBy: 'rule' },
  { date: '2026-11-17', payee: 'Rainy-day savings', text: 'OWN TRANSFER', account: 'Everyday account', status: 'booked', match: 'transfer', amount: '-250.00', ccy: 'EUR', category: 'Transfer', catBy: 'rule' },
  { date: '2026-11-17', payee: 'Everyday account', text: 'OWN TRANSFER', account: 'Rainy-day savings', status: 'booked', match: 'transfer', amount: '250.00', ccy: 'EUR', category: 'Transfer', catBy: 'rule' },
  { date: '2026-11-15', payee: 'Acme Payroll', text: 'SALARY NOVEMBER', account: 'Everyday account', status: 'booked', match: 'none', amount: '3412.00', ccy: 'EUR', category: 'Income', catBy: 'rule' },
  { date: '2026-11-14', payee: 'Coffee Roasters', text: 'CONTACTLESS COFFEE ROASTERS', account: 'UK current account', status: 'booked', match: 'none', amount: '-8.40', ccy: 'GBP', category: 'Eating out', catBy: 'rule' },
  { date: '2026-11-12', payee: 'Market Street Pharmacy', text: 'CARD 9917 MKT ST PHARMACY', account: 'Example card', status: 'booked', match: 'none', amount: '-16.85', ccy: 'EUR', category: 'Health', catBy: 'you', was: 'Shopping' },
  { date: '2026-11-10', payee: 'Bakery on Fifth', text: 'CARD 9917 BAKERY 5TH', account: 'Example card', status: 'booked', match: 'none', amount: '-6.20', ccy: 'EUR', category: 'Groceries', catBy: 'rule' },
  { date: '2026-11-05', payee: 'Paper & Co', text: 'PAPER AND CO LONDON', account: 'UK current account', status: 'booked', match: 'none', amount: '-110.00', ccy: 'GBP', category: 'Shopping', catBy: 'rule' },
  { date: '2026-11-04', payee: 'Fuel Station', text: 'CARD 9917 FUEL STN 22', account: 'Example card', status: 'booked', match: 'none', amount: '-54.10', ccy: 'EUR', category: 'Transport', catBy: 'rule' },
  { date: '2026-11-03', payee: 'Riverside Lettings', text: 'RENT NOVEMBER REF 2211', account: 'Bills account', status: 'booked', match: 'confirmed', matchTo: 'Rent', amount: '-950.00', ccy: 'EUR', category: 'Housing', catBy: 'rule' },
  { date: '2026-11-02', payee: 'City Water', text: 'DIRECT DEBIT CITY WATER', account: 'Bills account', status: 'booked', match: 'none', amount: '-28.60', ccy: 'EUR', category: 'Utilities', catBy: 'rule' },
];

export const user = { initials: 'AL', name: 'Alex' };
