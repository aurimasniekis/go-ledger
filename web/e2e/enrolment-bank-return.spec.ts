import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'
import { expectNoSideways } from './reflow'

// A bank's return reaching a session confined to two-factor enrolment (ADR-0030 §8, C-A6g-callback), against the real
// binary with two-factor required: the code is dropped, and once two-factor is set up the page says the connection has to
// be started again. ENROLMENT_SHOTS_DIR, when set, receives screenshots for reviewers.
// Ports of their own (management on +10, the simulated bank on +1): keep clear of those in the other specs.
const port = 18141
const base = `http://127.0.0.1:${port}`
let server: ChildProcess

test.beforeAll(async () => {
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    env: { ...process.env, LEDGER_AUTH_REQUIRE_2FA: 'true', JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), JOURNEY_SCENARIO: 'commitments' },
    stdio: 'inherit',
  })
  await expect.poll(async () => (await fetch(base).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
})
test.afterAll(() => void server?.kill('SIGTERM'))

/** The current code of an authenticator holding this base32 key (RFC 6238: SHA-1, 30 s, 6 digits). */
function totp(key: string): string {
  let bits = ''
  for (const c of key.replace(/[\s=]/g, '').toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)))
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const h = createHmac('sha1', secret).update(step).digest()
  return String((h.readUInt32BE(h[h.length - 1]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function captures(page: Page, name: string) {
  const dir = process.env.ENROLMENT_SHOTS_DIR
  if (!dir) return
  // The last size is a phone's narrowest with the text at 200 %.
  for (const [width, height, text] of [[1440, 900, 100], [390, 844, 100], [320, 640, 200]] as const) {
    await page.setViewportSize({ width, height })
    await page.evaluate((t) => (document.documentElement.style.fontSize = t + '%'), text)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.evaluate(() => window.scrollTo(0, 0))
      // Let the colour transitions of the theme change finish.
      await page.waitForTimeout(400)
      if (text === 200) {
        await expectNoSideways(page, name)
        await page.getByRole('note').last().evaluate((n) => n.scrollIntoView({ block: 'center' }))
      }
      await page.screenshot({ path: `${dir}/${name}-${width}-${colorScheme}.png`, animations: 'disabled' })
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.evaluate(() => (document.documentElement.style.fontSize = ''))
  await page.emulateMedia({ colorScheme: 'light' })
}

test('a bank return before two-factor is set up: the code is dropped, and afterwards the connection is to be started again', async ({ page }) => {
  await page.goto(base + '/account/security/')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Set up an authenticator' })).toBeVisible()
  // A fresh load with a trailing slash shows a confined session the enrolment page too.
  await page.goto(base + '/account/security/')
  await expect(page.getByRole('button', { name: 'Set up an authenticator' })).toBeVisible()

  // Every request the app makes, apart from the bank's own navigation back to Ledger.
  const sent: string[] = []
  page.on('request', (r) => {
    if (!(r.isNavigationRequest() && r.url().includes('/connections/callback'))) sent.push(r.url() + ' ' + (r.postData() ?? ''))
  })
  await page.goto(base + '/connections/callback?state=S3CRET-STATE&code=S3CRET-CODE')
  const note = page.getByRole('note')
  await expect(note.filter({ hasText: 'Set up an authenticator, then start connecting the bank again' })).toBeVisible()
  await expect(page).toHaveURL(base + '/account/security')
  await captures(page, 'bank-return-before-enrolment')

  await page.getByRole('button', { name: 'Set up an authenticator' }).click()
  await page.getByRole('button', { name: 'Start' }).click()
  const key = (await page.getByLabel('Setup key').textContent()) ?? ''
  await page.getByLabel('Code from your authenticator').fill(totp(key))
  await page.getByRole('button', { name: 'Confirm and turn on' }).click()
  await page.getByRole('dialog', { name: 'Your recovery codes' }).getByRole('button', { name: 'Done' }).click()

  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(note).toHaveText('The bank connection was not finished and has to be started again from Connections.')
  await captures(page, 'bank-return-after-enrolment')
  await note.getByRole('link', { name: 'Connections' }).click()
  await expect(page).toHaveURL(base + '/connections')
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Replace authenticator' })).toBeVisible()
  await expect(page.getByText(/bank connection was not/)).toHaveCount(0)

  // Requests made by the app carry neither value. (A Referer is the browser's, under the page's own same-origin policy.)
  expect(sent.join('\n')).not.toMatch(/S3CRET/)
})
