import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectStackedButtonsEqual, expectTextScales, reflowSetUp } from './reflow'
import { checkScreens, type Screen } from './settings-screens'

// The decision settings screen (L7b, S10b, ADR-0109) in a real browser against the embedded UI, with the API stubbed in
// the browser: the three segments and their address, sources and pins, a failed apply, what a task sends against the
// consents, a key written and never shown, a refused and a conflicting save, a recorded and a revoked consent, the
// read-only state, axe, and reflow at 320 px with 200 % text. DECISION_SHOTS_DIR, when set, receives screenshots for
// reviewers. SENTINEL stands in for a key: no real secret appears anywhere.
const now = '2026-12-21T15:30:00Z'
const SENTINEL = 'sk-e2e-sentinel-DO-NOT-SHOW-1234'
const applied = { state: 'applied' }
type G = Record<string, unknown>
const body = (json: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(json) })
const refused = (status: number, code: string, errors: { field: string; message: string }[] = []) => body({ code, message: 'refused', request_id: 'r', errors }, status)

const person = { kind: 'user', user_id: 'u1', via: 'session' }
const consent = (over: G = {}): G => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', provider: 'openrouter', purpose: 'categorisation', terms: 'ledger-ui-consent-statement-1', fields: ['description', 'amount', 'currency', 'candidate_names'],
  attestations: ['no_data_collection'], state: 'active', granted_by: person, granted_at: '2026-12-12T08:20:00Z', revoked_by: null, revoked_at: null, version: 1, ...over,
})
const provider = (over: G = {}): G => ({ version: 1, updated_at: null, sources: { api_key: 'default' }, pinned: [], apply_state: applied, api_key_set: false, api_key_set_at: null, ...over })
const task = (over: G = {}): G => ({
  version: 1, updated_at: null, sources: { enabled: 'default' }, pinned: [], apply_state: applied, enabled: false, provider: '', model: '', capability: '', timeout: '30s', monthly_requests: 1000, retries: 0,
  auto_apply: false, auto_apply_min_confidence: '0.90', fields: [], fallback: [], effective_fields: [], effective_fields_by_route: [], ...over,
})
const four = ['description', 'amount', 'currency', 'candidate_names']

interface State {
  providers: Record<string, G>
  tasks: Record<string, G>
  consents: G[]
  writes: { method: string; url: string; body: G }[]
  /** Answers the next write instead of storing it. */
  refuse?: ReturnType<typeof body>
  /** The consents cannot be read any more. */
  consentsDown?: boolean
}
const initial = (): State => ({
  providers: {
    openrouter: provider({ version: 2, updated_at: '2026-12-12T08:14:00Z', api_key_set: true, api_key_set_at: '2026-12-12T08:14:00Z', api_key_source: 'api', api_key_state: 'ok', sources: { api_key: 'api', allowed_upstreams: 'api' }, allowed_upstreams: ['anthropic', 'mistral'] }),
    openai: provider(),
    anthropic: provider({ api_key_set: true, api_key_source: 'environment', api_key_state: 'ok', sources: { api_key: 'environment' }, pinned: ['decisions.providers.anthropic.api_key'] }),
    typesafe: provider(),
  },
  tasks: {
    categorisation: task({
      version: 3, updated_at: '2026-12-12T08:30:00Z', enabled: true, provider: 'openrouter', model: 'mistral-small', retries: 1, auto_apply: true, fields: four, fallback: ['anthropic:claude-haiku'], capability: 'decide',
      sources: { enabled: 'api', provider: 'yaml', model: 'api', fields: 'api', fallback: 'api', retries: 'api', auto_apply: 'api', timeout: 'default', monthly_requests: 'default', auto_apply_min_confidence: 'default' }, pinned: ['decisions.tasks.categorisation.provider'],
      effective_fields: four, effective_fields_by_route: [{ route: 'openrouter:mistral-small', fields: four }, { route: 'anthropic:claude-haiku', fields: four }],
    }),
    label_suggestion: task({
      enabled: true, provider: 'openrouter', model: 'mistral-small', monthly_requests: 500, sources: { enabled: 'api', provider: 'api', model: 'api' },
      effective_fields_by_route: [{ route: 'openrouter:mistral-small', fields: ['description', 'merchant_name', 'candidate_names'] }],
    }),
    alerts: task(),
    payment_matching: task(),
  },
  consents: [
    consent(),
    consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', provider: 'anthropic', attestations: [], granted_at: '2026-12-12T08:24:00Z' }),
    consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC03', purpose: 'label_suggestion', fields: ['description', 'candidate_names'], attestations: [], granted_at: '2026-12-13T18:02:00Z' }),
    consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC04', fields: ['description', 'candidate_names'], attestations: [], granted_at: '2026-11-20T10:11:00Z', state: 'revoked', revoked_at: '2026-12-12T08:18:00Z', revoked_by: person }),
  ],
  writes: [],
})
/** The stored OpenRouter key does not open, so the rebuild failed for every object. */
const exceptions = (): State => {
  const s = initial()
  const apply_state = { state: 'failed', code: 'secret_unreadable', at: '2026-12-21T15:02:00Z' }
  for (const o of [...Object.values(s.providers), ...Object.values(s.tasks)]) o.apply_state = apply_state
  s.providers.openrouter!.api_key_state = 'unreadable'
  delete s.tasks.label_suggestion!.effective_fields_by_route
  return s
}

