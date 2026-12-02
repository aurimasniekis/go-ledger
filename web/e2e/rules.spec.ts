import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// The matching rules screens (X2c) in a real browser against the embedded UI, with the API stubbed in the browser:
// create with a compile error at line and column, a confirmed sensitive change, a dry run, archive and unarchive, a
// version conflict that keeps the edits, and no sideways scrolling at 390 px. RULES_SHOTS_DIR, when set, receives screenshots.
// S9 (spec v2 6.9, v1 4.14, ADR-0104): the card with its table and phone feed, the two-column form, the collapsible sample
// pair, axe in both themes; ORGANISE_SHOTS_DIR receives the S9 captures.
const now = '2026-11-21T10:00:00Z'
// An administrator holds every Organise grant, so the area's pages row shows as it does for a real administrator.
const FULL_GRANTS = ['commitments:read', 'organisation:read', 'organisation:write', 'merchants:read', 'merchants:write', 'rules:read', 'rules:write']

type Rule = { id: string; name: string; expression: string; purpose: 'matching'; confirming: boolean; priority: number; enabled: boolean; archived: boolean; archived_at: string | null; version: number; created_at: string; updated_at: string }
const mk = (over: Partial<Rule>): Rule => ({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR01', name: 'Streaming', expression: "lowercase(tx.description) contains 'netflix'", purpose: 'matching', confirming: false, priority: 100, enabled: true, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now, ...over })

async function stub(page: Page) {
  const body = (json: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(json) })
  const rules: Rule[] = [mk({}), mk({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR02', name: 'Energy', expression: "tx.description matches '^ENERGY'", priority: 10 })]
  let seq = 3
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: FULL_GRANTS })))
  await page.route('**/api/v1/payment-matching/runs/latest', (r) =>
    r.fulfill(body({ ran: true, at: now, run: { candidates: 4, confirmed: 1, suggested: 2, dropped: 0, skipped: 0, rules_incomplete: false, rules_incomplete_reasons: [] } })))
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({ month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: now, occurrences_changed_at: null, bank: { available: false, note: '' } } })))
  const compileError = (expr: string) => (/==\s*$/.test(expr) ? { errors: [{ field: 'expression', message: 'unexpected token EOF (line 1, column 12)' }] } : /len\(/.test(expr) ? { errors: [{ field: 'expression', message: 'function len is not allowed (line 1, column 1)' }] } : null)
  const invalid = (e: { errors: { field: string; message: string }[] }) => body({ code: 'validation_failed', message: 'invalid', request_id: 'r', ...e }, 400)
  await page.route('**/api/v1/rules/evaluate', (r) => {
    const doc = r.request().postDataJSON()
    const ce = compileError(doc.expression)
    return r.fulfill(ce ? invalid(ce) : body({ matched: /netflix/i.test(doc.transaction.description), error: null }))
  })
  await page.route(/\/api\/v1\/rules(\?.*)?$/, (r) => {
    if (r.request().method() === 'POST') {
      const doc = r.request().postDataJSON()
      const ce = compileError(doc.expression)
      if (ce) return r.fulfill(invalid(ce))
      const n = mk({ ...doc, id: '01JD3Y4C8V9M2Q7W5R6T0XZR0' + seq++ })
      rules.push(n)
      return r.fulfill(body(n, 201))
    }
    const archived = new URL(r.request().url()).searchParams.get('archived')
    return r.fulfill(body({ items: rules.filter((x) => archived === null || String(x.archived) === archived), next_cursor: null }))
  })
  await page.route(/\/api\/v1\/rules\/[0-9A-Z]{26}(\/archive|\/unarchive)?$/, (r) => {
    const url = r.request().url()
    const id = /rules\/([0-9A-Z]{26})/.exec(url)![1]
    const cur = rules.find((x) => x.id === id)!
    const ifMatch = Number((r.request().headers()['if-match'] ?? '').replace(/"/g, ''))
    const m = r.request().method()
    if (m === 'GET') return r.fulfill(body(cur))
    if (ifMatch !== cur.version) return r.fulfill(body({ code: 'version_conflict', message: 'stale', request_id: 'r', reconciliation: { current_version: cur.version, current: cur } }, 409))
    if (m === 'DELETE') {
      rules.splice(rules.indexOf(cur), 1)
      return r.fulfill({ status: 204 })
    }
    if (url.endsWith('/archive')) Object.assign(cur, { archived: true, archived_at: now, version: cur.version + 1 })
    else if (url.endsWith('/unarchive')) Object.assign(cur, { archived: false, archived_at: null, version: cur.version + 1 })
    else Object.assign(cur, r.request().postDataJSON(), { version: cur.version + 1 })
    return r.fulfill(body(cur))
  })
  return rules
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.RULES_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
}

test('create with a compile error at its line and column, a confirmed sensitive change, a dry run, and archive', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stub(page)
  await page.route('**/api/v1/me', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'rules:read', 'rules:write'] }) }))
  await page.goto('/month')
  // Matching rules is the only Organise page these grants allow, so Organise in the rail leads straight to it.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Organise' }).click()
  await expect(page).toHaveURL(/\/admin\/rules$/)
  const items = page.getByRole('table', { name: /^Matching rules/ }).getByRole('row')
  await expect(items.nth(1)).toContainText('Energy')
  await expect(items.nth(1)).toContainText('10')
  await shot(page, 'rules-list')

  await page.getByRole('link', { name: 'New rule' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Phone')
  await page.getByLabel('Expression').fill('tx.status ==')
  await page.getByRole('button', { name: 'Create rule' }).click()
  await expect(page.getByText('unexpected token EOF (line 1, column 12)')).toBeVisible()
  await page.getByRole('button', { name: 'Go to line 1, column 12' }).click()
  await expect(page.getByLabel('Expression')).toBeFocused()
  await shot(page, 'rules-compile-error')
  await page.getByLabel('Expression').fill("tx.description contains 'phone'")
  await page.getByRole('button', { name: 'Create rule' }).click()
  await expect(page.getByRole('heading', { level: 1, name: /Phone/ })).toBeVisible()
  await expect(page.getByTestId('rule-notice')).toContainText('The rule was created.')

  // Confirming is sensitive: the dialog explains it and nothing is sent before it is accepted.
  await page.getByLabel(/^Confirming/).check()
  await expect(page.getByText(/This change is sensitive/)).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const dlg = page.getByRole('alertdialog')
  await expect(dlg).toContainText('A description is never proof of a payment')
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeFocused()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Make it confirming' }).click()
  await expect(page.getByTestId('rule-notice')).toContainText('Saved. The rule is at version 2.')

  // Dry run on the unsaved expression, in its collapsible section.
  await page.getByText('Try it on a sample pair').click()
  await page.getByLabel('Description', { exact: true }).fill('NETFLIX.COM')
  await page.getByLabel('Expression').fill("lowercase(tx.description) contains 'netflix'")
  await page.getByRole('button', { name: 'Run on this pair' }).click()
  await expect(page.getByTestId('dry-run-result')).toContainText('This rule would suggest this pair.')
  await page.getByLabel('Expression').fill('len(tx.description) > 3')
  await page.getByRole('button', { name: 'Run on this pair' }).click()
  await expect(page.getByText('function len is not allowed (line 1, column 1)')).toBeVisible()
  await shot(page, 'rules-dry-run')
  await page.getByLabel('Expression').fill("tx.description contains 'phone'")

  await page.getByRole('button', { name: 'Archive' }).click()
  await expect(page.getByTestId('rule-notice')).toContainText('no longer evaluated')
  // The rule is confirming, so unarchiving it asks first.
  await page.getByRole('button', { name: 'Unarchive' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Unarchive the rule' }).click()
  await expect(page.getByTestId('rule-notice')).toContainText('active again')
})

test('a change made elsewhere keeps the edits and offers the current version', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const rules = await stub(page)
  await page.goto('/admin/rules/01JD3Y4C8V9M2Q7W5R6T0XZR01')
  await page.getByLabel('Name', { exact: true }).fill('My edit')
  Object.assign(rules[0]!, { name: 'Renamed elsewhere', version: 2 })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByTestId('conflict')).toContainText('now at version 2')
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('My edit')
  await page.getByRole('button', { name: /Load the current version/ }).click()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Renamed elsewhere')
})

