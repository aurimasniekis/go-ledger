import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectTextScales, reflowSetUp } from './reflow'
import { checkScreens, type Screen } from './settings-screens'

// Users, Roles, API tokens, Security and Sessions (S10c, ADR-0110) in a real browser against the embedded UI, with the API
// stubbed in the browser and the clock fixed: every screen with its read-only state, its menus, sheets and questions, axe,
// and reflow at 320 px with 200 % text. ADMIN_SHOTS_DIR, when set, receives screenshots for reviewers.
const now = '2026-12-21T18:10:00Z'
type G = Record<string, unknown>
const body = (json: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(json) })
const list = (items: unknown[]) => body({ items, next_cursor: null })

const NAMES = ['audit', 'banking', 'commitments', 'connections', 'decisions', 'integrations', 'merchants', 'organisation', 'rates', 'rules', 'settings', 'tokens', 'users']
const RESOURCES = NAMES.map((name) => ({ name, description: 'The ' + name + ' area', actions: name === 'audit' || name === 'banking' ? ['read'] : ['read', 'write'], admin_only: name !== 'commitments' && name !== 'organisation' }))
const ADMIN = RESOURCES.flatMap((r) => r.actions.map((a) => r.name + ':' + a))
const READER = ['commitments:read', 'organisation:read']
const ROLES = [{ name: 'administrator', grants: ADMIN }, { name: 'read-only', grants: READER }]

