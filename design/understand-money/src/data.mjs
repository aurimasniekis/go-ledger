// Invented data. Nothing here comes from a real account; amounts are integer cents.
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// day, merchant, title, category, labels, cents, account, sorted by (you, rule, ai, ask, wait), branch or detail, bank text, extra
const T = (d, m, title, cat, labels, cents, acc, by, branch, bank, x = {}) => ({ d: '2026-12-' + d, m, title, cat, labels, cents, acc, by, branch, bank, ...x })
const CARD = (n, amount, shop) => 'CARD-' + n + ' Card transaction of ' + amount + ' EUR issued by ' + shop
export const TX = [
  T('28', '?', 'Ltd Ornvik Studio 44', null, [], -1150, 'Everyday', 'wait', 'Card payment', CARD('7702118', '11.50', 'Ltd Ornvik Studio 44 HARBOURTON'), { pending: true }),
  T('28', 'greenbasket', 'Groceries at Greenbasket', 'groceries', ['party', 'shared'], -8415, 'Everyday', 'ai', 'Harbour Road', CARD('7702096', '84.15', 'Ltd Greenbasket Baltic, X-142 HARBOURTON')),
  T('27', 'voltra', 'Fuel at Voltra', 'fuel', ['trip'], -5820, 'Everyday', 'rule', 'Riverside Avenue', CARD('7701873', '58.20', 'Voltra Riverside Aven HARBOURTON')),
  T('27', 'voltra', 'Snacks at Voltra', 'snacks', ['trip'], -840, 'Everyday', 'rule', 'Riverside Avenue', CARD('7701871', '8.40', 'Voltra Riverside Aven HARBOURTON')),
  T('26', 'noodleyard', 'Dinner at Noodle Yard', 'eating', ['shared'], -3460, 'Everyday', 'ai', 'Old Town', CARD('7701640', '34.60', 'Paytap *Noodleyard.example HARBOURTON')),
  T('24', 'nimbusrack', 'Server rent, December', 'servers', ['homelab', 'monthly'], -4128, 'Business', 'rule', 'Two servers', CARD('7701322', '41.28', 'Www.nimbusrack.example NORDHAVEN')),
  T('24', 'dotpantry', 'Domain renewal, example.org', 'domains', ['side', 'yearly'], -1850, 'Business', 'you', 'Online', CARD('7701309', '18.50', 'bill.example/help DOTPANTRY.EXAMPLE')),
  T('24', 'fee', 'Card fee for the domain renewal', 'fees', [], -19, 'Business', 'ai', 'Belongs to the payment above', 'FEE-CARD-7701309'),
  T('23', 'FT', 'Money from F. Tamm', null, [], 4500, 'Everyday', 'ask', 'Between people', 'TRANSFER-550218 for the tickets'),
  T('22', 'tidewave', 'Music, December', 'streaming', ['monthly'], -1099, 'Everyday', 'rule', 'Online', CARD('7700951', '10.99', 'Tidewave P31ce90ab2 Nordhaven')),
  T('22', 'lindenpharm', 'Pharmacy', 'health', [], -1435, 'Everyday', 'ai', 'Station Square', CARD('7700934', '14.35', 'Linden Pharmacy, 12 HARBOURTON')),
  T('21', 'cornerfield', 'Groceries at Cornerfield', 'groceries', ['weekly'], -5260, 'Everyday', 'ai', 'Mill Lane', CARD('7700702', '52.60', 'Cornerfield Mill Ln 0077 HARBOURTON')),
  T('20', 'cash', 'Cash withdrawal', 'cash', [], -6000, 'Everyday', 'ai', 'Not known what for', 'CARD-7700518 Cash withdrawal of 60.00 EUR HARBOURTON'),
  T('19', 'self', 'Moved to Savings', 'transfer', [], -20000, 'Everyday', 'you', 'Own accounts, not spending', 'BALANCE-88120 Savings'),
  T('18', 'stridewear', 'Winter jacket', 'clothes', ['refund'], -8900, 'Everyday', 'you', 'Online', CARD('7700127', '89.00', 'Pay*Stridewear HARBOURTON')),
  T('15', 'juniper', 'Salary, December', 'salary', ['work'], 325000, 'Everyday', 'rule', 'Income', 'TRANSFER-549007 Juniper Labs payroll 2026-12'),
  T('14', 'brightgrid', 'Electricity, November', 'utilities', ['monthly'], -8430, 'Everyday', 'rule', 'Home', CARD('7699350', '84.30', 'Www.brightgrid.example HARBOURTON')),
  T('05', 'northlease', 'Car lease, payment 14 of 48', 'car', ['contract'], -31240, 'Everyday', 'rule', 'Contract until 2029-10-05', CARD('7697264', '312.40', 'Northlease Finance 88 NORDHAVEN')),
]
// Groceries of December, all nine: they add up to the category's figure.
export const GROC = [['28', 'greenbasket', 8415, ['party', 'shared']], ['23', 'crumb', 980, []], ['21', 'cornerfield', 5260, ['weekly']], ['18', 'greenbasket', 1240, []], ['14', 'greenbasket', 6790, ['weekly']], ['12', 'cornerfield', 1875, []], ['09', 'crumb', 645, []], ['07', 'cornerfield', 4120, ['weekly']], ['03', 'greenbasket', 2335, []]]
export const sum = (a) => a.reduce((s, x) => s + x, 0)
export const DEC = { home: 78000, groceries: sum(GROC.map((g) => g[2])), car: 31240, fuel: 21935, eating: 18640, utilities: 11890, clothes: 8900, servers: 6328, snacks: 4725, software: 4198, insurance: 3850, health: 3140, transport: 2800, streaming: 2398, domains: 1850, cash: 6000, fees: 57 }
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const flat = new Set(['home', 'car', 'insurance', 'streaming', 'software'])
/** Twelve months in cents per category, January to December. */
export const YEAR = Object.fromEntries(Object.entries(DEC).map(([k, v]) => [k, Array.from({ length: 12 }, (_, i) => (i === 11 || flat.has(k) ? v : Math.round(v * (1 + (rnd() - 0.45) * (k === 'servers' ? 0.12 : 0.7)))))]))
YEAR.domains = [0, 1490, 0, 0, 0, 2730, 0, 0, 0, 0, 0, 1850]
YEAR.clothes[10] = 23900 // a coat in November, so that the two months do not run the same way
export const total = (i) => sum(Object.values(YEAR).map((y) => y[i]))
export const BUDGET = { groceries: 40000, fuel: 25000, eating: 16000, utilities: 13000, clothes: 10000, servers: 7000, snacks: 5000, software: 4500, health: 6000, transport: 3500, streaming: 2500 }
// Recurring costs: group, category, then merchant, name, cents, times a year, next payment, note
export const RECUR = [
  ['Home', 'home', [['maplecourt', 'Rent', 78000, 12, '2027-01-01'], ['brightgrid', 'Electricity, about', 8430, 12, '2027-01-14'], ['fibrelane', 'Home internet', 3460, 12, '2027-01-10'], ['anchorcover', 'Home insurance', 3850, 12, '2027-01-09']]],
  ['Car', 'car', [['northlease', 'Car lease', 31240, 12, '2027-01-05', 'ends 2029-10-05'], ['anchorcover', 'Car insurance', 46200, 1, '2027-03-02']]],
  ['Servers', 'servers', [['nimbusrack', 'Two servers', 4128, 12, '2027-01-24', '3.00 more since October'], ['nimbusrack', 'Backup storage', 2200, 12, '2027-01-24']]],
  ['Domains', 'domains', [['dotpantry', 'example.org', 1850, 1, '2027-12-24'], ['dotpantry', 'example.net', 1490, 1, '2027-02-11'], ['dotpantry', 'example.com', 2730, 1, '2027-06-30']]],
  ['Subscriptions', 'streaming', [['hexmail', 'Hexmail', 2400, 12, '2027-01-03'], ['quillpad', 'Quillpad editor', 1798, 12, '2027-01-17'], ['cinelo', 'Cinelo', 1299, 12, '2027-01-08', 'labelled review or cancel'], ['tidewave', 'Tidewave Music', 1099, 12, '2027-01-22']]],
]
