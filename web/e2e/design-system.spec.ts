import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { COMMITMENTS_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// The /design gallery (S0): every primitive in both themes passes axe (WCAG and best practice), reflows at 390 and
// 320 CSS px, loads the self-hosted Inter, and the toast's Undo reverses the sample action.
// /design needs a session: these tests sign in on the commitments scenario's instance (they only read /design).
test.use({ baseURL: `http://127.0.0.1:${COMMITMENTS_LEDGER_PORT}`, timezoneId: 'UTC' })

async function openGallery(page: Page) {
  await page.goto('/sign-in?redirect=%2Fdesign')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Design system' })).toBeVisible()
}

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1440, 390, 320]) {
    test(`the design gallery is axe clean and reflows, ${theme}, ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await openGallery(page)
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
  await openGallery(page)
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.fonts.check('16px "Inter Variable"'))).toBe(true)
  // Lithuanian letters come from the latin-ext subset, also self-hosted (spec v2 S0 done-when).
  const lt = page.getByText(/Lithuanian: ąčęėįšųūž/)
  expect(await lt.evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(/^"Inter Variable"/)
  expect(await page.evaluate(() => document.fonts.check('16px "Inter Variable"', 'ąčęėįšųūž'))).toBe(true)
  expect(await page.evaluate(() => [...document.fonts].some((f) => f.family === 'Inter Variable' && f.status === 'loaded' && f.unicodeRange.includes('U+100-2BA')))).toBe(true)
  expect(fonts.length).toBeGreaterThan(0)
  for (const f of fonts) expect(f).toBe(new URL(page.url()).host + ' 200')
  const numeric = await page.getByRole('region', { name: /^Balance/ }).locator('[data-amount]').first().evaluate((e) => getComputedStyle(e).fontVariantNumeric)
  expect(numeric).toContain('tabular-nums')
})

test('the toast offers Undo, and Undo reverses the sample action', async ({ page }) => {
  await openGallery(page)
  const sample = page.getByRole('region', { name: 'Toast with Undo' })
  await sample.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(sample.getByText('Paid', { exact: true })).toBeVisible()
  const toast = page.getByRole('region', { name: /Notifications/ })
  await expect(toast.getByText('Marked Rent as paid')).toBeVisible()
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(sample.getByText('Upcoming', { exact: true })).toBeVisible()
  await expect(toast.getByText('Marked Rent as paid')).toHaveCount(0)
})
