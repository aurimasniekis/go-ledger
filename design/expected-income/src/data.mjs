// Invented data. The main scene is worked example A of the plan (docs/plans/expected-income), the choices are its B and C.
// Amounts are integer cents and are only ever added in one currency. "Salary A" is Harbour College, "Salary B" Juniper Labs.
import { dayNo, iso } from './kit.mjs'
export const TODAY = '2027-01-11', BANK_DATE = TODAY, END = '2027-01-31', S1 = '2027-01-15', S2 = '2027-01-29'
// d: the day it counts in the estimate; due: its due date
const E = (due, name, v, ic, x = {}) => ({ d: due, due, name, v, ic, ...x })
export const sum = (a) => a.reduce((s, x) => s + (x.v ?? x), 0)
export const OVERDUE = E('2027-01-08', 'Phone', -3000, 'smartphone', { d: TODAY, last: ['30.00 on 2026-12-08', '30.00 on 2026-11-09'] })
export const UPCOMING = [
  E('2027-01-13', 'Electricity', -9000, 'plug-zap', { last: ['90.00 on 2026-12-14', '90.00 on 2026-11-13'], maybe: '88.40 on 2027-01-11, Brightgrid' }),
  E('2027-01-18', 'Rent', -85000, 'house', { last: ['850.00 on 2026-12-18', '850.00 on 2026-11-18'] }),
  E('2027-01-25', 'Internet', -3500, 'wifi', { last: ['35.00 on 2026-12-28', '35.00 on 2026-11-25'] }),
  E('2027-01-30', 'Gym', -4500, 'dumbbell', { last: ['45.00 on 2026-12-30', '45.00 on 2026-11-30'] }),
  E('2027-01-31', 'Insurance', -12000, 'shield-check', { last: ['120.00 on 2026-12-31', '120.00 on 2026-11-30'] }),
]
export const SA = E(S1, 'Salary, Harbour College', 110000, 'banknote', { last: ['1 100.00 on 2026-12-15'] }), SB = E(S2, 'Salary, Juniper Labs', 140000, 'banknote', { about: true, last: ['1 226.50 on 2026-12-31'] })
/** End of each day, from the start on "today". Income of a day comes before its payments. */
export function run(start, events, today = TODAY, end = END) {
  const rows = events.filter((e) => e.d <= end).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : b.v - a.v)), days = [[today, start]]
  let v = start
  for (const r of rows) { v += r.v; if (days.at(-1)[0] === r.d) days.at(-1)[1] = v; else days.push([r.d, v]) }
  const low = days.reduce((m, p) => (p[1] < m[1] ? p : m))
  const line = [[today, start], ...days]; if (line.at(-1)[0] !== end) line.push([end, v])
  const ins = rows.filter((r) => r.v > 0), outs = rows.filter((r) => r.v < 0)
  return { rows, days, line, low, end: v, to: end, today, start, ins, outs, in: sum(ins), out: sum(outs), at: (d) => days.filter(([x]) => x <= d).at(-1)[1] }
}
/** A stretch starts on each day with a counted income. "paid" puts an item, by name, into the stretch of a chosen income day. */
export function stretches(r, paid = {}) {
  const starts = [r.today, ...new Set(r.ins.map((x) => x.d))]
  let before = r.start
  return starts.map((a, i) => {
    const b = starts[i + 1] ? iso(dayNo(starts[i + 1]) - 1) : r.to, inside = (d) => d >= a && d <= b
    const ins = r.ins.filter((x) => inside(x.d)), outs = r.outs.filter((x) => inside(paid[x.name] ?? x.d)).map((x) => ({ ...x, moved: !!paid[x.name] }))
    const s = { a, b, ins, outs, before, after: before + sum(ins) + sum(outs), bank: r.at(b) }
    const ends = [[a, r.at(a)], ...r.days.filter(([d]) => inside(d))]
    s.low = ends.reduce((m, p) => (p[1] < m[1] ? p : m)); before = s.after
    return s
  })
}
export const main = run(64000, [OVERDUE, ...UPCOMING, SA, SB])
export const A = stretches(main), B = stretches(main, { Insurance: S1 }), C = stretches(main, { Internet: S2 })
// The build stops when a figure is not the plan's.
const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ': ' + JSON.stringify(got) + ' is not ' + JSON.stringify(want)) }
same('A days', main.days, [[TODAY, 61000], ['2027-01-13', 52000], [S1, 162000], ['2027-01-18', 77000], ['2027-01-25', 73500], [S2, 213500], ['2027-01-30', 209000], [END, 197000]])
same('A due', [main.out, sum(UPCOMING), main.low[1]], [-117000, -114000, 52000])
const table = (s) => s.map((x) => [sum(x.ins), -sum(x.outs), x.after, x.low[1], x.bank])
same('A stretches', table(A), [[0, 12000, 52000, 52000, 52000], [110000, 88500, 73500, 73500, 73500], [140000, 16500, 197000, 197000, 197000]])
same('B stretches', table(B).slice(1), [[110000, 100500, 61500, 73500, 73500], [140000, 4500, 197000, 197000, 197000]])
same('C stretches', table(C).slice(1), [[110000, 85000, 77000, 73500, 73500], [140000, 20000, 197000, 197000, 197000]])
export const HIST = [['2027-01-04', 71230], ['2027-01-05', 94931], ['2027-01-07', 86310], ['2027-01-09', 79665], ['2027-01-10', 72840], [BANK_DATE, 64000]]
// Not in the example, and without effect on its figures: paid or arrived in January before today, so that the month shows these states.
export const PAID = [E('2027-01-03', 'Student loan', 26500, 'graduation-cap'), E('2027-01-05', 'Cinelo', 1299, 'clapperboard')]
export const RENTAL = E('2027-01-05', 'Room rental', 25000, 'key-round')
// A week later: Salary A is 4 days late, so it is not counted. Phone and electricity are paid, the rent waits.
export const WEEK = '2027-01-19'
const RENT = { ...UPCOMING[1], d: WEEK }
export const late = run(46180, [RENT, ...UPCOMING.slice(2), SB], WEEK), withIt = run(46180, [RENT, ...UPCOMING.slice(2), SB, { ...SA, d: WEEK }], WEEK)
export const LATE = stretches(late)
// The same January with a bank that was last read on 29 December.
export const STALE_DATE = '2026-12-29'
export const UNSEEN = [E('2026-12-31', 'Salary, Juniper Labs', 140000, 'banknote', { about: true }), RENTAL]
export const STALEDUE = [...PAID.map((p) => ({ ...p, v: -p.v, d: TODAY })), OVERDUE]
export const stale = run(90500, [...STALEDUE, ...UPCOMING, SA, SB])
export const STALEHIST = [['2026-12-24', 128400], ['2026-12-27', 101900], [STALE_DATE, 90500]]
export const GBP = run(16480, [E('2027-01-18', 'Storage room', -9500, 'warehouse'), E('2027-01-25', 'Mobile, UK number', -1400, 'smartphone'), E('2027-01-28', 'Language course', -6000, 'languages'), E(S2, 'Royalties, Fenwick Press', 21000, 'book-open', { about: true })])
export const GBPHIST = [['2027-01-04', 21640], ['2027-01-08', 16480], [BANK_DATE, 16480]]
// Salaries: expected day, day it arrived, cents
export const JUNIPER = [['2026-07-31', '2026-07-31', 140000], ['2026-08-31', '2026-08-31', 141240], ['2026-09-30', '2026-09-30', 139080], ['2026-10-30', '2026-10-30', 140000], ['2026-11-30', '2026-11-30', 140320], ['2026-12-31', '2026-12-31', 122650]]
export const HARBOUR = [['2026-08-14', '2026-08-14', 110000], ['2026-09-15', '2026-09-15', 110000], ['2026-10-15', '2026-10-16', 110000], ['2026-11-13', '2026-11-13', 110000], ['2026-12-15', '2026-12-15', 110000], ['2027-01-15', null, 0]]
