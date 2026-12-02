import type { Page } from '@playwright/test'
import { expect } from './fixtures'

// WCAG 1.4.10 reflow with 1.4.4 resize text: 320 CSS px wide, text at 200%, both themes. Call before the first goto.
export const reflowThemes = ['light', 'dark'] as const

export async function reflowSetUp(page: Page, theme: 'light' | 'dark') {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style')
      s.textContent = 'html { font-size: 200% }'
      document.head.append(s)
    })
  })
}

// After the screen has loaded: the page must not scroll sideways. A failure names the widest elements.
export async function expectNoSideways(page: Page, label: string) {
  const { scroll, client, size } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, size: getComputedStyle(document.documentElement).fontSize,
  }))
  expect(size, label + ': text is at 200%').toBe('32px')
  const chain = scroll <= client ? '' : await page.evaluate((w) => {
    const out: string[] = []
    let e: Element | null = [...document.querySelectorAll('body *')].find((x) => x.getBoundingClientRect().right > w) ?? null
    while (e && e !== document.body) { out.unshift(e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + ' w=' + Math.round(e.getBoundingClientRect().width)); e = e.parentElement }
    return ' chain: ' + out.join(' > ')
  }, client)
  const clipped = scroll <= client ? '' : await page.evaluate(() => ' overflowing: ' + [...document.querySelectorAll('body *')]
    .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0)
    .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 40) + '[' + (e.textContent ?? '').slice(0, 30) + '] ' + e.scrollWidth + '>' + e.clientWidth).slice(-6).join('; '))
  const wide = scroll <= client ? '' : await page.evaluate((w) => [...document.querySelectorAll('body *')]
    .filter((e) => e.getBoundingClientRect().right > w + 0.5)
    .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
    .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 40) + '[' + (e.textContent ?? '').slice(0, 30) + ']' + ' right=' + Math.round(e.getBoundingClientRect().right))
    .slice(0, 12).join('; '), client)
  expect(scroll, label + ': horizontal scroll (' + wide + ')' + chain + clipped).toBeLessThanOrEqual(client)
}

// WCAG 1.4.4: at 200% text every piece of text in main measures twice its 100% size, so nothing in the type scale is
// fixed in px. Measures the same nodes before and after html { font-size: 200% }, then takes the style off again.
// Hero and tile Money figures (data-money-fit) fit their tile instead: they must not shrink, and grow at most 2x.
// Returns how many text elements were measured (h1, card titles and rows among them).
export async function expectTextScales(page: Page, label: string) {
  const result = await page.evaluate(async () => {
    const main = document.querySelector('main')
    if (!main) return { measured: 0, headings: 0, wrong: ['no main'] }
    const texts = [...main.querySelectorAll('*')].filter((e) =>
      [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '') && e.getClientRects().length > 0)
    const size = (e: Element) => parseFloat(getComputedStyle(e).fontSize)
    const before = texts.map(size)
    const s = document.createElement('style')
    s.textContent = 'html { font-size: 200% !important }'
    document.head.append(s)
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    const wrong: string[] = []
    texts.forEach((e, i) => {
      if (e.getClientRects().length === 0) return
      const after = size(e)
      // A stat figure follows the page's tile and hero figures (MoneyScope): it does not shrink, and grows at most 2x.
      // A page title fits its longest word (PageHeader) in the same way.
      if (e.closest('[data-money-fit], [data-money="stat"], [data-title-fit]')) {
        if (after < before[i]! - 0.01 || after > 2 * before[i]! + 0.01) wrong.push(e.tagName.toLowerCase() + '[' + (e.textContent ?? '').trim().slice(0, 30) + '] (fitted figure) ' + before[i] + 'px -> ' + after + 'px')
        return
      }
      if (Math.abs(after - 2 * before[i]!) > 0.01) wrong.push(e.tagName.toLowerCase() + '[' + (e.textContent ?? '').trim().slice(0, 30) + '] ' + before[i] + 'px -> ' + after + 'px')
    })
    s.remove()
    return { measured: texts.length, headings: texts.filter((e) => /^H[1-3]$/.test(e.tagName)).length, wrong }
  })
  expect(result.wrong, label + ': text that does not double at 200%').toEqual([])
  expect(result.headings, label + ': at least the h1 is measured').toBeGreaterThan(0)
  return result.measured
}

// Every hero or tile figure (data-money-fit) stays inside its parent's content box. A fitted figure takes its size
// from the nearest size container; without one, 100cqi falls back to the viewport and the figure can outgrow its card
// without the page scrolling sideways, which expectNoSideways cannot see. Measures the figure's glyphs (a Range over
// its visual text), not its box, since a block figure's text can run past a box that fits.
export async function expectFittedInside(page: Page, label: string) {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('[data-money-fit]')].flatMap((e) => {
      const visual = e.querySelector('[data-amount="visual"]')
      const parent = e.parentElement
      if (!visual || !parent || e.getClientRects().length === 0) return []
      const range = document.createRange()
      range.selectNodeContents(visual)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0)
      if (rects.length === 0) return []
      const cs = getComputedStyle(parent)
      const box = parent.getBoundingClientRect()
      const left = box.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft)
      const right = box.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight)
      const l = Math.min(...rects.map((r) => r.left))
      const r = Math.max(...rects.map((x) => x.right))
      if (l >= left - 0.5 && r <= right + 0.5) return []
      return [(visual.textContent ?? '').trim() + ' at ' + getComputedStyle(e).fontSize + ': ' + Math.round(l) + '-' + Math.round(r) + ' px, its parent ' + Math.round(left) + '-' + Math.round(right) + ' px']
    }),
  )
  expect(outside, label + ': fitted figures that run out of their parent').toEqual([])
}