const user = (id: string, username: string, over: G = {}): G => ({
  id, username, display_name: null, role: 'read-only', disabled: false, disabled_at: null, version: 1, created_at: now, updated_at: now,
  two_factor_enabled: false, sso_linked: false, last_sign_in_at: null, password_changed_at: null, ...over,
})
const USERS = [
  user('u1', 'alice', { display_name: 'Alice Example', role: 'administrator', two_factor_enabled: true, sso_linked: true, last_sign_in_at: '2026-12-21T16:52:00Z' }),
  user('u2', 'bob', { display_name: 'Bob Example', last_sign_in_at: '2026-12-18T07:31:00Z' }),
  user('u3', 'carol'),
  user('u4', 'dave', { display_name: 'Dave Example', role: 'administrator', two_factor_enabled: true, last_sign_in_at: '2026-09-02T19:20:00Z', disabled: true, disabled_at: '2026-10-01T08:00:00Z' }),
]
const token = (id: string, name: string, owner_id: string, hint: string, over: G = {}): G => ({ id, name, owner_id, hint, root: false, grants: [], status: 'active', created_at: now, expires_at: null, last_used_at: null, revoked_at: null, ...over })
const TOKENS = [
  token('t1', 'Terraform', 'u1', 'ldgr_AbCd…wXyZ', { grants: ['commitments:write', 'organisation:write', 'rules:write', 'settings:read', 'users:read'], expires_at: '2027-03-01T00:00:00Z', last_used_at: '2026-12-21T17:05:00Z' }),
  token('t2', 'Home dashboard', 'u2', 'ldgr_EfGh…sTuV', { grants: ['commitments:read'], last_used_at: '2026-12-21T18:01:00Z' }),
  token('t3', 'Recovery', 'u1', 'ldgr_IjKl…oPqR', { root: true }),
  token('t4', 'Old script', 'u1', 'ldgr_MnOp…kLmN', { grants: ['connections:read', 'rates:read'], status: 'expired', expires_at: '2026-11-30T00:00:00Z', last_used_at: '2026-11-29T22:14:00Z' }),
  token('t5', 'Laptop test', 'u4', 'ldgr_QrSt…gHiJ', { grants: ['commitments:read', 'organisation:read'], status: 'revoked', revoked_at: '2026-10-01T08:02:00Z', last_used_at: '2026-09-02T19:44:00Z' }),
]
const session = (id: string, over: G = {}): G => ({ id, current: false, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: '', address: '', ...over })
const SESSIONS = [
  session('s2', { user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1', address: '198.51.100.24', created_at: '2026-12-21T12:05:00Z', last_seen_at: '2026-12-21T17:58:00Z', idle_expires_at: '2026-12-21T18:28:00Z', expires_at: '2026-12-22T00:05:00Z' }),
  session('s1', { current: true, user_agent: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', address: '192.0.2.10', created_at: '2026-12-21T16:52:00Z', idle_expires_at: '2026-12-21T18:40:00Z', expires_at: '2026-12-22T04:52:00Z' }),
  session('s3', { created_at: '2026-12-21T09:40:00Z', last_seen_at: '2026-12-21T17:49:00Z', idle_expires_at: '2026-12-21T18:19:00Z', expires_at: '2026-12-21T21:40:00Z' }),
]
const THIS = SESSIONS.filter((s) => s.current)
const TWO_FACTOR = { enabled: true, method: 'totp', enabled_at: '2026-11-04T09:12:00Z', recovery_codes_remaining: 7, required: false, pending_enrollment_until: null }
const LINK = { configured: true, linked: true, provider: 'Example ID', subject: 'x', email: 'alice@example.com', created_at: '2026-11-04T09:20:00Z', last_used_at: null }
// Plainly not a secret: neither a token nor a key that would work anywhere.
const FAKE_TOKEN = 'ldgr_EXAMPLE-NOT-A-REAL-TOKEN'

interface Over { grants?: string[]; me?: G; sessions?: G[]; tokens?: G[]; twoFactor?: G; link?: G; users?: G[]; confined?: boolean }
/** The page with its API stubbed; the writes of the test are added by the test itself. */
async function visit(page: Page, path: string, o: Over = {}) {
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: !o.confined, required: !!o.confined, enrollment_required: !!o.confined }, session: SESSIONS[1] })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', username: 'alice', display_name: 'Alice Example', password_changed_at: '2026-11-21T10:00:00Z', grants: o.grants ?? ADMIN, ...o.me })))
  await page.route('**/api/v1/grants', (r) => r.fulfill(body({ resources: RESOURCES, roles: ROLES })))
  await page.route('**/api/v1/users*', (r) => r.fulfill(list(o.users ?? USERS)))
  await page.route('**/api/v1/tokens*', (r) => r.fulfill(body({ items: o.tokens ?? TOKENS, next_cursor: 'more' })))
  await page.route('**/api/v1/auth/tokens*', (r) => r.fulfill(list(o.tokens ?? TOKENS.filter((t) => t.owner_id === 'u1'))))
  await page.route('**/api/v1/auth/sessions', (r) => r.fulfill(list(o.sessions ?? SESSIONS)))
  await page.route('**/api/v1/auth/two-factor', (r) => r.fulfill(body({ ...TWO_FACTOR, ...o.twoFactor })))
  await page.route('**/api/v1/auth/oidc/link', (r) => r.fulfill(body({ ...LINK, ...o.link })))
  await page.route('**/api/v1/auth/methods', (r) => r.fulfill(body({ password: { enabled: true }, oidc: { enabled: true, display_name: 'Example ID' } })))
  await page.goto(path)
}
const at = (path: string, o?: Over, act?: (p: Page) => Promise<unknown>) => async (page: Page) => {
  await visit(page, path, o)
  await expect(path === '/account/security' ? page.getByRole('heading', { level: 2 }).last() : page.locator('[data-record]').first()).toBeVisible()
  if (path === '/account/security') await expect(page.getByText(/^Loading/)).toHaveCount(0)
  await act?.(page)
}
const press = (name: string, title: string, role: 'dialog' | 'alertdialog' = 'dialog') => async (p: Page) => {
  await p.getByRole('button', { name, exact: true }).click()
  await expect(p.getByRole(role, { name: title })).toBeVisible()
}
const choose = (who: string, what: string, title: string, role: 'dialog' | 'alertdialog' = 'dialog') => async (p: Page) => {
  await p.getByRole('button', { name: 'Actions for ' + who }).click()
  await p.getByRole('menuitem', { name: what }).click()
  await expect(p.getByRole(role, { name: title })).toBeVisible()
}
const menuOf = (who: string) => async (p: Page) => {
  await p.getByRole('button', { name: 'Actions for ' + who }).click()
  await expect(p.getByRole('menu')).toBeVisible()
}
const enrol = async (p: Page) => {
  await p.route('**/api/v1/auth/two-factor/totp', (r) => r.fulfill(body({ secret: 'EXAMPLENOTAREALKEY', otpauth_uri: 'otpauth://totp/Ledger:alice?secret=EXAMPLENOTAREALKEY', expires_at: '2026-12-21T18:20:00Z' }, 201)))
  await press('Replace authenticator', 'Replace authenticator')(p)
  await p.getByRole('button', { name: 'Start' }).click()
  await expect(p.getByLabel('Setup key')).toBeVisible()
}
const SCREENS: Screen[] = [
  { name: 'users', open: at('/admin/users') },
  { name: 'users-readonly', open: at('/admin/users', { grants: ['users:read'] }) },
  { name: 'users-menu', over: 'menu', open: at('/admin/users', {}, menuOf('bob')) },
  { name: 'users-menu-only-admin', over: 'menu', open: at('/admin/users', {}, menuOf('alice')) },
  { name: 'users-disable-own', over: 'alertdialog', open: at('/admin/users', { users: [USERS[0]!, { ...USERS[3]!, disabled: false, disabled_at: null }] }, choose('alice', 'Disable', 'Disable your own account?', 'alertdialog')) },
  { name: 'sheet-user', sheet: true, open: at('/admin/users', {}, choose('bob', 'Edit', 'Edit bob')) },
  { name: 'sheet-user-add', sheet: true, open: at('/admin/users', {}, press('Add user', 'Add a user')) },
  { name: 'sheet-user-password', sheet: true, open: at('/admin/users', {}, choose('bob', 'Set password', 'Set a password for bob')) },
  { name: 'roles', open: at('/admin/roles') },
  { name: 'tokens-all', open: at('/admin/tokens') },
  { name: 'tokens-all-readonly', open: at('/admin/tokens', { grants: ['tokens:read', 'users:read'] }) },
  { name: 'tokens-yours', open: at('/account/tokens') },
  { name: 'sheet-token', sheet: true, open: at('/account/tokens', {}, press('Create token', 'Create a token')) },
  { name: 'sheet-token-reader', sheet: true, open: at('/account/tokens', { grants: READER }, press('Create token', 'Create a token')) },
  { name: 'tokens-revoke', over: 'alertdialog', open: at('/account/tokens', {}, press('Revoke token Terraform', 'Revoke “Terraform”?', 'alertdialog')) },
  { name: 'security', open: at('/account/security') },
  { name: 'security-off', open: at('/account/security', { me: { password_changed_at: null }, twoFactor: { enabled: false, method: null, enabled_at: null } }) },
  { name: 'security-required', open: at('/account/security', { twoFactor: { required: true }, link: { linked: false } }) },
  { name: 'security-confined', open: at('/account/security', { confined: true, twoFactor: { enabled: false, required: true } }) },
  { name: 'sheet-password', sheet: true, open: at('/account/security', {}, press('Change password', 'Change password')) },
  { name: 'sheet-authenticator', sheet: true, open: at('/account/security', {}, enrol) },
  { name: 'security-turn-off', over: 'alertdialog', open: at('/account/security', {}, press('Turn off two-factor', 'Turn off two-factor authentication?', 'alertdialog')) },
  { name: 'sessions', open: at('/account/sessions') },
  { name: 'sessions-reader', open: at('/account/sessions', { grants: READER, me: { role: 'read-only' } }) },
  { name: 'sessions-one', open: at('/account/sessions', { sessions: THIS }) },
  { name: 'sessions-confirm', over: 'alertdialog', open: at('/account/sessions', {}, press('End all other sessions', 'End all other sessions?', 'alertdialog')) },
]
checkScreens(SCREENS, 'ADMIN_SHOTS_DIR')

for (const [who, grants] of [['an administrator', ADMIN], ['a read-only user', READER]] as const)
  test(`${who} ends all other sessions after a question that says API tokens stay`, async ({ page }) => {
    let ended = false
    await visit(page, '/account/sessions', { grants: [...grants] })
    await page.route('**/api/v1/auth/sessions', (r) => r.fulfill(list(ended ? THIS : SESSIONS)))
    await page.route('**/api/v1/auth/sessions/end-others', (r) => {
      ended = true
      return r.fulfill(body({ sessions_ended: 2 }))
    })
    await expect(page.locator('[data-record]')).toHaveCount(3)
    await press('End all other sessions', 'End all other sessions?', 'alertdialog')(page)
    await expect(page.getByRole('alertdialog')).toContainText('Your API tokens are not sessions: they keep working until you revoke them.')
    expect(ended).toBe(false)
    await page.getByRole('button', { name: 'End other sessions' }).click()
    await expect(page.getByText('2 other sessions were ended.')).toBeVisible()
    await expect(page.locator('[data-record]')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'End all other sessions' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Sessions' })).toBeFocused()
  })

test('a new token is shown once: not after Done, not in the address, not in the browser\'s storage', async ({ page }) => {
  await visit(page, '/account/tokens')
  await page.route('**/api/v1/auth/tokens', (r) => (r.request().method() === 'POST' ? r.fulfill(body({ secret: FAKE_TOKEN, token: { ...TOKENS[0], id: 'new', name: 'Script' }, warning: null }, 201)) : r.fulfill(list(TOKENS))))
  const logged: string[] = []
  page.on('console', (m) => logged.push(m.text()))
  await press('Create token', 'Create a token')(page)
  const sheet = page.getByRole('dialog', { name: 'Create a token' })
  await expect(sheet.getByLabel('Name')).toBeFocused()
  await sheet.getByLabel('Name').fill('Script')
  await sheet.getByRole('checkbox', { name: 'Read Commitments' }).check()
  await sheet.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByText(FAKE_TOKEN)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(FAKE_TOKEN)).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText(FAKE_TOKEN)).toHaveCount(0)
  const kept = await page.evaluate(() => JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }, history.state, document.documentElement.outerHTML]))
  expect(kept).not.toContain(FAKE_TOKEN)
  expect(logged.join('\n')).not.toContain(FAKE_TOKEN)
  await expect(page.getByRole('button', { name: 'Create token' })).toBeFocused()
})

