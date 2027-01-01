import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { scrollToEnd } from '@/test/scroll'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { fail, installApi, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { clickWhenClickable } from '@/test/click-when-clickable'
import { match, occurrence } from './fixtures'
import { latestRunKey } from './api'
import { replacedIds } from './replace-manual'
import type { PaymentMatch } from './types'
import { shortRef } from './match-card'

// Radix Toast and Dialog use pointer capture and scrollIntoView, which jsdom lacks (as in month-page.test.tsx).
beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})

let calls: Req[]
let store: PaymentMatch[]
let extra: Record<string, Handler>

const one = (id: string) => {
  const m = store.find((x) => x.id === id)
  return m ? ok(m) : fail(404, 'not_found', 'no such match')
}
const routes = (): Record<string, Handler> => ({
  ...signedIn(),
  'GET /api/v1/payment-matches': (r) => ok({ items: store.filter((m) => r.query.getAll('state').includes(m.state) && (r.query.get('needs_review') === null || String(m.needs_review) === r.query.get('needs_review'))), next_cursor: null }),
  'GET /api/v1/payment-matches/a': () => one('a'),
  'GET /api/v1/payment-matches/b': () => one('b'),
  'GET /api/v1/occurrences/occ-a': ok(occurrence('a')),
  'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Rent' }),
  // The server's segment counts (#308): to_review counts a suggested match that needs review once.
  'GET /api/v1/payment-matches/counts': () =>
    ok({ to_review: store.filter((m) => m.state === 'suggested' || (m.state === 'confirmed' && m.needs_review)).length, confirmed: store.filter((m) => m.state === 'confirmed').length, closed: store.filter((m) => m.state === 'rejected' || m.state === 'reversed').length }),
  ...extra,
})
const start = (path = '/matches') => {
  calls = installApi(routes())
  return renderApp(path, makeQueryClient())
}
const posts = () => calls.filter((c) => c.method === 'POST')

/** Opens a match's full card from the Confirmed or Closed table (its Details) and returns the card. */
async function details(name: string, scope: HTMLElement = document.body) {
  const row = await waitFor(() => {
    const r = within(scope).getAllByRole('row').find((x) => x.hasAttribute('data-match-row') && x.textContent?.includes(name))
    if (!r) throw new Error('no row for ' + name)
    return r
  })
  const toggle = within(row).getByRole('button', { name: 'Details' })
  if (toggle.getAttribute('aria-expanded') !== 'true') await userEvent.click(toggle)
  return within(scope).findByRole('article', { name })
}

beforeEach(() => {
  store = [match('a')]
  extra = {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('the review queue', () => {
  it('lists a suggestion with the bank fact, the origin and the hint warning, and never calls a score proof', async () => {
    start()
    // The first findBy waits for the session, /me, the list, the occurrence and the commitment: more than the default 1 s on a loaded CI machine.
    const card = await screen.findByRole('article', { name: 'Rent' })
    expect(card).toHaveTextContent('Landlord Ltd · RENT NOVEMBER')
    expect(card).toHaveTextContent('Found by a matching rule')
    expect(card).toHaveTextContent('That is a hint, not proof.')
    // The constraint is on the page, always visible, not behind a card.
    expect(screen.getByTestId('hint-line')).toHaveTextContent('a hint, never proof')
    expect(card).not.toHaveTextContent('Confirmed')
    expect(card).not.toHaveTextContent(/paid by this transaction/i)
    expect(screen.getByText(/Only confirmed matches count as payment/)).toBeInTheDocument()
  })

  it('hides bank text without banking:read and says why', async () => {
    store = [match('a', { bank_text_redacted: true, transaction: { ...match('a').transaction!, description: null, counterparty: null } })]
    start()
    expect(await screen.findByText(/needs the banking:read grant/)).toBeInTheDocument()
    expect(screen.queryByTestId('bank-text')).not.toBeInTheDocument()
  })

  it('confirms a pending transaction, and says before what that means', async () => {
    store = [match('a', { pending: true, transaction: { ...match('a').transaction!, booking_status: 'pending', countable: false } })]
    extra['POST /api/v1/payment-matches/a/confirm'] = () => ok((store = [{ ...store[0]!, state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' }])[0])
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    expect(within(card).getByTestId('confirm-note')).toHaveTextContent('it counts as paid, marked as pending at the bank. If the bank then books another amount or drops it, Ledger asks you again.')
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/confirm']))
  })

  it('does not offer to confirm a pending transaction that was replaced or is not reported any more', async () => {
    store = [match('a', { transaction: { ...match('a').transaction!, booking_status: 'pending', countable: false, no_longer_reported_at: '2026-11-25T00:00:00Z' } })]
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    expect(within(card).getByRole('button', { name: 'Confirm' })).toBeDisabled()
    expect(card).toHaveTextContent('The bank no longer reports this transaction, so it cannot be confirmed.')
    expect(within(card).getByRole('button', { name: 'Reject' })).toBeEnabled()
  })

  it('says nothing is waiting when the queue is empty', async () => {
    store = []
    start()
    expect(await screen.findByText(/No suggestions are waiting/)).toBeInTheDocument()
  })
})

describe('confirming: nothing is shown as saved before the server confirms it', () => {
  it('shows "Not confirmed yet" and keeps the suggestion a suggestion while the request is out, then reports it saved with an Undo', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    extra['POST /api/v1/payment-matches/a/confirm'] = async () => {
      await gate
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[0])
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    expect(await within(card).findAllByText('Not confirmed yet')).not.toHaveLength(0)
    // Sent and unanswered: nobody knows whether anything changed, so only what the card shows is said.
    expect(card).toHaveTextContent('the card still shows this match as a suggestion')
    expect(card).not.toHaveTextContent('Nothing has changed')
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-disabled', 'true')
    // The page holds no "confirmed" card yet.
    expect(card.querySelector('[data-match-id]') ?? card).toHaveAttribute('data-state', 'suggested')
    await act(async () => release())
    expect((await screen.findAllByText(/^Rent paid by/))[0]).toBeInTheDocument()
    expect(screen.getAllByText(/It now counts as payment/)[0]).toBeInTheDocument()
    expect(posts()[0]!.headers['If-Match']).toBe('"1"')
    expect(posts()[0]!.body).toEqual({ version: 1 })
    // The suggestion left the queue once the server had answered.
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Rent' })).not.toBeInTheDocument())
  })

  it('the undo after a confirmation is the server unconfirm, its own save, and the suggestion comes back', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[0])
    }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => {
      store = [match('a', { version: 3 })]
      return ok(store[0])
    }
    start()
    await userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    await clickWhenClickable('Undo')
    expect(await screen.findByText(/^Undone: Rent is a suggestion again/)).toBeInTheDocument()
    expect((await screen.findAllByText(/It waits under To review and no longer pays/))[0]).toHaveTextContent('Rent, November 2026')
    expect(posts()[1]!.path).toMatch(/payment-matches\/a\/unconfirm$/)
    expect(posts()[1]!.headers['If-Match']).toBe('"2"')
    // The suggestion is back in the queue.
    expect((await screen.findByRole('article', { name: 'Rent' })).querySelector('[data-match-id]')).toHaveAttribute('data-state', 'suggested')
  })

  it('says why an undo was refused (window closed) and leaves the match confirmed, with Unmatch still on the card', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[0])
    }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => fail(409, 'match_undo_window_closed', 'closed')
    start()
    await userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    await clickWhenClickable('Undo')
    // The Toast says why, in the error's own words, and drops its Undo: trying again cannot work.
    const alert = await screen.findByText(/Undo is no longer possible/)
    expect(alert).toHaveTextContent('Not undone')
    expect(alert).toHaveTextContent('if it is wrong, use Unmatch in the Confirmed list')
    expect(screen.queryByText(/^Undone/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  })

  it('a refused save says it was not saved, keeps the suggestion as it was, and can be tried again', async () => {
    let n = 0
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      n++
      if (n === 1) return fail(400, 'invalid_request', 'The server refused it.')
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[0])
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not saved')
    expect(alert).toHaveTextContent('Nothing was saved; the match is unchanged')
    expect(card.querySelector('[data-match-id]') ?? card).toHaveAttribute('data-state', 'suggested')
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect((await screen.findAllByText(/^Rent paid by/))[0]).toBeInTheDocument()
    expect(n).toBe(2)
  })

  it.each([
    ['no answer', () => { throw new TypeError('network down') }],
    ['a 5xx', () => fail(500, 'internal', 'The server had a problem.')],
  ])('after %s says it is not confirmed and may be saved, never that nothing was', async (_, answer) => {
    extra['POST /api/v1/payment-matches/a/confirm'] = answer
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not confirmed')
    expect(alert).toHaveTextContent('It may be saved: check before you try again.')
    expect(alert).not.toHaveTextContent(/not saved|nothing was saved|is unchanged/i)
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
  })

  it('offers an explicit overpayment choice instead of allowing it silently', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = (r) => {
      if ((r.body as { allow_overpayment?: boolean }).allow_overpayment) {
        store = [match('a', { state: 'confirmed', version: 2 })]
        return ok(store[0])
      }
      return fail(409, 'occurrence_overpaid', 'The occurrence would be paid more than its amount.', { field: 'amount' })
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('This would pay more than the amount due')
    expect(posts()).toHaveLength(1)
    await userEvent.click(within(card).getByRole('button', { name: 'Allow overpayment and try again' }))
    await screen.findAllByText(/^Rent paid by/)
    expect(posts()[1]!.body).toEqual({ version: 1, allow_overpayment: true })
  })
})

describe('a conflict (409) is reconciled, not overwritten', () => {
  const conflict = (current: PaymentMatch) => () => {
    store = [current]
    return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: current.version, current } })
  }

  it('loads the latest version and resends the same change on it only after the person chooses to', async () => {
    let n = 0
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      n++
      if (n === 1) return conflict(match('a', { version: 3, reason: 'edited elsewhere' }))()
      store = [match('a', { state: 'confirmed', version: 4 })]
      return ok(store[0])
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not saved: changed elsewhere')
    expect(alert).toHaveTextContent('The latest version is shown above')
    // The card now shows the server's latest data, and nothing was resent behind the person's back.
    await waitFor(() => expect(card).toHaveTextContent('edited elsewhere'))
    expect(posts()).toHaveLength(1)
    await userEvent.click(within(alert).getByRole('button', { name: 'Save again on the latest version' }))
    await screen.findAllByText(/^Rent paid by/)
    expect(posts()[1]!.headers['If-Match']).toBe('"3"')
  })

  it('offers no resend when the match no longer allows the change (it was rejected elsewhere)', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = conflict(match('a', { state: 'rejected', version: 2 }))
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('It no longer allows any change')
    expect(within(alert).queryByRole('button', { name: /Save again/ })).not.toBeInTheDocument()
    // The refetch no longer lists it as a suggestion, but the failure stays visible until dismissed.
    await waitFor(() => expect(card).toHaveTextContent('Changed elsewhere: now rejected'))
    expect(screen.getByRole('article', { name: 'Rent' })).toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Rent' })).not.toBeInTheDocument())
    expect(posts()).toHaveLength(1)
  })
})

describe('correcting a confirmed match, by keyboard alone', () => {
  it('opens the Confirmed list and corrects the amount without a pointer', async () => {
    store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, amount: { amount: '10.00', currency: 'EUR' } })]
    extra['POST /api/v1/payment-matches/a/correct'] = (r) => {
      const amount = (r.body as { amount: { amount: string } }).amount.amount
      store = [match('a', { state: 'confirmed', version: 3, counts_as_evidence: true, amount: { amount, currency: 'EUR' } })]
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    // Reach "Confirmed" with Tab and Enter.
    const confirmedTab = await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ })
    while (document.activeElement !== confirmedTab) await user.tab()
    await user.keyboard('{Enter}')
    const card = await details('Rent')
    const correct = within(card).getByRole('button', { name: 'Correct amount' })
    while (document.activeElement !== correct) await user.tab()
    await user.keyboard('{Enter}')
    // Focus lands in the amount field of the form that opened.
    const amount = within(card).getByLabelText(/Allocated amount/)
    expect(amount).toHaveFocus()
    await user.keyboard('{Control>}a{/Control}7.50')
    await user.tab() // reason
    await user.keyboard('bank fee')
    await user.tab() // save
    expect(within(card).getByRole('button', { name: 'Save correction' })).toHaveFocus()
    await user.keyboard('{Enter}')
    // The result is announced in a Toast with Undo (the correction back).
    await screen.findByText(/Amount corrected for Rent, November 2026/)
    expect(posts()[0]!.body).toEqual({ version: 2, reason: 'bank fee', amount: { amount: '7.50', currency: 'EUR' } })
    expect(posts()[0]!.headers['If-Match']).toBe('"2"')
  })

  it('Cancel by keyboard returns focus to the button that opened the form', async () => {
    store = [match('a', { state: 'confirmed', version: 2 })]
    start('/matches')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    const unmatch = within(card).getByRole('button', { name: /Unmatch/ })
    unmatch.focus()
    await user.keyboard('{Enter}')
    expect(within(card).getByLabelText(/Reason/)).toHaveFocus()
    await user.tab() // reason -> Unmatch now
    await user.tab() // -> Cancel
    expect(within(card).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(within(card).getByRole('button', { name: /Unmatch/ })).toHaveFocus())
    expect(posts()).toHaveLength(0)
  })

  it('says a confirmed match whose transaction is no longer reported does not count', async () => {
    store = [match('a', { state: 'confirmed', needs_review: true, counts_as_evidence: false })]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    expect(card).toHaveTextContent('Confirmed, not counting')
    expect(card).toHaveTextContent('does not count as payment until it is reported again')
  })
})

describe('run matching', () => {
  it('reports the counts only after the server answered, and a refusal says it did not run', async () => {
    let n = 0
    extra['POST /api/v1/payment-matching/runs'] = () => {
      n++
      return n === 1 ? fail(409, 'matching_busy', 'The engine is busy.') : ok({ candidates: 3, confirmed: 1, suggested: 2, dropped: 0, skipped: 0 })
    }
    start()
    await userEvent.click(await screen.findByRole('button', { name: 'Run matching' }))
    expect(await screen.findByText('Matching did not run')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('run-result')).toHaveTextContent('1 confirmed automatically, 2 new suggestions')
  })
})

describe('run matching without an answer', () => {
  it('says matching may have run, not that it did not', async () => {
    extra['POST /api/v1/payment-matching/runs'] = () => fail(500, 'internal', 'The engine failed.')
    start()
    await userEvent.click(await screen.findByRole('button', { name: 'Run matching' }))
    expect(await screen.findByText('Matching not confirmed')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Matching may have run')
    expect(screen.getByRole('alert')).not.toHaveTextContent('Nothing was saved')
  })
})

describe('rule evaluation state of the last run (X2d)', () => {
  const run = (over: Record<string, unknown>) => ({ candidates: 3, confirmed: 0, suggested: 2, dropped: 0, skipped: 0, rules_incomplete: false, rules_incomplete_reasons: [], ...over })

  it('says the last run hit the evaluation bound, with the reason and what that means', async () => {
    extra['GET /api/v1/payment-matching/runs/latest'] = ok({ ran: true, at: '2026-11-29T10:00:00Z', run: run({ rules_incomplete: true, rules_incomplete_reasons: ['evaluation_budget', 'rules_skipped'] }) })
    start()
    const note = await screen.findByTestId('rules-incomplete')
    expect(note).toHaveTextContent('Rules incomplete')
    expect(note).toHaveTextContent('100 000 rule evaluations')
    expect(Array.from(note.querySelectorAll('span'), (s) => s.textContent)).toContain('\u202f')
    expect(note).toHaveTextContent('could not be loaded or compiled')
    expect(note).toHaveTextContent('Nothing was confirmed automatically')
  })

  it('shows nothing extra when every rule was evaluated, or before the first run', async () => {
    extra['GET /api/v1/payment-matching/runs/latest'] = ok({ ran: true, at: '2026-11-29T10:00:00Z', run: run({}) })
    start()
    await screen.findByRole('article', { name: 'Rent' })
    expect(screen.queryByTestId('rules-incomplete')).not.toBeInTheDocument()
    expect(screen.queryByTestId('rules-run-unknown')).not.toBeInTheDocument()
  })

  it('warns in the result of a run that hit the bound, once', async () => {
    const incomplete = run({ rules_incomplete: true, rules_incomplete_reasons: ['time_limit'] })
    // The stored latest-run state is that same run once it has finished.
    let ran: string | null = null
    extra['GET /api/v1/payment-matching/runs/latest'] = () => ok(ran ? { ran: true, failed: false, at: ran, run: incomplete } : { ran: false, failed: false, at: null, run: null })
    extra['POST /api/v1/payment-matching/runs'] = () => {
      ran = new Date().toISOString()
      return ok(incomplete)
    }
    start()
    await userEvent.click(await screen.findByRole('button', { name: 'Run matching' }))
    expect(await screen.findByTestId('run-result')).toBeInTheDocument()
    expect(await screen.findByTestId('rules-incomplete')).toHaveTextContent('10 seconds')
    // Let the invalidated latest-run read settle: it must not add a second warning.
    await new Promise((r) => setTimeout(r, 300))
    expect(screen.getAllByTestId('rules-incomplete')).toHaveLength(1)
    expect(screen.queryByTestId('rules-run-incomplete')).not.toBeInTheDocument()
  })

  it('shows a later failed run instead of the older manual result', async () => {
    let failedAt: string | null = null
    extra['GET /api/v1/payment-matching/runs/latest'] = () => ok(failedAt ? { ran: true, failed: true, at: failedAt, run: null } : { ran: false, failed: false, at: null, run: null })
    extra['POST /api/v1/payment-matching/runs'] = ok(run({}))
    const client = makeQueryClient()
    calls = installApi(routes())
    renderApp('/matches', client)
    await userEvent.click(await screen.findByRole('button', { name: 'Run matching' }))
    expect(await screen.findByTestId('run-result')).toBeInTheDocument()
    failedAt = new Date(Date.now() + 60_000).toISOString()
    await act(async () => {
      await client.invalidateQueries({ queryKey: latestRunKey })
    })
    expect(await screen.findByTestId('rules-run-failed')).toBeInTheDocument()
    expect(screen.queryByTestId('run-result')).not.toBeInTheDocument()
  })

  it('says the state is unknown before the first run since the server started', async () => {
    extra['GET /api/v1/payment-matching/runs/latest'] = ok({ ran: false, failed: false, at: null, run: null })
    start()
    expect(await screen.findByTestId('rules-run-unknown')).toHaveTextContent('Unknown since the server started')
    expect(screen.queryByTestId('rules-incomplete')).not.toBeInTheDocument()
  })

  it('says the latest run failed, not that every rule was evaluated', async () => {
    extra['GET /api/v1/payment-matching/runs/latest'] = ok({ ran: true, failed: true, at: '2026-11-29T10:00:00Z', run: null })
    start()
    expect(await screen.findByTestId('rules-run-failed')).toHaveTextContent('failed')
  })
})

const confirmedStore = (over: Partial<PaymentMatch> = {}) => {
  store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm', ...over })]
}
const openCorrection = async (user: ReturnType<typeof userEvent.setup>) => {
  const confirmedTab = await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ })
  while (document.activeElement !== confirmedTab) await user.tab()
  await user.keyboard('{Enter}')
  const card = await details('Rent')
  const correct = within(card).getByRole('button', { name: 'Correct amount' })
  while (document.activeElement !== correct) await user.tab()
  await user.keyboard('{Enter}')
  await user.keyboard('{Control>}a{/Control}7.50')
  return card
}

