import { spawn, type ChildProcess } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// A confirmation that waits for the network can be given up, and then nothing reaches the server (ADR-0116, point 9),
// against the real binary. CONFIRM_SHOTS_DIR, when set, receives screenshots of the waiting dialog.
// Ports of its own (management on +10, the simulated bank on +1): keep clear of the other specs' and playwright.config.ts.
const port = 18181
const url = `http://127.0.0.1:${port}`
const WAITING = 'Waiting for the network: this try has not been sent yet.'
let server: ChildProcess

// One server on fixed ports: the tests of this file stay in one worker.
test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    env: { ...process.env, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), JOURNEY_SCENARIO: 'commitments' },
    stdio: 'inherit',
  })
  await expect.poll(async () => (await fetch(url).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
})
test.afterAll(() => {
  server.kill('SIGTERM')
})

async function signIn(page: Page) {
  await page.goto(url + '/')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByLabel('Password')).toHaveCount(0)
}

async function send<T>(page: Page, method: 'POST' | 'PATCH', path: string, data: unknown): Promise<T> {
  const session = (await (await page.request.get(url + '/api/v1/auth/session')).json()) as { csrf_token: string }
  const res = await page.request.fetch(url + path, {
    method, data: JSON.stringify(data),
    headers: { 'X-CSRF-Token': session.csrf_token, 'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json', Origin: url },
  })
  expect(res.ok(), method + ' ' + path + ' ' + (await res.text())).toBe(true)
  return (await res.json()) as T
}
const read = async <T>(page: Page, path: string) => (await (await page.request.get(url + path)).json()) as T

/** Returns once the page has heard of it: a press can reach it ahead of the event. */
async function network(page: Page, on: boolean) {
  const heard = await page.evaluateHandle((type) => ({ event: new Promise<void>((r) => addEventListener(type, () => r(), { once: true })) }), on ? 'online' : 'offline')
  await page.context().setOffline(!on)
  await heard.evaluate((h) => h.event)
  await heard.dispose()
}

/** Every request of the page that would change something, from here on. */
function writes(page: Page) {
  const out: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') out.push(r.method() + ' ' + new URL(r.url()).pathname)
  })
  return out
}

interface Rule {
  id: string
  version: number
  confirming: boolean
  archived: boolean
}
let n = 0
const newRule = (page: Page, over: object = {}) => send<Rule>(page, 'POST', '/api/v1/rules', { name: 'Give up ' + ++n, expression: "tx.description contains 'x'", ...over })
const getRule = (page: Page, id: string) => read<Rule>(page, '/api/v1/rules/' + id)

interface Question {
  name: string
  /** Makes the object, opens the question about it and says how to see on the server that nothing happened to it. */
  open: (page: Page) => Promise<{ confirm: string; request: RegExp; state: () => Promise<unknown> }>
}

/** Opens a page from inside the app, so that the browser's Back stays in this document. */
async function go(page: Page, path: string) {
  await page.goto(url + '/')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  // As the router numbers its entries: it goes back by the difference when a form asks to stay.
  await page.evaluate((to) => history.pushState({ __TSR_index: (history.state?.__TSR_index ?? 0) + 1, key: 'e2e', __TSR_key: 'e2e' }, '', to), path)
}

