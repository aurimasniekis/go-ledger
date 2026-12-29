import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { waitClickable } from '@/test/clickable'
import { fail, installApi, ok, renderApp, signedIn, user as listed, type Req } from '@/test/fake-api'
import { merchant } from '@/features/merchants/fixtures'
import { def } from '@/features/organisation/fixtures'

// A save that waits for the network sends what was on the screen at the press, and the fields it took are locked
// meanwhile: these forms close on the answer, so anything typed after the press would be lost.

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
  setCsrfToken(null)
})

const offline = () => act(() => onlineManager.setOnline(false))
const online = () => act(() => onlineManager.setOnline(true))
type User = ReturnType<typeof userEvent.setup>
type Calls = Req[]
const list = (items: unknown[]) => ok({ items, next_cursor: null })
/** Once the network is back: the bodies the form sent. */
async function sent(calls: Calls, method: string, path: string) {
  const of = () => calls.filter((c) => c.method === method && c.path === path)
  expect(of()).toHaveLength(0)
  online()
  await waitFor(() => expect(of().length).toBeGreaterThan(0))
  return of()
}
const action = async (user: User, name: string, item: string) => {
  const trigger = await screen.findByRole('button', { name: 'Actions for ' + name })
  await waitClickable(trigger)
  await user.click(trigger)
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

const BOB = listed({ id: '01JD3Y4C8V9M2Q7W5R6T0XZBOB', username: 'bob', role: 'read-only' })
const users = { ...signedIn(), 'GET /api/v1/users': list([listed(), BOB]) }

describe('a user', () => {
  it('is added with the name and role shown at the press', async () => {
    const user = userEvent.setup()
    const calls = installApi({ ...users, 'POST /api/v1/users': ok(listed({ id: 'x', username: 'carol' }), 201) })
    renderApp('/settings/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dlg = within(await screen.findByRole('dialog', { name: 'Add a user' }))
    await user.type(dlg.getByLabelText('Username'), 'carol')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Add user' }))
    await user.selectOptions(dlg.getByLabelText('Role'), 'administrator')
    await user.type(dlg.getByLabelText('Username'), 'x')
    await user.type(dlg.getByLabelText('Display name (optional)'), 'x')
    expect(dlg.getByLabelText('Role')).toBeDisabled()
    expect((await sent(calls, 'POST', '/api/v1/users'))[0]!.body).toEqual({ username: 'carol', role: 'read-only' })
  })

  it('is changed by what was shown at the press', async () => {
    const user = userEvent.setup()
    const calls = installApi({ ...users, ['PATCH /api/v1/users/' + BOB.id]: ok({ ...BOB, version: 2 }) })
    renderApp('/settings/users')
    await action(user, 'bob', 'Edit')
    const dlg = within(await screen.findByRole('dialog', { name: 'Edit bob' }))
    await user.type(dlg.getByLabelText('Display name (optional)'), 'Bob')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await user.selectOptions(dlg.getByLabelText('Role'), 'administrator')
    expect((await sent(calls, 'PATCH', '/api/v1/users/' + BOB.id))[0]!.body).toEqual({ display_name: 'Bob' })
  })

  it('gets the password that was in the field at the press', async () => {
    const user = userEvent.setup()
    const path = '/api/v1/users/' + BOB.id + '/password'
    const calls = installApi({ ...users, ['PUT ' + path]: ok({ sessions_ended: 0 }) })
    renderApp('/settings/users')
    await action(user, 'bob', 'Set password')
    const dlg = within(await screen.findByRole('dialog', { name: 'Set a password for bob' }))
    await user.type(dlg.getByLabelText('New password'), 'typed before the press')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Set password' }))
    await user.type(dlg.getByLabelText('New password'), ' and after')
    expect((await sent(calls, 'PUT', path))[0]!.body).toEqual({ password: 'typed before the press' })
  })
})

const status = (over = {}) => ({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: false, pending_enrollment_until: null, ...over })

describe('account security', () => {
  it('keeps the own-password form waiting when more is typed, and sends the password once', async () => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(), 'GET /api/v1/auth/two-factor': ok(status()), 'PUT /api/v1/auth/password': ok({ sessions_ended: 0 }) })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: /Change password|Set a password/ }))
    const dlg = within(await screen.findByRole('dialog'))
    await user.type(dlg.getByLabelText('New password'), 'typed before the press')
    await user.type(dlg.getByLabelText('Repeat the new password'), 'typed before the press')
    offline()
    await user.click(dlg.getByRole('button', { name: /password$/ }))
    await user.type(dlg.getByLabelText('New password'), ' and after')
    await user.type(dlg.getByLabelText('Repeat the new password'), ' and after')
    expect(dlg.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    const puts = await sent(calls, 'PUT', '/api/v1/auth/password')
    expect(puts.map((c) => c.body)).toEqual([{ password: 'typed before the press' }])
  })

  it('confirms an authenticator with the code shown at the press', async () => {
    const user = userEvent.setup()
    const path = '/api/v1/auth/two-factor/totp/confirm'
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status()),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'EXAMPLENOTAREALKEY', otpauth_uri: 'otpauth://totp/x', expires_at: '2030-01-01T00:00:00Z' }, 201),
      ['POST ' + path]: ok({ recovery_codes: ['AAAA-BBBB-CCCC-DDDD'], sessions_ended: 0 }),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    const code = await screen.findByLabelText('Code from your authenticator')
    await user.type(code, '111111')
    offline()
    await user.click(screen.getByRole('button', { name: 'Confirm and turn on' }))
    await user.type(code, '{Backspace}{Backspace}22')
    expect((await sent(calls, 'POST', path))[0]!.body).toEqual({ code: '111111' })
  })
})