describe('a correction by keyboard when the save does not go through', () => {
  it('a failed save keeps the typed amount, says nothing was saved, and Try again resends exactly it', async () => {
    confirmedStore()
    let n = 0
    extra['POST /api/v1/payment-matches/a/correct'] = (r) => {
      n++
      if (n === 1) return fail(400, 'invalid_request', 'The server refused it.')
      const amount = (r.body as { amount: { amount: string } }).amount.amount
      confirmedStore({ version: 3, amount: { amount, currency: 'EUR' } })
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    const card = await openCorrection(user)
    await user.tab() // reason
    await user.tab() // save
    await user.keyboard('{Enter}')
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not saved')
    expect(alert).toHaveTextContent('Nothing was saved; the match is unchanged')
    expect(within(card).getByLabelText(/Allocated amount/)).toHaveValue('7.50')
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    expect(card).toHaveTextContent('10.00')
    const retry = within(alert).getByRole('button', { name: 'Try again' })
    while (document.activeElement !== retry) await user.tab()
    await user.keyboard('{Enter}')
    await screen.findByText(/Amount corrected/)
    expect(posts()).toHaveLength(2)
    expect(posts()[1]!.body).toEqual(posts()[0]!.body)
    expect(posts()[1]!.body).toEqual({ version: 2, amount: { amount: '7.50', currency: 'EUR' } })
  })

  it('a 409 shows the latest match, resends the typed amount on its version only when the person chooses, and never on its own', async () => {
    confirmedStore()
    let n = 0
    extra['POST /api/v1/payment-matches/a/correct'] = () => {
      n++
      if (n === 1) {
        const current = match('a', { state: 'confirmed', version: 4, counts_as_evidence: true, reason: 'edited elsewhere' })
        store = [current]
        return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 4, current } })
      }
      confirmedStore({ version: 5, amount: { amount: '7.50', currency: 'EUR' } })
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    const card = await openCorrection(user)
    await user.tab()
    await user.tab()
    await user.keyboard('{Enter}')
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not saved: changed elsewhere')
    expect(card).toHaveTextContent('edited elsewhere')
    expect(within(card).getByLabelText(/Allocated amount/)).toHaveValue('7.50')
    expect(posts()).toHaveLength(1)
    const again = within(alert).getByRole('button', { name: 'Save again on the latest version' })
    while (document.activeElement !== again) await user.tab()
    await user.keyboard('{Enter}')
    await screen.findByText(/Amount corrected/)
    expect(posts()).toHaveLength(2)
    expect(posts()[1]!.headers['If-Match']).toBe('"4"')
    expect(posts()[1]!.body).toEqual({ version: 4, amount: { amount: '7.50', currency: 'EUR' } })
  })

  it('an amount that is not a decimal is stopped before any request, marked invalid, and fixed by typing', async () => {
    confirmedStore()
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }).then(async (b) => {
      await user.click(b)
      return details('Rent')
    })
    await user.click(within(card).getByRole('button', { name: 'Correct amount' }))
    const input = within(card).getByLabelText(/Allocated amount/)
    await user.clear(input)
    await user.type(input, 'abc')
    await user.click(within(card).getByRole('button', { name: 'Save correction' }))
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Enter an amount such as 12.50, more than zero.')
    expect(input).toHaveFocus()
    expect(posts()).toHaveLength(0)
    await user.type(input, '{Backspace}{Backspace}{Backspace}7.5')
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it('a 422 from the server marks the amount invalid, says it once, and offers no Try again', async () => {
    confirmedStore()
    extra['POST /api/v1/payment-matches/a/correct'] = () =>
      fail(422, 'validation_failed', 'amount.amount must be a decimal string such as "12.50"', { field: 'amount.amount' })
    start()
    const user = userEvent.setup()
    const card = await openCorrection(user)
    await user.tab()
    await user.tab()
    await user.keyboard('{Enter}')
    const alert = await within(card).findByRole('alert')
    const input = within(card).getByLabelText(/Allocated amount/)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(alert).toHaveTextContent('Fix the amount above and save again')
    expect(alert).not.toHaveTextContent('decimal string')
    expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(card).toHaveTextContent('Enter an amount such as 12.50')
    await user.type(input, '0')
    await waitFor(() => expect(within(card).queryByRole('alert')).not.toBeInTheDocument())
  })
})

/** Opens a review card's "Reject with a reason…" form, under its ⋯. */
async function openRejectReason(user: ReturnType<typeof userEvent.setup>, card: HTMLElement) {
  const more = within(card).getByRole('button', { name: /^More: reject with a reason/ })
  if (more.getAttribute('aria-expanded') !== 'true') await user.click(more)
  await user.click(within(card).getByRole('button', { name: 'Reject with a reason…' }))
  return within(card).getByRole('form', { name: 'Reject with a reason' })
}

describe('reject in one step, with Undo (D-REJECT-UNDO)', () => {
  const rejected = (over: Partial<PaymentMatch> = {}) => match('a', { state: 'rejected', version: 2, undo: 'unreject', ...over })
  const rejectable = () => {
    extra['POST /api/v1/payment-matches/a/reject'] = () => {
      store = [rejected(), ...store.filter((m) => m.id !== 'a')]
      return ok(store[0])
    }
  }
  const undoable = () => {
    extra['POST /api/v1/payment-matches/a/unreject'] = () => {
      store = [match('a', { version: 3 }), ...store.filter((m) => m.id !== 'a')]
      return ok(store[0])
    }
  }
  const noticeOf = async () => (await screen.findByText('Rejected: Rent, November 2026')).closest<HTMLElement>('[data-toast]')!
  const queue = () => screen.getByRole('list', { name: 'To review' })
  const reject = async () => userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Reject' }))

  it('rejects on the press, says it can be undone, and Undo in the notification is the server unreject that brings the suggestion back', async () => {
    rejectable()
    undoable()
    start()
    await reject()
    const notice = await noticeOf()
    expect(notice).toHaveTextContent('You can undo this until you decide another match or something else changes this occurrence.')
    expect(notice).not.toHaveTextContent(/final/i)
    expect(posts()[0]!.body).toEqual({ version: 1 })
    await clickWhenClickable('Undo')
    expect(await screen.findByText('Undone: Rent is a suggestion again')).toBeInTheDocument()
    expect(posts()[1]!.path).toBe('/api/v1/payment-matches/a/unreject')
    expect(posts()[1]!.headers['If-Match']).toBe('"2"')
    expect((await screen.findByRole('article', { name: 'Rent' })).querySelector('[data-match-id]')).toHaveAttribute('data-state', 'suggested')
  })

  it('Undo on the decided card brings it back in place, and closes the notification that offered the same', async () => {
    rejectable()
    undoable()
    start()
    await reject()
    const card = await within(queue()).findByRole('article', { name: /^Rejected: Rent/ })
    await userEvent.click(within(card).getByRole('button', { name: 'Undo this rejection' }))
    expect(await within(queue()).findByRole('article', { name: 'Rent' })).toBeInTheDocument()
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/reject', '/api/v1/payment-matches/a/unreject'])
    expect(screen.queryByText('Rejected: Rent, November 2026')).not.toBeInTheDocument()
    expect(within(queue()).getAllByRole('article')).toHaveLength(1)
  })

  it('the next decision ends the Undo of the one before it: its card and its notification stop offering it', async () => {
    store = [match('a'), match('b')]
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Gym' })
    rejectable()
    extra['POST /api/v1/payment-matches/b/reject'] = () => {
      // The server's rule: only the latest decision can be undone. The first match's version does not change.
      store = [rejected({ undo: 'none' }), match('b', { state: 'rejected', version: 2, undo: 'unreject' })]
      return ok(store[1])
    }
    start()
    await reject()
    await noticeOf()
    expect(await screen.findAllByRole('button', { name: 'Undo this rejection' })).not.toHaveLength(0)
    await userEvent.click(within(screen.getByRole('article', { name: 'Gym' })).getByRole('button', { name: 'Reject' }))
    expect(await screen.findByText('Rejected: Gym, November 2026')).toBeInTheDocument()
    expect(screen.queryByText('Rejected: Rent, November 2026')).not.toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByRole('article', { name: /^Rejected: Rent/ })).queryByRole('button')).not.toBeInTheDocument())
    expect(within(screen.getByRole('article', { name: /^Rejected: Gym/ })).getByRole('button', { name: 'Undo this rejection' })).toBeInTheDocument()
  })

  it('offers no Undo, and does not promise one, when the server says there is none', async () => {
    extra['POST /api/v1/payment-matches/a/reject'] = () => {
      store = [rejected({ undo: 'none' })]
      return ok(store[0])
    }
    start()
    await reject()
    expect(await noticeOf()).not.toHaveTextContent('You can undo this')
    expect(screen.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument()
  })

  it.each([
    [409, 'match_undo_window_closed', /Another match was decided or corrected since, or this occurrence changed\. It stays rejected\./],
    [403, 'match_undo_not_decider', /Only the person who rejected this suggestion can undo it/],
    [409, 'invalid_match_state', /not a rejected suggestion any more/],
    [409, 'version_conflict', /This match has changed since you rejected it, so nothing was undone/],
    [404, 'not_found', /This match no longer exists/],
    [403, 'forbidden', /Your account may no longer change payment matches/],
  ])('a refused undo (%i %s) says why in plain words and drops its Undo', async (status, code, words) => {
    rejectable()
    extra['POST /api/v1/payment-matches/a/unreject'] = () => fail(status, code, 'raw server text')
    start()
    await reject()
    const notice = await noticeOf()
    await clickWhenClickable('Undo')
    await waitFor(() => expect(notice).toHaveTextContent(words))
    expect(notice).toHaveTextContent('Not undone')
    expect(notice).not.toHaveTextContent('raw server text')
    // The promise goes with the button: a refused undo never reads "You can undo this".
    expect(notice).not.toHaveTextContent('You can undo this')
    expect(within(notice).queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    expect(screen.queryByText(/^Undone/)).not.toBeInTheDocument()
  })

  it.each(foreign)('a 404 %s does not say that the match is gone: the undo is not confirmed, stays, and the lists are read again', async (_, reply) => {
    rejectable()
    extra['POST /api/v1/payment-matches/a/unreject'] = reply
    start()
    await reject()
    const notice = await noticeOf()
    const lists = () => calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/payment-matches').length
    const before = lists()
    await clickWhenClickable('Undo')
    await waitFor(() => expect(notice).toHaveTextContent('Undo not confirmed'))
    expect(notice).not.toHaveTextContent(/no longer exists|nothing to undo|Not undone/i)
    expect(within(notice).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    await waitFor(() => expect(lists()).toBeGreaterThan(before))
  })

  it('a refusal on the card is said in a notification, and the card stops offering Undo', async () => {
    rejectable()
    extra['POST /api/v1/payment-matches/a/unreject'] = () => fail(409, 'match_undo_window_closed', 'raw server text')
    start()
    await reject()
    const card = await within(queue()).findByRole('article', { name: /^Rejected: Rent/ })
    await userEvent.click(within(card).getByRole('button', { name: 'Undo this rejection' }))
    const refused = (await screen.findByText('Not undone: Rent, November 2026')).closest<HTMLElement>('[data-toast]')!
    expect(refused).toHaveTextContent('It stays rejected.')
    // The notification of the rejection offered the same Undo: it goes too.
    await waitFor(() => expect(screen.queryByText('Rejected: Rent, November 2026')).not.toBeInTheDocument())
    await waitFor(() => expect(within(card).queryByRole('button')).not.toBeInTheDocument())
    await waitFor(() => expect(card).toHaveFocus())
  })

  it('"Undone: …" goes when the next decision is saved', async () => {
    rejectable()
    undoable()
    start()
    await reject()
    await noticeOf()
    await clickWhenClickable('Undo')
    await screen.findByText('Undone: Rent is a suggestion again')
    await reject()
    await noticeOf()
    expect(screen.queryByText('Undone: Rent is a suggestion again')).not.toBeInTheDocument()
  })

  it('an undo that failed on the way keeps its Undo for another try', async () => {
    rejectable()
    let n = 0
    extra['POST /api/v1/payment-matches/a/unreject'] = () => (++n === 1 ? fail(400, 'invalid_request', 'x') : ok(match('a', { version: 3 })))
    start()
    await reject()
    const notice = await noticeOf()
    await clickWhenClickable('Undo')
    await waitFor(() => expect(notice).toHaveTextContent('Could not undo.'))
    await clickWhenClickable('Undo')
    expect(await screen.findByText('Undone: Rent is a suggestion again')).toBeInTheDocument()
  })

  it('an undo that was saved but whose answer was lost counts as undone on the next try', async () => {
    rejectable()
    let n = 0
    extra['POST /api/v1/payment-matches/a/unreject'] = () => {
      if (++n === 1) return fail(502, 'bad_gateway', 'x')
      store = [match('a', { version: 3 })]
      return fail(409, 'version_conflict', 'raw server text', { reconciliation: { current_version: 3, current: store[0] } })
    }
    start()
    await reject()
    const notice = await noticeOf()
    await clickWhenClickable('Undo')
    await waitFor(() => expect(notice).toHaveTextContent('Undo not confirmed.'))
    expect(notice).not.toHaveTextContent('still stands')
    await clickWhenClickable('Undo')
    expect(await screen.findByText('Undone: Rent is a suggestion again')).toBeInTheDocument()
  })

  it('"Reject with a reason…" sends the reason and offers the same Undo', async () => {
    rejectable()
    start()
    const user = userEvent.setup()
    const form = await openRejectReason(user, await screen.findByRole('article', { name: 'Rent' }))
    await user.type(within(form).getByLabelText(/Reason/), 'wrong month')
    await user.click(within(form).getByRole('button', { name: 'Reject now' }))
    expect(within(await noticeOf()).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(posts()[0]!.body).toEqual({ version: 1, reason: 'wrong month' })
  })

  it('Undo loads the Review counts again', async () => {
    rejectable()
    undoable()
    extra['GET /api/v1/attention'] = () => ok({ as_of: '2026-11-24', matches: { suggested: 1, needs_review: 0, to_review: 1 }, suggestions_pending: null, alerts_open: null, connections: null, unmatched_outgoing: null, overdue: null })
    start()
    await reject()
    await noticeOf()
    const asked = () => calls.filter((c) => c.path === '/api/v1/attention').length
    await waitFor(() => expect(asked()).toBeGreaterThan(1))
    const before = asked()
    await clickWhenClickable('Undo')
    await screen.findByText('Undone: Rent is a suggestion again')
    await waitFor(() => expect(asked()).toBeGreaterThan(before))
  })

  describe('"Reject both" is one decision', () => {
    const refs = [{ id: 'a', version: 2 }, { id: 'b', version: 2 }]
    const both = (over: Partial<PaymentMatch>) => ['a', 'b'].map((id) => match(id, { occurrence_id: 'occ-a', ...over }))
    const pressBoth = async () => {
      const user = userEvent.setup()
      const card = await screen.findByRole('article', { name: 'Rent' })
      await user.click(within(card).getByRole('button', { name: 'Reject both…' }))
      expect(within(card).getByRole('form', { name: 'Reject both' })).toHaveTextContent('You can undo this until you decide another match')
      await user.click(within(card).getByRole('button', { name: 'Reject both now' }))
    }
    beforeEach(() => {
      store = both({})
      extra['POST /api/v1/payment-matches/reject-group'] = () => {
        store = both({ state: 'rejected', version: 2, undo: 'unreject_group', undo_matches: refs, updated_at: '2026-11-24T09:00:00Z' })
        return ok({ occurrence_id: 'occ-a', occurrence_version: 2, matches: store })
      }
      extra['POST /api/v1/payment-matches/unreject-group'] = () => {
        store = both({ version: 3 })
        return ok({ occurrence_id: 'occ-a', occurrence_version: 3, matches: store })
      }
    })

    it('sends one request, and Undo on the card sends undo_matches back as the server gave them', async () => {
      start()
      await pressBoth()
      const card = await within(queue()).findByRole('article', { name: /^Rejected: Rent/ })
      expect(posts()).toHaveLength(1)
      expect(posts()[0]!.body).toEqual({ matches: [{ id: 'a', version: 1 }, { id: 'b', version: 1 }] })
      await userEvent.click(within(card).getByRole('button', { name: 'Undo both rejections' }))
      expect(await screen.findByText('Undone: 2 suggestions for Rent, November 2026 are back')).toBeInTheDocument()
      expect(posts()[1]!.path).toBe('/api/v1/payment-matches/unreject-group')
      expect(posts()[1]!.body).toEqual({ matches: refs })
      expect(within(await within(queue()).findByRole('article', { name: 'Rent' })).getAllByRole('radio')).toHaveLength(2)
    })

    it('Undo in the notification brings both back', async () => {
      start()
      await pressBoth()
      const notice = (await screen.findByText(/^Rejected 2 suggestions for/)).closest<HTMLElement>('[data-toast]')!
      expect(notice).toHaveTextContent('You can undo this until you decide another match')
      // The card beside it says "Undo both" too.
      await clickWhenClickable('Undo both', async () => within(notice).getByRole('button', { name: 'Undo both' }))
      expect(await screen.findByText('Undone: 2 suggestions for Rent, November 2026 are back')).toBeInTheDocument()
      expect(posts()[1]!.body).toEqual({ matches: refs })
    })

    it('says that none was rejected when one of them changed elsewhere, also after the form is gone', async () => {
      extra['POST /api/v1/payment-matches/reject-group'] = () => {
        store = [match('a', { occurrence_id: 'occ-a' })]
        return fail(409, 'version_conflict', 'raw server text')
      }
      start()
      await pressBoth()
      const notice = (await screen.findByText('Not rejected: Rent, November 2026')).closest<HTMLElement>('[data-toast]')!
      expect(notice).toHaveTextContent('One of these suggestions changed elsewhere, so none was rejected.')
      expect(notice).not.toHaveTextContent('raw server text')
      const card = await screen.findByRole('article', { name: 'Rent' })
      await waitFor(() => expect(within(card).queryByRole('form')).not.toBeInTheDocument())
      expect(within(card).getByRole('button', { name: 'Reject' })).toBeInTheDocument()
    })

    it.each([
      [400, 'Nothing was saved: none was rejected.'],
      [500, 'It may be saved'],
    ])('a %i keeps the form and says what is known', async (status, words) => {
      extra['POST /api/v1/payment-matches/reject-group'] = () => fail(status, 'internal', 'boom')
      start()
      await pressBoth()
      const alert = await within(await screen.findByRole('article', { name: 'Rent' })).findByRole('alert')
      expect(alert).toHaveTextContent(words)
      expect(alert).toHaveTextContent(status === 400 ? 'Not saved' : 'Not rejected')
      expect(screen.getByRole('button', { name: 'Reject both now' })).toBeInTheDocument()
    })
  })

  it.each([
    ['Recently decided', '/matches', () => screen.findByRole('list', { name: 'Recently decided matches' })],
    ['Closed', '/matches?view=closed', () => screen.findByRole('table', { name: 'Closed matches' })],
  ])('%s offers Undo only where the server would take the rejection back', async (_name, path, list) => {
    store = [rejected(), match('b', { state: 'rejected', version: 2 })]
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Gym' })
    undoable()
    start(path)
    const buttons = await within(await list()).findAllByRole('button', { name: /^Undo/ })
    expect(buttons).toHaveLength(1)
    await userEvent.click(buttons[0]!)
    expect(await screen.findByText('Undone: Rent is a suggestion again')).toBeInTheDocument()
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/unreject'])
    await waitFor(async () => expect(within(await list()).queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument())
  })
})

describe('reasons and unsaved text do not leak', () => {
  it('a reason typed into a cancelled form is not sent with the next one-step Confirm', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      confirmedStore()
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await openRejectReason(user, card)
    await user.type(within(card).getByLabelText(/Reason/), 'not mine')
    await user.click(within(card).getByRole('button', { name: 'Cancel' }))
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await screen.findAllByText(/^Rent paid by/)
    expect(posts()[0]!.body).toEqual({ version: 1 })
  })

  it('Escape closes the form, and a reopened form starts with no reason', async () => {
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await openRejectReason(user, card)
    await user.type(within(card).getByLabelText(/Reason/), 'later')
    await user.keyboard('{Escape}')
    expect(within(card).queryByRole('form')).not.toBeInTheDocument()
    await openRejectReason(user, card)
    expect(within(card).getByLabelText(/Reason/)).toHaveValue('')
  })
})

describe('a conflict while a form is open (R1)', () => {
  it('replaces the submit with a pointer to "Save again on the latest version" and moves focus to the alert', async () => {
    let n = 0
    extra['POST /api/v1/payment-matches/a/correct'] = () => {
      const current = match('a', { state: 'confirmed', version: 4, counts_as_evidence: true })
      store = [current]
      if (++n > 1) return ok(current)
      return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 4, current } })
    }
    confirmedStore()
    start()
    const user = userEvent.setup()
    const card = await openCorrection(user)
    await user.tab()
    await user.tab()
    await user.keyboard('{Enter}')
    const alert = await within(card).findByRole('alert')
    const form = within(card).getByRole('form', { name: 'Correct amount' })
    expect(within(form).queryByRole('button', { name: 'Save correction' })).not.toBeInTheDocument()
    expect(form).toHaveTextContent('Save again on the latest version')
    expect(alert).toHaveFocus()
    await user.click(within(alert).getByRole('button', { name: 'Save again on the latest version' }))
    await screen.findByText(/Amount corrected/)
    expect(posts()).toHaveLength(2)
  })

  it('closes the form when the latest copy no longer allows the change, so nothing can be sent', async () => {
    extra['POST /api/v1/payment-matches/a/reject'] = () => {
      const current = match('a', { state: 'rejected', version: 2 })
      store = [current]
      return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 2, current } })
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await openRejectReason(user, card)
    await user.type(within(card).getByLabelText(/Reason/), 'not it')
    await user.click(within(card).getByRole('button', { name: 'Reject now' }))
    const alert = await within(card).findByRole('alert')
    expect(within(card).queryByRole('form')).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Reject now' })).not.toBeInTheDocument()
    expect(alert).toHaveFocus()
    expect(posts()).toHaveLength(1)
  })
})

