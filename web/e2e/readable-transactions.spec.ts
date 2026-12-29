import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { idOf, stubReadable } from './readable-data'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// Transactions that can be read (ADR-0121) in a real browser against the embedded UI and the policy it is served with;
// the API, the icons and the logos are stubbed in the browser (readable-data.ts). READABLE_SHOTS_DIR, when set, receives
// the captures at 1440x900 and 390x844 in both themes.

const row = (page: Page, key: string) => page.locator('[data-transaction-id="' + idOf('T', key) + '"]').first()
const panel = (page: Page) => page.getByTestId('transaction-panel')
const shot = async (page: Page, name: string) => {
  const dir = process.env.READABLE_SHOTS_DIR
  if (!dir) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: dir + '/' + name + '.png' })
}
async function axe(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const noSideways = async (page: Page, label: string) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, label + ': no horizontal scrolling').toBeLessThanOrEqual(client)
}
/** The elements whose text is cut or that leave the row they are in. */
const cut = (rows: Locator) =>
  rows.evaluateAll((all) =>
    all.flatMap((r) => {
      const box = r.getBoundingClientRect()
      return [...r.querySelectorAll('[data-payee], [data-edit=category] *, [data-edit=labels] *')]
        .filter((e) => !e.classList.contains('sr-only') && !e.closest('svg'))
        .filter((e) => {
          const b = e.getBoundingClientRect()
          return (e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) || b.right > box.right + 1 || b.bottom > box.bottom + 1
        })
        .map((e) => e.textContent)
    }),
  )

for (const theme of ['light', 'dark'] as const) {
  test.describe('1440x900, ' + theme, () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('the list, the panel, an editor and the look of a category are clean and whole', async ({ page }) => {
      test.slow() // four accessibility audits
      const { outside } = await stubReadable(page, {
        theme,
        change: (txs) => {
          // One with four labels: two are shown.
          const t = txs.find((x) => x.id === idOf('T', 't02'))!
          t.presentation.labels.push(...txs.find((x) => x.id === idOf('T', 't06'))!.presentation.labels)
          return txs
        },
      })
      await page.goto('/transactions')
      const first = row(page, 't02')
      await expect(first.getByText('Groceries at Greenbasket')).toBeVisible()
      await expect(first.getByText('Harbour Road')).toBeVisible()
      await expect(first).toContainText('+2')
      await expect(first.locator('img[data-mark]')).toHaveJSProperty('complete', true)
      expect(await first.locator('img[data-mark]').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
      expect(await cut(page.locator('tr[data-transaction-id]')), 'cut').toEqual([])
      const list = (await page.getByRole('table', { name: /Bank transactions/ }).boundingBox())!
      expect(list.width, 'the list uses the width').toBeGreaterThan(1250)
      await noSideways(page, 'list')
      await axe(page, 'list ' + theme)
      await shot(page, 'transactions-1440-' + theme)

      await first.getByRole('button', { name: /^Change category/ }).click()
      await expect(page.getByRole('dialog').getByRole('option', { name: 'Groceries' }).first()).toBeVisible()
      await axe(page, 'editor ' + theme)
      await shot(page, 'edit-category-1440-' + theme)
      await page.keyboard.press('Escape')

      await row(page, 't03').getByText('Fuel at Voltra').click()
      await expect(panel(page).getByRole('heading', { level: 2, name: 'Fuel at Voltra' })).toBeVisible()
      await expect(panel(page).getByTestId('how-sorted')).toContainText('Sorted by your rule')
      await noSideways(page, 'panel')
      await axe(page, 'panel ' + theme)
      await shot(page, 'transaction-1440-' + theme)

      await page.goto('/organisation')
      await page.getByRole('button', { name: 'Edit Fuel and charging' }).click()
      const form = page.getByRole('dialog', { name: 'Fuel and charging' })
      await expect(form.getByRole('radio', { name: 'fuel', exact: true })).toBeChecked()
      await axe(page, 'look ' + theme)
      await shot(page, 'category-look-1440-' + theme)
      // Only the names of icons left, and only for Iconify.
      expect(outside.filter((u) => !u.startsWith('https://api.iconify.design/'))).toEqual([])
    })
  })

  test.describe('390x844, ' + theme, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('the list, the category sheet, the transaction and the look of a category', async ({ page }) => {
      test.slow() // four accessibility audits
      await stubReadable(page, { theme })
      await page.goto('/transactions')
      await expect(row(page, 't03').getByText('Fuel at Voltra')).toBeVisible()
      await noSideways(page, 'list')
      await axe(page, 'list 390 ' + theme)
      await shot(page, 'transactions-390-' + theme)
      // The category is changed from the row; the rest of the row opens the transaction.
      await row(page, 't03').getByRole('button', { name: /^Change category/ }).tap()
      const sheet = page.getByRole('dialog', { name: 'Category of Fuel at Voltra' })
      await axe(page, 'sheet 390 ' + theme)
      await shot(page, 'edit-category-390-' + theme)
      await sheet.getByRole('option', { name: /Public transport/ }).tap()
      await expect(row(page, 't03').getByRole('button', { name: /^Change category: Public transport/ })).toBeVisible()
      await expect(page).toHaveURL(/\/transactions$/)
      await row(page, 't03').getByText('Fuel at Voltra').tap()
      await expect(page.getByRole('heading', { level: 1, name: 'Fuel at Voltra' })).toBeVisible()
      await noSideways(page, 'transaction')
      await axe(page, 'transaction 390 ' + theme)
      await shot(page, 'transaction-390-' + theme)
      await page.goto('/organisation')
      await page.getByRole('button', { name: 'Edit Fuel and charging' }).tap()
      await expect(page.getByRole('dialog', { name: 'Fuel and charging' }).getByRole('radio', { name: 'fuel', exact: true })).toBeChecked()
      await noSideways(page, 'look')
      await axe(page, 'look 390 ' + theme)
      await shot(page, 'category-look-390-' + theme)
    })
  })
}