const ADMIN = ['commitments:read', 'settings:read', 'integrations:read', 'integrations:write']
async function stub(page: Page, s: State = initial(), grants = ADMIN): Promise<State> {
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: null, reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-12-21' } })))
  await page.route('**/api/v1/settings', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route(/\/api\/v1\/decision-(providers|tasks)\/[a-z_]+$/, async (r) => {
    const [kind, name] = new URL(r.request().url()).pathname.split('/').slice(-2) as [string, string]
    const set = kind === 'decision-providers' ? s.providers : s.tasks
    const method = r.request().method()
    if (method === 'GET') return r.fulfill(body(set[name]))
    const sent = (r.request().postDataJSON() ?? {}) as G
    s.writes.push({ method, url: kind + '/' + name, body: sent })
    if (s.refuse) {
      const answer = s.refuse
      s.refuse = undefined
      return r.fulfill(answer)
    }
    const { api_key, ...rest } = sent
    Object.assign(set[name]!, rest, { version: (set[name]!.version as number) + 1 })
    if (api_key) Object.assign(set[name]!, { api_key_set: true, api_key_set_at: now, api_key_source: 'api', api_key_state: 'ok', sources: { ...(set[name]!.sources as G), api_key: 'api' } })
    return r.fulfill(body(set[name]))
  })
  await page.route('**/api/v1/decision-consents', async (r) => {
    if (r.request().method() === 'GET') return r.fulfill(s.consentsDown ? refused(400, 'broken') : body({ items: s.consents, next_cursor: null }))
    const sent = r.request().postDataJSON() as G
    s.writes.push({ method: 'POST', url: 'decision-consents', body: sent })
    if (s.refuse) {
      const answer = s.refuse
      s.refuse = undefined
      return r.fulfill(answer)
    }
    const c = consent({ attestations: [], ...sent, id: '01JD3Y4C8V9M2Q7W5R6T0XZC09', granted_at: now })
    s.consents.push(c)
    return r.fulfill(body(c, 201))
  })
  await page.route('**/api/v1/decision-consents/*/revoke', (r) => {
    const c = s.consents.find((x) => r.request().url().includes(x.id as string))!
    Object.assign(c, { state: 'revoked', revoked_at: now, revoked_by: person })
    return r.fulfill(body(c))
  })
  return s
}
const PATH = '/settings/decisions'
const heading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Decision settings' })

test('the three segments: the address, Back, and every tab within one 900 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto('/admin/settings')
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Decision settings' }).click()
  await expect(page).toHaveURL(/\/settings\/decisions$/)
  const height = () => page.evaluate(() => document.querySelector('main')!.getBoundingClientRect().bottom + window.scrollY)
  await expect(page.getByRole('table', { name: 'Decision providers' })).toBeVisible()
  expect(await height(), 'Providers fits the screen').toBeLessThanOrEqual(900)
  await page.getByRole('button', { name: 'Tasks' }).click()
  await expect(page).toHaveURL(/\?tab=tasks$/)
  await expect(page.getByRole('table', { name: 'Decision tasks' })).toBeVisible()
  expect(await height(), 'Tasks fits the screen').toBeLessThanOrEqual(900)
  await page.getByRole('button', { name: 'Consents' }).click()
  await expect(page.getByRole('table', { name: 'Consents, active and revoked' })).toBeVisible()
  expect(await height(), 'Consents fits the screen').toBeLessThanOrEqual(900)
  await page.goBack()
  await expect(page.getByRole('table', { name: 'Decision tasks' })).toBeVisible()
  await page.goto(PATH + '?tab=consents')
  await expect(page.getByRole('button', { name: 'Consents' })).toHaveAttribute('aria-pressed', 'true')
})