describe('a competing suggestion after the other one was confirmed (R2)', () => {
  it('shows it as already paid, with Reject first, and never offers Confirm as the primary action', async () => {
    let paid = false
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    extra['GET /api/v1/occurrences/occ-a'] = () => ok({ ...occurrence('a'), payment: paid ? { status: 'paid' } : { status: 'unpaid' } })
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      paid = true
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' }), match('b', { occurrence_id: 'occ-a' })]
      return ok(store[0])
    }
    start()
    // One card for the occurrence, its two transactions a radio group.
    const card = await screen.findByRole('article', { name: 'Rent' })
    expect(within(card).getAllByRole('radio')).toHaveLength(2)
    expect(within(card).getByTestId('competing')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm selected' }))
    await screen.findAllByText(/^Rent paid by/)
    // The other transaction is now shown in the server's state: the occurrence is paid.
    const other = await waitFor(() => {
      const rest = screen.getByRole('article', { name: 'Rent' })
      expect(within(rest).queryAllByRole('radio')).toHaveLength(0)
      expect(within(rest).getByTestId('already-paid')).toBeInTheDocument()
      return rest
    })
    expect(other.querySelector('[data-match-id]')).toHaveAttribute('data-match-id', 'b')
    expect(within(other).queryByTestId('competing')).not.toBeInTheDocument()
    expect(other).toHaveTextContent('may be out of date')
    expect(within(other).getByRole('button', { name: 'Reject' }).className).toContain('bg-primary')
    expect(within(other).getByRole('button', { name: 'Confirm' }).className).not.toContain('bg-primary')
  })
})

describe('"Already paid" says where the existing payment comes from (N1)', () => {
  const pay = (over: Record<string, unknown>) => ({ status: 'paid', bank_evidence_count: 0, manual_evidence_count: 0, override: null, ...over })
  const cardWith = async (payment: Record<string, unknown>, matchOver: Record<string, unknown> = {}) => {
    store = [match('a', matchOver)]
    extra['GET /api/v1/occurrences/occ-a'] = () => ok({ ...occurrence('a'), payment })
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    const note = await within(card).findByTestId('already-paid')
    return { card, note }
  }
  // The visible label of each button, without its decorative key hint (aria-hidden).
  const order = (card: HTMLElement) => within(card).getAllByRole('button').map((b) => [...b.childNodes].filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden'))).map((n) => n.textContent).join(''))

  it('a manual record: does not call it another transaction, does not push Reject as the primary action', async () => {
    const { card, note } = await cardWith(pay({ manual_evidence_count: 1 }))
    expect(note).toHaveTextContent('You recorded this occurrence as paid by hand')
    expect(note).not.toHaveTextContent(/Another (bank )?transaction/)
    expect(note).toHaveTextContent('cannot link')
    expect(within(card).getByRole('button', { name: 'Reject' }).className).not.toContain('bg-primary')
    expect(within(card).getByRole('button', { name: 'Confirm' }).className).not.toContain('bg-primary')
    expect(order(card)[0]).toBe('Reject')
  })

  it('a bank match: names the other bank transaction, with Reject first and primary', async () => {
    const { card, note } = await cardWith(pay({ bank_evidence_count: 1 }))
    expect(note).toHaveTextContent('Another bank transaction already pays')
    expect(within(card).getByRole('button', { name: 'Reject' }).className).toContain('bg-primary')
    expect(order(card)[0]).toBe('Reject')
  })

  it('bank and manual together: the bank wording', async () => {
    const { note } = await cardWith(pay({ bank_evidence_count: 1, manual_evidence_count: 1 }))
    expect(note).toHaveTextContent('Another bank transaction already pays')
  })

  it('a paid override over no evidence: says it was marked by hand', async () => {
    const { card, note } = await cardWith(pay({ override: { status: 'paid', reason: 'cash', set_at: '2026-11-20T00:00:00Z', applied: true } }))
    expect(note).toHaveTextContent('marked paid by hand')
    expect(note).not.toHaveTextContent(/Another (bank )?transaction/)
    expect(within(card).getByRole('button', { name: 'Reject' }).className).not.toContain('bg-primary')
  })

  it('drops the stale "a person has to choose" lines by engine code, and keeps the other sentences', async () => {
    const reason = 'automatic match not confirmed: several_transactions (2 candidate transactions for this occurrence); date_outside_window (9 days from the due date; at most 3); description similarity 80/100 (a hint only)'
    const { card } = await cardWith(pay({ bank_evidence_count: 1 }), { reason })
    expect(card).not.toHaveTextContent('a person has to choose')
    expect(card).toHaveTextContent('It is 9 days from the due date; automatic confirmation allows at most 3.')
  })
})

describe('a card after a real conflict shows the latest state, with only valid actions', () => {
  it('shows the rejection from elsewhere as the state, with no actions left', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      const current = match('a', { state: 'rejected', version: 2, reason: 'rejected in another tab', decided_by: { kind: 'user', user_id: null } })
      store = [current]
      return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 2, current } })
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    await within(card).findByRole('alert')
    expect(card.querySelector('[data-match-id]') ?? card).toHaveAttribute('data-state', 'rejected')
    expect(card).toHaveTextContent('Changed elsewhere: now rejected')
    expect(card).toHaveTextContent('rejected in another tab')
    expect(card).not.toHaveTextContent(/^.*Suggestion\b/)
    for (const name of ['Confirm', 'Reject', 'Correct amount']) expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it('shows a match confirmed elsewhere with the actions a confirmed match allows, not the stale ones', async () => {
    extra['POST /api/v1/payment-matches/a/reject'] = () => {
      const current = match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })
      store = [current]
      return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 2, current } })
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await user.click(within(card).getByRole('button', { name: 'Reject' }))
    await within(card).findByRole('alert')
    expect(card.querySelector('[data-match-id]') ?? card).toHaveAttribute('data-state', 'confirmed')
    expect(within(card).queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Unmatch…' })).toBeInTheDocument()
  })

  it('says the card is out of date, and offers no action, when the conflict carries no latest copy', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 7 } })
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    await within(card).findByRole('alert')
    expect(card).toHaveTextContent('Out of date')
    expect(within(card).queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })
})

describe('who decided is shown apart from how the match began', () => {
  const confirmedAs = (decided: { kind: string; user_id: string | null }, created = decided, origin: PaymentMatch['origin'] = 'auto_rule') => {
    confirmedStore({ decided_by: decided, created_by: created, origin, reason: null,
      history: [{ action: 'confirmed', state: 'confirmed', amount: { amount: '10.00', currency: 'EUR' }, by: decided, reason: null, at: '2026-11-21T18:35:00Z' }] })
    start()
    return screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }).then((b) => userEvent.click(b))
  }
  const cardOf = () => details('Rent')

  it('names an automatic confirmation as the engine, with a marker, and the bank marker like the month view', async () => {
    await confirmedAs({ kind: 'system', user_id: null })
    const card = await cardOf()
    expect(within(card).getByTestId('decision')).toHaveTextContent('Confirmed automatically by the matching engine, after its safeguards passed.')
    expect(card.querySelector('[data-decider="system"]')).toHaveTextContent('Decided by the engine')
    expect(card.querySelector('[data-provenance="bank"]')).toBeInTheDocument()
    expect(card).not.toHaveTextContent('Confirmed by you')
  })

  it("never calls a token's match the person's own, and says it was not made on this screen", async () => {
    await confirmedAs({ kind: 'token', user_id: null }, { kind: 'token', user_id: null }, 'user')
    const card = await cardOf()
    expect(card).toHaveTextContent('Created by an API token or MCP client')
    expect(card).not.toHaveTextContent(/by you/)
    expect(card.querySelector('[data-decider="token"]')).toHaveTextContent('Via API token or MCP')
  })

  it("calls the signed-in person's own confirmation \"you\", and another user's another person", async () => {
    await confirmedAs({ kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA' }, { kind: 'system', user_id: null })
    expect(within(await cardOf()).getByTestId('decision')).toHaveTextContent('Confirmed by you.')
    expect(within(await cardOf()).queryByText(/Decided by the engine/)).not.toBeInTheDocument()
  })

  it('writes the history as sentences, with an ISO UTC time and no raw codes', async () => {
    await confirmedAs({ kind: 'system', user_id: null })
    const card = await cardOf()
    await userEvent.click(within(card).getByText(/History/))
    expect(card).toHaveTextContent(/2026-11-21 18:35 UTC: Confirmed 10\.00 EUR.* by the matching engine/)
    expect(card).not.toHaveTextContent('confirmed → confirmed')
  })
})

describe('ambiguity and reasons in plain words', () => {
  it('groups suggestions that compete for one occurrence, says so, and turns the codes into sentences', async () => {
    const reason = 'automatic match not confirmed: several_transactions (2 candidate transactions for this occurrence); date_outside_window (9 days from the due date; at most 3); description similarity 80/100 (a hint only)'
    store = [match('a', { reason }), match('b', { occurrence_id: 'occ-a', transaction_id: 'tx-b', reason })]
    start()
    // One card for the occurrence: the competing transactions are its choices.
    const card = await screen.findByRole('article', { name: 'Rent' })
    const radios = within(card).getAllByRole('radio')
    expect(radios).toHaveLength(2)
    expect(card).toHaveTextContent('2 compete')
    // Identical-looking competitors stay distinguishable by a short transaction reference.
    expect(within(card).getAllByTestId('bank-ref').map((r) => r.textContent)).toEqual([expect.stringMatching(/^tx-a/), expect.stringMatching(/^tx-b/)])
    expect(within(card).getByTestId('competing')).toHaveTextContent('Two bank transactions could pay this.')
    for (const pick of radios) {
      await userEvent.click(pick)
      // The ambiguity is said once, in the card's header; the chosen one's other reasons are sentences.
      expect(card).not.toHaveTextContent('so a person has to choose')
      expect(card).toHaveTextContent('It is 9 days from the due date; automatic confirmation allows at most 3.')
      expect(card).toHaveTextContent('The description looks 80% similar. That is a hint, not proof.')
      expect(card).not.toHaveTextContent('several_transactions')
      expect(card).not.toHaveTextContent('date_outside_window')
    }
    expect(card.querySelector('[data-match-id]')).toHaveAttribute('data-match-id', 'b')
  })

  it('shows the short transaction id in mono, exposes the full id as text for keyboard, screen reader and touch, and says the bank reported separate transactions', async () => {
    const base = match('a').transaction!
    const longId = 'bank-tx-0000111122223333'
    const other = 'bank-tx-0000111144445555'
    store = [match('a', { transaction_id: longId, transaction: { ...base, id: longId } }), match('b', { occurrence_id: 'occ-a', transaction_id: other, transaction: { ...base, id: other } })]
    start()
    const a = await screen.findByRole('article', { name: 'Rent' })
    const [refA, refB] = within(a).getAllByTestId('bank-ref') as [HTMLElement, HTMLElement]
    expect(refA).toHaveTextContent('…22223333')
    expect(refB).toHaveTextContent('…44445555')
    expect(refA).toHaveClass('font-mono')
    expect(refA).toHaveAttribute('title', longId)
    // The full id is real text (visually hidden), not only a title attribute.
    expect(within(refA).getByText(longId)).toHaveClass('sr-only')
    expect(refB).toHaveTextContent(other)
    expect(refB).toHaveAttribute('title', other)
    expect(within(a).getByTestId('competing')).toHaveTextContent('The bank reported them separately')
    expect(a).not.toHaveTextContent('same text')
  })

  it('shortens only ids longer than eight characters', () => {
    expect(shortRef('tx-a')).toBe('tx-a')
    expect(shortRef('12345678')).toBe('12345678')
    expect(shortRef('012345678')).toBe('…12345678')
  })

  it('does not call a single suggestion ambiguous', async () => {
    start()
    await screen.findByRole('article', { name: 'Rent' })
    expect(screen.queryByTestId('competing')).not.toBeInTheDocument()
  })
})