describe('a bank application', () => {
  it('is added as it was shown at the press, enabled or not', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/bank-applications': list([]),
      'GET /api/v1/bank-connections': list([]),
      'GET /api/v1/settings/deployment': list([]),
      'POST /api/v1/bank-applications': fail(400, 'validation_failed', 'no'),
    })
    renderApp('/settings/bank-applications')
    await user.click((await screen.findAllByRole('button', { name: 'Add application' }))[0]!)
    const dlg = within(await screen.findByRole('dialog', { name: 'Add a bank application' }))
    await user.type(dlg.getByLabelText('Name'), 'second')
    await user.type(dlg.getByLabelText('Application id'), '11111111-2222-3333-4444-555555555555')
    await user.type(dlg.getByLabelText('Private key'), 'not a key')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Add application' }))
    await user.click(dlg.getByRole('checkbox', { name: 'Enabled' }))
    await user.type(dlg.getByLabelText('Private key'), ' changed')
    expect((await sent(calls, 'POST', '/api/v1/bank-applications'))[0]!.body).toMatchObject({ name: 'second', enabled: true, private_key: 'not a key' })
  })
})

describe('a merchant', () => {
  const lidl = merchant('L00', 'Lidl')

  it('is added under the name shown at the press', async () => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(), 'GET /api/v1/merchants': list([]), 'POST /api/v1/merchants': fail(400, 'validation_failed', 'no') })
    renderApp('/merchants')
    await user.click((await screen.findAllByRole('button', { name: 'Add merchant' }))[0]!)
    const dlg = within(await screen.findByRole('dialog'))
    await user.type(dlg.getByLabelText('Display name'), 'Rimi')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Add merchant' }))
    await user.type(dlg.getByLabelText('Display name'), ' and after')
    expect((await sent(calls, 'POST', '/api/v1/merchants'))[0]!.body).toEqual({ display_name: 'Rimi' })
  })

  it('is renamed to what was shown at the press', async () => {
    const user = userEvent.setup()
    const path = '/api/v1/merchants/' + lidl.id
    const calls = installApi({ ...signedIn(), 'GET /api/v1/merchants': list([lidl]), ['GET ' + path]: ok(lidl), ['PATCH ' + path]: ok({ ...lidl, version: 2 }) })
    renderApp('/merchants/' + lidl.id)
    await user.click(await screen.findByRole('button', { name: 'Rename' }))
    const dlg = within(await screen.findByRole('dialog', { name: 'Rename Lidl' }))
    await user.type(dlg.getByLabelText('Display name'), ' Kaunas')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Save name' }))
    await user.type(dlg.getByLabelText('Display name'), ' and after')
    expect((await sent(calls, 'PATCH', path))[0]!.body).toEqual({ display_name: 'Lidl Kaunas' })
  })
})

describe('labels', () => {
  const tax = def('label', 'L00', 'Tax')
  const one = def('label', 'L01', 'Keep one')
  const two = def('label', 'L02', 'Keep two')
  const routes = { ...signedIn(), 'GET /api/v1/labels': list([tax, one, two]) }

  it('adds the name shown at the press', async () => {
    const user = userEvent.setup()
    const calls = installApi({ ...routes, 'POST /api/v1/labels': fail(400, 'validation_failed', 'no') })
    renderApp('/organisation?kind=label')
    await user.click((await screen.findAllByRole('button', { name: 'Add label' }))[0]!)
    const dlg = within(await screen.findByRole('dialog', { name: 'Add a label' }))
    await user.type(dlg.getByLabelText('Name'), 'Home')
    offline()
    await user.click(dlg.getByRole('button', { name: 'Add label' }))
    await user.type(dlg.getByLabelText('Name'), ' and after')
    expect((await sent(calls, 'POST', '/api/v1/labels'))[0]!.body).toMatchObject({ name: 'Home' })
  })

  it('moves the assignments to the replacement shown at the press', async () => {
    const user = userEvent.setup()
    const path = '/api/v1/labels/' + tax.id
    const calls = installApi({
      ...routes,
      ['DELETE ' + path]: (r) => (r.query.has('reassign_to') ? ok({ reassigned: 1 }) : fail(409, 'definition_in_use', 'The label is assigned.')),
    })
    renderApp('/organisation?kind=label')
    await action(user, 'Tax', 'Delete')
    const dlg = within(await screen.findByRole('dialog'))
    await user.click(dlg.getByRole('button', { name: 'Delete Tax' }))
    const to = await dlg.findByLabelText('Move the assignments to')
    await user.selectOptions(to, one.id)
    offline()
    await user.click(dlg.getByRole('button', { name: 'Move assignments and delete' }))
    await user.selectOptions(to, two.id)
    calls.splice(0)
    expect((await sent(calls, 'DELETE', path))[0]!.query.get('reassign_to')).toBe(one.id)
  })
})

describe('the password check', () => {
  it('checks the password that was in the field at the press', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...users,
      'GET /api/v1/auth/methods': ok({ password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: null } }),
      'POST /api/v1/users': fail(403, 'reauthentication_required', 'Confirm your password.'),
      'POST /api/v1/auth/reauthenticate': fail(401, 'invalid_credentials', 'no'),
    })
    renderApp('/settings/users')
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Add a user' }))
    await user.type(sheet.getByLabelText('Username'), 'carol')
    await user.click(sheet.getByRole('button', { name: 'Add user' }))
    const check = within(await screen.findByRole('dialog', { name: /Confirm your password/ }))
    await user.type(await check.findByLabelText('Password'), 'typed before the press')
    offline()
    await user.click(check.getByRole('button', { name: 'Confirm' }))
    await user.type(check.getByLabelText('Password'), ' and after')
    expect((await sent(calls, 'POST', '/api/v1/auth/reauthenticate'))[0]!.body).toEqual({ password: 'typed before the press' })
  })
})
