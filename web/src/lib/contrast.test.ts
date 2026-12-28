import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// WCAG 2.2 relative-luminance contrast, checked against the tokens in index.css.
function lum(hex: string) {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
}
function ratio(a: string, b: string) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
function parse(body: string) {
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]))
}
const themes = {
  light: parse(/:root \{([^}]*)\}/.exec(css)?.[1] ?? ''),
  dark: parse(/:root\[data-theme='dark'\] \{([^}]*)\}/.exec(css)?.[1] ?? ''),
}

const TONES = ['slate', 'red', 'orange', 'amber', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'violet', 'pink'].map((c) => 'tone-' + c)
const STATUS = ['paid', 'upcoming', 'overdue', 'deferred', 'stale', 'error'].map((s) => 'status-' + s)
const ACCENT = ['accent-teal', 'accent-cyan', 'accent-violet', 'accent-warm', 'primary', 'accent']
const WARNING = ['warning']
const SURFACES = ['background', 'surface', 'surface-raised', 'muted']
// Text-coloured tokens that are not statuses: links and the "changed by you" marker (B's manual violet).
const INK = ['link', 'manual']
// Chart fills (ProgressSplit, sparklines): graphics, so 3:1 against the card surfaces (WCAG 1.4.11).
const CHART = ['chart-1', 'chart-2']

// Text (and icon, which carries meaning) pairs: 4.5:1.
const textPairs: [string, string][] = [
  ...['background', 'surface', 'surface-raised'].map((s): [string, string] => ['foreground', s]),
  ...SURFACES.map((s): [string, string] => ['muted-foreground', s]),
  ['foreground', 'muted'],
  // The navigation rail sits on its own surface; its active item is a solid fill.
  ['foreground', 'sidebar'],
  ['muted-foreground', 'sidebar'],
  ['sidebar-active-foreground', 'sidebar-active'],
  ['primary-foreground', 'primary'],
  ['secondary-foreground', 'secondary'],
  // Solid (strong-tier) badges: overdue and error carry their label in the strong foreground.
  ['status-strong-foreground', 'status-overdue'],
  ['status-strong-foreground', 'status-error'],
  ...ACCENT.flatMap((a) => SURFACES.map((s): [string, string] => [a, s])),
  ...INK.flatMap((a) => SURFACES.map((s): [string, string] => [a, s])),
  ['manual', 'manual-bg'],
  // Categories and labels: ink on its own tint (chips, tiles) and on a card (a label's icon).
  ...TONES.flatMap((s) => [...SURFACES.map((b): [string, string] => [s, b]), [s, s + '-bg'] as [string, string]]),
  ...STATUS.flatMap((s) => [...SURFACES.map((b): [string, string] => [s, b]), [s, s + '-bg'] as [string, string]]),
  // The caution ink and its tint (security notes, root-token warnings): never a status hue.
  ...WARNING.flatMap((s) => [...SURFACES.map((b): [string, string] => [s, b]), [s, s + '-bg'] as [string, string]]),
]
// Non-text pairs (WCAG 1.4.11): control boundaries and focus rings, 3:1.
const uiPairs: [string, string][] = ['border-control', 'ring', ...CHART, ...TONES.map((s) => s + '-fill')].flatMap((t) =>
  SURFACES.map((s): [string, string] => [t, s]),
)
// Tokens that are deliberately exempt from a contrast check, with the reason.
const exempt: Record<string, string> = {
  border: 'decorative divider; a control boundary uses border-control',
  'chart-track': 'decorative track behind chart fills; every chart carries its values as text',
  skeleton: 'loading blocks, always with the loading words; checked below to be seen on every surface',
  'manual-bg': 'tint, checked as the background of manual',
  scrim: 'backdrop behind a dialog or sheet, never behind text of its own; checked below to darken the page',
  secondary: 'fill, checked as the secondary-foreground pair',
  'primary-foreground': 'checked on primary',
  'secondary-foreground': 'checked on secondary',
  ...Object.fromEntries([...STATUS, ...WARNING].map((s) => [s + '-bg', 'tint, checked as the background of ' + s])),
}

