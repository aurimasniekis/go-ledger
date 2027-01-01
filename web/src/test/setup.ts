import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'
import { setIconsOn } from '@/lib/icons'
import { installScroll } from '@/test/scroll'
import { PERSON_KEY, resetPagePerson, TAB_KEY } from '@/lib/page-person'

// Tests run offline: no icon is asked of its host, and marks show their letters.
setIconsOn(false)

// jsdom does not implement scrolling; the router calls it on navigation.
window.scrollTo = () => {}
// Nor does it watch what comes near the screen: src/test/scroll.ts does, on request.
installScroll()

// findBy*/waitFor default to 1000 ms. The first wait of a routed test covers the
// whole app start (session, queries, first render), and the first test of a file
// also pays for a cold engine: about 0.3 s on an idle machine. With 26 Vitest processes
// (a mix of test files) sharing one CPU the slowest whole test took 21.7 s, so 20 s bounds
// one wait, not a whole test; testTimeout in vitest.config.ts (60 s) bounds the test.
// Resolved waits return as soon as the condition holds, so the ceiling costs
// nothing on a passing run; it only delays the report of a genuine failure.
// This is the one place for the value: tests pass no timeout of their own (a
// lower one brings the flake back) and use this waitFor, not vi.waitFor, which
// does not read it. testTimeout in vitest.config.ts goes with it.
configure({ asyncUtilTimeout: 20000 })

afterEach(() => {
  cleanup()
  installScroll()
  // A test's page and its browser end with it.
  localStorage.removeItem(PERSON_KEY)
  sessionStorage.removeItem(TAB_KEY)
  resetPagePerson()
})
