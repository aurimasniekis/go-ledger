import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectChipOutlines, expectControlsApart, expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// The checks every settings screen passes, shared by the specs of the settings and integrations pages (S10a, S10b).

export async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
/** At 320 px with 200 % text a word may move to the next line, but never breaks inside it. Keys, addresses and values may (they have no spaces). */
export async function expectWholeWords(page: Page, label: string, root = 'main') {
  const broken = await page.evaluate((root) => {
    const out: string[] = []
    const walker = document.createTreeWalker(document.querySelector(root)!, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement!
      if (el.closest('.font-mono, code, [data-value-well], option, [data-shell="area-nav"]') || el.getClientRects().length === 0) continue
      for (const m of (n.textContent ?? '').matchAll(/(?<![\w.:/])\p{L}+(?![\w:/]|\.\w)/gu)) {
        const range = document.createRange()
        range.setStart(n, m.index)
        range.setEnd(n, m.index + m[0].length)
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top)))
        if (lines.size > 1) out.push(m[0])
      }
    }
    return out
  }, root)
  expect(broken, label + ': words broken inside').toEqual([])
}
/**
 * No word sticks out of what holds it: a button, the unsaved bar, a box with an edge, a card. A word that is too long for its
 * box and may not break runs over the edge, which neither expectWholeWords nor expectNoSideways sees.
 */
export async function expectWordsInside(page: Page, label: string, root = 'main') {
  const outside = await page.evaluate((root) => {
    const out: string[] = []
    const walker = document.createTreeWalker(document.querySelector(root)!, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement!
      // checkVisibility: the text of a closed disclosure has boxes but is not shown.
      // Text for screen readers only (in a 1 px box) is not drawn.
      // A segmented control scrolls sideways inside its own box, so its segments may lie past the card's edge.
      if (el.closest('[data-shell="area-nav"], [data-segmented], option') || !el.checkVisibility()) continue
      let drawn = true
      for (let p: Element | null = el; p && !p.matches(root); p = p.parentElement) if (p.getBoundingClientRect().width === 1) drawn = false
      if (!drawn) continue
      const holders = ['button', 'details', '[data-guard-help]', '[data-unsaved-bar] [role="region"]', '.rounded-card'].flatMap((q) => el.closest(q) ?? [])
      for (const m of (n.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(n, m.index)
        range.setEnd(n, m.index + m[0].length)
        for (const r of [...range.getClientRects()].filter((x) => x.width > 1))
          for (const h of holders) {
            const b = h.getBoundingClientRect()
            if (b.width > 1 && (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5))
              out.push(`${m[0]} at ${Math.round(r.left)}-${Math.round(r.right)}, ${h.tagName.toLowerCase()} at ${Math.round(b.left)}-${Math.round(b.right)}`)
          }
      }
    }
    return out
  }, root)
  expect(outside, label + ': words outside their box').toEqual([])
}

/** One state of a screen: how to reach it, and whether a sheet lies over the page there. */
export interface Screen {
  name: string
  open: (page: Page) => Promise<unknown>
  sheet?: boolean
}

/**
 * Every state at 1440x900 and 390x844 in both themes (axe, no sideways scrolling, chips) and at 320 px with 200 % text
 * (reflow, whole words, nothing outside its box). The directory in the environment variable `shots` receives captures.
 */
export function checkScreens(screens: Screen[], shots: string) {
  const save = async (page: Page, x: Screen, name: string) => {
    const dir = process.env[shots]
    if (!dir) return
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.screenshot({ path: dir + '/' + name + '.png' })
    if (!x.sheet) return void (await page.screenshot({ path: dir + '/' + name + '-full.png', fullPage: true }))
    await page.locator('[role="dialog"]').evaluate((el) => [el, el.querySelector('[data-sheet-body]')!].forEach((e) => (e.scrollTop = e.scrollHeight)))
    await page.screenshot({ path: dir + '/' + name + '-end.png' })
  }
  for (const theme of reflowThemes) {
    for (const [width, height] of [[1440, 900], [390, 844]] as const)
      for (const x of screens)
        test(`${x.name}, ${width}x${height}, ${theme}: axe clean, no sideways scrolling`, async ({ page }) => {
          await page.setViewportSize({ width, height })
          await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
          await page.emulateMedia({ reducedMotion: 'reduce' })
          await x.open(page)
          const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
          expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
          if (!x.sheet) await expectChipOutlines(page, x.name)
          await axe(page, x.name)
          await save(page, x, [x.name, width, theme].join('-'))
        })
    for (const x of screens)
      test(`${x.name} at 320 px with 200 % text, ${theme}: reflows`, async ({ page }) => {
        await reflowSetUp(page, theme)
        await x.open(page)
        await expectNoSideways(page, x.name)
        const root = x.sheet ? '[role="dialog"]' : 'main'
        if (x.sheet) expect(await page.locator(root).evaluate((el) => el.scrollWidth - el.clientWidth), 'the sheet does not scroll sideways').toBeLessThanOrEqual(0)
        await expectWholeWords(page, x.name, root)
        await expectWordsInside(page, x.name, root)
        if (!x.sheet) {
          await expectChipOutlines(page, x.name)
          await expectControlsApart(page, x.name)
        }
        await save(page, x, [x.name, '320-200', theme].join('-'))
      })
  }
}