test.describe('changing a payment in its row', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('with the keyboard alone: category, label and title, each with Undo', async ({ page }) => {
    const { writes } = await stubReadable(page)
    await page.goto('/transactions')
    const t = row(page, 't05')
    await expect(t).toBeVisible()
    // One row is in the tab order; the arrows take it to the others.
    await row(page, 't01').focus()
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
    await expect(t).toBeFocused()
    await page.keyboard.press('Tab') // its link is the row's own Enter
    await expect(t.getByRole('button', { name: /^Change the title/ })).toBeFocused()
    await page.keyboard.press('Tab')
    const category = t.getByRole('button', { name: /^Change category/ })
    await expect(category).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('combobox', { name: 'Find or create a category' })).toBeFocused()
    await page.keyboard.type('snack')
    await expect(page.getByRole('dialog').getByRole('option', { name: /^Snacks and drinks/ })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(category).toHaveAccessibleName('Change category: Snacks and drinks of Dinner at Noodle Yard')
    await expect(category).toBeFocused()
    const toast = page.locator('[data-toast]').filter({ hasText: 'is now Snacks and drinks' })
    await toast.getByRole('button', { name: /Undo/ }).click()
    await expect(category).toHaveAccessibleName(/^Change category: Eating out/)

    await t.getByRole('button', { name: /^Change labels/ }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('combobox', { name: 'Find or create a label' })).toBeFocused()
    await page.keyboard.type('coast')
    await expect(page.getByRole('dialog').getByRole('option', { name: 'coast trip' })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(t.getByText('coast trip')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(t.getByRole('button', { name: /^Change labels/ })).toBeFocused()

    await t.getByRole('button', { name: /^Change the title/ }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused()
    await page.keyboard.type('Dinner with Alice')
    await page.keyboard.press('Enter')
    await expect(t.getByRole('link', { name: 'Dinner with Alice' })).toBeVisible()
    await expect.poll(() => writes.map((w) => w.method)).toEqual(['PUT', 'DELETE', 'PUT', 'PUT'])
  })

  test('the choices stay on the screen for the last rows of a short window', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 560 })
    await stubReadable(page)
    await page.goto('/transactions')
    const last = row(page, 't18')
    await last.scrollIntoViewIfNeeded()
    await last.getByRole('button', { name: /^Change category/ }).click()
    const box = page.getByRole('dialog', { name: /^Category of/ })
    await expect(box).toBeVisible()
    await expect.poll(async () => { const b = (await box.boundingBox())!; return b.y >= 0 && b.y + b.height <= 560 && b.x >= 0 && b.x + b.width <= 1440 }).toBe(true)
  })

  test('a fee names its payment and the payment its fee', async ({ page }) => {
    await stubReadable(page)
    await page.goto('/transactions')
    await expect(row(page, 't08')).toContainText('Fee of Domain renewal, example.org')
    await row(page, 't08').getByText('Card fee for the domain renewal').click()
    await panel(page).getByRole('link', { name: /Domain renewal, example.org/ }).click()
    await expect(panel(page).getByRole('heading', { level: 2, name: 'Domain renewal, example.org' })).toBeVisible()
    await expect(panel(page).getByRole('link', { name: /Card fee for the domain renewal/ })).toBeVisible()
  })
})

