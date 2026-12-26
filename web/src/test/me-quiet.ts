import { act } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { expect } from 'vitest'

/**
 * /me was asked a few times and then left alone. A page asks once for each step in which it mounts something that reads
 * /me, and on a busy machine those steps come late. So this waits for quiet, counted in turns of the event loop and not
 * in milliseconds: nothing being fetched and no new ask for 30 turns in a row. A page that asks again and again passes
 * the limit first.
 */
export async function askedThenQuiet(asked: () => number, client: QueryClient) {
  for (let quiet = 0, seen = 0; quiet < 30; ) {
    await act(() => new Promise<void>((r) => setTimeout(r, 10)))
    expect(asked()).toBeLessThanOrEqual(3)
    quiet = asked() > 0 && asked() === seen && client.isFetching() === 0 ? quiet + 1 : 0
    seen = asked()
  }
}
