import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'

// The /design gallery (S0): every primitive in both themes passes axe (WCAG and best practice), reflows at 390 and
// 320 CSS px, loads the self-hosted Inter, and the toast's Undo reverses the sample action.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1440, 390, 320]) {
    test(`the design gallery is axe clean and reflows, ${theme}, ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await page.goto('/design')
      await expect(page.getByRole('heading', { level: 1, name: 'Design system' })).toBeVisible()
      const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
      expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | '))).toEqual([])
      const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
      expect(scroll).toBeLessThanOrEqual(client)
    })
  }
}

test('Inter Variable is self-hosted and used, with tabular figures on amounts', async ({ page }) => {
  const fonts: string[] = []
  page.on('response', (r) => {
    if (r.url().endsWith('.woff2')) fonts.push(new URL(r.url()).host + ' ' + r.status())
  })
  await page.goto('/design')
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.fonts.check('16px "Inter Variable"'))).toBe(true)
  expect(fonts.length).toBeGreaterThan(0)
  for (const f of fonts) expect(f).toBe(new URL(page.url()).host + ' 200')
  const numeric = await page.getByRole('region', { name: 'Bank balances' }).locator('[data-amount]').first().evaluate((e) => getComputedStyle(e).fontVariantNumeric)
  expect(numeric).toContain('tabular-nums')
})

test('the toast offers Undo, and Undo reverses the sample action', async ({ page }) => {
  await page.goto('/design')
  const sample = page.getByRole('region', { name: 'Toast with Undo' })
  await sample.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(sample.getByText('Paid', { exact: true })).toBeVisible()
  const toast = page.getByRole('region', { name: /Notifications/ })
  await expect(toast.getByText('Marked Rent as paid')).toBeVisible()
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(sample.getByText('Upcoming', { exact: true })).toBeVisible()
  await expect(toast.getByText('Marked Rent as paid')).toHaveCount(0)
})
