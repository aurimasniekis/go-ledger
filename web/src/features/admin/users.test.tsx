import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitClickable } from '@/test/clickable'
import { admin, fail, installApi, ok, renderApp, session, signedIn, token, user as mkUser, vocab } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const choose = async (user: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  const trigger = await screen.findByRole('button', { name: 'Actions for ' + name })
  await waitClickable(trigger)
  await user.click(trigger)
  await user.click(await screen.findByRole('menuitem', { name: action }))
}
const ALICE = mkUser()
const BOB = mkUser({ id: '01JD3Y4C8V9M2Q7W5R6T0XZBOB', username: 'bob', role: 'read-only' })

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('users', () => {
  it('lists users and creates one, field-associating server errors', async () => {
    const user = userEvent.setup()
    let n = 0
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }),
      'POST /api/v1/users': () =>
        ++n === 1
          ? fail(400, 'validation_failed', 'invalid', { field: 'username', errors: [{ field: 'username', message: 'username may not contain upper-case letters' }] })
          : ok(mkUser({ id: 'x', username: 'carol' }), 201),
    })
    renderApp('/settings/users')
    expect(await screen.findByRole('table', { name: 'Users' })).toHaveTextContent('bob')
    await user.click(screen.getByRole('button', { name: 'Add user' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a user' })
    await user.type(within(dlg).getByLabelText('Username'), 'Carol{Enter}')
    expect(await within(dlg).findByText('username may not contain upper-case letters')).toBeInTheDocument()
    expect(within(dlg).getByLabelText('Username')).toBeInvalid()
    await user.clear(within(dlg).getByLabelText('Username'))
    await user.type(within(dlg).getByLabelText('Username'), 'carol')
    await user.selectOptions(within(dlg).getByLabelText('Role'), 'administrator')
    await user.click(within(dlg).getByRole('button', { name: 'Add user' }))
    expect(await screen.findByText(/carol was added/)).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'POST').at(-1)!.body).toEqual({ username: 'carol', role: 'administrator' })
  })

  it('adds a user while the list cannot be read, and the failed panel claims nothing about it', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/users': fail(400, 'list_failed', 'the list could not be read'),
      'POST /api/v1/users': ok(mkUser({ id: 'x', username: 'carol' }), 201),
    })
    renderApp('/settings/users')
    expect(await screen.findByText('Could not load users')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add user' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a user' })
    await user.type(within(dlg).getByLabelText('Username'), 'carol')
    await user.click(within(dlg).getByRole('button', { name: 'Add user' }))
    expect(await screen.findByText(/carol was added/)).toBeInTheDocument()
    expect(await screen.findByText('Could not load users')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('Nothing was changed')
  })

  it('disables a user without a confirmation and offers Undo, which re-enables', async () => {
    const user = userEvent.setup()
    let disabled = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': () => ok({ items: [ALICE, { ...BOB, disabled, version: disabled ? 2 : 1 }], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: (r) => {
        disabled = (r.body as { disabled: boolean }).disabled
        return ok({ ...BOB, disabled, version: disabled ? 2 : 3 })
      },
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Disable')
    const notice = (await screen.findByText(/bob is disabled/)).closest('[role="status"]')
    // The notice can be far above the row, so the focus goes there.
    await waitFor(() => expect(notice).toHaveFocus())
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.headers['If-Match']).toBe('"1"')
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(patch.body).toEqual({ disabled: true })
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    expect(await screen.findByText(/bob is enabled again/)).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PATCH')[1]!.headers['If-Match']).toBe('"2"')
    await waitFor(() => expect(screen.getByText(/bob is enabled again/).closest('[role="status"]')).toHaveFocus())
  })

  it('says so when someone else changed the user first', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 5 } }),
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Disable')
    expect(await screen.findByRole('alert')).toHaveTextContent('changed elsewhere')
    // The message says the list is refreshed, and it is.
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/users')).toHaveLength(2))
  })

  it('hides write actions without users:write', async () => {
    installApi({ ...signedIn(undefined, ['users:read']), 'GET /api/v1/users': ok({ items: [ALICE], next_cursor: null }) })
    renderApp('/settings/users')
    await screen.findByRole('table', { name: 'Users' })
    expect(await screen.findByText('You can read the users but not change them.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add user' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument()
  })

  it('sets a password with the field error tied to the field', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }),
      ['PUT /api/v1/users/' + BOB.id + '/password']: fail(400, 'validation_failed', 'too short', { field: 'password' }),
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Set password')
    const dlg = await screen.findByRole('dialog')
    await user.type(within(dlg).getByLabelText('New password'), 'x{Enter}')
    expect(await within(dlg).findByText('Too short')).toBeInTheDocument()
    expect(within(dlg).getByLabelText('New password')).toBeInvalid()
  })

  it('shows how each user signs in, and that a sign-in was never recorded', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [mkUser({ two_factor_enabled: true, sso_linked: true, last_sign_in_at: '2026-01-02T03:04:00Z' }), { ...BOB, disabled: true, disabled_at: '2026-10-01T10:00:00Z' }], next_cursor: null }),
    })
    renderApp('/settings/users')
    const row = async (name: RegExp) => screen.findByRole('row', { name })
    const alice = await row(/alice/)
    expect(alice).toHaveTextContent('(you)')
    expect(alice).toHaveTextContent(/On.*Linked.*2026-01-02 03:04/)
    const bob = await row(/bob/)
    expect(bob).toHaveTextContent(/Read-only.*Disabled 2026-10-01 10:00/)
    expect(bob).toHaveTextContent(/Off.*Not linked.*Never signed in/)
  })

  const CAROL = mkUser({ id: '01JD3Y4C8V9M2Q7W5R6T0XZCAR', username: 'carol' })
  const LAST = 'the last active administrator cannot be disabled or given another role'

  it('will not offer to disable the only administrator, and says why', async () => {
    const user = userEvent.setup()
    // carol is an administrator too, but disabled, so alice is the only one who counts.
    const calls = installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, BOB, { ...CAROL, disabled: true, disabled_at: '2026-10-01T10:00:00Z' }], next_cursor: null }) })
    renderApp('/settings/users')
    await user.click(await screen.findByRole('button', { name: 'Actions for alice' }))
    const off = await screen.findByRole('menuitem', { name: /Disable/ })
    expect(off).toHaveAttribute('aria-disabled', 'true')
    expect(off).toHaveTextContent('The only enabled administrator. Make someone else one first.')
    await user.click(off)
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
  })

  it('leaves it to the server while the list is not complete, and shows its refusal', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [CAROL, BOB], next_cursor: 'more' }),
      ['PATCH /api/v1/users/' + CAROL.id]: fail(409, 'conflict', LAST),
    })
    renderApp('/settings/users')
    await choose(user, 'carol', 'Disable')
    expect(await screen.findByRole('alert')).toHaveTextContent('carol was not disabled. The last active administrator cannot be disabled or given another role. Make someone else an administrator first.')
  })

  it.each(foreign)('does not say that a user was not disabled after a 404 %s', async (_, reply) => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [CAROL, BOB], next_cursor: 'more' }), ['PATCH /api/v1/users/' + CAROL.id]: reply })
    renderApp('/settings/users')
    await choose(user, 'carol', 'Disable')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Not confirmed that carol was disabled.')
    expect(alert).not.toHaveTextContent('was not disabled')
  })

  it('says that a user was not disabled after Ledger’s own 404', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [CAROL, BOB], next_cursor: 'more' }), ['PATCH /api/v1/users/' + CAROL.id]: fail(404, 'not_found', 'no such user') })
    renderApp('/settings/users')
    await choose(user, 'carol', 'Disable')
    expect(await screen.findByRole('alert')).toHaveTextContent('carol was not disabled.')
  })

  it('shows the refusal of another role for the last administrator in the form', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }), ['PATCH /api/v1/users/' + ALICE.id]: fail(409, 'conflict', LAST) })
    renderApp('/settings/users')
    await choose(user, 'alice', 'Edit')
    const dlg = await screen.findByRole('dialog', { name: 'Edit alice' })
    expect(within(dlg).getByLabelText('Role')).toHaveAccessibleDescription(/only enabled administrator/)
    await user.selectOptions(within(dlg).getByLabelText('Role'), 'read-only')
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Make someone else an administrator first.')
    expect(within(dlg).getByLabelText('Role')).toHaveValue('read-only')
  })

  it('asks before disabling your own account, then signs out', async () => {
    const user = userEvent.setup()
    let out = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/session': () => (out ? fail(401, 'unauthenticated', 'sign in') : ok(session())),
      'GET /api/v1/users': ok({ items: [ALICE, CAROL], next_cursor: null }),
      ['PATCH /api/v1/users/' + ALICE.id]: () => {
        out = true
        return ok({ ...ALICE, disabled: true, version: 2 })
      },
    })
    renderApp('/settings/users')
    await choose(user, 'alice', 'Disable')
    const ask = await screen.findByRole('alertdialog', { name: 'Disable your own account?' })
    expect(ask).toHaveAccessibleDescription(/signed out at once.*API tokens stop working.*Only another administrator/)
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await user.click(within(ask).getByRole('button', { name: 'Disable my account' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ disabled: true })
  })

  it('says why your own account was not disabled, and loads the list again', async () => {
    const user = userEvent.setup()
    let reply = fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 5 } })
    const calls = installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, CAROL], next_cursor: null }), ['GET /api/v1/users/' + ALICE.id]: ok(ALICE), ['PATCH /api/v1/users/' + ALICE.id]: () => reply })
    renderApp('/settings/users')
    await choose(user, 'alice', 'Disable')
    const ask = await screen.findByRole('alertdialog')
    const disable = within(ask).getByRole('button', { name: 'Disable my account' })
    await user.click(disable)
    expect(await within(ask).findByRole('alert')).toHaveTextContent('Not disabled: your account changed since this page was read. It is still enabled. Check it before you try again.')
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/users').length).toBeGreaterThan(1))
    reply = fail(409, 'conflict', LAST)
    await user.click(disable)
    await waitFor(() => expect(within(ask).getByRole('alert')).toHaveTextContent('The last active administrator cannot be disabled or given another role. Make someone else an administrator first.'))
  })

  it('claims nothing about the only administrator from a list that could not be refreshed', async () => {
    const user = userEvent.setup()
    let down = false
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    installApi({ ...signedIn(), 'GET /api/v1/users': () => (down ? fail(503, 'unavailable', 'database is busy') : ok({ items: [ALICE, BOB], next_cursor: null })) })
    renderApp('/settings/users', client)
    await screen.findByRole('table', { name: 'Users' })
    down = true
    await client.invalidateQueries({ queryKey: ['users'] })
    expect(await screen.findByText(/Could not refresh users/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Actions for alice' }))
    expect(await screen.findByRole('menuitem', { name: 'Disable' })).not.toHaveAttribute('aria-disabled')
  })

  it('has your new name in the shell too after you change your own user', async () => {
    const user = userEvent.setup()
    let name = 'Alice'
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': () => ok({ items: [{ ...ALICE, display_name: name }, CAROL], next_cursor: null }),
      ['PATCH /api/v1/users/' + ALICE.id]: (r) => {
        name = (r.body as { display_name: string }).display_name
        return ok({ ...ALICE, display_name: name, version: 2 })
      },
    })
    renderApp('/settings/users')
    await choose(user, 'alice', 'Edit')
    const asked = calls.filter((c) => c.path === '/api/v1/me').length
    await user.type(within(await screen.findByRole('dialog')).getByLabelText('Display name (optional)'), ' B{Enter}')
    expect(await screen.findByText('alice was saved.')).toBeInTheDocument()
    expect(calls.filter((c) => c.path === '/api/v1/me')).toHaveLength(asked + 1)
  })

  it('takes the list away, and says why, once you have given up your own role', async () => {
    const user = userEvent.setup()
    let grants: string[] | undefined
    installApi({
      ...signedIn(),
      'GET /api/v1/me': () => ok(admin(grants)),
      'GET /api/v1/users': () => (grants ? fail(403, 'forbidden', 'missing grant users:read') : ok({ items: [ALICE, CAROL], next_cursor: null })),
      ['PATCH /api/v1/users/' + ALICE.id]: () => {
        grants = ['commitments:read']
        return ok({ ...ALICE, role: 'read-only', version: 2 })
      },
    })
    renderApp('/settings/users')
    await choose(user, 'alice', 'Edit')
    await user.selectOptions(within(await screen.findByRole('dialog')).getByLabelText('Role'), 'read-only')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('alice was saved.')).toBeInTheDocument()
    expect(screen.getByText('You cannot read the users.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText(/You can read the users|Could not (load|refresh)/)).not.toBeInTheDocument()
  })

  it('loads the list, and claims neither grant, when who you are cannot be read', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/me': fail(503, 'unavailable', 'database is busy'), 'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }) })
    renderApp('/settings/users')
    expect(await screen.findByRole('table', { name: 'Users' })).toBeInTheDocument()
    expect(screen.queryByText(/You (cannot|can) read the users/)).not.toBeInTheDocument()
  })

  it.each([
    ['/settings/users', 'You cannot read the users.', '/api/v1/users'],
    ['/settings/api-tokens', 'You cannot read the tokens.', '/api/v1/tokens'],
  ])('says so on %s without the read grant, and asks the server for nothing', async (path, text, list) => {
    const calls = installApi(signedIn(undefined, ['commitments:read']))
    renderApp(path)
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.queryByText(/^You can read/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(calls.some((c) => c.path === list)).toBe(false)
  })

  it.each([
    ['alice', /^Your other sessions are signed out. This one stays\./],
    ['bob', /^Every session of this user is signed out\./],
  ])('says whose sessions a new password for %s ends', async (name, text) => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }) })
    renderApp('/settings/users')
    await choose(user, name, 'Set password')
    expect(await screen.findByRole('dialog', { name: 'Set a password for ' + name })).toHaveAccessibleDescription(text)
  })

  it('does not warn about your own role when it is someone else’s', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, CAROL], next_cursor: null }) })
    renderApp('/settings/users')
    await choose(user, 'carol', 'Edit')
    const dlg = await screen.findByRole('dialog', { name: 'Edit carol' })
    await user.selectOptions(within(dlg).getByLabelText('Role'), 'read-only')
    expect(within(dlg).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('warns that giving up your own administrator role cannot be taken back by you', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, CAROL], next_cursor: null }) })
    renderApp('/settings/users')
    await choose(user, 'alice', 'Edit')
    const dlg = await screen.findByRole('dialog', { name: 'Edit alice' })
    expect(within(dlg).queryByRole('alert')).not.toBeInTheDocument()
    await user.selectOptions(within(dlg).getByLabelText('Role'), 'read-only')
    expect(within(dlg).getByRole('alert')).toHaveTextContent('only another administrator can give the role back')
  })

  it('says that an earlier save was stored when its answer was lost', async () => {
    const user = userEvent.setup()
    let now: ReturnType<typeof mkUser> = BOB
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': () => ok({ items: [ALICE, now], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: (r) => {
        if (r.headers['If-Match'] !== `"${now.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: now.version } })
        now = { ...now, ...(r.body as object), version: now.version + 1 }
        return fail(502, 'bad_gateway', 'bad gateway')
      },
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Edit')
    const dlg = within(await screen.findByRole('dialog', { name: 'Edit bob' }))
    await user.type(dlg.getByLabelText('Display name (optional)'), 'Bobby{Enter}')
    await dlg.findByRole('alert')
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    expect(await dlg.findByText('Your earlier save was stored. There is nothing left to save.')).toBeInTheDocument()
    expect(dlg.queryByText(/changed elsewhere|stale/i)).toBeNull()
    expect(dlg.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2)
    // What is typed after it is sent on the stored version.
    await user.type(dlg.getByLabelText('Display name (optional)'), ' B')
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').at(-1)).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { display_name: 'Bobby B' } }))
  })

  it.each([
    ['put back to what it was', '', null],
    ['typed on', 'Bobby B', 'Bobby B'],
  ])('keeps a display name %s after a lost answer, and saves it on the stored version', async (_what, then, body) => {
    const user = userEvent.setup()
    let now: ReturnType<typeof mkUser> = BOB
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': () => ok({ items: [ALICE, now], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: (r) => {
        if (r.headers['If-Match'] !== `"${now.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: now.version } })
        now = { ...now, ...(r.body as object), version: now.version + 1 }
        return now.version === 2 ? fail(502, 'bad_gateway', 'bad gateway') : ok(now)
      },
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Edit')
    const dlg = within(await screen.findByRole('dialog', { name: 'Edit bob' }))
    const field = () => dlg.getByLabelText('Display name (optional)')
    await user.type(field(), 'Bobby{Enter}')
    await dlg.findByRole('alert')
    await user.clear(field())
    if (then) await user.type(field(), then)
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    expect(await dlg.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    expect(field()).toHaveValue(then)
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(3))
    expect(calls.filter((c) => c.method === 'PATCH').at(-1)).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { display_name: body } })
  })

  it('can still save after two lost answers, the name put back to what it was', async () => {
    const user = userEvent.setup()
    let now: ReturnType<typeof mkUser> = BOB
    let sends = 0
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': () => ok({ items: [ALICE, now], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: (r) => {
        const stale = r.headers['If-Match'] !== `"${now.version}"`
        if (!stale) now = { ...now, ...(r.body as object), version: now.version + 1 }
        return ++sends <= 2 ? fail(502, 'bad_gateway', 'bad gateway') : stale ? fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: now.version } }) : ok(now)
      },
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Edit')
    const dlg = within(await screen.findByRole('dialog', { name: 'Edit bob' }))
    const field = () => dlg.getByLabelText('Display name (optional)')
    const press = () => user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await user.type(field(), 'Bobby{Enter}')
    await dlg.findByRole('alert')
    await user.clear(field())
    await press()
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2))
    await waitFor(() => expect(dlg.getByRole('button', { name: 'Save changes' })).toBeEnabled())
    await press()
    await dlg.findByText(/Your earlier save was stored/)
    await press()
    await waitFor(() => expect(now.display_name).toBeNull())
  })

  it('keeps a role changed on both sides: the other change is shown, yours is offered, and only what you pick is sent', async () => {
    const user = userEvent.setup()
    let now: ReturnType<typeof mkUser> = { ...BOB, display_name: 'Bob' }
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': () => ok({ items: [ALICE, now], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: (r) => {
        if (r.headers['If-Match'] === '"1"') {
          now = { ...now, role: 'administrator', display_name: 'Robert', version: 2 }
          return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 2 } })
        }
        return ok({ ...now, version: 3 })
      },
    })
    renderApp('/settings/users')
    await choose(user, 'bob', 'Edit')
    const dlg = await screen.findByRole('dialog', { name: 'Edit bob' })
    await user.clear(within(dlg).getByLabelText('Display name (optional)'))
    await user.type(within(dlg).getByLabelText('Display name (optional)'), 'Bobby{Enter}')
    // The role nobody touched here follows the server; the name edited on both sides does too, with ours one click away.
    await waitFor(() => expect(within(dlg).getByLabelText('Role')).toHaveValue('administrator'))
    expect(within(dlg).getByLabelText('Display name (optional)')).toHaveValue('Robert')
    expect(dlg).toHaveTextContent('Bobby')
    await user.click(within(dlg).getByRole('button', { name: /Use mine/ }))
    expect(within(dlg).getByLabelText('Display name (optional)')).toHaveValue('Bobby')
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2))
    const second = calls.filter((c) => c.method === 'PATCH')[1]!
    expect(second.headers['If-Match']).toBe('"2"')
    expect(second.body).toEqual({ display_name: 'Bobby' })
  })
})