test('the only enabled administrator cannot be disabled here, and the reason is reached by keyboard', async ({ page }) => {
  await at('/admin/users', {}, menuOf('alice'))(page)
  await page.keyboard.press('End')
  const off = page.getByRole('menuitem', { name: /Disable/ })
  await expect(off).toBeFocused()
  await expect(off).toHaveAttribute('aria-disabled', 'true')
  await expect(off).toContainText('The only enabled administrator. Make someone else one first.')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
})

test('disabling a user acts at once and Undo takes it back', async ({ page }) => {
  await at('/admin/users')(page)
  let bob = USERS[1]!
  const sent: unknown[] = []
  await page.route('**/api/v1/users*', (r) => r.fulfill(list([USERS[0], bob])))
  await page.route('**/api/v1/users/u2', (r) => {
    sent.push(r.request().postDataJSON())
    bob = { ...bob, ...(r.request().postDataJSON() as G), version: (bob.version as number) + 1 }
    bob.disabled_at = bob.disabled ? now : null
    return r.fulfill(body(bob))
  })
  await menuOf('bob')(page)
  await page.getByRole('menuitem', { name: 'Disable' }).click()
  await expect(page.getByText('bob is disabled; their sessions and tokens stopped working.')).toBeVisible()
  await expect(page.getByRole('row', { name: /bob/ })).toContainText('Disabled 2026-12-21 18:10')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('bob is enabled again.')).toBeVisible()
  expect(sent).toEqual([{ disabled: true }, { disabled: false }])
  await expect(page.getByRole('button', { name: 'Actions for bob' })).toBeFocused()
})