describe('focus stays put while a save is pending', () => {
  it('keeps keyboard focus on the Confirm button (aria-disabled, not disabled) and ignores a second press', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    extra['POST /api/v1/payment-matches/a/confirm'] = async () => {
      await gate
      confirmedStore()
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    const confirm = within(card).getByRole('button', { name: 'Confirm' })
    confirm.focus()
    await user.keyboard('{Enter}')
    const busy = await within(card).findByRole('button', { name: 'Saving…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(busy).not.toBeDisabled()
    expect(busy).toHaveFocus()
    await user.keyboard('{Enter}')
    await act(async () => release())
    await screen.findAllByText(/^Rent paid by/)
    expect(posts()).toHaveLength(1)
  })
})

describe('the notice after a save names what changed and is honest about Unmatch', () => {
  it('names the commitment and the month, offers a real undo, and says Unmatch has no Undo', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      confirmedStore()
      return ok(store[0])
    }
    start()
    await userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    const notice = (await screen.findAllByText(/^Rent paid by/))[0]!.closest('[data-toast]')!
    // The title is one line (C-UI-S6-3); which payment it was is in the description.
    expect(within(notice as HTMLElement).getByText('Payment confirmed')).toBeInTheDocument()
    expect(notice).toHaveTextContent('Rent paid by Landlord Ltd')
    expect(notice).toHaveTextContent('It now counts as payment for Rent, November 2026.')
    // One sentence under the title (design review R1); the rules card on the page says Unmatch has no Undo.
    expect(notice).not.toHaveTextContent('Unmatch in the Confirmed list')
    expect(screen.getByText(/Unmatch and Reverse have no Undo/)).toBeInTheDocument()
    expect(within(notice as HTMLElement).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(within(notice as HTMLElement).queryByRole('button', { name: /Unmatch/ })).not.toBeInTheDocument()
  })

  it('Unmatch on the Confirmed list stays self-describing after switching view, and says it closed the pair', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      confirmedStore()
      return ok(store[0])
    }
    extra['POST /api/v1/payment-matches/a/unmatch'] = () => {
      store = [match('a', { state: 'rejected', version: 3 })]
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    await user.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    await screen.findAllByText(/^Rent paid by/)
    await user.click(screen.getByRole('button', { name: /^Confirmed( \d+)?$/ }))
    await user.click(within(await details('Rent')).getByRole('button', { name: 'Unmatch…' }))
    await user.click(await screen.findByRole('button', { name: 'Unmatch now' }))
    const saved = (await screen.findByText(/Unmatched: Rent, November 2026/)).closest('[data-toast]')!
    expect(saved).toHaveTextContent('The occurrence is no longer paid by it, and the pair will not be suggested again. You can still match it yourself in the Closed list.')
    expect(within(saved as HTMLElement).queryByRole('button', { name: /Undo/ })).not.toBeInTheDocument()
  })
})