for (const width of [390, 320]) {
test(`at ${width} px nothing scrolls sideways`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  await stub(page)
  for (const path of ['/admin/rules', '/admin/rules/new', '/admin/rules/01JD3Y4C8V9M2Q7W5R6T0XZR01']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByTestId('rules-table').or(page.getByTestId('rules-feed')).or(page.getByLabel('Expression'))).toBeVisible()
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
    expect(scroll, 'no horizontal scrolling on ' + path).toBeLessThanOrEqual(client)
    await shot(page, `rules-mobile-${width}-` + (path.endsWith('/new') ? 'new' : path.length > 12 ? 'edit' : 'list'))
  }
})
}

// 320 px with 200% text, both themes: the list, the new-rule form and a rule's page (its identifier and the compile check).
for (const theme of reflowThemes) {
  test('at 320 px with 200% text nothing scrolls sideways, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    for (const path of ['/admin/rules', '/admin/rules/new', '/admin/rules/01JD3Y4C8V9M2Q7W5R6T0XZR01']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.getByTestId('rules-table').or(page.getByTestId('rules-feed')).or(page.getByLabel('Expression'))).toBeVisible()
      await expectNoSideways(page, path)
      await s9shot(page, 'rules' + path.slice(12).replace(/\//g, '-').replace(/-0.*$/, '-edit') + '-320-200pct-' + theme, true)
    }
  })
}

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const s9shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.ORGANISE_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
}

