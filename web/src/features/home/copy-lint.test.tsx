import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn, admin } from '@/test/fake-api'
import { CAVEAT } from '@/components/caveat'
import { NOT_SPENDABLE } from '@/features/bank-data/accounts-page'
import { account, ACC1, tx } from '@/features/bank-data/fixtures'
import { TODAY, electricity, gym, homeAttention, homeOutlook, homeSummary, streaming } from './fixtures'

// Copy lint (spec v2 0.1 rule 1, slice S1a): nothing says or implies "safe to spend". The banned words may appear only
// inside the exact caveat sentences, which say the opposite.
const BANNED = /safe to spend|available to spend|left over|spare|free to spend|net /i
const ALLOWED = [
  CAVEAT,
  'As each bank last reported · not money that is safe to spend',
  'A balance is what the bank reported; it is not money that is safe to spend.',
  // The Accounts screen's own caveat until S4 replaces it with the sentence above (spec v2 3.4).
  NOT_SPENDABLE,
]
const NOTICE = 'Outlook against recorded commitments. It covers recorded commitments only, is not a forecast and does not tell you how much money is safe to spend.'

function routes() {
  return {
    ...signedIn(),
    'GET /api/v1/me': ok({ ...admin(), reporting: { timezone: 'UTC', currency: 'EUR', today: TODAY } }),
    'GET /api/v1/attention': ok(homeAttention({ alerts_open: [{ kind: 'duplicate_payment', count: 1 }] })),
    'GET /api/v1/outlook': ok(homeOutlook({ notice: NOTICE })),
    'GET /api/v1/occurrences/summary': ok(homeSummary()),
    'GET /api/v1/occurrences': ok({ items: [electricity, streaming, gym], next_cursor: null }),
    'GET /api/v1/transactions': ok({ items: [tx('t1'), tx('t2', { match_state: 'suggested' }), tx('t3', { amount: { amount: '250.00', currency: 'EUR' } })], next_cursor: null }),
    'GET /api/v1/payment-matches': ok({ items: [], next_cursor: null }),
    'GET /api/v1/bank-accounts': ok({ items: [account(ACC1)], next_cursor: null }),
    'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
    'GET /api/v1/buckets': ok({ items: [], next_cursor: null }),
  }
}

/** The page's visible and spoken text with the allowed caveat sentences (and the server's own notice) taken out. */
function pageText(): string {
  let t = (document.body.textContent ?? '').replace(/\s+/g, ' ')
  for (const s of [...ALLOWED, NOTICE]) t = t.split(s).join(' ')
  return t
}

afterEach(() => vi.unstubAllGlobals())

describe('copy lint', () => {
  it.each([
    ['Home', '/', () => screen.findByText('Electricity')],
    ['Outlook', '/outlook', () => screen.findAllByText(/Bank One|Example Bank/)],
    ['Accounts', '/accounts', () => screen.findAllByText('Main account')],
  ])('%s has no "safe to spend"-style wording outside the caveat sentences', async (_name, path, ready) => {
    installApi(routes())
    renderApp(path)
    await ready()
    // Every query has answered; check once the screen holds its data.
    await new Promise((r) => setTimeout(r, 50))
    const hit = BANNED.exec(pageText())
    if (_name === 'Home') expect(pageText()).not.toMatch(/every account the bank reports/)
    expect(hit ? pageText().slice(Math.max(0, hit.index - 60), hit.index + 60) : null).toBeNull()
  })
})
