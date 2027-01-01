// Dates for the offline main journey, shared by the simulated bank (journey-server.mjs) and the spec. Everything is
// relative to "now" in UTC, so the journey is the same on any day: the data sits in the previous month (always past)
// and the current month. Days stay at or below 28, so every month has them.

export const LEDGER_PORT = 18081
export const BANK_PORT = 18082
export const SPENDING_LEDGER_PORT = 18231 // spending.spec.ts; its bank double is on the next port, management on +10
export const INCOME_LEDGER_PORT = 18251 // income.spec.ts; its bank double is on the next port, management on +10
export const CHOOSE_LEDGER_PORT = 18271 // choose-payment.spec.ts; its bank double is on the next port, management on +10
export const PENDING_LEDGER_PORT = 18291 // pending-and-schedule.spec.ts; its bank double is on the next port, management on +10
export const JOURNEY_USER = 'journey'
// The Home server's second person, with the read-only role (same password).
export const HOME_READER = 'reader'
// A fixed test value for a throwaway database: not a secret.
export const JOURNEY_PASSWORD = 'journey-only-not-a-secret'

const pad = (n) => String(n).padStart(2, '0')
// The instant the run's test data is dated from. The simulated bank and each spec are separate processes that start at
// different times: reading its own clock, each could land in a different month on the last night of one, and the specs
// then looked for data the bank had dated a month apart. playwright.config.ts sets E2E_RUN_START once for them all;
// without it (the screenshot script) it is now.
const runStart = () => new Date(process.env.E2E_RUN_START ?? Date.now())
// The month name as the UI prints it (month.ts uses the 'en' locale in UTC).
const monthName = (d) => new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(d)

export function journeyDates(now = runStart()) {
  const y = now.getUTCFullYear()
  const m = now.getUTCMonth() // 0-based
  const prev = new Date(Date.UTC(y, m - 1, 1))
  const month = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1)
  const prevMonth = month(prev)
  return { prevMonth, prevMonthName: monthName(prev), currentMonth: month(new Date(Date.UTC(y, m, 1))), nextMonth: month(new Date(Date.UTC(y, m + 1, 1))), day: (d) => prevMonth + '-' + pad(d) }
}

/** The months before the run's own, for a schedule that changed (pending-and-schedule.spec.ts): back(1) is the previous month. */
export function monthsBack(now = runStart()) {
  const at = (n) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1))
  return { back: (n) => at(n).getUTCFullYear() + '-' + pad(at(n).getUTCMonth() + 1), number: (n) => at(n).getUTCMonth() + 1 }
}

// The commitments journey (CM-UI) has its own server instance (the bank double on the next port is unused: it only keeps the server's setup common).
export const COMMITMENTS_LEDGER_PORT = 18085
export const COMMITMENTS_BANK_PORT = 18086
export const A11Y_LEDGER_PORT = 18101 // accessibility.spec.ts; its bank double is on the next port, management on +10
export const HOME_LEDGER_PORT = 18105 // home.spec.ts (S1a); its bank double is on the next port, management on +10

// "Ask for suggestions" (ask.spec.ts): the bank double is on the next port, the model double's proxy on the one after;
// management on +10.
export const ASK_LEDGER_PORT = 18211
export const ASK_BANK_PORT = 18212

// The deferral journey (DF3) has its own server instance: own ports, own bank data, own database.
export const DEFERRAL_LEDGER_PORT = 18083
export const DEFERRAL_BANK_PORT = 18084

// The month and year as the UI prints them (month.ts: 'en', UTC).
const monthName2 = (d) => new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d)

// Dates for the deferral journey, in the next month and the one after (UTC): occurrences there are upcoming whatever day it is, so
// they can be planned (an occurrence is overdue-and-untracked in the past, see ADR-0047). Days stay at or below 28.
export function deferralDates(now = runStart()) {
  const y = now.getUTCFullYear()
  const m = now.getUTCMonth()
  const next = new Date(Date.UTC(y, m + 1, 1))
  const later = new Date(Date.UTC(y, m + 2, 1))
  const month = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1)
  return {
    month: month(next),
    monthName: monthName2(next),
    laterMonth: month(later),
    laterMonthName: monthName2(later),
    // The occurrence's due date, a later date in the same month, and the date it is carried to in the month after.
    due: month(next) + '-20',
    within: month(next) + '-27',
    carried: month(later) + '-03',
  }
}

// The income journey (income.spec.ts), dated around the run's own day. An income has no days before it is recorded, so
// everything Ledger can link lies on today and the three days before it. A monthly payer's next day is three to six days
// ahead (never after the 28th, which every month has), with its payments one to four months before that.
export function incomeDates(now = runStart()) {
  const at = (n) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + n))
  const iso = (x) => x.toISOString().slice(0, 10)
  let ahead = 3
  while (at(ahead).getUTCDate() > 28) ahead++
  const next = at(ahead)
  const monthly = [4, 3, 2, 1].map((back) => iso(new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() - back, next.getUTCDate()))))
  // A salary in two parts comes on that day and two weeks away from it, on a day every month has: the last eight of its days.
  const day = next.getUTCDate()
  const other = (back) => iso(new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() - back, day > 14 ? day - 14 : day + 14)))
  const between = (day > 14 ? [3, 2, 1, 0] : [4, 3, 2, 1]).map(other)
  return { today: iso(at(0)), day: (n) => iso(at(n)), monthly, between, next: iso(next) }
}
