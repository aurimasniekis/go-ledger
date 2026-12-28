import { expect, test } from './fixtures'

// The icons and the web app manifest against the real binary and its embedded build, without a session.
test('the sign-in page has its icons and an installable manifest', async ({ page, context }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(await context.cookies()).toEqual([])

  const hrefs = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]').evaluateAll((links) => links.map((l) => l.getAttribute('href')!))
  expect(hrefs).toHaveLength(4)
  for (const href of hrefs) {
    const r = await page.request.get(href)
    expect(r.status(), href).toBe(200)
    expect(r.headers()['content-type'], href).toMatch(href.endsWith('.webmanifest') ? /^application\/manifest\+json/ : /^image\//)
  }

  const cdp = await context.newCDPSession(page)
  const manifest = await cdp.send('Page.getAppManifest')
  expect(manifest.url).toContain('/manifest.webmanifest')
  expect(manifest.errors).toEqual([])
  // A test context is always off the record, which is the one thing Chromium may hold against it.
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([])
})
