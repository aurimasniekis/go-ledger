import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { installApi, ok, signedIn } from '@/test/fake-api'
import { NotifySwitch } from './notify-switch'

const kinds = (near: { enabled: boolean; value: number }, over: boolean) =>
  ok({ items: [{ kind: 'budget_near', ...near }, { kind: 'budget_over', enabled: over, value: null }] })

describe('a budget’s tell me switch', () => {
  it.each([
    [{ enabled: true, value: 70 }, true, 'Tell me at 70 % and when it is over', false],
    [{ enabled: false, value: 70 }, true, 'Tell me when it is over', false],
    [{ enabled: true, value: 90 }, false, 'Tell me at 90 %', false],
    [{ enabled: false, value: 80 }, false, 'Tell me at 80 % and when it is over', true],
  ])('says what is set: near %o, over %s', async (near, over, name, off) => {
    installApi({ ...signedIn(), 'GET /api/v1/alert-kinds': kinds(near, over), 'GET /api/v1/settings/alert_kinds.budget_near': ok({}) })
    const onChange = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NotifySwitch checked onChange={onChange} />
      </QueryClientProvider>,
    )
    const control = await screen.findByRole('switch', { name })
    expect(!!screen.queryByText(/switched off for every budget/)).toBe(off)
    await userEvent.click(control)
    expect(onChange).toHaveBeenCalledWith(false)
  })
})
