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
