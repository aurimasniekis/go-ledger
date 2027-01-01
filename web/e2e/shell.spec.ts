import { expect, test } from './fixtures'

test('the shell loads and deep links work', async ({ page }) => {
  // The overview needs a session now (A7): a signed-out visitor lands on sign-in.
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.goto('/no/such/page')
  await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fno%2Fsuch%2Fpage/)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('the theme toggle works by keyboard, persists, and the page follows it', async ({ page }) => {
  await page.goto('/sign-in')
  const toggle = page.getByRole('button', { name: 'Theme: System' })
  await toggle.focus()
  await page.keyboard.press('Enter') // system -> light
  await page.keyboard.press('Enter') // light -> dark
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('button', { name: 'Theme: Dark' })).toBeVisible()
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(bg).toBe('rgb(8, 19, 31)')
})

test('reduced motion is honoured', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/sign-in')
  const d = await page.getByRole('button', { name: 'Sign in' }).evaluate((e) => getComputedStyle(e).transitionDuration)
  expect(parseFloat(d)).toBeLessThan(0.001)
  // A theme change reaches inherited colours at once. Any transition, however short, made each level of the page wait a
  // frame for the one above it, and for that long text had the old theme's colour on the new background.
  const colours = await page.getByRole('heading', { name: 'Sign in' }).evaluate((e) => {
    // Read in the same task as the switch: nothing may still be on its way.
    document.documentElement.dataset.theme = 'dark'
    return [getComputedStyle(e).color, getComputedStyle(document.documentElement).getPropertyValue('--foreground')]
  })
  expect(colours[0], 'the heading, ' + colours[1]).toBe('rgb(227, 233, 242)')
})

test('the design gallery is for signed-in users only', async ({ page }) => {
  await page.goto('/design')
  await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fdesign/)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Design system' })).toHaveCount(0)
})

test('unknown API paths return the JSON error envelope', async ({ request }) => {
  const res = await request.get('/api/nope')
  expect(res.status()).toBe(404)
  expect((await res.json()).code).toBe('not_found')
})

test('a protected page sends a signed-out visitor to sign-in, which works by keyboard', async ({ page }) => {
  await page.goto('/account/tokens')
  await expect(page).toHaveURL(/\/sign-in\?redirect=%2Faccount%2Ftokens/)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByLabel('Username')).toBeFocused()
  // Empty submit: field-associated errors, no request needed.
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Username')).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByLabel('Username')).toHaveAccessibleDescription('Enter your username.')
})

test('wrong credentials show one alert and no account detail', async ({ page }) => {
  await page.goto('/sign-in')
  await page.getByLabel('Username').fill('nobody')
  await page.getByLabel('Password').fill('not-a-real-password')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('incorrect')
})
