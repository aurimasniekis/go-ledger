import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatInstant, MONTH_NAMES } from '@/lib/format'

const src = resolve(process.cwd(), 'src')
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

describe('instants and dates are locale-independent', () => {
  it('no source file calls toLocale* or Intl.DateTimeFormat', () => {
    const banned = /\.toLocale\w*\s*\(|Intl\s*\.\s*DateTimeFormat/
    const offenders = walk(src)
      // lib/zone.ts is exempt by name: it uses Intl.DateTimeFormat('en-CA').formatToParts only to read the
      // calendar date in a time zone (a zone conversion, not display formatting), so it is locale-independent.
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('instants.test.ts') && !f.endsWith(join('lib', 'zone.ts')))
      .filter((f) => banned.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(src.length + 1))
    expect(offenders).toEqual([])
  })

  it('formatInstant is ISO date and UTC time', () => {
    expect(formatInstant('2026-11-21T19:41:59Z')).toBe('2026-11-21 19:41 UTC')
    expect(formatInstant(null)).toBe('—')
    expect(formatInstant('nonsense')).toBe('—')
  })

  it('has twelve month names', () => {
    expect(MONTH_NAMES).toHaveLength(12)
    expect(MONTH_NAMES[0]).toBe('January')
  })
})
