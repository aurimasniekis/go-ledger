import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiFetch } from '@/lib/api'
import { ReauthProvider } from '@/features/auth/reauth'
import { leavingAsTold, navigation } from '@/lib/oidc'
import { fail, installApi, ok } from '@/test/fake-api'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ReauthProvider', () => {
  it('settles waiting requests when it unmounts with the prompt open', async () => {
    installApi({ 'POST /api/v1/thing': fail(403, 'reauthentication_required', 'confirm your password') })
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <ReauthProvider>
          <p>page</p>
        </ReauthProvider>
      </QueryClientProvider>,
    )
    const pending = apiFetch('/api/v1/thing', { method: 'POST' }).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await screen.findByRole('dialog', { name: 'Confirm your password' })
    view.unmount()
    // Cancelling semantics: the original request fails with the server's error instead of hanging.
    const out = await pending
    expect(out).toBeInstanceOf(ApiError)
    expect((out as ApiError).code).toBe('reauthentication_required')
  })

  describe('when the prompt leads to the identity provider', () => {
    /** Mounts the provider with passwords off. The result collects, per departure, whether the page's own leave prompt stays away. */
    const mount = () => {
      installApi({
        'GET /api/v1/auth/methods': ok({ password: { enabled: false }, oidc: { enabled: true, name: 'Example ID', authorize_url: '/x' } }),
        'POST /api/v1/auth/oidc/reauthenticate': ok({ authorization_url: '/idp' }),
        'PATCH /api/v1/save': fail(403, 'reauthentication_required', 'confirm it is you'),
        'POST /api/v1/other': fail(403, 'reauthentication_required', 'confirm it is you'),
      })
      const told: boolean[] = []
      vi.spyOn(navigation, 'goTo').mockImplementation(() => void told.push(leavingAsTold()))
      render(
        <QueryClientProvider client={new QueryClient()}>
          <ReauthProvider>
            <p>page</p>
          </ReauthProvider>
        </QueryClientProvider>,
      )
      return told
    }
    const ownSave = () => apiFetch('/api/v1/save', { method: 'PATCH', leaveTold: true }).catch(() => undefined)
    const other = () => apiFetch('/api/v1/other', { method: 'POST' }).catch(() => undefined)
    const leave = async () => userEvent.click(await screen.findByRole('button', { name: 'Continue to your provider' }))

    it('keeps the leave prompt while any request waiting on it is not the page\'s own save, in either order', async () => {
      const told = mount()
      void other()
      await screen.findByRole('dialog')
      void ownSave()
      await leave()
      await waitFor(() => expect(told).toEqual([false]))
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      void ownSave()
      await screen.findByRole('dialog')
      void other()
      await leave()
      await waitFor(() => expect(told).toEqual([false, false]))
    })

    // Last: a departure that was told about holds for a moment after the test.
    it('starts afresh once the prompt was closed: an earlier request does not bring the leave prompt back', async () => {
      const told = mount()
      void other()
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      void ownSave()
      await leave()
      await waitFor(() => expect(told).toEqual([true]))
    })
  })
})
