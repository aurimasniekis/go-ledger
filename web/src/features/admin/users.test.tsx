import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitClickable } from '@/test/clickable'
import { fail, installApi, ok, renderApp, session, signedIn, token, user as mkUser, vocab } from '@/test/fake-api'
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
    renderApp('/admin/users')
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
    renderApp('/admin/users')
    await choose(user, 'bob', 'Disable')
    expect(await screen.findByText(/bob is disabled/)).toBeInTheDocument()
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.headers['If-Match']).toBe('"1"')
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(patch.body).toEqual({ disabled: true })
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    expect(await screen.findByText(/bob is enabled again/)).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PATCH')[1]!.headers['If-Match']).toBe('"2"')
  })

  it('says so when someone else changed the user first', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }),
      ['PATCH /api/v1/users/' + BOB.id]: fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 5 } }),
    })
    renderApp('/admin/users')
    await choose(user, 'bob', 'Disable')
    expect(await screen.findByRole('alert')).toHaveTextContent('changed elsewhere')
  })

  it('hides write actions without users:write', async () => {
    installApi({ ...signedIn(undefined, ['users:read']), 'GET /api/v1/users': ok({ items: [ALICE], next_cursor: null }) })
    renderApp('/admin/users')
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
    renderApp('/admin/users')
    await choose(user, 'bob', 'Set password')
    const dlg = await screen.findByRole('dialog')
    await user.type(within(dlg).getByLabelText('New password'), 'x{Enter}')
    expect(await within(dlg).findByText('too short')).toBeInTheDocument()
    expect(within(dlg).getByLabelText('New password')).toBeInvalid()
  })

  it('shows how each user signs in, and that a sign-in was never recorded', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/users': ok({ items: [mkUser({ two_factor_enabled: true, sso_linked: true, last_sign_in_at: '2026-01-02T03:04:00Z' }), { ...BOB, disabled: true, disabled_at: '2026-10-01T10:00:00Z' }], next_cursor: null }),
    })
    renderApp('/admin/users')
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
    renderApp('/admin/users')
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
    renderApp('/admin/users')
    await choose(user, 'carol', 'Disable')
    expect(await screen.findByRole('alert')).toHaveTextContent('carol was not disabled. The last active administrator cannot be disabled or given another role. Make someone else an administrator first.')
  })

  it('shows the refusal of another role for the last administrator in the form', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, BOB], next_cursor: null }), ['PATCH /api/v1/users/' + ALICE.id]: fail(409, 'conflict', LAST) })
    renderApp('/admin/users')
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
    renderApp('/admin/users')
    await choose(user, 'alice', 'Disable')
    const ask = await screen.findByRole('alertdialog', { name: 'Disable your own account?' })
    expect(ask).toHaveAccessibleDescription(/signed out at once.*API tokens stop working.*Only another administrator/)
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await user.click(within(ask).getByRole('button', { name: 'Disable my account' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ disabled: true })
  })

  it('warns that giving up your own administrator role cannot be taken back by you', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/users': ok({ items: [ALICE, CAROL], next_cursor: null }) })
    renderApp('/admin/users')
    await choose(user, 'alice', 'Edit')
    const dlg = await screen.findByRole('dialog', { name: 'Edit alice' })
    expect(within(dlg).queryByRole('alert')).not.toBeInTheDocument()
    await user.selectOptions(within(dlg).getByLabelText('Role'), 'read-only')
    expect(within(dlg).getByRole('alert')).toHaveTextContent('only another administrator can give the role back')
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
    renderApp('/admin/users')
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
    renderApp('/admin/roles')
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
    renderApp('/admin/tokens')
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
    renderApp('/admin/tokens')
    await screen.findByRole('table', { name: 'All API tokens' })
    expect(await screen.findByText('You can read the tokens but not change them.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument()
  })
})
