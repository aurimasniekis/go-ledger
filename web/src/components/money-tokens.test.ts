import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Money's fitted sizes repeat the type tokens in px (--money-base, the tile cap) and as line-height ratios, because a
// calc() cannot read a token's 100 % value once the text size changes. These checks tie them to web/src/index.css, so
// a token change that forgets money.tsx fails here (staff review of the Bento type scale, nit 6).
const src = resolve(process.cwd(), 'src')
const css = readFileSync(join(src, 'index.css'), 'utf8')
const money = readFileSync(join(src, 'components', 'money.tsx'), 'utf8')

/** A token's value in px at the default 16 px root (the tokens are in rem). */
function tokenPx(name: string): number {
  const m = css.match(new RegExp('--' + name + ':\\s*([\\d.]+)rem;'))
  if (!m) throw new Error('no token --' + name)
  return Number(m[1]) * 16
}

/** The FIT classes of one Money size, as written in money.tsx. */
function fit(size: 'hero' | 'tile'): string {
  const m = money.match(new RegExp('\\n  ' + size + ": \\{ value: '([^']+)' \\}"))
  if (!m) throw new Error('no FIT entry for ' + size)
  return m[1]!
}

/** The value of a class in a FIT entry: the phone one (no prefix) or the lg one. */
function classValue(classes: string, prefix: string, lg: boolean): string {
  const c = classes.split(' ').find((x) => x.startsWith((lg ? 'lg:' : '') + prefix))
  if (!c) throw new Error('no ' + (lg ? 'lg:' : '') + prefix + ' in ' + classes)
  return c.slice((lg ? 'lg:' : '').length + prefix.length).replace(/[\]]$/, '')
}

/** A line-height written as leading-[n] or leading-[calc(a/b)], as a number. */
function ratio(v: string): number {
  const c = v.match(/^calc\((\d+)\/(\d+)\)$/)
  return c ? Number(c[1]) / Number(c[2]) : Number(v)
}

describe('fitted Money repeats the type tokens', () => {
  const cases = [
    { size: 'hero', lg: false, token: 'text-hero-sm' },
    { size: 'hero', lg: true, token: 'text-hero' },
    { size: 'tile', lg: false, token: 'text-tile-sm' },
    { size: 'tile', lg: true, token: 'text-tile' },
  ] as const
  for (const c of cases) {
    it(c.size + (c.lg ? ' from lg' : ' on phones') + ': --money-base is the token at 100 % and the line height is its ratio', () => {
      const classes = fit(c.size)
      expect(classValue(classes, '[--money-base:', c.lg)).toBe(tokenPx(c.token) + 'px')
      expect(ratio(classValue(classes, 'leading-[', c.lg)) * tokenPx(c.token)).toBeCloseTo(tokenPx(c.token + '--line-height'), 6)
    })
  }
  it('floors a stat at its token at 100 % and keeps the stat line-height ratio on the figure', () => {
    expect(money).toContain("const STAT_BASE = '" + tokenPx('text-stat') + "px'")
    const r = money.match(/<span className="leading-\[([\d.]+)\]">/)
    expect(r).not.toBeNull()
    expect(Number(r![1]) * tokenPx('text-stat')).toBeCloseTo(tokenPx('text-stat--line-height'), 6)
  })
  it('caps a tile at the hero size at 100 %, on phones and from lg', () => {
    const classes = fit('tile')
    expect(classValue(classes, '[--money-size:', false)).toBe('min(var(--text-tile-sm),' + tokenPx('text-hero-sm') + 'px)')
    expect(classValue(classes, '[--money-size:', true)).toBe('min(var(--text-tile),' + tokenPx('text-hero') + 'px)')
  })
})