test('what a task sends: covered, a field the consent lacks, a fallback without consent, and unknown', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const s = await stub(page)
  await page.goto(PATH + '?tab=tasks')
  const row = (name: string) => page.getByRole('row', { name: new RegExp('^' + name) })
  await expect(row('Categorisation').getByText('Consent covers this')).toHaveCount(1)
  await expect(row('Label suggestions')).toContainText('Consent lacks Merchant name: refused')
  await expect(row('Alert wording')).toContainText('Nothing is sent')
  Object.assign(s.tasks.categorisation!, {
    fallback: ['openai:gpt-x'],
    effective_fields_by_route: [{ route: 'openrouter:mistral-small', fields: ['description'] }, { route: 'openai:gpt-x', fields: ['description', 'merchant_name'] }],
  })
  delete s.tasks.label_suggestion!.effective_fields_by_route
  await page.reload()
  const fallback = row('Categorisation').locator('[data-route="openai:gpt-x"]')
  await expect(fallback).toContainText('Description, Merchant name')
  // The consent is for OpenRouter only, so the fallback's provider has none.
  await expect(fallback).toContainText('No active consent: nothing is sent')
  await expect(row('Label suggestions').getByRole('status')).toContainText('Fields sent: unknown')
})

test('a key is written by keyboard, never shown again, and the focus returns to its button', async ({ page }) => {
  const s = await stub(page)
  await page.goto(PATH)
  await page.getByRole('button', { name: 'Add key for OpenAI' }).focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Add a key for OpenAI' })
  await expect(sheet.getByLabel('API key')).toBeFocused()
  await page.keyboard.type(SENTINEL)
  await page.keyboard.press('Enter')
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('button', { name: 'Edit OpenAI' })).toBeFocused()
  await expect(page.getByRole('row', { name: /^OpenAI/ })).toContainText('Written 2026-12-21 15:30 UTC')
  expect(s.writes).toEqual([{ method: 'PATCH', url: 'decision-providers/openai', body: { api_key: SENTINEL, version: 1 } }])
  expect(await page.content()).not.toContain(SENTINEL)
})

test('a refused save focuses the first refused field; after a conflict the edits stay and the newer values load', async ({ page }) => {
  const s = await stub(page)
  await page.goto(PATH + '?tab=tasks')
  await page.getByRole('button', { name: 'Edit Categorisation' }).click()
  const sheet = page.getByRole('dialog', { name: 'Edit Categorisation' })
  // The pinned member is text with its source; the others are fields.
  await expect(sheet.locator('[data-member="provider"]')).toContainText('Pinned · YAML file')
  await expect(sheet.getByLabel('Provider')).toHaveCount(0)
  await sheet.getByLabel('Lowest confidence').fill('1.5')
  s.refuse = refused(400, 'validation_failed', [{ field: 'decisions.tasks.categorisation.auto_apply_min_confidence', message: 'must be a decimal above 0 and at most 1' }])
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(sheet.getByText('must be a decimal above 0 and at most 1')).toBeVisible()
  await expect(sheet.getByLabel('Lowest confidence')).toBeFocused()
  await sheet.getByLabel('Lowest confidence').fill('0.95')
  s.refuse = refused(409, 'version_conflict')
  Object.assign(s.tasks.categorisation!, { version: 8, timeout: '45s' })
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(sheet.getByText(/this changed elsewhere/)).toBeVisible()
  await expect(sheet.getByLabel('Time limit per run')).toHaveValue('45s')
  await expect(sheet.getByLabel('Lowest confidence')).toHaveValue('0.95')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(sheet).toBeHidden()
  expect(s.writes.at(-1)!.body).toEqual({ auto_apply_min_confidence: '0.95', version: 8 })
})

