// Spec v2 demo data: invented banks, accounts and payees, nothing from a real Ledger instance.
// Amounts are decimal strings, as the API returns them. Every total here is written out, as the server would send it.
import * as D from '../data.js';

export const today = D.today;
export const banks = D.banks;

// Account purposes (user-set, audited). The provider type only sets the default.
export const purposes = [
  { id: 'day_to_day', label: 'Day-to-day', icon: 'WalletCards', counts: true, hint: 'Current accounts you pay from' },
  { id: 'savings', label: 'Savings', icon: 'PiggyBank', counts: false, hint: 'Money you set aside' },
  { id: 'emergency_fund', label: 'Emergency fund', icon: 'LifeBuoy', counts: false, hint: 'Kept for the unexpected' },
  { id: 'credit_card', label: 'Credit card', icon: 'CreditCard', counts: false, hint: 'Shown as owed, never added to Balance' },
  { id: 'loan', label: 'Loan', icon: 'HandCoins', counts: false, hint: 'Shown as owed, never added to Balance' },
  { id: 'investment', label: 'Investment', icon: 'TrendingUp', counts: false, hint: 'Long-term holdings' },
  { id: 'other', label: 'Other', icon: 'CircleDashed', counts: false, hint: 'Anything else' },
];

export const accounts = [
  { id: 'a1', name: 'Everyday account', hint: '4821', bank: 'example', type: 'CACC', typeLabel: 'Current', purpose: 'day_to_day', by: 'bank', ccy: 'EUR', balance: '2431.18', available: '2581.18', spark: D.accounts[0].spark },
  { id: 'a2', name: 'Bills account', hint: '7310', bank: 'example', type: 'CACC', typeLabel: 'Current', purpose: 'day_to_day', by: 'bank', ccy: 'EUR', balance: '864.20', available: '864.20', spark: D.accounts[1].spark },
  { id: 'a6', name: 'UK current account', hint: '2206', bank: 'north', type: 'CACC', typeLabel: 'Current', purpose: 'day_to_day', by: 'bank', ccy: 'GBP', balance: '1284.90', available: '1284.90', spark: D.accounts[5].spark },
  { id: 'a3', name: 'Rainy-day savings', hint: '0094', bank: 'example', type: 'SVGS', typeLabel: 'Savings', purpose: 'savings', by: 'bank', ccy: 'EUR', balance: '12650.00', available: '12650.00', spark: D.accounts[2].spark },
  { id: 'a4', name: 'Holiday savings', hint: '5532', bank: 'example', type: 'SVGS', typeLabel: 'Savings', purpose: 'savings', by: 'bank', ccy: 'EUR', balance: '1940.55', available: '1940.55', spark: D.accounts[3].spark },
  { id: 'a7', name: 'Emergency fund', hint: '0388', bank: 'example', type: 'SVGS', typeLabel: 'Savings', purpose: 'emergency_fund', by: 'you', setOn: '2026-11-02', ccy: 'EUR', balance: '5000.00', available: '5000.00', spark: [4000, 4000, 4000, 4000, 4000, 4500, 4500, 4500, 4500, 4500, 5000, 5000, 5000, 5000] },
  { id: 'a5', name: 'Example card', hint: '9917', bank: 'example', type: 'CARD', typeLabel: 'Card', purpose: 'credit_card', by: 'bank', ccy: 'EUR', balance: '-412.37', available: '1587.63', spark: D.accounts[4].spark },
];

// Server figures per purpose and currency (B8b by_purpose), written out.
export const purposeTotals = {
  day_to_day: [{ ccy: 'EUR', total: '3295.38', count: 2 }, { ccy: 'GBP', total: '1284.90', count: 1 }],
  savings: [{ ccy: 'EUR', total: '14590.55', count: 2 }],
  emergency_fund: [{ ccy: 'EUR', total: '5000.00', count: 1 }],
  credit_card: [{ ccy: 'EUR', total: '-412.37', count: 1 }],
};

// GET /outlook, counting day-to-day accounts only (C-UI-ACCOUNT-PURPOSE default).
export const balances = [
  { ccy: 'EUR', balance: '3295.38', accounts: 2, state: 'fresh', fetched: '18 h ago', bankDate: '2026-11-17', stillDue: '157.29', overdue: '65.00', overdueCount: 2, overdueSince: '2026-10-15', upcoming: '92.29', upcomingCount: 3, less: '3138.09',
    spark: [2810, 2790, 2770, 3780, 3760, 3720, 3700, 3690, 3680, 3610, 3600, 3590, 3570, 3560, 3540, 3520, 3510, 3500, 3470, 3460, 3040, 3030, 3020, 3010, 2940, 2930, 2840, 3330, 3310, 3295.38] },
  { ccy: 'GBP', balance: '1284.90', accounts: 1, state: 'stale', fetched: '3 days ago', bankDate: '2026-11-14', stillDue: '34.00', overdue: '0.00', overdueCount: 0, upcoming: '34.00', upcomingCount: 1, less: '1250.90', spark: D.balances[1].spark },
];
export const converted = { ccy: 'EUR', total: '4761.71', rate: '1 GBP = 1.1412 EUR', rateDate: '2026-11-17' };

// GET /cash-flow for November so far (1-18 Nov) against 1-18 Oct. Own transfers only when you marked them.
export const flows = [
  { ccy: 'EUR', inn: '3412.00', innPrev: '3342.00', out: '2186.45', outPrev: '2386.10', marked: 1, markedAmount: '250.00', possible: 1, inSpark: D.flows[0].inSpark, outSpark: D.flows[0].outSpark },
  { ccy: 'GBP', inn: '0.00', innPrev: '0.00', out: '118.40', outPrev: '96.20', marked: 0, possible: 0 },
];

