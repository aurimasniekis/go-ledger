import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ATTENTION_STALE_MS, attentionKey, useAttention } from '@/lib/attention'
import { makeQueryClient } from '@/lib/query'

afterEach(() => vi.unstubAllGlobals())

describe('makeQueryClient', () => {
  it('marks the attention counts stale after a successful write, not after a failed one (C-UI-S2B-3)', async () => {
    const client = makeQueryClient()
    client.setQueryData(attentionKey, { as_of: '2026-11-21' })
    const run = (fn: () => Promise<unknown>) => client.getMutationCache().build(client, { mutationFn: fn }).execute(undefined)
    await expect(run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(client.getQueryState(attentionKey)?.isInvalidated).toBe(false)
    await run(() => Promise.resolve('ok'))
    expect(client.getQueryState(attentionKey)?.isInvalidated).toBe(true)
  })
})

describe('useAttention', () => {
  it('reuses the counts for 5 minutes and does not refetch them when the window regains focus (C-UI-S2B-3)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ as_of: '2026-11-21' }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const client = makeQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useAttention(['commitments:read']), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    const options = client.getQueryCache().find({ queryKey: attentionKey })!.observers[0]!.options
    expect(ATTENTION_STALE_MS).toBe(300_000)
    expect(options.staleTime).toBe(300_000)
    expect(options.refetchOnWindowFocus).toBe(false)
  })
  it('is not requested without any grant it counts', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const client = makeQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => useAttention(['organisation:read']), { wrapper })
    expect(fetch).not.toHaveBeenCalled()
  })
})