describe('the page says offline once', () => {
  it('shows one note and turns every action off', async () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    expect(document.querySelectorAll('#matches-offline-note')).toHaveLength(1)
    expect(card).not.toHaveTextContent(/offline/)
    expect(within(card).getByRole('button', { name: 'Confirm' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Run matching' })).toBeDisabled()
  })

  it.each([['To review', undefined], ['Confirmed', 'confirmed'], ['Closed', 'closed']] as const)('has no note of its own while nothing has loaded: %s', async (_, view) => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    extra['GET /api/v1/payment-matches'] = () => { throw new TypeError('no connection') }
    start(view ? '/matches?view=' + view : '/matches')
    await screen.findByRole('heading', { name: 'Not available offline' }, { timeout: 6000 })
    expect(document.getElementById('matches-offline-note')).toBeNull()
    expect(document.querySelectorAll('[aria-describedby="matches-offline-note"]')).toHaveLength(0)
  }, 15_000)
})

describe('"This is the payment I recorded" (D45)', () => {
  const rec = (id: string, over: Record<string, unknown> = {}) => ({
    id, occurrence_id: 'occ-a', amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-20', note: null, version: 1, created_at: '2026-11-20T08:00:00Z', updated_at: '2026-11-20T08:00:00Z', replaced_by_match_id: null, ...over,
  })
  let records: ReturnType<typeof rec>[]
  beforeEach(() => {
    vi.restoreAllMocks() // the offline test above spies on navigator.onLine without restoring it
    records = [rec('mp1')]
    extra['GET /api/v1/occurrences/occ-a'] = () => ok({ ...occurrence('a'), payment: { status: 'paid', bank_evidence_count: 0, manual_evidence_count: 1, override: null } })
    extra['GET /api/v1/occurrences/occ-a/manual-payments'] = () => ok({ items: records, next_cursor: null })
  })
  const confirmedRepl = () => match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, history: [{ action: 'confirmed', state: 'confirmed', amount: { amount: '10.00', currency: 'EUR' }, by: { kind: 'user', user_id: 'u1' }, reason: null, at: '2026-11-24T09:00:00Z', replaced_manual_payment_ids: ['mp1'] }] })

  it('offers it on a card whose occurrence is paid by a manual record, explains what happens, and sends confirm-replacing with the record', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => {
      store = [confirmedRepl()]
      records = [rec('mp1', { replaced_by_match_id: 'a' })]
      return ok(store[0])
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    expect(await within(card).findByTestId('already-paid')).toHaveTextContent('choose "This is the payment I recorded"')
    expect(card).not.toHaveTextContent('Ledger cannot link')
    await userEvent.click(await within(card).findByRole('button', { name: 'This is the payment I recorded' }))
    const form = within(card).getByRole('form', { name: 'This is the payment I recorded' })
    expect(form).toHaveTextContent('kept in history and no longer counted')
    expect(within(form).getByRole('checkbox')).toBeChecked()
    expect(form).toHaveTextContent('10.00')
    expect(form).toHaveTextContent('2026-11-20')
    expect(posts()).toHaveLength(0)
    await userEvent.click(within(form).getByRole('button', { name: 'Confirm and replace my record' }))
    const notice = await screen.findByTestId('replaced-notice')
    expect(posts()[0]!.body).toEqual({ version: 1, manual_payment_ids: ['mp1'] })
    expect(posts()[0]!.headers['If-Match']).toBe('"1"')
    expect(notice).toHaveTextContent('Match confirmed for Rent, November 2026')
    expect(notice).toHaveTextContent('Bank match')
    expect(notice).toHaveTextContent('Manual record replaced')
    expect(notice).toHaveTextContent('kept in history and no longer counted')
  })

  it('a lost answer, nothing stored: said once, by the form', async () => {
    let lose!: () => void
    const gate = new Promise<void>((r) => (lose = r))
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = async () => {
      await gate
      throw new TypeError('Failed to fetch')
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(await within(card).findByRole('button', { name: 'This is the payment I recorded' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm and replace my record' }))
    expect(within(card).getAllByText('Not confirmed yet')).toHaveLength(1)
    await act(async () => lose())
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('The server still shows it as a suggestion.'))
    expect(within(card).getAllByText('Not confirmed')).toHaveLength(1)
    expect(within(card).getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1)
    expect(card).not.toHaveTextContent('Cannot reach')
  })

  it.each([
    ['a lost answer, nothing stored', () => { throw new TypeError('Failed to fetch') }, 'The server still shows it as a suggestion.'],
    ['a refusal', () => fail(403, 'forbidden', 'Refused for now.'), 'Refused for now.'],
  ])('Dismiss after %s sends nothing, takes the message away and leaves the focus in the form', async (_, answer, said) => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = answer
    start()
    const card = await openForm()
    await submit(card)
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent(said))
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }))
    await new Promise((r) => setTimeout(r, 20))
    expect(posts()).toHaveLength(1)
    expect(card).not.toHaveTextContent(said)
    expect(within(card).queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
    const form = within(card).getByRole('form', { name: 'This is the payment I recorded' })
    expect(within(form).getByRole('checkbox')).toHaveFocus()
  })

  it('Undo uses unconfirm on the saved version and says the record counts again', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => { store = [confirmedRepl()]; return ok(store[0]) }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => {
      store = [match('a', { version: 3 })]
      return ok(store[0])
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(await within(card).findByRole('button', { name: 'This is the payment I recorded' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm and replace my record' }))
    const undo = await screen.findByRole('button', { name: 'Undo: bring my record back' })
    await userEvent.click(undo)
    expect(await screen.findByText('Undone')).toBeInTheDocument()
    expect(screen.getByTestId('replaced-notice')).toHaveTextContent('count as payment again'.replace('count', 'counts'))
    const unconfirms = posts().filter((p) => p.path.endsWith('/unconfirm'))
    expect(unconfirms).toHaveLength(1)
    expect(unconfirms[0]!.headers['If-Match']).toBe('"2"')
  })

  it('is not offered when the manual records are already replaced, and a failed save says nothing was saved', async () => {
    records = [rec('mp1', { replaced_by_match_id: 'zz' })]
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await within(card).findByTestId('already-paid')
    expect(within(card).queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument()
  })

  it('a refusal says nothing was saved and keeps the suggestion', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => fail(409, 'manual_payment_not_replaceable', 'A listed payment cannot be replaced.')
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(await within(card).findByRole('button', { name: 'This is the payment I recorded' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm and replace my record' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Nothing was saved')
    expect(card.querySelector('[data-match-id]') ?? card).toHaveAttribute('data-state', 'suggested')
    expect(screen.queryByTestId('replaced-notice')).not.toBeInTheDocument()
  })

  it('a confirmed card names the replaced records in its history, and Unmatch says the record comes back', async () => {
    store = [confirmedRepl()]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    expect(card).toHaveTextContent('Replaced 1 manual record, kept in history.')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Your manual record of this payment comes back'))
  })

  it('Unmatch says a record deleted while replaced stays deleted and does not come back', async () => {
    records = [] // the deleted record is no longer listed for the occurrence
    store = [confirmedRepl()]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('A manual record of this payment was deleted while it was replaced, so it does not come back.'))
    expect(within(card).getByRole('form')).not.toHaveTextContent('comes back')
  })

  it('held and deleted: Unmatch does not say the deleted record already counts', async () => {
    records = []
    const h = confirmedRepl()
    h.counts_as_evidence = false
    store = [h]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('so it does not come back.'))
    expect(within(card).getByRole('form')).not.toHaveTextContent('already counts')
  })

  it('Unmatch splits two replaced records when one was deleted and one still counts', async () => {
    records = [rec('mp1', { replaced_by_match_id: 'a' })] // mp2 was deleted while replaced
    const c = confirmedRepl()
    c.history[0]!.replaced_manual_payment_ids = ['mp1', 'mp2']
    store = [c]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Your manual record of this payment comes back and counts again. A manual record of this payment was deleted while it was replaced, so it does not come back.'))
  })

  it('Unmatch says "records come back and count again" in the plural for several replaced records', async () => {
    const c = confirmedRepl()
    c.history[0]!.replaced_manual_payment_ids = ['mp1', 'mp2']
    records = [rec('mp1', { replaced_by_match_id: 'a' }), rec('mp2', { replaced_by_match_id: 'a' })]
    store = [c]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Your manual records of this payment come back and count again.'))
  })

  // A client the test keeps, so the test can refresh the card's record list while the card is open.
  const startWithClient = (path = '/matches') => {
    const client = makeQueryClient()
    calls = installApi(routes())
    renderApp(path, client)
    return client
  }
  const LIST = ['occurrences', 'manual-payments']

  it('while the record list loads, Unmatch and Reverse do not say a held record counts; once it answers, they do', async () => {
    const h = confirmedRepl()
    h.counts_as_evidence = false
    store = [h]
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    extra['GET /api/v1/occurrences/occ-a/manual-payments'] = async () => {
      await gate
      return ok({ items: records, next_cursor: null })
    }
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    expect(within(card).getByRole('form')).toHaveTextContent('Whether your manual records of this payment still exist is being checked.')
    expect(within(card).getByRole('form')).not.toHaveTextContent('already counts')
    await userEvent.click(within(card).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Reverse (payment bounced)' }))
    expect(within(card).getByRole('form')).toHaveTextContent('Whether your manual records of this payment still exist is being checked.')
    expect(within(card).getByRole('form')).not.toHaveTextContent('counts again right now')
    await act(async () => release())
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Your manual record of this payment counts again right now.'))
  })

  it('a record list that cannot load (500) is said to be unchecked, and Unmatch and Reverse do not claim it comes back or counts', async () => {
    const h = confirmedRepl()
    h.counts_as_evidence = false
    store = [h]
    extra['GET /api/v1/occurrences/occ-a/manual-payments'] = () => fail(500, 'internal', 'boom')
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Your manual records of this payment could not be checked, so this does not say whether they come back.'))
    expect(within(card).getByRole('form')).not.toHaveTextContent('comes back')
    expect(within(card).getByRole('form')).not.toHaveTextContent('already counts')
    await userEvent.click(within(card).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Reverse (payment bounced)' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('could not be checked, so this does not say whether they count again.'))
    expect(within(card).getByRole('form')).not.toHaveTextContent('counts again right now')
  })

  it('while the card refreshes its record list, Unmatch does not repeat the last answer as current', async () => {
    records = [rec('mp1', { replaced_by_match_id: 'a' }), rec('mp2', { replaced_by_match_id: 'a' })]
    const c = confirmedRepl()
    c.history[0]!.replaced_manual_payment_ids = ['mp1', 'mp2']
    store = [c]
    let gets = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    extra['GET /api/v1/occurrences/occ-a/manual-payments'] = async () => {
      gets++
      if (gets > 1) await gate
      return ok({ items: records, next_cursor: null })
    }
    const client = startWithClient()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Your manual records of this payment come back and count again.'))
    // mp2 is deleted elsewhere; the refresh that will show it is still out.
    records = [rec('mp1', { replaced_by_match_id: 'a' })]
    void client.invalidateQueries({ queryKey: LIST })
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('Whether your manual records of this payment still exist is being checked.'))
    expect(within(card).getByRole('form')).not.toHaveTextContent('come back and count again')
    await act(async () => release())
    await waitFor(() => expect(within(card).getByRole('form')).toHaveTextContent('A manual record of this payment was deleted while it was replaced, so it does not come back.'))
    expect(within(card).getByRole('form')).toHaveTextContent('Your manual record of this payment comes back and counts again.')
  })

  it('the history says records were released from a replacement, not that they count again', async () => {
    const c = confirmedRepl()
    c.history = [
      c.history[0]!,
      { ...c.history[0]!, action: 'unconfirmed', state: 'suggested', replaced_manual_payment_ids: undefined, restored_manual_payment_ids: ['mp1'] },
      { ...c.history[0]! },
    ]
    store = [c]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    expect(card).toHaveTextContent('Released 1 manual record it had replaced.')
    expect(card).not.toHaveTextContent('count again.')
  })

  const openForm = async () => {
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(await within(card).findByRole('button', { name: 'This is the payment I recorded' }))
    return card
  }
  const submit = (card: HTMLElement) => userEvent.click(within(card).getByRole('button', { name: 'Confirm and replace my record' }))

  it('Undo after the window closed says so, stays replaced, and is not offered again', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => { store = [confirmedRepl()]; return ok(store[0]) }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => fail(409, 'match_undo_window_closed', 'The undo window has passed.')
    start()
    await submit(await openForm())
    await userEvent.click(await screen.findByRole('button', { name: 'Undo: bring my record back' }))
    expect(await screen.findByText(/Undo not saved/)).toBeInTheDocument()
    const notice = screen.getByTestId('replaced-notice')
    expect(notice).toHaveTextContent('Undo is no longer possible')
    expect(notice).toHaveTextContent('The match stays confirmed')
    const undo = screen.getByRole('button', { name: 'Undo: bring my record back' })
    expect(undo).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(undo)
    expect(posts().filter((p) => p.path.endsWith('/unconfirm'))).toHaveLength(1)
  })

  it('a save and an undo with no answer are not said to have changed nothing', async () => {
    let n = 0
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => {
      if (++n === 1) return fail(500, 'internal', 'boom')
      store = [confirmedRepl()]
      return ok(store[0])
    }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => fail(500, 'internal', 'boom')
    start()
    const card = await openForm()
    await submit(card)
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not confirmed')
    expect(alert).toHaveTextContent('It may be saved')
    expect(alert).not.toHaveTextContent(/Not saved|Nothing was saved/)
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Undo: bring my record back' }))
    expect(await screen.findByText(/Undo not confirmed/)).toBeInTheDocument()
    expect(screen.getByTestId('replaced-notice')).not.toHaveTextContent('stays replaced')
  })

  const lostWays = [
    ['a lost connection', () => { throw new TypeError('Failed to fetch') }],
    ['a 502', () => ({ status: 502, json: {} })],
    ["a proxy's 404", () => ({ status: 404, json: {} })],
  ] as const
  const twice = lostWays.flatMap(([how, reply]) => [true, false].map((took) => [how, took ? 'took effect' : 'did not take effect', reply, took] as const))

  it.each(twice)('Undo "bring my record back" pressed twice, after %s when the first try %s', async (_, __, lost, took) => {
    let tries = 0
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => { store = [confirmedRepl()]; return ok(store[0]) }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => {
      const first = ++tries === 1
      if (!first && store[0]!.state === 'suggested') return fail(409, 'version_conflict', 'changed', { reconciliation: { current_version: 3, current: store[0] } })
      if (!first || took) store = [match('a', { version: 3 })]
      return first ? lost() : ok(store[0])
    }
    start()
    await submit(await openForm())
    await userEvent.click(await screen.findByRole('button', { name: 'Undo: bring my record back' }))
    expect(await screen.findByText(/Undo not confirmed/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Undo: bring my record back' }))
    await waitFor(() => expect(screen.getByTestId('replaced-notice')).toHaveTextContent('is a suggestion again'))
    expect(screen.getByTestId('replaced-notice')).not.toHaveTextContent(/stays|Undo not/)
  })

  it('Undo "bring my record back" after an unanswered try says nothing stands when the next one is refused', async () => {
    let tries = 0
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => { store = [confirmedRepl()]; return ok(store[0]) }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => (++tries === 1 ? { status: 502, json: {} } : fail(429, 'rate_limited', 'Too many requests.'))
    start()
    await submit(await openForm())
    await userEvent.click(await screen.findByRole('button', { name: 'Undo: bring my record back' }))
    await screen.findByText(/Undo not confirmed/)
    await userEvent.click(screen.getByRole('button', { name: 'Undo: bring my record back' }))
    await waitFor(() => expect(screen.getByTestId('replaced-notice')).toHaveTextContent('Too many requests.'))
    expect(screen.getByTestId('replaced-notice')).toHaveTextContent('Undo not confirmed')
    expect(screen.getByTestId('replaced-notice')).not.toHaveTextContent(/stays|Undo not saved/)
  })

  it.each(twice)('Undo of a corrected amount pressed twice, after %s when the first try %s', async (_, __, lost, took) => {
    const at = (amount: string, version: number) => match('a', { state: 'confirmed', version, counts_as_evidence: true, amount: { amount, currency: 'EUR' } })
    let tries = 0
    store = [at('10.00', 2)]
    extra['POST /api/v1/payment-matches/a/correct'] = (r) => {
      const body = r.body as { version: number; amount: { amount: string } }
      const undo = body.amount.amount === '10.00'
      if (body.version !== store[0]!.version) return fail(409, 'version_conflict', 'changed', { reconciliation: { current_version: store[0]!.version, current: store[0] } })
      const first = undo && ++tries === 1
      if (!first || took) store = [at(body.amount.amount, store[0]!.version + 1)]
      return first ? lost() : ok(store[0])
    }
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Correct amount' }))
    await userEvent.clear(within(card).getByLabelText(/Allocated amount/))
    await userEvent.type(within(card).getByLabelText(/Allocated amount/), '7.50')
    await userEvent.click(within(card).getByRole('button', { name: 'Save correction' }))
    await clickWhenClickable('Undo')
    expect(await screen.findByText('Undo not confirmed.')).toBeInTheDocument()
    await clickWhenClickable('Undo')
    expect((await screen.findAllByText(/Undone: the amount for Rent, November 2026 is back to 10\.00 EUR/))[0]).toBeInTheDocument()
    expect(store[0]!.amount.amount).toBe('10.00')
    expect(document.body.textContent).not.toMatch(/still stands|was not applied/)
  })

  it('a version conflict offers no Try again', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => fail(409, 'version_conflict', 'Changed elsewhere.')
    start()
    const card = await openForm()
    await submit(card)
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Nothing was saved')
    expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(within(alert).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
  })

  it('an overpayment refusal explains itself and only an explicit allow resends, with allow_overpayment', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = (r) => {
      if (!(r.body as Record<string, unknown>).allow_overpayment) return fail(409, 'occurrence_overpaid', 'raw server words')
      store = [confirmedRepl()]
      return ok(store[0])
    }
    start()
    const card = await openForm()
    await submit(card)
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('would pay more than the amount due')
    expect(alert).not.toHaveTextContent('raw server words')
    expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: 'Allow overpayment and try again' }))
    expect(await screen.findByTestId('replaced-notice')).toBeInTheDocument()
    expect(posts()).toHaveLength(2)
    expect(posts()[0]!.body).toEqual({ version: 1, manual_payment_ids: ['mp1'] })
    expect(posts()[1]!.body).toEqual({ version: 1, manual_payment_ids: ['mp1'], allow_overpayment: true })
  })

  it.each([
    ['manual_payment_not_replaceable', 'deleted or is already replaced'],
    ['manual_payment_other_occurrence', 'belongs to a different payment'],
    ['validation_failed', 'did not accept this choice'],
  ])('%s is final: our own sentence, no Try again, and the occurrence data is refetched', async (code, sentence) => {
    let gets = 0
    extra['GET /api/v1/occurrences/occ-a/manual-payments'] = () => { gets++; return ok({ items: records, next_cursor: null }) }
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => fail(code === 'validation_failed' ? 422 : 409, code, 'raw server words')
    start()
    const card = await openForm()
    const before = gets
    await submit(card)
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent(sentence)
    expect(alert).toHaveTextContent('Nothing was saved')
    expect(alert).not.toHaveTextContent('raw server words')
    expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    await waitFor(() => expect(gets).toBeGreaterThan(before))
  })

  it('a competing card stops offering a record once another card has replaced it', async () => {
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => {
      store = [confirmedRepl(), store[1]!]
      records = [rec('mp1', { replaced_by_match_id: 'a' })]
      return ok(store[0])
    }
    start()
    // One card for the occurrence; the chosen transaction offers the record.
    const card = await screen.findByRole('article', { name: 'Rent' })
    await waitFor(() => expect(within(card).getAllByRole('button', { name: 'This is the payment I recorded' })).toHaveLength(1))
    await userEvent.click(within(card).getByRole('button', { name: 'This is the payment I recorded' }))
    await submit(card)
    await screen.findByTestId('replaced-notice')
    // The competitor gets a card of its own at the end, which no longer offers the record that is now replaced.
    await waitFor(() => expect(document.querySelector('[data-match-id="b"]')).toBeInTheDocument())
    await waitFor(() => expect(screen.queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument())
  })

  it('a final refusal on one card also clears the stale offer on its competitor', async () => {
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => {
      records = [rec('mp1', { replaced_by_match_id: 'zz' })]
      return fail(409, 'manual_payment_not_replaceable', 'x')
    }
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await waitFor(() => expect(within(card).getAllByRole('button', { name: 'This is the payment I recorded' })).toHaveLength(1))
    await userEvent.click(within(card).getByRole('button', { name: 'This is the payment I recorded' }))
    await submit(card)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument())
    // Choosing the competitor shows that it no longer offers the stale record either.
    await userEvent.click(within(card).getAllByRole('radio')[1]!)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument())
  })

  it('a final refusal stays visible in the card after the refetch removes the form, and focus moves to it', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => {
      records = [rec('mp1', { replaced_by_match_id: 'zz' })]
      return fail(409, 'manual_payment_not_replaceable', 'x')
    }
    start()
    const card = await openForm()
    await submit(card)
    await waitFor(() => expect(within(card).queryByRole('form', { name: 'This is the payment I recorded' })).not.toBeInTheDocument())
    await waitFor(() => expect(within(card).queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 700))
    const alert = within(card).getByRole('alert')
    expect(alert).toHaveTextContent('deleted or is already replaced')
    expect(alert).toHaveTextContent('Nothing was saved')
    expect(alert).toHaveFocus()
    await userEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(within(card).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('clears the refusal when another action starts on the card', async () => {
    extra['POST /api/v1/payment-matches/a/confirm-replacing'] = () => {
      records = [rec('mp1', { replaced_by_match_id: 'zz' })]
      return fail(409, 'manual_payment_not_replaceable', 'x')
    }
    start()
    const card = await openForm()
    await submit(card)
    await new Promise((r) => setTimeout(r, 700))
    expect(within(card).getByRole('alert')).toHaveTextContent('Nothing was saved')
    await userEvent.click(within(card).getByRole('button', { name: /^Reject/ }))
    expect(within(card).queryByTestId('replace-refused')).not.toBeInTheDocument()
  })

  it('puts the recorded-payment choice first and relabels Confirm as a separate payment', async () => {
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    const choice = await within(card).findByRole('button', { name: 'This is the payment I recorded' })
    const sep = within(card).getByRole('button', { name: 'Confirm as a separate payment' })
    expect(within(card).queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
    expect(choice.compareDocumentPosition(sep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a record in another currency is not offered, and neither is anything for a pending transaction', async () => {
    records = [rec('mp1', { amount: { amount: '10.00', currency: 'USD' } })]
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await within(card).findByTestId('already-paid')
    expect(within(card).queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument()
  })

  it.each([
    ['no longer reported', { booking_status: 'pending', countable: false, no_longer_reported_at: '2026-11-25T00:00:00Z' }],
    ['not countable', { countable: false }],
  ] as [string, Partial<PaymentMatch['transaction']>][])('is not offered for a transaction that is %s', async (_n, tx) => {
    store = [match('a', { transaction: { ...match('a').transaction!, ...tx } })]
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await within(card).findByTestId('already-paid')
    // Give the manual-payments query time to answer: the offer must still be absent.
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/manual-payments'))).toBe(true))
    expect(within(card).queryByRole('button', { name: 'This is the payment I recorded' })).not.toBeInTheDocument()
  })

  it('Reverse on a card that replaced a record says the record stays replaced', async () => {
    store = [confirmedRepl()]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Reverse (payment bounced)' }))
    expect(within(card).getByRole('form')).toHaveTextContent('stays replaced')
  })

  it('held (confirmed, not counting): Unmatch says the record already counts again, and Reverse says it stops counting', async () => {
    const h = confirmedRepl()
    h.counts_as_evidence = false
    store = [h]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Unmatch…' }))
    const unmatchForm = within(card).getByRole('form')
    await waitFor(() => expect(unmatchForm).toHaveTextContent('Your manual record of this payment already counts again, because the bank no longer reports the payment. Unmatching keeps it counting.'))
    expect(unmatchForm).not.toHaveTextContent('comes back')
    await userEvent.click(within(card).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Reverse (payment bounced)' }))
    const reverseForm = within(card).getByRole('form')
    expect(reverseForm).toHaveTextContent('Your manual record of this payment counts again right now. Reversing keeps it replaced: it stops counting and nothing stands in for the payment.')
    expect(reverseForm).not.toHaveTextContent('stays replaced')
  })
})

describe('replacedIds', () => {
  const ev = (over: Record<string, unknown>) => ({ action: 'confirmed', state: 'confirmed', amount: { amount: '10.00', currency: 'EUR' }, by: { kind: 'user', user_id: 'u1' }, reason: null, at: '2026-11-24T09:00:00Z', ...over })
  it('takes restored records out, and a re-confirmation puts them back', () => {
    const h = (...e: unknown[]) => match('a', { history: e as PaymentMatch['history'] })
    expect(replacedIds(h(ev({ replaced_manual_payment_ids: ['m1', 'm2'] })))).toEqual(['m1', 'm2'])
    expect(replacedIds(h(ev({ replaced_manual_payment_ids: ['m1', 'm2'] }), ev({ action: 'unconfirmed', restored_manual_payment_ids: ['m1', 'm2'] })))).toEqual([])
    expect(replacedIds(h(ev({ replaced_manual_payment_ids: ['m1'] }), ev({ action: 'unconfirmed', restored_manual_payment_ids: ['m1'] }), ev({ replaced_manual_payment_ids: ['m1'] })))).toEqual(['m1'])
  })
})

describe('the Closed list: rejected and reversed matches, read only', () => {
  const closed = () => [
    match('a', { state: 'rejected', version: 2, decided_by: { kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', via: 'session' }, reason: 'wrong month' }),
    match('b', { state: 'reversed', version: 3, decided_by: { kind: 'token', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', via: 'mcp' }, origin: 'user' }),
  ]
  it('lists both outcomes with no action, says who closed each and how, and asks the server for both states', async () => {
    store = closed()
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Gym' })
    extra['GET /api/v1/payment-matches'] = (r) => ok({ items: store.filter((m) => r.query.getAll('state').includes(m.state)), next_cursor: null })
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Closed( \d+)?$/ }))
    const list = await screen.findByRole('table', { name: 'Closed matches' })
    const rent = await details('Rent', list)
    expect(rent).toHaveTextContent('Rejected by you.')
    // A closed match offers no action on the match; Organise and Merchant are the separate disclosures of the bank transaction's category, labels and merchant.
    expect(Array.from(rent.querySelectorAll('button:not(summary)')).filter((b) => !/^(Organise|Merchant of)/.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(0)
    const gym = await details('Gym', list)
    expect(gym).toHaveTextContent('Reversed by an MCP client (not this screen).')
    expect(gym).toHaveTextContent('Via MCP')
    expect(within(gym).queryAllByRole('button').filter((b) => !/^(Organise|Merchant of)/.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(0)
    const names = within(list).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? '').filter((n) => n.startsWith('Organise'))
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2) // each card's control says which transaction it is
    const get = calls.find((c) => c.method === 'GET' && c.path.endsWith('/payment-matches') && c.query.getAll('state').length === 2)!
    expect(get.query.getAll('state')).toEqual(['rejected', 'reversed'])
    expect(get.query.get('order')).toBe('-updated_at') // newest closed first, the server's order
  })

  it('names the bank transaction in its disclosure labels with a formatted, spoken amount (never U+2212 first, never a raw decimal)', async () => {
    const nnbsp = String.fromCharCode(0x202f)
    store = [match('a', { state: 'rejected', version: 2, transaction: { ...match('a').transaction!, amount: { amount: '-1234.50', currency: 'EUR' } } })]
    extra['GET /api/v1/payment-matches'] = (r) => ok({ items: store.filter((m) => r.query.getAll('state').includes(m.state)), next_cursor: null })
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Closed( \d+)?$/ }))
    const list = await screen.findByRole('table', { name: 'Closed matches' })
    await details('Rent', list)
    const labels = within(list).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? '')
    expect(labels.find((n) => n.startsWith('Organise'))).toBe(`Organise the minus 1${nnbsp}234.50 Euro bank transaction of 2026-11-24 matched to Rent`)
    expect(labels).toContain(`Merchant of the minus 1${nnbsp}234.50 Euro bank transaction of 2026-11-24`)
    expect(labels.some((n) => n.includes(String.fromCharCode(0x2212)) || n.includes('-1234.50'))).toBe(false)
  })

  it('filters by outcome and origin on the server, and pages by scrolling', async () => {
    store = closed()
    const seen: string[] = []
    extra['GET /api/v1/payment-matches'] = (r) => {
      seen.push(r.query.toString())
      const states = r.query.getAll('state')
      const origin = r.query.get('origin')
      const items = store.filter((m) => states.includes(m.state) && (!origin || m.origin === origin))
      return r.query.get('cursor') ? ok({ items: [], next_cursor: null }) : ok({ items, next_cursor: states.length === 2 && !origin ? 'c2' : null })
    }
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Closed( \d+)?$/ }))
    await screen.findByRole('table', { name: 'Closed matches' })
    scrollToEnd()
    await waitFor(() => expect(seen.some((q) => q.includes('cursor=c2'))).toBe(true))
    await user.selectOptions(screen.getByLabelText('Outcome'), 'reversed')
    await waitFor(() => expect(seen.some((q) => q === 'state=reversed&order=-updated_at')).toBe(true))
    await user.selectOptions(screen.getByLabelText('Origin'), 'user')
    await waitFor(() => expect(seen.some((q) => q === 'state=reversed&origin=user&order=-updated_at')).toBe(true))
  })

  it('says so when nothing is closed, and when filters hide everything', async () => {
    store = []
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Closed( \d+)?$/ }))
    expect(await screen.findByText(/Nothing is closed yet/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Origin'), 'user')
    expect(await screen.findByText(/No closed matches fit these filters/)).toBeInTheDocument()
  })
})

describe('what an allocation line says before and after it counts', () => {
  it('a suggestion would pay only if confirmed; a confirmed match that does not count says so', async () => {
    // A part of the transaction: the review card says how much would pay (the whole amount is already on its transaction row).
    store = [match('a', { state: 'suggested', amount: { amount: '4.00', currency: 'EUR' } })]
    start()
    const s = await screen.findByRole('article', { name: 'Rent' })
    expect(s).toHaveTextContent(/4\.00.EUR.*of this transaction would pay this occurrence if you confirm it; it does not count yet/)
    expect(s).not.toHaveTextContent(/of this transaction pays this occurrence/)
  })

  it('a confirmed match the bank no longer reports does not count right now', async () => {
    store = [match('a', { state: 'confirmed', needs_review: true, counts_as_evidence: false })]
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const c = await details('Rent')
    expect(c).toHaveTextContent('does not count as payment right now')
    expect(c).not.toHaveTextContent(/of this transaction pays this occurrence/)
  })
})

describe('Undo after a refusal, and the Closed card wording', () => {
  const confirmThenUndo = async (code: string, status = 409) => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[0])
    }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => fail(status, code, 'raw server text')
    start()
    await userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    await clickWhenClickable('Undo')
    return screen.findByRole('alert')
  }

  it.each([
    ['match_undo_window_closed', 'Undo is no longer possible'],
    ['match_undo_not_decider', 'Only the person who confirmed this match can undo it.'],
    ['invalid_match_state', 'This match was not a suggestion before, so it cannot go back to one.'],
  ])('%s: says why and no longer offers Undo', async (code, text) => {
    const alert = await confirmThenUndo(code)
    expect(alert).toHaveTextContent(text)
    expect(alert).not.toHaveTextContent('raw server text')
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  })

  it('a version conflict shows our own message, not the server text, and stops offering the stale Undo', async () => {
    const alert = await confirmThenUndo('version_conflict')
    expect(alert).toHaveTextContent('This match has changed since you saved it')
    expect(alert).toHaveTextContent('no longer offered here')
    expect(alert).not.toHaveTextContent('raw server text')
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  })

  it('a correction undo refused with invalid_match_state shows our own sentence', async () => {
    store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, amount: { amount: '10.00', currency: 'EUR' } })]
    extra['POST /api/v1/payment-matches/a/correct'] = (r) => {
      const amount = (r.body as { amount: { amount: string } }).amount.amount
      if (amount === '10.00') return fail(409, 'invalid_match_state', 'raw server text')
      store = [match('a', { state: 'confirmed', version: 3, counts_as_evidence: true, amount: { amount, currency: 'EUR' } })]
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await user.click(within(card).getByRole('button', { name: 'Correct amount' }))
    await user.clear(within(card).getByLabelText(/Allocated amount/))
    await user.type(within(card).getByLabelText(/Allocated amount/), '7.50')
    await user.click(within(card).getByRole('button', { name: 'Save correction' }))
    await clickWhenClickable('Undo')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('This match is no longer confirmed, so its amount cannot be put back.')
    expect(alert).not.toHaveTextContent('raw server text')
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
  })

  it('words the undo hint as working only while nothing else changed the match or occurrence', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => ok(match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' }))
    start()
    await userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    // One sentence under the title (design review R1): the toast stays short; the rules card says how Undo works.
    expect((await screen.findAllByText(/ It now counts as payment for Rent, November 2026\.$/))[0]).toBeInTheDocument()
    expect(screen.queryByText(/Undo puts it back/)).not.toBeInTheDocument()
    expect(screen.getByText(/You can undo your latest confirmation or rejection until you decide another match/)).toBeInTheDocument()
  })

  it('the Closed view has no Run matching button, and its cards say what did not count and when they closed', async () => {
    store = [
      match('a', { state: 'rejected', version: 2, decided_at: '2026-11-25T09:30:00Z', decided_by: { kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', via: 'session' }, history: [{ action: 'rejected', state: 'rejected', amount: { amount: '10.00', currency: 'EUR' }, by: { kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA' }, reason: null, at: '2026-11-25T09:30:00Z' }] }),
      match('b', { state: 'rejected', version: 3, decided_by: { kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', via: 'token' }, history: [{ action: 'unmatched', state: 'rejected', amount: { amount: '10.00', currency: 'EUR' }, by: { kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA' }, reason: null, at: '2026-11-25T09:30:00Z' }] }),
      match('c', { state: 'reversed', version: 3, decided_by: { kind: 'token', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', via: 'mcp' } }),
    ]
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/occurrences/occ-c'] = ok(occurrence('c'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Gym' })
    extra['GET /api/v1/commitments/c-c'] = ok({ id: 'c-c', name: 'Phone' })
    extra['GET /api/v1/payment-matches'] = (r) => ok({ items: store.filter((m) => r.query.getAll('state').includes(m.state)), next_cursor: null })
    start()
    expect(await screen.findByRole('button', { name: 'Run matching' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: /^Closed( \d+)?$/ }))
    const list = await screen.findByRole('table', { name: 'Closed matches' })
    expect(screen.queryByRole('button', { name: 'Run matching' })).not.toBeInTheDocument()
    const rejected = await details('Rent', list)
    expect(rejected).toHaveTextContent(/Amount proposed 10\.00 EUR.*of this transaction; it did not count as payment/)
    expect(rejected).not.toHaveTextContent('pays this occurrence')
    expect(rejected).toHaveTextContent('Rejected by you. Closed 2026-11-25 09:30 UTC.')
    const unmatched = await details('Gym', list)
    expect(within(unmatched).getByText('Unmatched', { selector: 'span' })).toBeInTheDocument()
    expect(within(unmatched).queryByText('Rejected', { selector: 'span' })).not.toBeInTheDocument()
    expect(unmatched).toHaveTextContent('Unmatched by you, via an API token (it had counted as payment).')
    expect(unmatched).toHaveTextContent(/10\.00 EUR.*of this transaction no longer counts: unmatched/)
    const reversed = await details('Phone', list)
    expect(reversed).toHaveTextContent('no longer counts: payment reversed')
    expect(reversed).not.toHaveTextContent('pays this occurrence')
  })
})