describe('theme tokens meet WCAG 2.2 AA', () => {
  for (const [name, t] of Object.entries(themes)) {
    for (const [fg, bg] of textPairs) {
      it(`${name}: text ${fg} on ${bg} is at least 4.5:1`, () => {
        expect(t[fg], `${fg} token`).toBeDefined()
        expect(t[bg], `${bg} token`).toBeDefined()
        expect(ratio(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5)
      })
    }
    for (const [fg, bg] of uiPairs) {
      it(`${name}: non-text ${fg} on ${bg} is at least 3:1`, () => {
        expect(t[fg], `${fg} token`).toBeDefined()
        expect(ratio(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3)
      })
    }
    it(`${name}: every colour token is covered by a pair or an explicit exemption`, () => {
      const covered = new Set([...textPairs, ...uiPairs].flat())
      const missing = Object.keys(t).filter((k) => !covered.has(k) && !(k in exempt))
      expect(missing).toEqual([])
    })
  }

  // Status hues must stay distinguishable from the accents, the focus ring and each other,
  // so a violet or focused element never reads as a commitment or freshness state.
  const lab = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    const f = (x: number) => (x > 0.008856 ? Math.cbrt(x) : 7.787 * x + 16 / 116)
    const fx = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047)
    const fy = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
    const fz = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)] as const
  }
  const deltaE = (a: string, b: string) => {
    const [p, q] = [lab(a), lab(b)]
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
  }
  for (const [name, t] of Object.entries(themes)) {
    it(`${name}: status tokens never equal and stay visibly distinct from accent and ring tokens`, () => {
      const others = ['ring', 'accent-teal', 'accent-cyan', 'accent-violet', 'accent-warm', 'primary', 'accent', 'link', 'manual']
      for (const s of [...STATUS, ...WARNING]) {
        for (const o of others) {
          expect(t[s], `${s} must not equal ${o}`).not.toBe(t[o])
          expect(deltaE(t[s]!, t[o]!), `${s} vs ${o}`).toBeGreaterThanOrEqual(20)
        }
      }
    })
    // A status must not read as secondary text: the dark deferred once sat at delta-E 1.1 from muted-foreground, so the
    // Deferred pill looked like "Not recorded" or a plain caption. Light deferred is 7.9, the closest that is accepted.
    it(`${name}: status hues stay apart from secondary text (muted-foreground)`, () => {
      for (const s of [...STATUS, ...WARNING]) expect(deltaE(t[s]!, t['muted-foreground']!), `${s} vs muted-foreground`).toBeGreaterThanOrEqual(7.5)
    })
    it(`${name}: status hues are distinct from each other, overdue and error clearly apart`, () => {
      for (const a of [...STATUS, ...WARNING]) for (const b of [...STATUS, ...WARNING]) if (a < b) expect(deltaE(t[a]!, t[b]!), `${a} vs ${b}`).toBeGreaterThanOrEqual(20)
      expect(deltaE(t['status-overdue']!, t['status-error']!)).toBeGreaterThanOrEqual(35)
    })
  }

  // The backdrop of a dialog or a Sheet darkens in both themes; a second one on top darkens further, never to grey.
  for (const [name, t] of Object.entries(themes)) {
    it(`${name}: the scrim darkens every surface, and a stacked one darkens further`, () => {
      const over = (under: string, alpha: number) =>
        '#' + [1, 3, 5].map((i) => Math.round(parseInt(t.scrim!.slice(i, i + 2), 16) * alpha + parseInt(under.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('')
      for (const s of SURFACES) {
        const sheet = over(t[s]!, 0.4)
        expect(lum(sheet), s).toBeLessThan(lum(t[s]!))
        expect(lum(over(sheet, 0.5)), s).toBeLessThan(lum(sheet))
      }
    })
  }

  // Loading blocks were filled with muted, which is nearly the colour of a dark sheet (1.02:1) and of the light page.
  for (const [name, t] of Object.entries(themes)) {
    it(`${name}: a loading block is seen on every surface`, () => {
      for (const s of SURFACES) expect(ratio(t.skeleton!, t[s]!), s).toBeGreaterThanOrEqual(1.15)
    })
  }

  it('both themes define the same tokens', () => {
    expect(Object.keys(themes.light).sort()).toEqual(Object.keys(themes.dark).sort())
  })

  it('the OS-dark media block repeats the dark tokens', () => {
    const m = /prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme='light'\]\) \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(parse(m)).toEqual(themes.dark)
  })

  it('honours reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition-duration: 0\.01ms !important/)
  })

  it('keeps the B radius scale: 4 small, 6 badges, 8 icon tiles, 12 controls, wells and inner tiles, 16 cards', () => {
    const px = Object.fromEntries([...css.matchAll(/--radius(-[a-z]+)?: (\d+)px;/g)].map((m) => [m[1] ?? '', Number(m[2])]))
    expect(px).toEqual({ '-small': 4, '': 6, '-large': 8, '-tile': 12, '-panel': 16 })
  })
})