test('a consent is recorded with the exact statement, then revoked after a confirmation', async ({ page }) => {
  const s = await stub(page)
  await page.goto(PATH + '?tab=consents')
  await page.getByRole('button', { name: 'Record a consent' }).click()
  const sheet = page.getByRole('dialog', { name: 'Record a consent' })
  await sheet.getByLabel('Provider').selectOption('openai')
  await sheet.getByLabel('Purpose').selectOption('alerts')
  await sheet.getByRole('checkbox', { name: 'Description' }).check()
  await expect(sheet.getByTestId('consent-statement')).toContainText('I allow Ledger to send these fields from each alerts request to openai, a third party outside this machine: description.')
  await expect(sheet.getByRole('button', { name: 'Record consent' })).toBeDisabled()
  await sheet.getByRole('checkbox', { name: /I have read the statement/ }).check()
  await sheet.getByRole('button', { name: 'Record consent' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('button', { name: 'Record a consent' })).toBeFocused()
  expect(s.writes[0]!.body).toEqual({ provider: 'openai', purpose: 'alerts', terms: 'ledger-ui-consent-statement-1', fields: ['description'] })
  await page.getByRole('button', { name: 'Revoke the OpenAI consent for Alert wording' }).click()
  const dlg = page.getByRole('alertdialog')
  await expect(dlg).toContainText('cannot be reinstated')
  await dlg.getByRole('button', { name: 'Revoke consent' }).click()
  await expect(page.getByTestId('revoke-status')).toBeFocused()
  await expect(page.getByTestId('revoke-status')).toContainText('data already sent cannot be recalled')
  await expect(page.getByRole('row', { name: /^OpenAI/ })).toContainText('Revoked')
})

const typed = async (page: Page) => {
  await page.getByRole('button', { name: 'Edit Alert wording' }).click()
  await page.getByRole('dialog').getByLabel('Model').fill('m-typed')
}
const question = (page: Page) => page.getByRole('alertdialog', { name: 'Close without saving?' })

test('a sheet with unsaved changes asks before it closes: outside, Escape, the close button, Back and reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto(PATH)
  await page.getByRole('button', { name: 'Tasks' }).click()
  await typed(page)
  const model = page.getByRole('dialog', { name: 'Edit Alert wording' }).getByLabel('Model')
  const kept = async () => {
    await expect(model).toHaveValue('m-typed')
    await expect(model).toBeFocused()
    await expect(page).toHaveURL(/\?tab=tasks$/)
  }
  for (const close of [() => page.mouse.click(300, 700), () => page.keyboard.press('Escape'), () => page.getByRole('button', { name: 'Close', exact: true }).click(), () => page.evaluate(() => history.back())]) {
    await close()
    await expect(question(page).getByRole('button', { name: 'Keep editing' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(question(page)).toBeHidden()
    await kept()
  }
  const asked: string[] = []
  page.once('dialog', (d) => {
    asked.push(d.type())
    void d.dismiss()
  })
  await page.reload({ timeout: 2000 }).catch(() => undefined)
  expect(asked).toEqual(['beforeunload'])
  await kept()
  await page.evaluate(() => history.back())
  await question(page).getByRole('button', { name: 'Close without saving' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/settings\/decisions$/)
  await expect(page.getByRole('table', { name: 'Decision providers' })).toBeVisible()
})

// Radix listens for Escape on the question one render after it appears, and focus is on Keep editing before that. The key
// is pressed at exactly that point, forced from inside the page, so the order does not depend on how loaded the host is.
test('Escape closes the close question the instant it has the focus', async ({ page }) => {
  await stub(page)
  await page.goto(PATH + '?tab=tasks')
  await typed(page)
  await page.evaluate(() => {
    const on = (e: FocusEvent) => {
      const target = e.target as HTMLElement
      if (target.textContent !== 'Keep editing') return
      document.removeEventListener('focusin', on)
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      document.documentElement.dataset.escaped = 'true'
    }
    document.addEventListener('focusin', on)
  })
  await page.mouse.click(300, 700)
  await expect(page.locator('html')).toHaveAttribute('data-escaped', 'true')
  await expect(question(page)).toBeHidden()
  await expect(page.getByRole('dialog', { name: 'Edit Alert wording' }).getByLabel('Model')).toBeFocused()
})

test('the buttons of the close question are equally wide when they stack', async ({ page }) => {
  await reflowSetUp(page, 'dark')
  await stub(page)
  await page.goto(PATH + '?tab=tasks')
  await typed(page)
  await page.keyboard.press('Escape')
  await expectStackedButtonsEqual(page, 'the close question, 320 px')
})

test('the buttons of the close question are equally wide on a 390 px phone, side by side or stacked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.goto(PATH + '?tab=tasks')
  await typed(page)
  await page.keyboard.press('Escape')
  const [a, b] = await question(page).getByRole('button').evaluateAll((bs) => bs.map((x) => x.getBoundingClientRect().width))
  expect(a).toBeCloseTo(b!, 0)
})

test('a sheet closes at once without changes, on Cancel and after a save, and gives the focus back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto(PATH + '?tab=tasks')
  const button = page.getByRole('button', { name: 'Edit Alert wording' })
  const closed = async () => {
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(question(page)).toHaveCount(0)
    await expect(button).toBeFocused()
  }
  await button.click()
  await page.mouse.click(300, 700)
  await closed()
  await typed(page)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await closed()
  await typed(page)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await closed()
  await typed(page)
  await page.getByRole('dialog').getByLabel('Model').fill('m-other')
  await page.keyboard.press('Escape')
  await question(page).getByRole('button', { name: 'Close without saving' }).click()
  await closed()
})

test('with password sign-in off, saving a sheet goes to the provider without a second question', async ({ page }) => {
  const s = await stub(page)
  await page.route('**/api/v1/auth/methods', (r) => r.fulfill(body({ password: { enabled: false }, oidc: { enabled: true, name: 'Example', authorize_url: '/x' } })))
  await page.route('**/api/v1/auth/oidc/reauthenticate', (r) => r.fulfill(body({ authorization_url: '/idp-stub' })))
  await page.route('**/idp-stub', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Provider</h1>' }))
  await page.goto(PATH + '?tab=tasks')
  await typed(page)
  s.refuse = refused(403, 'reauthentication_required')
  await page.getByRole('button', { name: 'Save changes' }).click()
  const asked: string[] = []
  page.on('dialog', (d) => {
    asked.push(d.type())
    void d.accept()
  })
  await page.getByRole('button', { name: 'Continue to your provider' }).click()
  await expect(page.getByRole('heading', { name: 'Provider' })).toBeVisible()
  expect(asked).toEqual([])
})

test('the chosen segment is in view with 200 % text', async ({ page }) => {
  await reflowSetUp(page, 'light')
  await stub(page)
  for (const width of [320, 390])
    for (const tab of ['providers', 'tasks', 'consents']) {
      await page.setViewportSize({ width, height: 640 })
      await page.goto(PATH + '?tab=' + tab)
      const on = page.locator('[data-segmented] [aria-pressed="true"]')
      await expect(on).toHaveAttribute('data-segment', tab)
      await expect
        .poll(() => on.evaluate((el) => {
          const [a, b] = [el.getBoundingClientRect(), el.closest('[data-segmented]')!.parentElement!.getBoundingClientRect()]
          return a.left >= b.left && a.right <= b.right
        }), tab + ' at ' + width)
        .toBe(true)
    }
})

/** Someone else stops sending the description, changes the model and the time limit while this person adds a field and types another model. */
const conflict = async (page: Page, s: State) => {
  await page.getByRole('button', { name: 'Edit Categorisation' }).click()
  const dlg = page.getByRole('dialog', { name: 'Edit Categorisation' })
  await dlg.getByRole('checkbox', { name: 'Booking date' }).check()
  await dlg.getByLabel('Model').fill('mistral-large')
  s.refuse = refused(409, 'version_conflict')
  Object.assign(s.tasks.categorisation!, { version: 8, timeout: '45s', model: 'mistral-medium', fields: ['amount', 'currency', 'candidate_names'] })
  await dlg.getByRole('button', { name: 'Save changes' }).click()
  const list = dlg.getByRole('region', { name: 'Changed elsewhere' })
  await expect(list).toBeVisible()
  await list.evaluate((el) => el.scrollIntoView({ block: el.getBoundingClientRect().height > 400 ? 'start' : 'nearest' }))
  return dlg
}

test('a conflict lists what changed elsewhere, and a second save undoes none of it unasked', async ({ page }) => {
  const s = await stub(page)
  await page.goto(PATH + '?tab=tasks')
  const dlg = await conflict(page, s)
  await expect(dlg.locator('[data-changed="fields"]')).toContainText('Description was removed. With your changes: Amount, Currency, Names to choose from, Booking date.')
  await expect(dlg.locator('[data-changed="model"]')).toContainText('Now mistral-medium (was mistral-small). You had: mistral-large.')
  await dlg.getByRole('button', { name: 'Save changes' }).click()
  await expect(dlg).toBeHidden()
  expect(s.writes.at(-1)!.body).toEqual({ fields: ['amount', 'currency', 'candidate_names', 'booking_date'], version: 8 })
})

const open = (tab: string, s: () => State = initial, grants?: string[], act?: (p: Page, s: State) => Promise<unknown>) => async (page: Page) => {
  const state = await stub(page, s(), grants)
  await page.goto(PATH + (tab === 'providers' ? '' : '?tab=' + tab))
  await expect(heading(page)).toBeVisible()
  await expect(page.locator('[data-record]').first()).toBeVisible()
  await act?.(page, state)
}
const sheet = (button: string, title: string, more?: (p: Page) => Promise<unknown>) => async (page: Page) => {
  await page.getByRole('button', { name: button }).click()
  await expect(page.getByRole('dialog', { name: title })).toBeVisible()
  await more?.(page)
}
const READER = ['commitments:read', 'settings:read', 'integrations:read']
const SCREENS: Screen[] = [
  { name: 'decisions-providers', open: open('providers') },
  { name: 'decisions-tasks', open: open('tasks') },
  { name: 'decisions-consents', open: open('consents') },
  { name: 'decisions-exceptions', open: open('providers', exceptions) },
  { name: 'decisions-tasks-unknown', open: open('tasks', exceptions) },
  { name: 'decisions-readonly', open: open('tasks', initial, READER) },
  { name: 'sheet-provider', sheet: true, open: open('providers', initial, ADMIN, sheet('Edit OpenRouter', 'Edit OpenRouter')) },
  { name: 'sheet-task', sheet: true, open: open('tasks', initial, ADMIN, sheet('Edit Categorisation', 'Edit Categorisation')) },
  { name: 'sheet-task-readonly', sheet: true, open: open('tasks', initial, READER, sheet('Categorisation', 'Categorisation')) },
  {
    name: 'sheet-consent', sheet: true,
    open: open('consents', initial, ADMIN, sheet('Record a consent', 'Record a consent', async (p) => {
      await p.getByLabel('Purpose').selectOption('label_suggestion')
      for (const f of ['Description', 'Merchant name', 'Names to choose from']) await p.getByRole('checkbox', { name: f }).check()
    })),
  },
  { name: 'sheet-task-conflict', sheet: true, open: open('tasks', initial, ADMIN, conflict) },
  { name: 'close-task', over: 'alertdialog', open: open('tasks', initial, ADMIN, async (p) => {
    await typed(p)
    await p.keyboard.press('Escape')
    await expect(question(p)).toBeVisible()
  }) },
  { name: 'confirm-revoke', over: 'alertdialog', open: open('consents', initial, ADMIN, async (p) => {
    await p.getByRole('button', { name: 'Revoke the OpenRouter consent for Categorisation' }).click()
    await expect(p.getByRole('alertdialog')).toBeVisible()
  }) },
  { name: 'decisions-tasks-consents-stale', open: open('tasks', initial, ADMIN, async (p, s) => {
    // A refused save reloads everything these screens read; the consents do not come back.
    s.consentsDown = true
    s.refuse = refused(400, 'broken')
    await typed(p)
    await p.getByRole('button', { name: 'Save changes' }).click()
    await expect(p.getByRole('alert')).toBeVisible()
    await p.getByRole('button', { name: 'Cancel' }).click()
    await expect(p.getByText(/Could not refresh consents/)).toBeVisible()
    await expect(p.getByText('Consent covers this')).toHaveCount(0)
  }) },
]
checkScreens(SCREENS, 'DECISION_SHOTS_DIR')

test('a reader sees every value and no control that writes', async ({ page }) => {
  await open('tasks', initial, READER)(page)
  await expect(page.getByText('You can read these settings but not change them.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^(Edit|Actions for|Add key|Revoke|Record)/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Categorisation' }).click()
  const dlg = page.getByRole('dialog', { name: 'Categorisation' })
  await expect(dlg.getByText('mistral-small')).toBeVisible()
  await expect(dlg.getByRole('textbox')).toHaveCount(0)
  await expect(dlg.getByRole('switch')).toHaveCount(0)
})

test('the text doubles with the browser\'s text size', async ({ page }) => {
  for (const tab of ['providers', 'tasks', 'consents']) {
    await open(tab)(page)
    await expectTextScales(page, tab)
  }
})