// The list, a new rule and a rule's page (with the sample pair open) at 1440x900 and 390x844 in both themes: axe clean.
for (const theme of ['light', 'dark'] as const) {
  for (const vp of [{ width: 1440, height: 900, scale: 1 }, { width: 390, height: 844, scale: 2 }]) {
    test.describe(vp.width + 'x' + vp.height + ', ' + theme, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale })
      test('list, new and edit: axe clean, nothing sideways', async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await stub(page)
        // The last run stopped at its time limit: the page shows its integrity notice (stale tone, with an icon).
        await page.route('**/api/v1/payment-matching/runs/latest', (r) =>
          r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ran: true, at: now, run: { candidates: 4, confirmed: 1, suggested: 2, dropped: 0, skipped: 0, rules_incomplete: true, rules_incomplete_reasons: ['time_limit'] } }) }))
        await page.goto('/admin/rules')
        await expect(page.getByText('A rule only suggests; it never relaxes a safeguard.').first()).toBeVisible()
        await expect(page.getByTestId('rules-incomplete')).toHaveAttribute('data-tone', 'stale')
        await expect(page.getByTestId('rules-table').or(page.getByTestId('rules-feed'))).toContainText('Energy')
        await axe(page, 'rules ' + vp.width + ' ' + theme)
        await s9shot(page, 'rules-' + vp.width + '-' + theme)
        for (const [path, name] of [['/admin/rules/new', 'rule-new'], ['/admin/rules/01JD3Y4C8V9M2Q7W5R6T0XZR01', 'rule-edit']] as const) {
          await page.goto(path)
          await expect(page.getByLabel('Expression')).toBeVisible()
          await page.getByText('Try it on a sample pair').click()
          await expect(page.getByLabel('Description', { exact: true })).toBeVisible()
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          expect(overflow, path).toBeLessThanOrEqual(0)
          await axe(page, name + ' ' + vp.width + ' ' + theme)
          await s9shot(page, name + '-' + vp.width + '-' + theme)
          if (name === 'rule-edit') await s9shot(page, name + '-' + vp.width + '-full-' + theme, true)
        }
      })
    })
  }
}