describe('a match whose bank transaction was purged (ADR-0082)', () => {
  it('shows the evidence snapshot and the purge note, no bank text and no action', async () => {
    store = [match('a', {
      state: 'reversed', version: 3, transaction_id: null, transaction: null, counts_as_evidence: false,
      decided_by: { kind: 'user', user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', via: 'session' },
      purged_evidence: { amount: { amount: '-800.00', currency: 'EUR' }, booking_date: '2026-10-02', provider: 'enablebanking', counted: true, purged_at: '2026-11-02T09:00:00Z' },
    })]
    extra['GET /api/v1/payment-matches'] = (r) => ok({ items: store.filter((m) => r.query.getAll('state').includes(m.state)), next_cursor: null })
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Closed( \d+)?$/ }))
    const list = await screen.findByRole('table', { name: 'Closed matches' })
    const card = await details('Rent', list)
    expect(card).toHaveAttribute('data-purged-evidence')
    expect(card).toHaveTextContent('Bank evidence purged on 2026-11-02 (UTC)')
    expect(card).toHaveTextContent('reported by enablebanking')
    expect(card).toHaveTextContent('can no longer change')
    expect(card).not.toHaveTextContent('RENT NOVEMBER')
    expect(within(card).queryAllByRole('button')).toHaveLength(0)
  })
})


describe('opened for one occurrence from the Monthly view', () => {
  it('asks the server for that occurrence only, so a suggestion beyond the first page of the queue is shown', async () => {
    // The queue's first page holds occ-a and has more; occ-b's suggestion is only on a later page.
    const later = match('b')
    extra['GET /api/v1/payment-matches'] = (r) =>
      r.query.get('occurrence_id') === 'occ-b'
        ? ok({ items: r.query.get('state') === 'suggested' ? [later] : [], next_cursor: null })
        : ok({ items: [match('a')], next_cursor: 'c2' })
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Hosting' })
    start('/matches?occurrence=occ-b')
    expect(await screen.findByRole('article', { name: 'Hosting' })).toBeInTheDocument()
    const lists = calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/payment-matches')
    expect(lists.length).toBeGreaterThan(0)
    for (const c of lists) expect(c.query.get('occurrence_id')).toBe('occ-b')
    expect(screen.queryByText('Nothing in this list for that occurrence.')).toBeNull()
    expect(screen.getByTestId('matches-occurrence-note')).toHaveTextContent('Showing the suggestions for one occurrence')
  })

  it('opens the Confirmed list for a row paid by a bank match, filtered to that occurrence', async () => {
    store = [match('a', { state: 'confirmed', counts_as_evidence: true, version: 2 }), match('c', { state: 'confirmed', occurrence_id: 'occ-c' })]
    extra['GET /api/v1/payment-matches'] = (r) => ok({ items: store.filter((m) => m.state === r.query.get('state') && (!r.query.get('occurrence_id') || m.occurrence_id === r.query.get('occurrence_id'))), next_cursor: null })
    start('/matches?occurrence=occ-a&view=confirmed')
    expect(await details('Rent')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Confirmed( \d+)?$/ })).toHaveAttribute('aria-pressed', 'true')
    const last = calls.filter((c) => c.path === '/api/v1/payment-matches' && c.query.get('limit') === null).at(-1)!
    expect(last.query.get('state')).toBe('confirmed')
    expect(last.query.get('occurrence_id')).toBe('occ-a')
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByTestId('matches-occurrence-note')).toHaveTextContent('Showing the confirmed matches of one occurrence')
    // "Show every match" drops the occurrence filter and stays in Confirmed.
    expect(within(screen.getByTestId('matches-occurrence-note')).getByRole('link', { name: 'Show every match' })).toHaveAttribute('href', '/matches?view=confirmed')
  })

  it('narrows the Closed list to the occurrence too, and says so', async () => {
    extra['GET /api/v1/payment-matches'] = () => ok({ items: [], next_cursor: null })
    start('/matches?occurrence=occ-a&view=closed')
    expect(await screen.findByTestId('closed-list')).toBeInTheDocument()
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/payment-matches' && c.query.getAll('state').includes('rejected'))).toBe(true))
    for (const c of calls.filter((c) => c.path === '/api/v1/payment-matches')) expect(c.query.get('occurrence_id')).toBe('occ-a')
    const note = screen.getByTestId('matches-occurrence-note')
    expect(note).toHaveTextContent('Showing the closed matches of one occurrence')
    expect(within(note).getByRole('link', { name: 'Show every closed match' })).toHaveAttribute('href', '/matches?view=closed')
  })
})

describe('the review queue keys and the lost match (S6, spec v2 6.5)', () => {
  it('puts a confirmed match that lost its bank transaction first, with its three actions and no claim that it pays', async () => {
    store = [match('a'), match('lost', { occurrence_id: 'occ-a', state: 'confirmed', version: 2, needs_review: true, counts_as_evidence: false, transaction: { ...match('a').transaction!, id: 'tx-lost', countable: false, no_longer_reported_at: '2026-11-25T00:00:00Z' } })]
    extra['GET /api/v1/me'] = ok({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'commitments:write', 'connections:read'] })
    start()
    const queue = await screen.findByRole('list', { name: /^To review( \d+)?$/ })
    const first = (await within(queue).findAllByRole('article'))[0]!
    expect(first).toHaveAttribute('data-needs-review')
    await waitFor(() => expect(first).toHaveTextContent('Rent · confirmed match lost its bank transaction'))
    expect(first).toHaveTextContent('This match no longer counts as payment')
    expect(first).not.toHaveTextContent('shows as paid')
    expect(within(first).getByRole('link', { name: 'Open transaction' })).toHaveAttribute('href', '/transactions/tx-lost')
    expect(within(first).getByRole('button', { name: 'Unmatch…' })).toBeInTheDocument()
    expect(await within(first).findByRole('button', { name: 'Keep, it was paid' })).toBeInTheDocument()
    // Unmatch has no Undo: it asks first, and Cancel sends nothing.
    await userEvent.click(within(first).getByRole('button', { name: 'Unmatch…' }))
    const dialog = await screen.findByRole('alertdialog')
    // The bank no longer reports it, so no way back is promised.
    expect(dialog).toHaveTextContent('There is no Undo.')
    expect(dialog).not.toHaveTextContent('match it yourself')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(posts()).toEqual([])
  })

  describe('what the bank did to a payment confirmed while it was pending (ADR-0128)', () => {
    const grants = () => (extra['GET /api/v1/me'] = ok({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'commitments:write', 'connections:read'] }))
    const asks = (over: Partial<PaymentMatch>, tx: Partial<NonNullable<PaymentMatch['transaction']>> = {}) => {
      store = [match('a', { state: 'confirmed', version: 2, needs_review: true, counts_as_evidence: false, ...over, transaction: { ...match('a').transaction!, ...tx } })]
      grants()
      start()
      return screen.findByRole('article', { name: /^Rent · / })
    }

    it('booked with another amount: the button says what is kept, and confirming sends no amount', async () => {
      extra['POST /api/v1/payment-matches/a/confirm'] = () => ok((store = [{ ...store[0]!, needs_review: false, review_reason: null, version: 3 }])[0])
      const card = await asks({ review_reason: 'amount_changed', counts_as_evidence: true }, { amount: { amount: '-812.00', currency: 'EUR' } })
      expect(card).toHaveTextContent(/The bank booked 812\.00.* on .*, not the amount it was pending with/)
      await userEvent.click(within(card).getByRole('button', { name: new RegExp('^Keep ' + store[0]!.amount.amount.replace('.', '\\.')) }))
      await waitFor(() => expect(posts()).toHaveLength(1))
      expect(posts()[0]!.body).toEqual({ version: 2 })
    })

    it('more than what is due: asked again, the second press allows it', async () => {
      extra['POST /api/v1/payment-matches/a/confirm'] = (r) => ((r.body as { allow_overpayment?: boolean }).allow_overpayment ? ok((store = [{ ...store[0]!, needs_review: false, version: 3 }])[0]) : fail(409, 'occurrence_overpaid', 'too much'))
      const card = await asks({ review_reason: 'amount_changed', counts_as_evidence: true })
      const keep = within(card).getByRole('button', { name: /^Keep / })
      await userEvent.click(keep)
      expect(await within(card).findByRole('alert')).toHaveTextContent('It is more than what is due')
      await userEvent.click(keep)
      await waitFor(() => expect(posts().at(-1)!.body).toEqual({ version: 2, allow_overpayment: true }))
    })

    it('dropped: says so, offers another payment, and what Keep then records', async () => {
      const card = await asks({ review_reason: 'pending_dropped' }, { booking_status: 'pending', countable: false, no_longer_reported_at: '2026-11-25T00:00:00Z' })
      expect(card).toHaveTextContent('Rent · the bank dropped the pending payment')
      expect(card).toHaveTextContent('This match no longer counts as payment')
      expect(await within(card).findByRole('button', { name: 'Keep, it was paid' })).toBeInTheDocument()
      expect(within(card).getByTestId('keep-note')).toHaveTextContent('Your record then counts as the payment, in place of the bank’s.')
      expect(within(card).getByRole('button', { name: 'Choose the payment…' })).toBeInTheDocument()
    })

    it('reported again after another payment: both were paid, or not for this', async () => {
      extra['POST /api/v1/payment-matches/a/confirm'] = () => ok((store = [{ ...store[0]!, needs_review: false, version: 3 }])[0])
      const card = await asks({ review_reason: 'already_paid', pending: true }, { booking_status: 'pending', countable: false })
      expect(card).toHaveTextContent('nothing is paid twice until you say so')
      expect(within(card).getByRole('button', { name: 'Not for this…' })).toBeInTheDocument()
      await userEvent.click(within(card).getByRole('button', { name: 'Both were paid' }))
      await waitFor(() => expect(posts().at(-1)!.body).toEqual({ version: 2, allow_overpayment: true }))
    })
  })

  it('J focuses the next card and marks it current, C presses its visible Confirm, and keys do nothing in a text field', async () => {
    store = [match('a'), match('b', { occurrence_id: 'occ-b' })]
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Gym' })
    extra['POST /api/v1/payment-matches/b/confirm'] = () => {
      store = [match('a'), match('b', { occurrence_id: 'occ-b', state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[1])
    }
    start()
    const user = userEvent.setup()
    const rent = await screen.findByRole('article', { name: 'Rent' })
    const gym = await screen.findByRole('article', { name: 'Gym' })
    await user.keyboard('j')
    expect(rent).toHaveFocus()
    expect(rent).toHaveAttribute('aria-current', 'true')
    await user.keyboard('j')
    expect(gym).toHaveFocus()
    expect(gym).toHaveAttribute('aria-current', 'true')
    expect(rent).not.toHaveAttribute('aria-current')
    await user.keyboard('k')
    expect(rent).toHaveFocus()
    // Letters typed in a field of the card stay there: no key acts from it.
    await openRejectReason(user, rent)
    const reason = within(rent).getByLabelText('Reason (optional)')
    expect(reason).toHaveFocus()
    await user.keyboard('jcx')
    expect(reason).toHaveValue('jcx')
    expect(posts()).toEqual([])
    await user.keyboard('{Escape}')
    gym.focus()
    await user.keyboard('c')
    expect((await screen.findAllByText(/^Gym paid by/))[0]).toBeInTheDocument()
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/b/confirm'])
  })
})

describe('the queue and the letter shortcuts of the app', () => {
  afterEach(() => localStorage.clear())

  it('G then C opens Commitments and does not confirm the focused card', async () => {
    start()
    const user = userEvent.setup()
    const rent = await screen.findByRole('article', { name: 'Rent' })
    await user.keyboard('j')
    expect(rent).toHaveFocus()
    await user.keyboard('gc')
    expect(await screen.findByRole('heading', { level: 1, name: 'Commitments' })).toBeInTheDocument()
    expect(posts()).toEqual([])
  })

  it('a G held down for longer than two seconds still takes the C after it', async () => {
    start()
    const rent = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.setup().keyboard('j')
    vi.useFakeTimers({ toFake: ['Date'] })
    fireEvent.keyDown(rent, { key: 'g' })
    for (let i = 0; i < 8; i++) {
      vi.setSystemTime(Date.now() + 500)
      fireEvent.keyDown(rent, { key: 'g', repeat: true })
    }
    fireEvent.keyDown(rent, { key: 'c' })
    vi.useRealTimers()
    expect(await screen.findByRole('heading', { level: 1, name: 'Commitments' })).toBeInTheDocument()
    expect(posts()).toEqual([])
  })

  it('with the letters switched off, J, C and X do nothing and no hint names them; the arrows still choose', async () => {
    localStorage.setItem('ledger.letter-keys', 'off')
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    start()
    const user = userEvent.setup()
    const rent = await screen.findByRole('article', { name: 'Rent' })
    await user.keyboard('j')
    expect(rent).not.toHaveFocus()
    act(() => rent.focus())
    await user.keyboard('cx')
    expect(posts()).toEqual([])
    expect(document.querySelectorAll('kbd').length).toBe(document.querySelectorAll('[data-shell-topbar] kbd').length)
    expect(document.querySelector('main [aria-keyshortcuts]')).toBeNull()
    expect(screen.queryByText(/^Keys: J and K/)).toBeNull()
    await user.keyboard('{ArrowDown}')
    expect(within(rent).getAllByRole('radio')[1]).toBeChecked()
  })
})

describe('the decided card with the letters switched off', () => {
  afterEach(() => localStorage.clear())

  it('says how many cards are left without naming J', async () => {
    localStorage.setItem('ledger.letter-keys', 'off')
    store = [match('a'), match('b')]
    extra['POST /api/v1/payment-matches/a/reject'] = () => {
      store = [match('a', { state: 'rejected', version: 2 }), store[1]!]
      return ok(store[0])
    }
    start()
    const rent = (await screen.findAllByRole('article', { name: 'Rent' }))[0]!
    await userEvent.click(within(rent).getByRole('button', { name: 'Reject' }))
    expect(await screen.findByTestId('cards-left')).toHaveTextContent(/left to review below\.$/)
  })
})