// Every amount's glyphs (each [data-amount=visual], at any size) stay inside its card's padding box and the viewport:
// a row amount that runs out of its card is clipped at the screen edge without the page scrolling sideways, which
// expectNoSideways cannot see. An amount in a horizontal scroll box (a wide table) is reachable by scrolling, and one
// in screen-reader-only text is not drawn: both are left out.
export async function expectAmountsInside(page: Page, label: string) {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('main [data-amount="visual"]')].flatMap((visual) => {
      if (visual.getClientRects().length === 0) return []
      const card = visual.closest('.rounded-card') ?? document.querySelector('main')!
      for (let p = visual.parentElement; p && p !== card; p = p.parentElement) {
        const x = getComputedStyle(p).overflowX
        // A scroll box, or text for screen readers only (sr-only: a 1 px clipped box).
        if (x === 'auto' || x === 'scroll' || p.getBoundingClientRect().width <= 1) return []
      }
      const range = document.createRange()
      range.selectNodeContents(visual)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0)
      if (rects.length === 0) return []
      const cs = getComputedStyle(card)
      const box = card.getBoundingClientRect()
      const left = Math.max(0, box.left + parseFloat(cs.borderLeftWidth))
      const right = Math.min(document.documentElement.clientWidth, box.right - parseFloat(cs.borderRightWidth))
      const l = Math.min(...rects.map((r) => r.left))
      const r = Math.max(...rects.map((x) => x.right))
      if (l >= left - 0.5 && r <= right + 0.5) return []
      return [(visual.textContent ?? '').trim() + ': ' + Math.round(l) + '-' + Math.round(r) + ' px, its card ' + Math.round(left) + '-' + Math.round(right) + ' px']
    }),
  )
  expect(outside, label + ': amounts that run out of their card').toEqual([])
}

// Decision C-UI-TS-2: no tile or stat figure is larger than the page's hero figure, and no stat figure is larger than a
// tile figure (a stat keeps at least its 100 % size, 20 px). Sizes are the computed font sizes of the visible figures
// (data-money), read after MoneyScope has measured the page (two frames).
export async function expectMoneyOrder(page: Page, label: string) {
  const wrong = await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
    const sizes = (kind: string) =>
      [...document.querySelectorAll('main [data-money="' + kind + '"]')]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => ({ text: (e.querySelector('[data-amount="visual"]')?.textContent ?? '').trim(), px: parseFloat(getComputedStyle(e).fontSize) }))
    const hero = Math.min(...sizes('hero').map((s) => s.px))
    const tiles = sizes('tile')
    const tile = Math.min(hero, ...tiles.map((s) => s.px))
    const out: string[] = []
    for (const t of tiles) if (t.px > hero + 0.01) out.push('tile ' + t.text + ' at ' + t.px + 'px, the hero at ' + hero + 'px')
    for (const s of sizes('stat')) if (s.px > Math.max(20, tile) + 0.01) out.push('stat ' + s.text + ' at ' + s.px + 'px, the smallest tile or hero at ' + tile + 'px')
    return out
  })
  expect(wrong, label + ': money figures larger than the hero or tile figures above them').toEqual([])
}

// The More sheet (outside main, so expectTextScales does not see it): in every row the label, the count and the
// chevron sit side by side, none drawn over another, at any text size. Opens the sheet and closes it again.
export async function expectMoreSheetClear(page: Page, label: string) {
  await page.getByRole('button', { name: /^More/ }).click()
  const sheet = page.getByRole('dialog', { name: 'More' })
  await expect(sheet).toBeVisible()
  const overlaps = await sheet.evaluate((root) =>
    [...root.querySelectorAll('nav a')].flatMap((a) => {
      const parts = [...a.children].filter((c) => c.getClientRects().length > 0).map((c) => {
        const range = document.createRange()
        range.selectNodeContents(c)
        const rects = c.tagName.toLowerCase() === 'svg' ? [c.getBoundingClientRect()] : [...range.getClientRects()].filter((r) => r.width > 0)
        return { name: c.tagName.toLowerCase() + '[' + (c.textContent ?? '').trim() + ']', rects }
      })
      const out: string[] = []
      for (let i = 0; i < parts.length; i++)
        for (let j = i + 1; j < parts.length; j++)
          for (const x of parts[i]!.rects)
            for (const y of parts[j]!.rects) {
              const w = Math.min(x.right, y.right) - Math.max(x.left, y.left)
              const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top)
              if (w > 0.5 && h > 0.5) out.push(parts[i]!.name + ' x ' + parts[j]!.name)
            }
      return out
    }),
  )
  expect(overlaps, label + ': More sheet parts drawn over each other').toEqual([])
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
}