test('Ghost mode: no amount in the list, the panel or the bank text', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { txs } = await stubReadable(page)
  // The forms a bank writes an amount in, also as the title the server makes of such a text.
  const t03 = txs.find((t) => t.id === idOf('T', 't03'))!
  t03.description = 'CARD-7701873 Card transaction of 86.45 EUR, EUR 86.45, 86,45EUR, €86.45, AMOUNT 86,45'
  t03.presentation.title = { value: 'AMOUNT 86,45', origin: 'fallback', source: '', inherited: false }
  await page.addInitScript(() => localStorage.setItem('ledger.ghost', 'on'))
  await page.goto('/transactions/' + idOf('T', 't03'))
  await expect(panel(page).getByTestId('bank-text')).toContainText('Card transaction of')
  await expect(page.locator('main')).not.toContainText('86.45')
  await expect(page.locator('main')).not.toContainText('86,45')
  await panel(page).getByRole('button', { name: 'Every detail' }).click()
  await expect(panel(page).getByTestId('lately')).toBeVisible()
  const main = page.locator('main')
  for (const amount of ['58.20', '58,20', '8.40', '84.15', '3250.00', '250.00', '312.40']) await expect(main, amount).not.toContainText(amount)
  expect(await main.evaluate((m) => m.innerHTML), 'not in an attribute either').not.toContain('58.20')
})

test.describe('without Iconify', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('no answer: a letter stands on each tile, and everything else works', async ({ page }) => {
    await stubReadable(page, { icons: false })
    await page.goto('/transactions')
    const t = row(page, 't13')
    await expect(t.locator('[data-mark]').first()).toHaveText('C')
    await t.getByRole('button', { name: /^Change category/ }).click()
    await page.getByRole('dialog').getByRole('option', { name: /^Gifts/ }).click()
    await expect(t.getByRole('button', { name: /^Change category: Gifts/ })).toBeVisible()
    await page.goto('/organisation')
    await page.getByRole('button', { name: 'Edit Gifts' }).click()
    const form = page.getByRole('dialog', { name: 'Gifts' })
    await form.getByRole('searchbox', { name: 'Find an icon' }).fill('present')
    await expect(form.getByText(/could not be searched: there is no connection to Iconify/)).toBeVisible()
    await form.getByRole('radio', { name: 'Teal' }).check({ force: true })
    await form.getByRole('button', { name: 'Save changes' }).click()
    await expect(form).toBeHidden()
  })

  test('turned off: nothing is asked of another host, not even in the picker', async ({ page }) => {
    const { outside } = await stubReadable(page, { iconsOff: true })
    await page.goto('/transactions')
    await expect(row(page, 't13').locator('[data-mark]').first()).toHaveText('C')
    await page.goto('/organisation')
    await page.getByRole('button', { name: 'Edit Gifts' }).click()
    await expect(page.getByText(/Icons are off/)).toBeVisible()
    await page.getByRole('button', { name: 'Surprise me' }).click()
    expect(outside).toEqual([])
  })
})