describe('roles and all tokens', () => {
  it('shows what each role may do in every area, read from the server', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/grants': ok({
        resources: [...vocab.resources, { name: 'exports', description: 'Files made from the ledger', actions: ['read'], admin_only: false }],
        roles: [vocab.roles[0]!, { name: 'read-only', grants: ['commitments:read', 'exports:read'] }],
      }),
    })
    renderApp('/settings/roles')
    const cells = async (name: RegExp) => within(await screen.findByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent)
    expect(await cells(/commitments/)).toEqual(['Read and change', 'Read'])
    expect(await cells(/users/)).toEqual(['Read and change', 'No access'])
    expect(await cells(/audit/)).toEqual(['Read', 'No access'])
    // An area this build has no words for keeps its API name and the server's description.
    expect(await cells(/exports/)).toEqual(['No access', 'Read'])
    expect(screen.getByText('Files made from the ledger')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('lists every token with its owner and revokes through the admin route', async () => {
    const user = userEvent.setup()
    let revoked = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }),
      'GET /api/v1/tokens': (r) => {
        expect(r.query.get('owner_id') ?? '').toBe('')
        return ok({ items: [token({ owner_id: BOB.id, status: revoked ? 'revoked' : 'active' })], next_cursor: null })
      },
      'DELETE /api/v1/tokens/01JD3Y4C8V9M2Q7W5R6T0XZT01': () => {
        revoked = true
        return { status: 204 }
      },
    })
    renderApp('/settings/api-tokens')
    const table = await screen.findByRole('table', { name: 'All API tokens' })
    expect(await within(table).findByText('bob')).toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: /Revoke/ }))
    expect(await screen.findByRole('alertdialog')).toHaveAccessibleDescription(/whoever owns it \(bob\)/)
    await user.click(screen.getByRole('button', { name: 'Revoke token' }))
    expect(await screen.findByText('Revoked')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true)
  })

  it('reads every token without tokens:write, and revokes none', async () => {
    installApi({ ...signedIn(undefined, ['tokens:read']), 'GET /api/v1/tokens': ok({ items: [token()], next_cursor: null }) })
    renderApp('/settings/api-tokens')
    await screen.findByRole('table', { name: 'All API tokens' })
    expect(await screen.findByText('You can read the tokens but not change them.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument()
  })
})