async function storedKey(page: Page) {
  const now = () => read<{ version: number; api_key_set: boolean }>(page, '/api/v1/decision-providers/openai')
  await send(page, 'PATCH', '/api/v1/decision-providers/openai', { api_key: 'e2e-only-not-a-key', version: (await now()).version })
  await go(page, '/settings/decisions')
  return async () => {
    const { version, api_key_set } = await now()
    return { version, api_key_set }
  }
}
const providerAction = async (page: Page, item: RegExp | string) => {
  await page.getByRole('button', { name: 'Actions for OpenAI' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

const questions: Question[] = [
  {
    name: 'make a rule confirming',
    async open(page) {
      const rule = await newRule(page)
      await go(page, '/admin/rules/' + rule.id)
      await page.getByRole('switch', { name: 'Confirming' }).click()
      await page.getByRole('button', { name: 'Save changes' }).click()
      return { confirm: 'Make it confirming', request: /^PATCH \/api\/v1\/rules\//, state: () => getRule(page, rule.id) }
    },
  },
  {
    name: 'unarchive a confirming rule',
    async open(page) {
      const rule = await newRule(page, { confirming: true })
      const session = (await (await page.request.get(url + '/api/v1/auth/session')).json()) as { csrf_token: string }
      const archived = await page.request.post(url + '/api/v1/rules/' + rule.id + '/archive', { headers: { 'X-CSRF-Token': session.csrf_token, 'If-Match': `"${rule.version}"`, Origin: url } })
      expect(archived.ok()).toBe(true)
      await go(page, '/admin/rules/' + rule.id)
      await page.getByRole('button', { name: 'Unarchive' }).click()
      return { confirm: 'Unarchive the rule', request: /\/unarchive$/, state: () => getRule(page, rule.id) }
    },
  },
  {
    name: 'clear a provider key',
    async open(page) {
      const state = await storedKey(page)
      await providerAction(page, 'Clear stored key')
      return { confirm: 'Clear key', request: /^PATCH \/api\/v1\/decision-providers\//, state }
    },
  },
  {
    name: 'reset a provider',
    async open(page) {
      const state = await storedKey(page)
      await providerAction(page, /Reset/)
      return { confirm: 'Reset', request: /^DELETE \/api\/v1\/decision-providers\//, state }
    },
  },
  {
    name: 'reset a task',
    async open(page) {
      const now = () => read<{ version: number; model: string }>(page, '/api/v1/decision-tasks/categorisation')
      await send(page, 'PATCH', '/api/v1/decision-tasks/categorisation', { model: 'e2e-model', version: (await now()).version })
      await go(page, '/settings/decisions')
      // Another segment of the same page: Back from it goes to the one before.
      await page.getByRole('button', { name: /^Tasks/ }).click()
      await page.getByRole('button', { name: 'Actions for Categorisation' }).click()
      await page.getByRole('menuitem', { name: /Reset/ }).click()
      return { confirm: 'Reset', request: /^DELETE \/api\/v1\/decision-tasks\//, state: async () => (await now()).model }
    },
  },
  {
    name: 'revoke a consent',
    async open(page) {
      const all = async () => (await read<{ items: { id: string; state: string }[] }>(page, '/api/v1/decision-consents')).items
      for (const c of await all()) if (c.state === 'active') await send(page, 'POST', `/api/v1/decision-consents/${c.id}/revoke`, {})
      const made = await send<{ id: string }>(page, 'POST', '/api/v1/decision-consents', { provider: 'openai', purpose: 'categorisation', terms: 'ledger-ui-consent-statement-1', fields: ['description'] })
      await go(page, '/settings/decisions')
      await page.getByRole('button', { name: /^Consents/ }).click()
      await page.getByRole('button', { name: 'Revoke the OpenAI consent for Categorisation' }).click()
      return { confirm: 'Revoke consent', request: /\/revoke$/, state: async () => (await all()).find((c) => c.id === made.id)?.state }
    },
  },
]

/** Presses confirm while there is no network. */
async function confirmOffline(page: Page, confirm: string): Promise<Locator> {
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await network(page, false)
  await dialog.getByRole('button', { name: confirm, exact: true }).click()
  await expect(dialog.getByText(WAITING)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled()
  return dialog
}

/** Long enough for a save that was still held to have gone out with the network's return. */
const settle = (page: Page) => page.waitForTimeout(1_000)

for (const q of questions)
  test(`${q.name}: Cancel gives the waiting try up, and nothing is sent when the network returns`, async ({ page }) => {
    await signIn(page)
    await giveUp(page, q, (dialog) => dialog.getByRole('button', { name: 'Cancel' }).click())
  })

test('make a rule confirming: Escape gives the waiting try up too', async ({ page }) => {
  await signIn(page)
  await giveUp(page, questions[0]!, () => page.keyboard.press('Escape'))
})

/** Confirms while there is no network, by keyboard: the question opens on Cancel and the confirm button is next. */
async function confirmByKeyboard(page: Page, confirm: string) {
  const dialog = page.getByRole('alertdialog')
  const cancel = dialog.getByRole('button', { name: 'Cancel' })
  await expect(cancel).toBeFocused()
  await network(page, false)
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: confirm, exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByText(WAITING)).toBeVisible()
  // The button that was pressed can do nothing now.
  await expect(cancel).toBeFocused()
  return { dialog, cancel }
}

for (const q of questions)
  test(`${q.name}: with the keyboard, Tab stays in the waiting question and Enter gives it up`, async ({ page }) => {
    await signIn(page)
    const { confirm, state } = await q.open(page)
    const before = await state()
    const sent = writes(page)
    const { dialog, cancel } = await confirmByKeyboard(page, confirm)
    // Both buttons keep a place in the order, and Tab never leaves them.
    const working = dialog.getByRole('button', { name: 'Working…' })
    for (const [key, at] of [['Tab', working], ['Tab', cancel], ['Shift+Tab', working], ['Shift+Tab', cancel]] as const) {
      await page.keyboard.press(key)
      await expect(at).toBeFocused()
    }
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    await network(page, true)
    await settle(page)
    expect(sent).toEqual([])
    expect(await state()).toEqual(before)
  })

for (const q of questions)
  test(`${q.name}: the focus stays in the question when the network returns and the request goes out`, async ({ page }) => {
    await signIn(page)
    const { confirm, request } = await q.open(page)
    const sent = writes(page)
    const { dialog } = await confirmByKeyboard(page, confirm)
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route('**/api/v1/**', async (r) => {
      if (r.request().method() !== 'GET') await held
      await r.fallback()
    })
    await network(page, true)
    await expect.poll(() => sent.filter((r) => request.test(r)).length).toBe(1)
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    const working = dialog.getByRole('button', { name: 'Working…' })
    await expect(working).toBeFocused()
    for (const key of ['Tab', 'Shift+Tab']) {
      await page.keyboard.press(key)
      await expect(working).toBeFocused()
    }
    answer()
    await expect(dialog).toHaveCount(0)
  })

/** Back, inside the app. The rule's form is changed, so it asks first. */
async function back(page: Page, q: Question) {
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))
  await page.goBack()
  if (q.name === 'make a rule confirming') await page.getByRole('button', { name: /^Leave (without saving|anyway)$/ }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
}

for (const q of questions)
  test(`${q.name}: leaving with Back gives the waiting try up, and nothing is sent when the network returns`, async ({ page }) => {
    await signIn(page)
    const { confirm, state } = await q.open(page)
    const before = await state()
    const sent = writes(page)
    await confirmOffline(page, confirm)
    await back(page, q)
    await network(page, true)
    await settle(page)
    expect(sent).toEqual([])
    expect(await state()).toEqual(before)
  })

test('make a rule confirming: staying, after Back asked, keeps the try waiting', async ({ page }) => {
  await signIn(page)
  const { confirm, state } = await questions[0]!.open(page)
  const before = await state()
  const dialog = await confirmOffline(page, confirm)
  await page.goBack()
  await page.getByRole('button', { name: 'Stay', exact: true }).click()
  await expect(dialog.getByText(WAITING)).toBeVisible()
  await network(page, true)
  await expect(dialog).toHaveCount(0)
  expect(await state()).not.toEqual(before)
})

const NOTICES = 'li[data-toast]'

/** Confirms, holds the request, leaves; `answer` then says what the server's side of it was. */
async function leaveWhileOut(page: Page, q: Question, answer: (r: Route) => Promise<void>) {
  const { confirm, request, state } = await q.open(page)
  const before = await state()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/v1/**', async (r) => {
    if (r.request().method() === 'GET') return r.fallback()
    await held
    await answer(r)
  })
  const sent = writes(page)
  await page.getByRole('alertdialog').getByRole('button', { name: confirm, exact: true }).click()
  await expect.poll(() => sent.filter((r) => request.test(r)).length).toBe(1)
  await back(page, q)
  return { release: () => release(), sent, state, before }
}

const outcomes = [
  { name: 'its answer is lost', title: /is not confirmed as saved/, stored: true, answer: async (r: Route) => { await r.fetch(); await r.abort() } },
  { name: 'it is refused', title: /was not saved/, stored: false, answer: (r: Route) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ request_id: 'r', code: 'conflict', message: 'refused by the test' }) }) },
  { name: 'it is saved', title: /was saved/, stored: true, answer: (r: Route) => r.fallback() },
]
// A lost answer for all six; a refusal and a success for two, one of each page.
for (const q of questions)
  for (const o of q === questions[0] || q === questions[3] ? outcomes : outcomes.slice(0, 1))
    test(`${q.name}: left with the request out, a notice says once that ${o.name}`, async ({ page }) => {
      await signIn(page)
      const { release, sent, state, before } = await leaveWhileOut(page, q, o.answer)
      await expect(page.locator(NOTICES)).toHaveCount(0)
      release()
      await expect(page.locator(NOTICES).filter({ hasText: o.title })).toHaveCount(1)
      await settle(page)
      await expect(page.locator(NOTICES)).toHaveCount(1)
      expect(sent).toHaveLength(1)
      if (o.stored) await expect.poll(state).not.toEqual(before)
      else expect(await state()).toEqual(before)
    })

test('left with the request out and back on the page again, the notice is said once', async ({ page }) => {
  await signIn(page)
  const { release } = await leaveWhileOut(page, questions[3]!, outcomes[0]!.answer)
  await page.goForward()
  await expect(page.getByRole('button', { name: 'Actions for OpenAI' })).toBeVisible()
  release()
  await expect(page.locator(NOTICES).filter({ hasText: outcomes[0]!.title })).toHaveCount(1)
  await settle(page)
  await expect(page.locator(NOTICES)).toHaveCount(1)
})

// Both questions of the rule page: its own message behind them does not take the focus.
for (const q of [questions[0]!, questions[1]!])
  test(`${q.name}: Escape on the password prompt leaves the focus in the question`, async ({ page }) => {
    await signIn(page)
    const { confirm, request } = await q.open(page)
    await page.route('**/api/v1/rules/**', (r) =>
      request.test(r.request().method() + ' ' + new URL(r.request().url()).pathname)
        ? r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ request_id: 'r', code: 'reauthentication_required', message: 'confirm it is you' }) })
        : r.fallback(),
    )
    const dialog = page.getByRole('alertdialog')
    await dialog.getByRole('button', { name: confirm, exact: true }).click()
    const password = page.getByRole('dialog').getByLabel('Password')
    await password.focus()
    await page.keyboard.press('Escape')
    await expect(password).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="alertdialog"]'))).toBe(true)
    // And stays there, whatever the closing prompt does next.
    await settle(page)
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="alertdialog"]'))).toBe(true)
  })

/** The two questions of the rule page, from the page as it stands to the button that asks. */
const ruleQuestions = [
  {
    name: 'make a rule confirming',
    rule: (page: Page) => newRule(page),
    async ask(page: Page) {
      await page.getByRole('switch', { name: 'Confirming' }).click()
      await page.getByRole('button', { name: 'Save changes' }).click()
      return 'Make it confirming'
    },
    saved: 'Saved. The rule is at version 2.',
    version: 2,
  },
  {
    name: 'unarchive a confirming rule',
    async rule(page: Page) {
      const rule = await newRule(page, { confirming: true })
      const session = (await (await page.request.get(url + '/api/v1/auth/session')).json()) as { csrf_token: string }
      const archived = await page.request.post(url + '/api/v1/rules/' + rule.id + '/archive', { headers: { 'X-CSRF-Token': session.csrf_token, 'If-Match': `"${rule.version}"`, Origin: url } })
      expect(archived.ok()).toBe(true)
      return rule
    },
    async ask(page: Page) {
      await page.getByRole('button', { name: 'Unarchive' }).click()
      return 'Unarchive the rule'
    },
    saved: 'The rule is active again.',
    // Archiving before the page was opened made version 2.
    version: 3,
  },
]

/** Holds what matches until `release`. */
async function hold(page: Page, matches: (r: Route) => boolean) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/v1/**', async (r) => {
    if (matches(r)) await held
    await r.fallback()
  })
  return () => release()
}

for (const q of ruleQuestions)
  test(`${q.name}: Back over a change of only the # part is not leaving, and the page takes the answer`, async ({ page }) => {
    await signIn(page)
    const rule = await q.rule(page)
    await go(page, '/admin/rules/' + rule.id)
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await skip.focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#main$/)
    const confirm = await q.ask(page)
    const release = await hold(page, (r) => r.request().method() !== 'GET')
    const sent = writes(page)
    const dialog = page.getByRole('alertdialog')
    await dialog.getByRole('button', { name: confirm, exact: true }).click()
    await expect.poll(() => sent.length).toBe(1)
    await page.goBack()
    await expect(page).toHaveURL(url + '/admin/rules/' + rule.id)
    release()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('rule-notice')).toHaveText(q.saved)
    await expect(page.getByText(`· version ${q.version}`)).toBeVisible()
    await settle(page)
    await expect(page.getByText('Nothing was saved')).toHaveCount(0)
    await expect(page.getByText('This rule is archived')).toHaveCount(0)
    await expect(page.locator(NOTICES)).toHaveCount(0)
  })

/** Has the request reach the server and keeps its answer until `release`. */
async function holdAnswer(page: Page) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let stored = 0
  await page.route('**/api/v1/rules/**', async (r) => {
    if (r.request().method() === 'GET') return r.fallback()
    const response = await r.fetch()
    stored++
    await held
    await r.fulfill({ response })
  })
  return { stored: () => stored, release: () => release() }
}

/** The page reads again, as it does when the window gets the focus. */
async function focusRead(page: Page, id: string) {
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/rules/' + id)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await read
  await settle(page)
}

for (const q of ruleQuestions)
  test(`${q.name}: a read that overtakes the answer says nothing about a newer version`, async ({ page }) => {
    await signIn(page)
    const rule = await q.rule(page)
    await go(page, '/admin/rules/' + rule.id)
    const confirm = await q.ask(page)
    const answer = await holdAnswer(page)
    await page.getByRole('alertdialog').getByRole('button', { name: confirm, exact: true }).click()
    await expect.poll(answer.stored).toBe(1)
    await focusRead(page, rule.id)
    await expect(page.getByTestId('conflict')).toHaveCount(0)
    await expect(page.getByText('Nothing was saved')).toHaveCount(0)
    answer.release()
    await expect(page.getByTestId('rule-notice')).toHaveText(q.saved)
    await expect(page.getByText(`· version ${q.version}`)).toBeVisible()
    await expect(page.getByTestId('conflict')).toHaveCount(0)
  })

// Two entries of one rule that differ only in the search: the form stays, while the question counts as left.
for (const q of ruleQuestions)
  test(`${q.name}: Back to the entry with ?created=true ends with the new version and no false line`, async ({ page }) => {
    await signIn(page)
    const rule = await q.rule(page)
    await go(page, `/admin/rules/${rule.id}?created=true`)
    await expect(page.getByTestId('rule-notice')).toBeVisible()
    await page.evaluate((to) => history.pushState({ __TSR_index: history.state.__TSR_index + 1, key: 'e2e2', __TSR_key: 'e2e2' }, '', to), '/admin/rules/' + rule.id)
    const confirm = await q.ask(page)
    const answer = await holdAnswer(page)
    await page.getByRole('alertdialog').getByRole('button', { name: confirm, exact: true }).click()
    await expect.poll(answer.stored).toBe(1)
    await page.goBack()
    await expect(page).toHaveURL(/created=true$/)
    answer.release()
    await expect(page.locator(NOTICES)).toHaveText(/The rule was saved/)
    await expect(page.getByTestId('rule-notice')).toHaveText(q.saved)
    await expect(page.getByText(`· version ${q.version}`)).toBeVisible()
    await settle(page)
    await expect(page.getByTestId('conflict')).toHaveCount(0)
    await expect(page.getByText('This rule is archived')).toHaveCount(0)
  })

test('somebody else changes the rule while a save is out: reported after the answer, and the save is refused', async ({ page }) => {
  await signIn(page)
  const rule = await newRule(page)
  await go(page, '/admin/rules/' + rule.id)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Mine ' + rule.id)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let pressed = 0
  await page.route('**/api/v1/rules/' + rule.id, async (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    pressed++
    await held
    await r.fallback()
  })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => pressed).toBe(1)
  // Around the page's routes, so it is not held: it reaches the server first.
  const session = (await (await page.request.get(url + '/api/v1/auth/session')).json()) as { csrf_token: string }
  const theirs = await page.request.patch(url + '/api/v1/rules/' + rule.id, {
    data: JSON.stringify({ priority: 7 }),
    headers: { 'X-CSRF-Token': session.csrf_token, 'Content-Type': 'application/merge-patch+json', 'If-Match': `"${rule.version}"`, Origin: url },
  })
  expect(theirs.ok()).toBe(true)
  await focusRead(page, rule.id)
  await expect(page.getByTestId('conflict')).toHaveCount(0)
  release()
  await expect(page.getByTestId('conflict')).toContainText('it is now at version 2, and your edits were made on version 1. Nothing was saved.')
  expect(await getRule(page, rule.id)).toMatchObject({ version: 2, priority: 7 })
})

test('two rules opened one after the other: going back two entries at once shows the first, and saving writes it', async ({ page }) => {
  await signIn(page)
  const b = await newRule(page)
  const a = await newRule(page)
  const before = await getRule(page, a.id)
  await go(page, '/admin/rules')
  for (const rule of [b, a]) {
    await page.locator(`a[href="/admin/rules/${rule.id}"]`).filter({ visible: true }).first().click()
    await expect(page.getByText('Identifier ' + rule.id)).toBeVisible()
    if (rule === b) await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Matching rules' }).click()
  }
  await page.evaluate(() => history.go(-2))
  await expect(page).toHaveURL(new RegExp(b.id))
  await expect(page.getByText('Identifier ' + b.id)).toBeVisible()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Written to B ' + b.id)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByTestId('rule-notice')).toHaveText('Saved. The rule is at version 2.')
  expect(await getRule(page, b.id)).toMatchObject({ name: 'Written to B ' + b.id, version: 2 })
  expect(await getRule(page, a.id)).toEqual(before)
})

test('a plain save never puts the newer-version alert on the page, and keeps what was typed while it was out', async ({ page }) => {
  await signIn(page)
  const rule = await newRule(page)
  await go(page, '/admin/rules/' + rule.id)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Plain ' + rule.id)
  // Every change of the page is watched: the line was there for a few milliseconds only.
  const watched = await page.evaluateHandle(() => {
    const out = { seen: 0 }
    new MutationObserver(() => void (document.querySelector('[data-testid="conflict"]') && out.seen++)).observe(document.body, { subtree: true, childList: true })
    return out
  })
  const answer = await holdAnswer(page)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(answer.stored).toBe(1)
  await page.getByRole('textbox', { name: 'Priority' }).fill('7')
  answer.release()
  await expect(page.getByTestId('rule-notice')).toHaveText('Saved. The rule is at version 2.')
  await expect(page.getByText('· version 2')).toBeVisible()
  await settle(page)
  expect(await watched.evaluate((o) => o.seen)).toBe(0)
  await expect(page.getByRole('textbox', { name: 'Priority' })).toHaveValue('7')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByTestId('rule-notice')).toHaveText('Saved. The rule is at version 3.')
  expect(await getRule(page, rule.id)).toMatchObject({ version: 3, priority: 7 })
})

test('somebody else changes the rule after a save of the form was stored: reported, and nothing says that nothing was saved', async ({ page }) => {
  await signIn(page)
  const rule = await newRule(page)
  await go(page, '/admin/rules/' + rule.id)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Stored ' + rule.id)
  const answer = await holdAnswer(page)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(answer.stored).toBe(1)
  const session = (await (await page.request.get(url + '/api/v1/auth/session')).json()) as { csrf_token: string }
  const theirs = await page.request.patch(url + '/api/v1/rules/' + rule.id, {
    data: JSON.stringify({ priority: 7 }),
    headers: { 'X-CSRF-Token': session.csrf_token, 'Content-Type': 'application/merge-patch+json', 'If-Match': '"2"', Origin: url },
  })
  expect(theirs.ok()).toBe(true)
  await focusRead(page, rule.id)
  answer.release()
  await expect(page.getByTestId('rule-notice')).toHaveText('Saved. The rule is at version 2.')
  await focusRead(page, rule.id)
  await expect(page.getByTestId('conflict')).toContainText('it is now at version 3, and your edits were made on version 2.')
  await expect(page.getByText('Nothing was saved')).toHaveCount(0)
})

// A save waits for the network with what was on the screen at the press: what is changed while it waits was neither
// checked nor confirmed, and stays in the form.
for (const c of [
  {
    changed: 'the expression',
    over: { confirming: true },
    change: (page: Page) => page.getByLabel('Expression').fill("tx.description contains 'y'"),
    next: (page: Page) => expect(page.getByRole('alertdialog')).toContainText('Change this confirming rule?'),
  },
  {
    changed: 'the Confirming switch',
    over: {},
    change: (page: Page) => page.getByRole('switch', { name: 'Confirming' }).click(),
    next: (page: Page) => expect(page.getByRole('alertdialog')).toContainText('Make this rule confirming?'),
  },
  {
    changed: 'the priority, to what is no number',
    over: { confirming: true },
    change: (page: Page) => page.getByRole('textbox', { name: 'Priority' }).fill('abc'),
    next: (page: Page) => expect(page.getByText('The priority is a whole number')).toBeVisible(),
  },
])
  test(`a save that waited for the network sends what was pressed, though ${c.changed} was changed meanwhile`, async ({ page }) => {
    await signIn(page)
    const rule = await newRule(page, c.over)
    const before = await getRule(page, rule.id)
    await go(page, '/admin/rules/' + rule.id)
    const name = 'Pressed offline ' + rule.id
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
    await network(page, false)
    const sent: (string | null)[] = []
    page.on('request', (r) => void (r.method() === 'PATCH' && sent.push(r.postData())))
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeVisible()
    await c.change(page)
    await network(page, true)
    await expect(page.getByTestId('rule-notice')).toHaveText('Saved. The rule is at version 2.')
    expect(sent.map((s) => JSON.parse(s!))).toEqual([{ name }])
    expect(await getRule(page, rule.id)).toEqual({ ...before, name, version: 2, updated_at: expect.anything() })
    await page.getByRole('button', { name: 'Save changes' }).click()
    await c.next(page)
    expect(sent).toHaveLength(1)
  })

for (const q of ruleQuestions)
  test(`${q.name}: the question closes on the answer, not after the rule is read again`, async ({ page }) => {
    await signIn(page)
    const rule = await q.rule(page)
    await go(page, '/admin/rules/' + rule.id)
    const confirm = await q.ask(page)
    const release = await hold(page, (r) => r.request().method() === 'GET' && new URL(r.request().url()).pathname.startsWith('/api/v1/rules'))
    const dialog = page.getByRole('alertdialog')
    await dialog.getByRole('button', { name: confirm, exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('rule-notice')).toHaveText(q.saved)
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
    release()
    await settle(page)
    await expect(page.locator(NOTICES)).toHaveCount(0)
  })

async function giveUp(page: Page, q: Question, press: (dialog: Locator) => Promise<void>) {
  const { confirm, state } = await q.open(page)
  const before = await state()
  const sent = writes(page)
  const dialog = await confirmOffline(page, confirm)
  await press(dialog)
  await expect(dialog).toHaveCount(0)
  await network(page, true)
  await settle(page)
  expect(sent).toEqual([])
  expect(await state()).toEqual(before)
}

// The network returns and Cancel is pressed at once: in the same turn of the page, before anything can have gone out, or
// a few microtasks later, when the request is out. One is a save that was tracked before, one that was not.
for (const q of [questions[0]!, questions[3]!])
  for (const [when, ticks] of [['in the same turn as', 0], ['just after', 5]] as const)
    test(`${q.name}: Cancel ${when} the network returns`, async ({ page }) => {
      // Registered before the app's own listeners, so that it can keep the browser's report from them.
      await page.addInitScript(() => addEventListener('online', (e) => e.isTrusted && sessionStorage.getItem('mute') && e.stopImmediatePropagation()))
      await signIn(page)
      const { confirm, request, state } = await q.open(page)
      const before = await state()
      const sent = writes(page)
      const dialog = await confirmOffline(page, confirm)
      // The answer is held, so that a request that is out can be seen with its question still open.
      let answer = () => {}
      const held = new Promise<void>((resolve) => (answer = resolve))
      await page.route('**/api/v1/**', async (r) => {
        if (r.request().method() !== 'GET') await held
        await r.fallback()
      })
      const cancel = await dialog.getByRole('button', { name: 'Cancel' }).elementHandle()
      // The requests can get through again before the page hears of it.
      await page.evaluate(() => sessionStorage.setItem('mute', '1'))
      await page.context().setOffline(false)
      await settle(page)
      expect(sent).toEqual([])
      await cancel!.evaluate(async (button, ticks) => {
        dispatchEvent(new Event('online'))
        for (let i = 0; i < ticks; i++) await null
        ;(button as HTMLButtonElement).click()
      }, ticks)
      await settle(page)
      if (ticks === 0) {
        await expect(dialog).toHaveCount(0)
        expect(sent).toEqual([])
        expect(await state()).toEqual(before)
      } else {
        expect(sent.filter((r) => request.test(r))).toHaveLength(1)
        await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
        await page.keyboard.press('Escape')
        await expect(dialog).toBeVisible()
        answer()
        await expect(dialog).toHaveCount(0)
        expect(await state()).not.toEqual(before)
      }
    })

test('a second try after a lost answer is closed, not cancelled: the first one is stored, the second never sent', async ({ page }) => {
  await signIn(page)
  const rule = await newRule(page)
  await page.goto(url + '/admin/rules/' + rule.id)
  await page.getByRole('switch', { name: 'Confirming' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  // The change reaches the server and its answer is lost; nor can the page read the rule to see that it was stored.
  await page.route('**/api/v1/rules/' + rule.id, async (r) => {
    if (r.request().method() === 'PATCH') await r.fetch()
    await r.abort()
  })
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'Make it confirming' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Not confirmed:')
  const stored = await getRule(page, rule.id)
  expect(stored.confirming).toBe(true)
  await network(page, false)
  await dialog.getByRole('button', { name: 'Make it confirming' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Not confirmed: an earlier try got no answer.')
  await expect(dialog.getByText(WAITING)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
  const sent = writes(page)
  // The focus is on what was said; Close is the next stop.
  await expect(dialog.getByRole('alert')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await network(page, true)
  await settle(page)
  expect(sent).toEqual([])
  expect(await getRule(page, rule.id)).toEqual(stored)
})

for (const [width, height] of [[1440, 900], [390, 844]] as const)
  test(`the waiting question at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await signIn(page)
    const capture = async (name: string) => {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => {}))))
        const { violations } = await new AxeBuilder({ page }).include('[role=alertdialog]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
        expect.soft(violations.map((v) => v.id), name + ' ' + colorScheme).toEqual([])
        const dir = process.env.CONFIRM_SHOTS_DIR
        if (dir) await page.screenshot({ path: dir + '/' + name + '-' + width + '-' + colorScheme + '.png' })
      }
    }
    const state = await storedKey(page)
    await providerAction(page, 'Clear stored key')
    await confirmOffline(page, 'Clear key')
    await capture('waiting')
    await page.keyboard.press('Escape')
    await network(page, true)

    // An earlier try got no answer: the server never saw it here, which the page cannot know.
    await page.route('**/api/v1/decision-providers/openai', (r) => (r.request().method() === 'PATCH' ? r.abort() : r.fallback()))
    const before = await state()
    await providerAction(page, 'Clear stored key')
    const dialog = page.getByRole('alertdialog')
    await dialog.getByRole('button', { name: 'Clear key' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Not confirmed:')
    await network(page, false)
    await dialog.getByRole('button', { name: 'Clear key' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Not confirmed: an earlier try got no answer.')
    await expect(dialog.getByText(WAITING)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await capture('waiting-after-lost-answer')
    const sent = writes(page)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await network(page, true)
    await settle(page)
    expect(sent).toEqual([])
    expect(await state()).toEqual(before)
  })

test('the Merge merchants form asks before it drops a waiting merge, and nothing is sent', async ({ page }) => {
  await signIn(page)
  const into = await send<{ id: string; version: number }>(page, 'POST', '/api/v1/merchants', { display_name: 'Give up shop' })
  const from = await send<{ id: string }>(page, 'POST', '/api/v1/merchants', { display_name: 'Give up shop two' })
  await page.goto(url + '/merchants/' + into.id)
  await page.getByRole('button', { name: 'Merge another merchant into this one' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Merchant to merge into this one').selectOption(from.id)
  await dialog.getByRole('checkbox').check()
  const sent = writes(page)
  await network(page, false)
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click()
  await expect(dialog.getByText(WAITING)).toBeVisible()
  await page.keyboard.press('Escape')
  const question = page.getByRole('alertdialog', { name: 'Close without saving?' })
  await question.getByRole('button', { name: 'Close without saving' }).click()
  await expect(dialog).toHaveCount(0)
  await network(page, true)
  await settle(page)
  expect(sent).toEqual([])
  expect((await read<{ merged_into: string | null }>(page, '/api/v1/merchants/' + from.id)).merged_into).toBeNull()
})