test('without the write grant there is nothing that writes', async ({ page }) => {
  await at('/admin/users', { grants: ['users:read', 'tokens:read'] })(page)
  await expect(page.getByText('You can read the users but not change them.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Add user|Actions for/ })).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'All API tokens' }).click()
  await expect(page.getByText('You can read the tokens but not change them.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Revoke/ })).toHaveCount(0)
})

// expectWholeWords skips dates and code, so their breaks are checked here: a date stays whole, a grant breaks after its colon.
test('at 320 px with 200 % text no date breaks inside, and a grant only after its colon', async ({ page }) => {
  await reflowSetUp(page, 'light')
  for (const path of ['/admin/users', '/account/security', '/account/sessions', '/admin/tokens']) {
    await at(path)(page)
    const broken = await page.locator('main').evaluate((main) => {
      const out: string[] = []
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.parentElement!.checkVisibility()) continue
        const grant = n.parentElement!.closest('[data-chip].font-mono')
        for (const m of (n.textContent ?? '').matchAll(grant ? /[a-z]+/g : /\d{4}-\d{2}-\d{2}/g)) {
          const range = document.createRange()
          range.setStart(n, m.index)
          range.setEnd(n, m.index + m[0].length)
          if (new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top))).size > 1) out.push(m[0])
        }
      }
      return out
    })
    expect(broken, path).toEqual([])
    await page.unrouteAll()
  }
})

for (const path of ['/admin/users', '/admin/roles', '/account/tokens', '/account/security', '/account/sessions'])
  test(path + ': the text doubles with the browser\'s text size', async ({ page }) => {
    await at(path)(page)
    await expectTextScales(page, path)
  })
