import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

// jsdom does not implement scrolling; the router calls it on navigation.
window.scrollTo = () => {}

// findBy*/waitFor default to 1000 ms. The first wait of a routed test covers the
// whole app start (session, queries, first render), and the first test of a file
// also pays for a cold engine: about 0.3 s on an idle machine, up to 12 s with 26
// copies of a test file sharing one CPU. 20 s leaves a margin over that.
// Resolved waits return as soon as the condition holds, so the ceiling costs
// nothing on a passing run; it only delays the report of a genuine failure.
// This is the one place for the value: tests pass no timeout of their own (a
// lower one brings the flake back) and use this waitFor, not vi.waitFor, which
// does not read it. testTimeout in vitest.config.ts goes with it.
configure({ asyncUtilTimeout: 20000 })

afterEach(() => cleanup())
