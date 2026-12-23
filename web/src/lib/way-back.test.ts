import { describe, expect, it } from 'vitest'
import { isSignInPath, safeRedirect } from '@/lib/way-back'

describe('safeRedirect', () => {
  it.each(['/', '/month?month=2026-11', '/transactions?q=a%5Cb%2F%2Fc', '/no/such/page', '/sign-in-foo', '/sign-in/foo', '/accounts#top'])('keeps %s', (path) => {
    expect(safeRedirect(path)).toBe(path)
  })

  it.each([
    undefined, '', 'month', '//evil.example', '///evil.example', '/\\evil.example', '\\\\evil.example', '/a\\b', '/\t/evil.example', '/\n/evil.example', '/a\x00b', '/a\x7fb',
    'https://evil.example', 'https:evil.example', 'HTTP://evil.example/month', 'javascript:alert(1)', 'data:text/html,x', '@evil.example', ' //evil.example',
    // Dot segments a browser removes, which leaves two slashes.
    '/.//evil.example', '/..//evil.example', '/%2e//evil.example', '/month/..//evil.example',
    // Encoded once and twice.
    '%2F%2Fevil.example', '/%2Fevil.example', '/%2F%2Fevil.example', '/%252Fevil.example', '/%5Cevil.example', '/%255Cevil.example', '/%09/evil.example', '/%',
    // The sign-in page itself would send the person round in a circle.
    '/sign-in', '/sign-in/', '/Sign-In?redirect=%2Fmonth', '/%73ign-in',
  ])('leads home instead of to %j', (bad) => {
    expect(safeRedirect(bad)).toBe('/')
  })
})

it('knows the sign-in page by its whole path', () => {
  for (const p of ['/sign-in', '/sign-in/', '/Sign-In']) expect(isSignInPath(p)).toBe(true)
  for (const p of ['/sign-in-foo', '/sign-in/foo', '/', '/month']) expect(isSignInPath(p)).toBe(false)
})