export const month = D.month;

// GET /attention (B1). A null member means "no grant", never zero.
export const attention = [
  { tone: 'error', icon: 'Link2Off', text: '1 confirmed match lost its bank transaction', short: 'Match lost its transaction', to: 'Matches' },
  { tone: 'overdue', icon: 'TriangleAlert', text: '2 overdue · 65.00 EUR', short: '2 overdue', to: 'Monthly view' },
  { tone: 'upcoming', icon: 'Link2', text: '2 payment matches to review', short: '2 matches to review', to: 'Matches' },
  { tone: 'stale', icon: 'RefreshCwOff', text: 'North Bank: fetched 3 days ago', short: 'North Bank stale', to: 'Connections' },
  { tone: 'stale', icon: 'CalendarClock', text: 'Example Bank consent ends in 14 days', short: 'Consent ends soon', to: 'Connections' },
  { tone: 'neutral', icon: 'ArrowLeftRight', text: '6 outgoing payments not matched, 30 days', short: '6 not matched', to: 'Transactions' },
  { tone: 'neutral', icon: 'Sparkles', text: '1 category suggestion', short: '1 suggestion', to: 'Suggestions' },
];

export const transactions = [
  { id: 't1', date: '2026-11-18', payee: 'Corner Grocer', text: 'CARD 9917 CORNER GROCER', account: 'Example card', status: 'pending', match: 'none', amount: '-23.40', ccy: 'EUR', category: 'Groceries', catBy: 'rule' },
  { id: 't2', date: '2026-11-17', payee: 'Hosting Provider Ltd', text: 'HOSTING INVOICE 11/2026', account: 'Bills account', status: 'booked', match: 'suggested', matchTo: 'Server hosting', amount: '-20.00', ccy: 'EUR', category: 'Software', catBy: 'rule', rule: 'Hosting' },
  { id: 't3', date: '2026-11-17', payee: 'Rainy-day savings', text: 'OWN TRANSFER', account: 'Everyday account', status: 'booked', match: 'transfer', amount: '-250.00', ccy: 'EUR', category: 'Transfer', catBy: 'rule' },
  { id: 't4', date: '2026-11-17', payee: 'Everyday account', text: 'OWN TRANSFER', account: 'Rainy-day savings', status: 'booked', match: 'transfer', amount: '250.00', ccy: 'EUR', category: 'Transfer', catBy: 'rule' },
  { id: 't5', date: '2026-11-16', payee: 'Emergency fund', text: 'STANDING ORDER 0388', account: 'Everyday account', status: 'booked', match: 'possible', amount: '-100.00', ccy: 'EUR', category: 'Transfer', catBy: 'rule' },
  { id: 't6', date: '2026-11-15', payee: 'Acme Payroll', text: 'SALARY NOVEMBER', account: 'Everyday account', status: 'booked', match: 'none', amount: '3412.00', ccy: 'EUR', category: 'Income', catBy: 'rule' },
  { id: 't7', date: '2026-11-14', payee: 'Coffee Roasters', text: 'CONTACTLESS COFFEE ROASTERS', account: 'UK current account', status: 'booked', match: 'none', amount: '-8.40', ccy: 'GBP', category: 'Eating out', catBy: 'rule' },
  { id: 't8', date: '2026-11-12', payee: 'Market Street Pharmacy', text: 'CARD 9917 MKT ST PHARMACY', account: 'Example card', status: 'booked', match: 'none', amount: '-16.85', ccy: 'EUR', category: 'Health', catBy: 'you', was: 'Shopping' },
  { id: 't9', date: '2026-11-10', payee: 'Bakery on Fifth', text: 'CARD 9917 BAKERY 5TH', account: 'Example card', status: 'booked', match: 'none', amount: '-6.20', ccy: 'EUR', category: 'Groceries', catBy: 'rule' },
  { id: 't10', date: '2026-11-08', payee: 'Mobile Co', text: 'MOBILE CO 11/26', account: 'Everyday account', status: 'booked', match: 'none', amount: '-19.99', ccy: 'EUR', category: 'Phone', catBy: 'rule' },
  { id: 't11', date: '2026-11-05', payee: 'Paper & Co', text: 'PAPER AND CO LONDON', account: 'UK current account', status: 'booked', match: 'none', amount: '-110.00', ccy: 'GBP', category: 'Shopping', catBy: 'rule' },
  { id: 't12', date: '2026-11-04', payee: 'Fuel Station', text: 'CARD 9917 FUEL STN 22', account: 'Example card', status: 'booked', match: 'none', amount: '-54.10', ccy: 'EUR', category: 'Transport', catBy: 'rule' },
  { id: 't13', date: '2026-11-03', payee: 'Riverside Lettings', text: 'RENT NOVEMBER REF 2211', account: 'Bills account', status: 'booked', match: 'confirmed', matchTo: 'Rent', amount: '-950.00', ccy: 'EUR', category: 'Housing', catBy: 'rule' },
  { id: 't14', date: '2026-11-02', payee: 'City Water', text: 'DIRECT DEBIT CITY WATER', account: 'Bills account', status: 'booked', match: 'none', amount: '-28.60', ccy: 'EUR', category: 'Utilities', catBy: 'rule' },
];

export const user = D.user;
