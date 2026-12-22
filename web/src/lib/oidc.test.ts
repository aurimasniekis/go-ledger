import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { goToAsTold, leavingAsTold, navigation } from '@/lib/oidc'

describe('goToAsTold', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    vi.runAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('holds for the one departure it starts, and no longer when the browser stays', () => {
    const goTo = vi.spyOn(navigation, 'goTo').mockImplementation(() => {})
    expect(leavingAsTold()).toBe(false)
    goToAsTold('https://id.example/authorize')
    expect(goTo).toHaveBeenCalledWith('https://id.example/authorize')
    expect(leavingAsTold()).toBe(true)
    window.dispatchEvent(new Event('beforeunload'))
    expect(leavingAsTold()).toBe(true) // for every listener of this departure
    vi.advanceTimersByTime(1)
    expect(leavingAsTold()).toBe(false)
  })

  it('ends by itself when the departure never starts', () => {
    vi.spyOn(navigation, 'goTo').mockImplementation(() => {})
    goToAsTold('https://id.example/authorize')
    vi.advanceTimersByTime(1000)
    expect(leavingAsTold()).toBe(false)
  })
})