describe('X on the focused card', () => {
  it('rejects in one step, the same as its Reject button', async () => {
    extra['POST /api/v1/payment-matches/a/reject'] = () => {
      store = [match('a', { state: 'rejected', version: 2 })]
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    await screen.findByRole('article', { name: 'Rent' })
    await user.keyboard('jx')
    expect(await screen.findByText('Rejected: Rent, November 2026')).toBeInTheDocument()
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/reject'])
  })
})

describe('C-UI-S6-2: a pending card is inert, and Keep records at most once', () => {
  const lostMatch = () =>
    match('lost', { occurrence_id: 'occ-a', state: 'confirmed', version: 2, needs_review: true, counts_as_evidence: false, transaction: { ...match('a').transaction!, id: 'tx-lost', countable: false, no_longer_reported_at: '2026-11-25T00:00:00Z' } })
  const writer = () => ({ 'GET /api/v1/me': ok({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'commitments:write', 'connections:read'] }) })
  const keeps = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/occurrences/occ-a/manual-payments')

  it('ignores the radios, the arrow keys, X and "Reject both" while Confirm selected is saving', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    extra['POST /api/v1/payment-matches/a/confirm'] = async () => {
      await gate
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' }), match('b', { occurrence_id: 'occ-a' })]
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await user.click(within(card).getByRole('button', { name: 'Confirm selected' }))
    expect(await within(card).findAllByText('Not confirmed yet')).not.toHaveLength(0)
    expect(card).toHaveAttribute('aria-busy', 'true')
    const [ra, rb] = within(card).getAllByRole('radio') as [HTMLInputElement, HTMLInputElement]
    expect(rb).toBeDisabled()
    await user.click(rb)
    expect(ra).toBeChecked()
    card.focus()
    await user.keyboard('{ArrowDown}')
    expect(ra).toBeChecked()
    await user.keyboard('x')
    const rejectAll = within(card).getByRole('button', { name: 'Reject both…' })
    expect(rejectAll).toHaveAttribute('aria-disabled', 'true')
    await user.click(rejectAll)
    expect(within(card).queryByRole('form', { name: 'Reject both' })).not.toBeInTheDocument()
    // The card still shows its own save: the selection change did not remount it.
    expect(within(card).getByRole('button', { name: 'Saving…' })).toBeInTheDocument()
    await act(async () => release())
    await screen.findAllByText(/^Rent paid by/)
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/confirm'])
  })

  it('a "Reject both" form opened before a Confirm cannot send while the Confirm is saving', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    extra['POST /api/v1/payment-matches/a/confirm'] = async () => {
      await gate
      return ok(match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' }))
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await user.click(within(card).getByRole('button', { name: 'Reject both…' }))
    const form = within(card).getByRole('form', { name: 'Reject both' })
    await user.click(within(card).getByRole('button', { name: 'Confirm selected' }))
    expect(await within(card).findAllByText('Not confirmed yet')).not.toHaveLength(0)
    await user.click(within(form).getByRole('button', { name: 'Reject both now' }))
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/confirm'])
    await act(async () => release())
  })

  it('Keep records the payment once: a second press before the occurrence reloads sends nothing, and the POST names the occurrence version', async () => {
    let paid = false
    let releaseOcc: (() => void) | null = null
    let held: Promise<void> | null = null
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['GET /api/v1/occurrences/occ-a'] = async () => {
      if (held) await held
      return ok({ ...occurrence('a'), version: paid ? 2 : 1, payment: paid ? { status: 'paid', manual_evidence_count: 1, bank_evidence_count: 0 } : { status: 'unpaid', manual_evidence_count: 0, bank_evidence_count: 0 } })
    }
    extra['POST /api/v1/occurrences/occ-a/manual-payments'] = () => {
      // The occurrence's refetch is held back: the card has to stay safe in the gap.
      held = new Promise<void>((r) => (releaseOcc = r))
      paid = true
      return ok({ id: 'mp1', occurrence_id: 'occ-a', amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-24', note: null, version: 1, replaced_by_match_id: null }, 201)
    }
    start()
    const user = userEvent.setup()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    await user.click(await within(card).findByRole('button', { name: 'Keep, it was paid' }))
    expect((await screen.findAllByText('Payment recorded'))[0]).toBeInTheDocument()
    expect(screen.getAllByText(/^Rent, November 2026 paid/)[0]).toBeInTheDocument()
    const again = within(card).queryByRole('button', { name: 'Keep, it was paid' })
    if (again) await user.click(again)
    expect(keeps()).toHaveLength(1)
    expect(keeps()[0]!.headers['If-Match']).toBe('"1"')
    await act(async () => releaseOcc?.())
    await waitFor(() => expect(card).toHaveTextContent('your manual record of the payment does'))
    expect(within(card).queryByRole('button', { name: 'Keep, it was paid' })).not.toBeInTheDocument()
    expect(keeps()).toHaveLength(1)
  })

  it('a Keep with no answer says the payment may be recorded', async () => {
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['POST /api/v1/occurrences/occ-a/manual-payments'] = () => fail(500, 'internal', 'boom')
    start()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    await userEvent.click(await within(card).findByRole('button', { name: 'Keep, it was paid' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not confirmed')
    expect(alert).toHaveTextContent('The payment may be recorded')
    expect(alert).not.toHaveTextContent(/Nothing was recorded|Not saved/)
  })

  it('does not offer Keep when the occurrence is already paid', async () => {
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['GET /api/v1/occurrences/occ-a'] = ok({ ...occurrence('a'), payment: { status: 'paid', manual_evidence_count: 0, bank_evidence_count: 1 } })
    start()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Unmatch…' })).toBeInTheDocument())
    await waitFor(() => expect(card).toHaveTextContent('Rent · confirmed match lost'))
    expect(within(card).queryByRole('button', { name: 'Keep, it was paid' })).not.toBeInTheDocument()
  })

  it('never adds Keep on top of a partial manual record: it points to that record instead', async () => {
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['GET /api/v1/occurrences/occ-a'] = ok({ ...occurrence('a'), payment: { status: 'partially_paid', manual_evidence_count: 1, bank_evidence_count: 0 } })
    start()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    const note = await within(card).findByTestId('keep-partial')
    expect(note).toHaveTextContent('already has a manual record')
    expect(within(note).getByRole('link', { name: /Monthly view/ })).toHaveAttribute('href', expect.stringContaining('/month'))
    expect(within(card).queryByRole('button', { name: 'Keep, it was paid' })).not.toBeInTheDocument()
    expect(card).not.toHaveTextContent('your manual record of the payment does')
  })

  it("Keep's Undo deletes exactly the saved record, and a refusal that can never succeed drops the Undo", async () => {
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['POST /api/v1/occurrences/occ-a/manual-payments'] = ok({ id: 'mp7', occurrence_id: 'occ-a', amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-24', note: null, version: 3, replaced_by_match_id: null }, 201)
    extra['DELETE /api/v1/occurrences/occ-a/manual-payments/mp7'] = fail(404, 'not_found', 'raw server text')
    start()
    const user = userEvent.setup()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    await user.click(await within(card).findByRole('button', { name: 'Keep, it was paid' }))
    await clickWhenClickable('Undo')
    const del = await waitFor(() => {
      const d = calls.filter((c) => c.method === 'DELETE')
      expect(d).toHaveLength(1)
      return d[0]!
    })
    expect(del.path).toBe('/api/v1/occurrences/occ-a/manual-payments/mp7')
    expect(del.headers['If-Match']).toBe('"3"')
    expect((await screen.findAllByText(/no longer there/))[0]).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Try Undo again/)).not.toBeInTheDocument()
  })

  const keepThenUndo = async (remove: Handler) => {
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['POST /api/v1/occurrences/occ-a/manual-payments'] = ok({ id: 'mp7', occurrence_id: 'occ-a', amount: { amount: '10.00', currency: 'EUR' }, paid_on: '2026-11-24', note: null, version: 3, replaced_by_match_id: null }, 201)
    extra['DELETE /api/v1/occurrences/occ-a/manual-payments/mp7'] = remove
    start()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    await userEvent.click(await within(card).findByRole('button', { name: 'Keep, it was paid' }))
    await clickWhenClickable('Undo')
  }

  it.each(foreign)("Keep's Undo does not say the record is gone after a 404 %s, and reads the occurrence again", async (_, reply) => {
    await keepThenUndo(reply)
    expect((await screen.findAllByText('Undo not confirmed.'))[0]).toBeInTheDocument()
    expect(screen.queryByText(/no longer there|deleted elsewhere|was removed/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    const del = calls.findIndex((c) => c.method === 'DELETE')
    await waitFor(() => expect(calls.slice(del + 1).some((c) => c.path === '/api/v1/occurrences/occ-a')).toBe(true))
  })

  it("Keep's Undo that finds the record gone after an unanswered try says it was perhaps that try", async () => {
    let n = 0
    await keepThenUndo(() => (++n === 1 ? { status: 404, json: {} } : fail(404, 'not_found', 'no such record')))
    expect((await screen.findAllByText('Undo not confirmed.'))[0]).toBeInTheDocument()
    await clickWhenClickable('Undo')
    expect((await screen.findAllByText(/perhaps by your earlier try/))[0]).toBeInTheDocument()
    expect(screen.queryByText(/deleted elsewhere/)).not.toBeInTheDocument()
  })

  // Staff review of #314, low items.
  it('after a 409 on Keep says nothing was recorded, and shows no "Recorded…" line', async () => {
    store = [lostMatch()]
    Object.assign(extra, writer())
    extra['POST /api/v1/occurrences/occ-a/manual-payments'] = () => fail(409, 'version_conflict', 'The occurrence changed since you read it.', { reconciliation: { current_version: 2 } })
    start()
    const user = userEvent.setup()
    const card = (await within(await screen.findByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    await user.click(await within(card).findByRole('button', { name: 'Keep, it was paid' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Nothing was recorded.')
    // The occurrence reloads at the same version here, so the lock stays on: still no claim that anything was recorded.
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/occurrences/occ-a').length).toBeGreaterThan(1))
    await act(async () => {})
    expect(card).not.toHaveTextContent(/Recorded/)
    expect(screen.queryByText('Payment recorded')).not.toBeInTheDocument()
    expect(keeps()).toHaveLength(1)
  })

  it('ignores Confirm selected and C while "Reject both" is saving', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    store = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    extra['POST /api/v1/payment-matches/reject-group'] = async () => {
      await gate
      store = ['a', 'b'].map((id) => match(id, { occurrence_id: 'occ-a', state: 'rejected', version: 2 }))
      return ok({ occurrence_id: 'occ-a', occurrence_version: 2, matches: store })
    }
    start()
    const user = userEvent.setup()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await user.click(within(card).getByRole('button', { name: 'Reject both…' }))
    const form = within(card).getByRole('form', { name: 'Reject both' })
    await user.click(within(form).getByRole('button', { name: 'Reject both now' }))
    expect(await within(form).findAllByText('Not confirmed yet')).not.toHaveLength(0)
    expect(card).toHaveAttribute('aria-busy', 'true')
    const confirm = within(card).getByRole('button', { name: 'Confirm selected' })
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    await user.click(confirm)
    card.focus()
    await user.keyboard('c')
    await act(async () => release())
    expect(await screen.findByText(/^Rejected 2 suggestions for/)).toBeInTheDocument()
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/reject-group'])
  })
})

describe('staff review round 1: the lost list, refused Undo focus and the correction Undo', () => {
  const lostMatch = (id = 'lost') =>
    match(id, { occurrence_id: 'occ-a', state: 'confirmed', version: 2, needs_review: true, counts_as_evidence: false, transaction: { ...match('a').transaction!, id: 'tx-' + id, countable: false, no_longer_reported_at: '2026-11-25T00:00:00Z' } })

  it('says so when the lost-match list fails to load, and Try again loads it', async () => {
    let broken = true
    extra['GET /api/v1/payment-matches'] = (r) => {
      if (r.query.get('needs_review') === 'true') return broken ? fail(500, 'internal', 'boom') : ok({ items: [lostMatch()], next_cursor: null })
      return ok({ items: [match('a')], next_cursor: null })
    }
    start()
    const state = await screen.findByTestId('lost-state')
    await waitFor(() => expect(state).toHaveTextContent('Could not check for confirmed matches whose bank payment changed or is gone'))
    expect(state).toHaveAttribute('role', 'alert')
    broken = false
    await userEvent.click(within(screen.getByTestId('lost-state')).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByTestId('lost-state')).not.toBeInTheDocument())
    const first = (await within(screen.getByRole('list', { name: /^To review( \d+)?$/ })).findAllByRole('article'))[0]!
    expect(first).toHaveAttribute('data-needs-review')
  })

  it('reads every page of lost matches by scrolling', async () => {
    extra['GET /api/v1/payment-matches'] = (r) => {
      if (r.query.get('needs_review') === 'true')
        return r.query.get('cursor') ? ok({ items: [lostMatch('lost2')], next_cursor: null }) : ok({ items: [lostMatch()], next_cursor: 'p2' })
      return ok({ items: [], next_cursor: null })
    }
    start()
    await waitFor(() => expect(document.querySelectorAll('[data-needs-review]')).toHaveLength(1))
    scrollToEnd()
    await waitFor(() => expect(document.querySelectorAll('[data-needs-review]')).toHaveLength(2))
    expect(await screen.findByText('All matches to check are shown.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Load more|Try again/ })).not.toBeInTheDocument()
  })

  it('moves focus to Dismiss in the same notification when a refused Undo removes its button', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, undo: 'unconfirm' })]
      return ok(store[0])
    }
    extra['POST /api/v1/payment-matches/a/unconfirm'] = () => fail(409, 'match_undo_window_closed', 'raw server text')
    start()
    await userEvent.click(within(await screen.findByRole('article', { name: 'Rent' })).getByRole('button', { name: 'Confirm' }))
    await clickWhenClickable('Undo')
    await screen.findByRole('alert')
    await waitFor(() => expect(document.activeElement).toHaveAttribute('aria-label', 'Dismiss notification'))
    expect(document.activeElement!.closest('[data-toast]')).toHaveTextContent('Undo is no longer possible')
  })

  it('the correction Undo sends the old amount and currency on the saved version', async () => {
    store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true, amount: { amount: '10.00', currency: 'EUR' } })]
    extra['POST /api/v1/payment-matches/a/correct'] = (r) => {
      const amount = (r.body as { amount: { amount: string } }).amount.amount
      store = [match('a', { state: 'confirmed', version: amount === '10.00' ? 4 : 3, counts_as_evidence: true, amount: { amount, currency: 'EUR' } })]
      return ok(store[0])
    }
    start()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await user.click(within(card).getByRole('button', { name: 'Correct amount' }))
    await user.clear(within(card).getByLabelText(/Allocated amount/))
    await user.type(within(card).getByLabelText(/Allocated amount/), '7.50')
    await user.click(within(card).getByRole('button', { name: 'Save correction' }))
    await clickWhenClickable('Undo')
    expect((await screen.findAllByText(/Undone: the amount for Rent, November 2026 is back to 10\.00 EUR/))[0]).toBeInTheDocument()
    const corrects = posts().filter((p) => p.path === '/api/v1/payment-matches/a/correct')
    expect(corrects).toHaveLength(2)
    expect(corrects[1]!.body).toEqual({ version: 3, amount: { amount: '10.00', currency: 'EUR' } })
    expect(corrects[1]!.headers['If-Match']).toBe('"3"')
  })
})

describe('the view pills count from GET /payment-matches/counts (#308)', () => {
  it('shows to_review, confirmed and closed, counting a suggested match that needs review once', async () => {
    store = [match('a', { needs_review: true }), match('b', { occurrence_id: 'occ-a' }), match('c', { state: 'confirmed', occurrence_id: 'occ-a', counts_as_evidence: true, version: 2 }), match('d', { state: 'rejected', occurrence_id: 'occ-a', version: 2 })]
    start()
    const pills = await screen.findByRole('group', { name: 'Show' })
    expect(await within(pills).findByRole('button', { name: 'To review 2' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(pills).getByRole('button', { name: 'Confirmed 1' })).toBeInTheDocument()
    expect(within(pills).getByRole('button', { name: 'Closed 1' })).toBeInTheDocument()
    expect(calls.some((c) => c.path === '/api/v1/payment-matches/counts')).toBe(true)
  })

  it('shows no counts on a list narrowed to one occurrence, since they count every match', async () => {
    start('/matches?occurrence=occ-a')
    await screen.findByRole('article', { name: 'Rent' })
    // The counts have loaded (and are not shown): they count every match, not this occurrence's.
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/payment-matches/counts')).toBe(true))
    await act(async () => {})
    const pills = screen.getByRole('group', { name: 'Show' })
    expect(within(pills).getByRole('button', { name: 'To review' })).toBeInTheDocument()
    expect(within(pills).getByRole('button', { name: 'Confirmed' })).toBeInTheDocument()
  })
})

describe('a double press never decides the next match (ADR-0101, point 12)', () => {
  const gym = () => match('b', { occurrence_id: 'occ-b' })
  beforeEach(() => {
    store = [match('a'), gym()]
    extra['GET /api/v1/occurrences/occ-b'] = ok(occurrence('b'))
    extra['GET /api/v1/commitments/c-b'] = ok({ id: 'c-b', name: 'Gym' })
    for (const id of ['a', 'b'])
      extra['POST /api/v1/payment-matches/' + id + '/confirm'] = () => {
        const saved = { ...store.find((m) => m.id === id)!, state: 'confirmed' as const, version: 2, counts_as_evidence: true }
        store = store.map((m) => (m.id === id ? saved : m))
        return ok(saved)
      }
  })
  const queue = () => screen.getByRole('list', { name: 'To review' })

  it('keeps the decided card in its place with no decision control, and keeps the focus on it', async () => {
    start()
    const user = userEvent.setup()
    await screen.findByRole('article', { name: 'Gym' })
    await user.keyboard('jc')
    const decided = await within(queue()).findByRole('article', { name: /^Confirmed: Rent/ })
    expect(within(queue()).getAllByRole('article')[0]).toBe(decided)
    expect(within(decided).queryByRole('button', { name: /^(Confirm|Reject|Correct)/ })).not.toBeInTheDocument()
    await waitFor(() => expect(decided).toHaveFocus())
    // C and X do nothing here, however often; J goes on to the next card still to decide.
    await user.keyboard('ccx')
    expect(posts()).toHaveLength(1)
    await user.keyboard('j')
    expect(screen.getByRole('article', { name: 'Gym' })).toHaveFocus()
    await user.keyboard('c')
    await within(queue()).findByRole('article', { name: /^Confirmed: Gym/ })
    expect(posts().map((p) => p.path)).toEqual(['/api/v1/payment-matches/a/confirm', '/api/v1/payment-matches/b/confirm'])
    expect(screen.getByTestId('all-decided')).toHaveTextContent('Nothing left to review')
  })

  it('ignores the second click of a double click on a decision button', async () => {
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    fireEvent.click(within(card).getByRole('button', { name: 'Confirm' }), { detail: 2 })
    // A save starts a moment after its press: give a wrongly started one the time to reach the server.
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(posts()).toHaveLength(0)
  })

  it('a refused decision leaves the card as it was', async () => {
    extra['POST /api/v1/payment-matches/a/confirm'] = () => fail(500, 'internal', 'boom')
    start()
    const card = await screen.findByRole('article', { name: 'Rent' })
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Not confirmed')
    expect(within(card).getByRole('button', { name: 'Confirm' })).toBeEnabled()
    expect(card).not.toHaveAttribute('data-decided')
  })
})

describe('a decision that is out or unanswered is remembered by the page (ADR-0116)', () => {
  const two = () => [match('a'), match('b', { occurrence_id: 'occ-a' })]
  const decided = (id: string, state: 'confirmed' | 'rejected', over: Partial<PaymentMatch> = {}) =>
    match(id, { occurrence_id: 'occ-a', state, version: 2, counts_as_evidence: state === 'confirmed', decided_by: { kind: 'user', user_id: null }, ...over })
  /** Holds the request. `lose` ends it without an answer, after the server has done `stored` or nothing. */
  const held = (path: string, stored?: () => PaymentMatch[]) => {
    let lose!: () => void
    const gate = new Promise<void>((r) => (lose = r))
    extra['POST ' + path] = async () => {
      if (stored) store = stored()
      await gate
      throw new TypeError('Failed to fetch')
    }
    return () => act(async () => lose())
  }
  const open = async () => {
    calls = installApi(routes())
    const client = makeQueryClient()
    renderApp('/matches', client)
    return { user: userEvent.setup(), card: await screen.findByRole('article', { name: 'Rent' }), read: () => act(async () => {
      await client.refetchQueries({ queryKey: ['payment-matches'] })
      // The query library tells its observers a moment later: the page has then drawn the new list.
      await new Promise((r) => setTimeout(r, 20))
    }) }
  }
  const main = () => screen.getByRole('main')
  const nothingDone = () => expect(main()).not.toHaveTextContent('Nothing was done')

  it.each([
    ['Confirm', 'confirm', 'confirmed', 'confirmation'],
    ['Reject', 'reject', 'rejected', 'rejection'],
  ] as const)('%s, stored and the answer lost: the card stays, says it was not confirmed as saved and what stands', async (button, action, state, noun) => {
    const lose = held('/api/v1/payment-matches/a/' + action, () => [decided('a', state)])
    const { user, card, read } = await open()
    await user.click(within(card).getByRole('button', { name: button }))
    await read()
    expect(card).toBeInTheDocument()
    expect(card).toHaveTextContent('Not confirmed yet')
    expect(card).not.toHaveTextContent('No longer in this list')
    nothingDone()
    await lose()
    const alert = await within(card).findByRole('alert')
    await waitFor(() => expect(alert).toHaveTextContent('No answer to your ' + noun + ' came back. The match is ' + state + ' now, perhaps by your press.'))
    // Read again, the server is not said to be out of reach, and the chip does not say that the payment failed.
    expect(within(alert).getByText('No answer').closest('[data-status]')).toHaveAttribute('data-status', 'stale')
    expect(alert).not.toHaveTextContent(/Not confirmed|Cannot reach/)
    nothingDone()
    // Nothing on the card decides it a second time.
    for (const name of ['Confirm', 'Reject', 'Try again']) expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument()
    expect(posts()).toHaveLength(1)
    // Dismissed, the place still does not say that nothing was done.
    await user.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    const gone = await screen.findByRole('article', { name: /^No answer: Rent/ })
    // Dismissed: the message does not come back in the closed card.
    expect(gone).not.toHaveTextContent('came back')
    nothingDone()
  })

  it('not stored: the card stays with the lost answer and says that the server still shows a suggestion', async () => {
    const lose = held('/api/v1/payment-matches/a/confirm')
    const { user, card, read } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await read()
    await lose()
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Not confirmed')
    await waitFor(() => expect(alert).toHaveTextContent('The server still shows it as a suggestion. It may be saved: check before you try again.'))
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(card).not.toHaveTextContent('not confirmed')
  })

  it('somebody else decided it after a lost answer: they are named, not the try', async () => {
    const lose = held('/api/v1/payment-matches/a/confirm', () => [decided('a', 'rejected', { decided_by: { kind: 'system', user_id: null } })])
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    await waitFor(() => expect(card).toHaveTextContent('The match is rejected now, decided by the matching engine.'))
  })

  it('a second try refused as changed, when the engine decided meanwhile: not said to be perhaps by the try', async () => {
    const lose = held('/api/v1/payment-matches/a/confirm')
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    const again = await within(card).findByRole('button', { name: 'Try again' })
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      const current = decided('a', 'rejected', { decided_by: { kind: 'system', user_id: null } })
      store = [current]
      return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 2, current } })
    }
    installApi(routes())
    await user.click(again)
    await waitFor(() => expect(card).toHaveTextContent('Your first try was not confirmed as saved, and this match changed since: it is rejected now.'))
    expect(card).not.toHaveTextContent('perhaps by')
  })

  it('a second try that is refused says nothing about the first', async () => {
    const lose = held('/api/v1/payment-matches/a/confirm')
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    const again = await within(card).findByRole('button', { name: 'Try again' })
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      const current = decided('a', 'confirmed')
      store = [current]
      return fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 2, current } })
    }
    installApi(routes())
    await user.click(again)
    await waitFor(() => expect(card).toHaveTextContent('Your first try was not confirmed as saved, and this match changed since, perhaps by it: it is confirmed now.'))
    expect(card).not.toHaveTextContent('Not saved')
  })

  it('a decision made elsewhere, with nothing sent from here, is still reported as that', async () => {
    const { card, read } = await open()
    store = [decided('a', 'rejected')]
    await read()
    await waitFor(() => expect(main()).toHaveTextContent('It was decided or changed elsewhere. Nothing was done from this card.'))
    expect(card).not.toBeInTheDocument()
  })

  it('Confirm selected: the lost confirmation is named beside the other transaction', async () => {
    store = two()
    const lose = held('/api/v1/payment-matches/a/confirm', () => [decided('a', 'confirmed'), two()[1]!])
    const { user, card, read } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm selected' }))
    await read()
    expect(within(card).getAllByRole('radio')).toHaveLength(2)
    expect(within(card).getAllByRole('radio')[0]).toBeChecked()
    await lose()
    await within(card).findByRole('alert')
    await user.click(within(card).getAllByRole('radio')[1]!)
    const note = card.querySelector('[data-asked="a"]')!
    await waitFor(() => expect(note).toHaveTextContent('No answer to your confirmation of Landlord Ltd, '))
    expect(note).toHaveTextContent('id …tx-a')
    await waitFor(() => expect(note).toHaveTextContent('came back. The match is confirmed now, perhaps by your press.'))
    expect(note).not.toHaveTextContent('Not confirmed')
    expect(posts()).toHaveLength(1)
  })

  it('Reject both, stored and the answer lost: each rejection is said to be unconfirmed, never that nothing was done', async () => {
    store = two()
    const lose = held('/api/v1/payment-matches/reject-group', () => [decided('a', 'rejected'), decided('b', 'rejected')])
    const { user, card, read } = await open()
    await user.click(within(card).getByRole('button', { name: /Reject both/ }))
    await user.click(within(card).getByRole('button', { name: 'Reject both now' }))
    await read()
    expect(card).toBeInTheDocument()
    expect(card).not.toHaveTextContent('No longer in this list')
    nothingDone()
    await lose()
    const gone = await screen.findByRole('article', { name: /^No answer: Rent/ })
    // Both stand the same: one line.
    await waitFor(() => expect(gone).toHaveTextContent('No answer to your rejection of both came back. Both matches are rejected now, perhaps by your press.'))
    expect(gone.querySelectorAll('[data-asked]')).toHaveLength(1)
    expect(gone).not.toHaveTextContent(/Not confirmed|Not rejected|Cannot reach/)
    nothingDone()
    expect(posts()).toHaveLength(1)
  })

  it('Reject both, not stored: the form says what the server still shows', async () => {
    store = two()
    const lose = held('/api/v1/payment-matches/reject-group')
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: /Reject both/ }))
    await user.click(within(card).getByRole('button', { name: 'Reject both now' }))
    await lose()
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('The server still shows these as suggestions. It may be saved: check before you try again.'))
    expect(within(card).getByRole('alert')).toHaveTextContent('Not rejected')
    expect(card).not.toHaveTextContent(/Not confirmed|Cannot reach/)
    // Said once, by the form.
    expect(card.querySelectorAll('[data-asked]')).toHaveLength(1)
  })

  const rejectBoth = async (user: ReturnType<typeof userEvent.setup>, card: HTMLElement) => {
    await user.click(within(card).getByRole('button', { name: /Reject both/ }))
    await user.click(within(card).getByRole('button', { name: 'Reject both now' }))
  }
  const conflict = (current: PaymentMatch) => fail(409, 'version_conflict', 'The match changed since you read it.', { reconciliation: { current_version: 2, current } })

  it('Reject both lost, one confirmed by somebody else meanwhile: both are said, and focus stays on the card', async () => {
    store = two()
    const lose = held('/api/v1/payment-matches/reject-group', () => [decided('a', 'confirmed', { decided_by: { kind: 'system', user_id: null } }), two()[1]!])
    const { user, card } = await open()
    await rejectBoth(user, card)
    await lose()
    await waitFor(() => expect(within(card).queryByRole('radio')).not.toBeInTheDocument())
    await waitFor(() => expect(card).toHaveTextContent('The match is confirmed now, decided by the matching engine.'))
    expect(card).toHaveTextContent('No answer to your rejection of Landlord Ltd, ')
    expect(card).toHaveTextContent('The server still shows it as a suggestion.')
    expect(card).toContainElement(document.activeElement as HTMLElement)
  })

  it('Reject both pressed again after a stored first try: no notice that none was rejected', async () => {
    store = two()
    const lose = held('/api/v1/payment-matches/reject-group')
    const { user, card } = await open()
    await rejectBoth(user, card)
    await lose()
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('Not rejected'))
    extra['POST /api/v1/payment-matches/reject-group'] = () => {
      store = [decided('a', 'rejected'), decided('b', 'rejected')]
      return conflict(store[0]!)
    }
    installApi(routes())
    await user.click(within(card).getByRole('button', { name: 'Reject both now' }))
    expect(await screen.findByText(/Your first try was not confirmed as saved, and these suggestions changed since, perhaps by it/)).toBeInTheDocument()
    await waitFor(() => expect(main()).toHaveTextContent('Both matches are rejected now, perhaps by your press.'))
    expect(document.body).not.toHaveTextContent(/none was rejected|Not rejected/)
  })

  it('Reject both pressed again and refused for another reason: nothing is said about the first', async () => {
    store = two()
    const lose = held('/api/v1/payment-matches/reject-group')
    const { user, card } = await open()
    await rejectBoth(user, card)
    await lose()
    await within(card).findByRole('alert')
    extra['POST /api/v1/payment-matches/reject-group'] = () => fail(429, 'rate_limited', 'Too many requests.')
    installApi(routes())
    await user.click(within(card).getByRole('button', { name: 'Reject both now' }))
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('Too many requests. This try was refused.'))
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('Your first rejection of both was not confirmed as saved. The server still shows these as suggestions.'))
    expect(card).not.toHaveTextContent(/Nothing was saved|none was rejected/)
  })

  it.each([
    [403, 'forbidden'],
    [429, 'rate_limited'],
  ])('a second try refused with %i after a stored first one does not say that the match is unchanged', async (status, code) => {
    const lose = held('/api/v1/payment-matches/a/confirm')
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    const again = await within(card).findByRole('button', { name: 'Try again' })
    extra['POST /api/v1/payment-matches/a/confirm'] = () => {
      store = [decided('a', 'confirmed')]
      return fail(status, code, 'Refused for now.')
    }
    installApi(routes())
    await user.click(again)
    await waitFor(() => expect(card).toHaveTextContent('Refused for now. This try was refused. No answer to your first confirmation came back. The match is confirmed now, perhaps by your press.'))
    expect(card).not.toHaveTextContent(/unchanged|Nothing was saved|Not saved/)
    expect(within(card).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it.each(['Confirm', 'Reject'])('%s, stored: keyboard focus goes to the message when the button leaves', async (button) => {
    const state = button === 'Confirm' ? 'confirmed' : 'rejected'
    const lose = held('/api/v1/payment-matches/a/' + button.toLowerCase(), () => [decided('a', state)])
    const { user, card } = await open()
    within(card).getByRole('button', { name: button }).focus()
    await user.keyboard('{Enter}')
    await lose()
    await waitFor(() => expect(within(card).queryByRole('button', { name: button })).not.toBeInTheDocument())
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveFocus())
  })

  it('taken back with Undo after a lost answer: not "it may be saved", and no second try', async () => {
    const lose = held('/api/v1/payment-matches/a/confirm', () => [match('a', { version: 3 })])
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    await waitFor(() => expect(card).toHaveTextContent('The match changed since: it is a suggestion now.'))
    expect(card).not.toHaveTextContent('may be saved')
    expect(within(card).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('taken back with Undo by this person after a lost answer: said as undone, not as a try that was not saved', async () => {
    const undone = match('a', { version: 3, history: [{ action: 'unconfirmed', state: 'suggested', amount: { amount: '10.00', currency: 'EUR' }, by: { kind: 'user', user_id: null }, reason: null, at: '2026-11-24T09:00:00Z' }] })
    const lose = held('/api/v1/payment-matches/a/confirm', () => [undone])
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    await waitFor(() => expect(card).toHaveTextContent('No answer to your confirmation came back. You have undone it since: the match is a suggestion now.'))
    expect(card).not.toHaveTextContent(/not confirmed as saved|may be saved|Not confirmed/)
  })

  it('Reject both waiting for the network sends exactly the matches that were shown at the press', async () => {
    store = two()
    extra['POST /api/v1/payment-matches/reject-group'] = () => ok({ items: [decided('a', 'rejected'), decided('b', 'rejected')] })
    const { user, card, read } = await open()
    await user.click(within(card).getByRole('button', { name: /Reject both/ }))
    await user.type(within(card).getByLabelText(/Reason/), 'not ours')
    act(() => onlineManager.setOnline(false))
    fireEvent.submit(within(card).getByRole('form', { name: 'Reject both' }))
    await waitFor(() => expect(card).toHaveTextContent('Not confirmed yet'))
    // A third suggestion for the occurrence arrives, and one of the two changes, while the save waits.
    store = [match('a', { version: 5 }), two()[1]!, match('c', { occurrence_id: 'occ-a' })]
    await read()
    await act(async () => onlineManager.setOnline(true))
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]!.body).toEqual({ matches: [{ id: 'a', version: 1 }, { id: 'b', version: 1 }], reason: 'not ours' })
  })

  it('an undone rejection is not said to have undone a confirmation', async () => {
    const at = '2026-11-24T09:00:00Z'
    const undone = match('a', { version: 3, history: [{ action: 'unrejected', state: 'suggested', amount: { amount: '10.00', currency: 'EUR' }, by: { kind: 'user', user_id: null }, reason: null, at }] })
    const lose = held('/api/v1/payment-matches/a/confirm', () => [undone])
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    await lose()
    await waitFor(() => expect(card).toHaveTextContent('The match changed since: it is a suggestion now. Check it before you decide.'))
    expect(card).not.toHaveTextContent('You have undone it since')
  })

  it.each([
    ['answered', false],
    ['failed', true],
  ])('Reject both, the two reads ending one after the other (the second %s): never more than one line', async (_, fails) => {
    store = two()
    const lose = held('/api/v1/payment-matches/reject-group', () => [decided('a', 'rejected'), decided('b', 'rejected')])
    let end!: () => void
    const gate = new Promise<void>((r) => (end = r))
    extra['GET /api/v1/payment-matches/a'] = () => ok(decided('a', 'rejected'))
    extra['GET /api/v1/payment-matches/b'] = async () => {
      await gate
      return fails ? fail(404, 'not_found', 'gone') : ok(decided('b', 'rejected'))
    }
    const { user, card } = await open()
    await rejectBoth(user, card)
    let most = 0
    const watch = new MutationObserver(() => (most = Math.max(most, document.querySelectorAll('[data-asked]').length)))
    watch.observe(document.body, { subtree: true, childList: true, attributes: true })
    await lose()
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/payment-matches/a')).not.toHaveLength(0))
    await act(() => new Promise((r) => setTimeout(r, 30)))
    expect(most).toBe(1)
    expect(document.querySelectorAll('[data-asked]')).toHaveLength(1)
    await act(async () => end())
    // A read that failed does not hold the line: what each is known to stand at is said.
    await waitFor(() => expect(main()).toHaveTextContent(fails ? 'Both matches' : 'Both matches are rejected now'), { timeout: 100 }).catch((e: unknown) => {
      if (!fails) throw e
    })
    if (fails) await waitFor(() => expect(main()).toHaveTextContent('The match is rejected now, perhaps by your press.'))
    else expect(document.querySelectorAll('[data-asked]')).toHaveLength(1)
    watch.disconnect()
  })

  it.each([
    ['by this person: the earlier try may have been stored', null, '7.50', 'No answer', /Your first try was not confirmed as saved, and it may have been stored: the amount is 7\.50 EUR.* now\./],
    ['by another person', 'u-other', '8.00', 'Not saved: changed elsewhere', 'This match changed elsewhere, so your change was not sent as it was.'],
  ])('Correct amount tried again after a lost answer, the match corrected %s', async (_, user_id, stands, chip, says) => {
    const at = (amount: string, version: number, by: string | null) =>
      match('a', { state: 'confirmed', version, counts_as_evidence: true, amount: { amount, currency: 'EUR' }, history: [{ action: 'corrected', state: 'confirmed', amount: { amount, currency: 'EUR' }, by: { kind: 'user', user_id: by }, reason: null, at: '2026-11-24T09:00:00Z' }] })
    store = [match('a', { state: 'confirmed', version: 2, counts_as_evidence: true })]
    extra['POST /api/v1/payment-matches/a/correct'] = () => {
      store = [at(stands, 3, user_id)]
      throw new TypeError('Failed to fetch')
    }
    start()
    await userEvent.click(await screen.findByRole('button', { name: /^Confirmed( \d+)?$/ }))
    const card = await details('Rent')
    await userEvent.click(within(card).getByRole('button', { name: 'Correct amount' }))
    await userEvent.clear(within(card).getByLabelText(/Allocated amount/))
    await userEvent.type(within(card).getByLabelText(/Allocated amount/), '7.5')
    await userEvent.click(within(card).getByRole('button', { name: 'Save correction' }))
    const again = await within(card).findByRole('button', { name: 'Try again' })
    extra['POST /api/v1/payment-matches/a/correct'] = () => fail(409, 'version_conflict', 'changed', { reconciliation: { current_version: 3, current: store[0] } })
    installApi(routes())
    await userEvent.click(again)
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent(says))
    expect(within(card).getByRole('alert')).toHaveTextContent(chip)
    if (user_id) expect(within(card).getByRole('alert')).toHaveTextContent('Your first try was not confirmed as saved.')
    else expect(within(card).getByRole('alert')).not.toHaveTextContent('elsewhere')
  })

  it('leaving the view and coming back while it is out: not confirmed yet, and no second press', async () => {
    const lose = held('/api/v1/payment-matches/a/confirm')
    const { user, card } = await open()
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    const view = (name: RegExp) => user.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name }))
    await view(/^Confirmed/)
    await view(/^To review/)
    const back = await screen.findByRole('article', { name: 'Rent' })
    await waitFor(() => expect(back).toHaveTextContent('Your confirmation has no answer from the server yet.'))
    expect(back).toHaveAttribute('aria-busy', 'true')
    await user.click(within(back).getByRole('button', { name: 'Confirm' }))
    expect(posts()).toHaveLength(1)
    await lose()
    await waitFor(() => expect(back).toHaveTextContent('was not confirmed as saved. The server still shows it as a suggestion.'))
  })
})