test('a drawing that carries a script cannot run it: the policy of the page blocks it', async ({ page }) => {
  await stubReadable(page)
  const bad = '<path d="M0 0h24v24H0z"/><image href="data:," onerror="window.pwned=1"/><script>window.pwned=1</script><foreignObject><img src="data:," onerror="window.pwned=1"/></foreignObject><a href="javascript:window.pwned=1"><path class="bait" d="M0 0h24v24H0z"/></a>'
  await page.route('https://api.iconify.design/*.json*', (r) => {
    const names = (new URL(r.request().url()).searchParams.get('icons') ?? '').split(',')
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ prefix: 'lucide', width: 24, height: 24, icons: Object.fromEntries(names.map((n) => [n, { body: bad }])) }) })
  })
  const blocked: string[] = []
  page.on('console', (m) => void (/Content Security Policy/.test(m.text()) && blocked.push(m.text())))
  const response = (await page.goto('/transactions'))!
  const policy = response.headers()['content-security-policy']!
  expect(policy).toContain('https://api.iconify.design')
  expect(policy).not.toMatch(/script-src[^;]*unsafe-inline/)
  expect(policy, 'the logos come from Ledger').not.toContain('logo.dev')
  await expect(page.locator('svg .bait').first()).toBeAttached()
  await page.locator('svg .bait').first().dispatchEvent('click')
  await expect.poll(() => blocked.length, { message: 'the policy was asked' }).toBeGreaterThan(0)
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined()
})

for (const theme of reflowThemes) {
  test('at 320 px with 200% text nothing is cut or scrolls sideways, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stubReadable(page)
    await page.goto('/transactions')
    await expect(row(page, 't03').getByText('Fuel at Voltra')).toBeVisible()
    await expectNoSideways(page, 'list')
    await row(page, 't03').getByRole('button', { name: /^Change category/ }).click()
    await expect(page.getByRole('dialog', { name: /^Category of/ })).toBeVisible()
    await expectNoSideways(page, 'category sheet')
    await page.goto('/transactions/' + idOf('T', 't03'))
    await expect(panel(page)).toBeVisible()
    await expectNoSideways(page, 'transaction')
    for (const url of ['/organisation', '/merchants', '/merchants/' + idOf('M', 'voltra')]) {
      await page.goto(url)
      await expect(page.locator('main [data-mark]').first()).toBeAttached()
      await expectNoSideways(page, url)
    }
    await page.goto('/organisation')
    await page.getByRole('button', { name: 'Edit Fuel and charging' }).click()
    await expect(page.getByRole('dialog', { name: 'Fuel and charging' })).toBeVisible()
    await expectNoSideways(page, 'look')
  })
}

test('at 1440 px with 200% text the row keeps its title, category and labels whole', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stubReadable(page)
  await page.goto('/transactions/' + idOf('T', 't03'))
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
  await expect(row(page, 't03')).toBeVisible()
  await noSideways(page, 'list and panel')
  expect(await cut(page.locator('tr[data-transaction-id]')), 'cut').toEqual([])
})

test('a merchant: the website is changed, and its logo looked for and taken away', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { writes } = await stubReadable(page)
  const asked: string[] = []
  await page.route(/\/api\/v1\/merchants\/[^/]+\/logo(\/refresh)?$/, (r) => {
    const method = r.request().method()
    if (method === 'GET') return r.fallback()
    asked.push(method)
    if (method === 'DELETE') return r.fulfill({ status: 204 })
    return r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'logos_off', message: 'logos are turned off', request_id: 'r' }) })
  })
  await page.goto('/merchants/' + idOf('M', 'voltra'))
  const box = page.getByRole('region', { name: 'Website and logo' })
  await box.getByLabel('Website').fill('voltra-energy.example')
  await box.getByRole('button', { name: 'Save website' }).click()
  await expect(page.getByText('Website is now voltra-energy.example').first()).toBeVisible()
  expect(writes).toEqual([{ method: 'PATCH', path: '/api/v1/merchants/' + idOf('M', 'voltra'), body: { domain: 'voltra-energy.example' } }])
  await box.getByRole('button', { name: 'Get the logo again' }).click()
  await expect(box.getByRole('alert')).toContainText('Logos are turned off.')
  await box.getByRole('button', { name: 'Take the logo away' }).click()
  await expect(page.getByText('The logo is taken away').first()).toBeVisible()
  expect(asked).toEqual(['POST', 'DELETE'])
  await axe(page, 'merchant')
  await page.goto('/merchants')
  const sources = page.getByTestId('merchant-sources')
  await expect(sources.getByRole('link', { name: 'Logos provided by Logo.dev' })).toHaveAttribute('href', 'https://logo.dev')
  await expect(sources).toContainText('Paused: the account is out of credits.')
})
