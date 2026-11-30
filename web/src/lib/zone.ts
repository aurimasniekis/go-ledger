// Calendar dates in the reporting time zone (GET /me reporting.timezone, decision B3). The fetch clock is an instant; the
// bank's date is a calendar date, so comparing them needs the instant's date where the person lives, not in UTC.
//
// This is a zone conversion, not display formatting: Intl.DateTimeFormat is used only to read the year, month and day of
// an instant in a named IANA zone, with fixed digits, never the browser's locale.

/** The YYYY-MM-DD calendar date of an instant (ms) in the IANA zone, or in UTC when the zone is unknown or invalid. */
export function calendarDateIn(ms: number, timeZone: string | undefined): string {
  if (timeZone && timeZone !== 'UTC') {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms)
      const get = (t: string) => parts.find((p) => p.type === t)?.value
      const y = get('year'), m = get('month'), d = get('day')
      if (y && m && d) return `${y}-${m}-${d}`
    } catch {
      // An unknown zone name (RangeError) falls back to UTC rather than failing the page.
    }
  }
  return new Date(ms).toISOString().slice(0, 10)
}
