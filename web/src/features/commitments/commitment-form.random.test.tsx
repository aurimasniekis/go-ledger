import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { InRouter } from '@/test/router-context'
import { CommitmentForm } from './commitment-form'
import { commitment } from './fixtures'
import { patchBody, type FormValues } from './form-model'
import type { Commitment } from './types'

// Random sequences on the real form: typing the amount, the tolerance and the currency (also half typed), saving, changes
// made elsewhere, and choosing a side. The seeds are fixed, so a failure names a sequence that can be run again.
//
// The rule: a tolerance that is stored, listed, or in the field beside a whole currency code stands under a currency it was
// entered for, by the person or on the server. One typed while the code is half typed counts for the code before and the
// next whole one. A tolerance the person typed for another currency than the commitment's is not lost in a conflict: the
// same number with the same currency stays in the field, or is offered after "You had:". What a save stores is what the
// fields showed when Save was pressed. A value given up with "Keep the newer value" is never in a field, offered or
// stored again; only the sequences with a new number each time, amounts too, can tell it apart from the others.

afterEach(cleanup)

// Fixed and printed: seeds 1 to SEEDS run in this order every time, so a failure names a seed to run again. Each break
// checked by hand (the tolerance kept under a new currency, a save sent with later values, "Keep the newer value" doing
// nothing) fails at seed 1, 5 or 4 of these.
const SEEDS = 30
/** Fewest times each outcome must be reached over all seeds; below it the sequences would not test the conflict path. */
const REACH = 5
const STEPS = 40
const CURRENCIES = ['EUR', 'SEK', 'USD']
const HALF = ['', 'S', 'SE', 'EU']

/** mulberry32: a small seeded generator. */
function random(seed: number) {
  let a = seed
  return <T,>(from: readonly T[]): T => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return from[Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * from.length)]!
  }
}

interface Save {
  /** What the fields showed when Save was pressed. */
  shown: { amount: string; currency: string; tolerance: string }
  v: FormValues
  on: Commitment
  resolve: (c: Commitment) => void
  reject: (e: unknown) => void
}

/** How often the sequences reached each thing: a test that reaches no conflict would pass for any form. */
const reached = { refused: 0, chose: 0, saved: 0, gaveUp: 0 }

/**
 * `repeats`: typed tolerances mostly reuse the commitment's number, else every one is new. `givingUp`: amounts are new each
 * time as well, and sides are picked more often.
 */
async function run(seed: number, repeats: boolean, givingUp = false) {
  const pick = random(seed)
  const log: string[] = []
  const allowed = new Set<string>()
  const allow = (amount: string, currency: string) => allowed.add(amount + ' ' + currency)
  const whole = (s: string) => /^[A-Z]{3}$/.test(s)
  // A new number tells which currency it is for. The commitment's own number again is what people type, and what only its
  // currency tells apart from the one already there.
  let numbers = 1
  const fresh = () => ++numbers + '.00'
  const number = () => {
    const theirs = server.match_tolerance?.amount
    return repeats && theirs && pick([true, true, false]) ? theirs : fresh()
  }

  const first = pick(['1.00', '1.00', null])
  let server: Commitment = commitment({ match_tolerance: first ? { amount: first, currency: 'EUR' } : null })
  if (first) allow(first, 'EUR')
  let shown = server
  let pending: Save | undefined
  let show!: (c: Commitment) => void

  /** The numbers the person typed, and those of them they have given up. */
  const own = new Set<string>()
  const given = new Set<string>()
  const typedNumber = (v: string) => {
    own.add(v)
    given.delete(v)
  }
  const fields = () => ({ amount: amount.value, currency: currency.value, tolerance: tolerance.value })
  function Host() {
    const [c, setC] = useState(server)
    show = setC
    return <CommitmentForm mode="edit" commitment={c} onSave={(v, on) => new Promise<Commitment>((resolve, reject) => (pending = { shown: atSave, v, on: on!, resolve, reject }))} onCancel={() => {}} />
  }
  let atSave: Save['shown']
  // The preview of a change is not what these sequences are about: its question never leaves (no fetch answers it).
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><InRouter><Host /></InRouter></QueryClientProvider>)
  const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
  const amount = input('Amount per due date')
  const currency = input('Currency')
  const tolerance = input('Match tolerance (optional)')
  const notes = input('Notes (optional)')
  const form = screen.getByRole('form', { name: 'Edit commitment' })

  /** The last whole code the field held, and a tolerance typed while it held none. */
  let lastWhole = 'EUR'
  let unassigned: string | undefined
  /** The tolerance in the field is one the person typed, since the form last took the server's values. */
  let typed = false

  const check = (what: string, text: string) => {
    const fail = (t: string) => `seed ${seed}: ${what}: ${t}\n${log.join('\n')}`
    for (const m of text.matchAll(/match tolerance (\d+\.\d+) ?([A-Z]*)|Match tolerance (\d+\.\d+) ([A-Z]*) was removed|Match tolerance\. Now (\d+\.\d+) ([A-Z]*)|Match tolerance\..*?(?:You had|yours): (\d+\.\d+) ([A-Z]*)/g)) {
      const [a, c] = [m[1] ?? m[3] ?? m[5] ?? m[7]!, m[2] ?? m[4] ?? m[6] ?? m[8]!]
      expect(allowed.has(a + ' ' + c), fail(`listed "${a} ${c}" in: ${text}`)).toBe(true)
    }
  }
  const look = (what: string) => {
    const c = currency.value
    if (whole(c)) {
      if (unassigned) allow(unassigned, c)
      unassigned = undefined
      lastWhole = c
      const t = tolerance.value
      if (t) expect(allowed.has(t + ' ' + c), `seed ${seed}: ${what}: the field has ${t} beside ${c}\n${log.join('\n')}`).toBe(true)
    }
    check(what, screen.queryByRole('region', { name: 'Changed elsewhere' })?.textContent ?? '')
    check(what, screen.queryByTestId('tolerance-removed')?.textContent ?? '')
    if (!givingUp) return
    for (const v of [amount.value, tolerance.value]) expect(given.has(v), `seed ${seed}: ${what}: the given-up ${v} is in a field\n${log.join('\n')}`).toBe(false)
    for (const line of screen.queryByRole('region', { name: 'Changed elsewhere' })?.querySelectorAll('li') ?? [])
      for (const v of offeredIn(line)) expect(given.has(v), `seed ${seed}: ${what}: the given-up ${v} is offered: ${line.textContent}\n${log.join('\n')}`).toBe(false)
  }
  /** The numbers a line of the list offers as the person's own. */
  const offeredIn = (line: Element) => (line.textContent!.split(/You had: |yours: /)[1] ?? '').match(/\d+\.\d+/g) ?? []
  /** Before "Keep the newer value": what the person typed, its line offers, and neither the server nor a field holds. */
  const giveUp = (line: Element) => {
    const stays = [server.amount.amount, server.match_tolerance?.amount, amount.value, tolerance.value]
    for (const v of offeredIn(line)) {
      if (!own.has(v) || stays.includes(v)) continue
      given.add(v)
      reached.gaveUp++
    }
  }
  const type = (el: HTMLInputElement, value: string) => fireEvent.change(el, { target: { value } })

  const typeTolerance = () => {
    const value = pick([true, true, true, true, false]) ? number() : ''
    log.push('type tolerance "' + value + '"')
    if (value) {
      typedNumber(value)
      if (whole(currency.value)) allow(value, currency.value)
      else {
        allow(value, lastWhole)
        unassigned = value
      }
    } else unassigned = undefined
    typed = value !== '' && value !== tolerance.value ? true : typed && value !== ''
    type(tolerance, value)
  }
  const typeCurrency = () => {
    const value = pick([...CURRENCIES, ...CURRENCIES, ...HALF])
    log.push('type currency "' + value + '"')
    type(currency, value)
    if (tolerance.value === '') typed = false
  }
  const save = () => {
    log.push('save')
    atSave = fields()
    fireEvent.submit(form)
  }
  const elsewhere = () => {
    const to = pick(CURRENCIES)
    const t = pick([true, true, false]) ? fresh() : null
    const change = pick(['money', 'money', 'tolerance', 'notes'] as const)
    const over: Partial<Commitment> =
      change === 'notes'
        ? { notes: 'theirs ' + server.version }
        : change === 'tolerance'
          ? { match_tolerance: t ? { amount: t, currency: server.amount.currency } : null }
          : { amount: { amount: givingUp ? fresh() : pick(['800.00', '900.00']), currency: to }, match_tolerance: t ? { amount: t, currency: to } : null }
    server = { ...server, ...over, version: server.version + 1 }
    if (server.match_tolerance) allow(server.match_tolerance.amount, server.match_tolerance.currency)
    log.push('elsewhere ' + JSON.stringify(over))
  }
  const reload = async () => {
    log.push('reload')
    const before = shown
    shown = server
    await act(async () => show(server))
    // With nothing typed the form follows the server, and then the field is the server's.
    if (before !== server && tolerance.value === (server.match_tolerance?.amount ?? '')) typed = false
  }
  const choose = () => {
    const region = screen.queryByRole('region', { name: 'Changed elsewhere' })
    const buttons = region ? [...region.querySelectorAll('button')].filter((b) => !b.disabled) : []
    if (!buttons.length) return
    const b = pick(buttons)
    const name = b.getAttribute('aria-label')!
    log.push(name)
    reached.chose++
    if (givingUp && name.startsWith('Keep')) giveUp(b.closest('li')!)
    const before = tolerance.value
    fireEvent.click(b)
    if (tolerance.value !== before) typed = false
  }
  const answer = async () => {
    const s = pending!
    pending = undefined
    const lag = pick([false, false, true])
    if (s.on.version !== server.version) {
      log.push('refused' + (lag ? ', latest not loaded yet' : ''))
      reached.refused++
      // What the person typed for a currency of their own, to be found again afterwards.
      const own = typed && whole(currency.value) && currency.value !== s.on.amount.currency
      const mine = own ? { amount: tolerance.value, currency: currency.value } : undefined
      await act(async () => s.reject(new ApiError(409, { code: 'version_conflict', message: 'changed', reconciliation: { current_version: server.version } })))
      if (!lag) {
        await reload()
        const listed = screen.queryByRole('region', { name: 'Changed elsewhere' })?.textContent ?? ''
        const inField = mine !== undefined && tolerance.value === mine.amount && currency.value === mine.currency
        if (mine) {
          const offered = new RegExp(`You had: [\\d.]+ ${mine.currency}, match tolerance ${mine.amount.replace('.', '\\.')} ${mine.currency}\\b`)
          expect(inField || offered.test(listed), `seed ${seed}: typed tolerance ${mine.amount} ${mine.currency} is gone, field "${tolerance.value} ${currency.value}", list: ${listed}\n${log.join('\n')}`).toBe(true)
        }
        typed = typed && inField
      }
      return
    }
    const p = patchBody(s.on, s.v) as Partial<Commitment>
    reached.saved++
    server = { ...server, ...p, version: server.version + 1 }
    log.push('saved ' + JSON.stringify(p))
    const t = server.match_tolerance
    const stored = { amount: server.amount.amount, currency: server.amount.currency, tolerance: t?.amount ?? '' }
    expect(stored, `seed ${seed}: stored other than the fields showed at Save\n${log.join('\n')}`).toEqual(s.shown)
    if (t) {
      expect(t.currency, `seed ${seed}: stored\n${log.join('\n')}`).toBe(server.amount.currency)
      expect(allowed.has(t.amount + ' ' + t.currency), `seed ${seed}: stored ${t.amount} ${t.currency}\n${log.join('\n')}`).toBe(true)
    }
    for (const v of Object.values(stored)) expect(given.has(v), `seed ${seed}: stored the given-up ${v}\n${log.join('\n')}`).toBe(false)
    shown = server
    await act(async () => {
      s.resolve(server)
      show(server)
    })
    if (tolerance.value === (server.match_tolerance?.amount ?? '')) typed = false
  }

  const typeAmount = () => {
    const value = givingUp ? pick([fresh, fresh, fresh, () => '9.'])() : pick(['800.00', '810.00', '9100.00', '9.'])
    log.push('type amount "' + value + '"')
    if (value !== '9.') typedNumber(value)
    type(amount, value)
  }
  const typing = [typeTolerance, typeTolerance, typeCurrency, typeCurrency, typeCurrency, typeAmount, () => (log.push('type notes'), type(notes, pick(['mine', ''])))]
  if (givingUp) typing.push(typeAmount, choose, choose, choose)
  for (let i = 0; i < STEPS; i++) {
    const waiting = shown.version < server.version && screen.queryByText(/latest values have not loaded yet/)
    const steps = [...typing, elsewhere, elsewhere, save, save, save, choose, choose, reload]
    if (pending) steps.push(answer, answer, answer, answer)
    if (waiting) steps.push(reload, reload, reload)
    const step = pick(steps)
    if (step === save && pending) continue
    await step()
    await act(async () => {})
    look('step ' + i)
  }
  cleanup()
}

describe('the edit form under random sequences', () => {
  it.each([
    ['typing the commitment’s number again', true],
    ['typing a new number each time', false],
  ])('never puts a tolerance under a currency it was not entered for, %s', async (_, repeats) => {
    Object.assign(reached, { refused: 0, chose: 0, saved: 0 })
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, repeats)
    expect(Math.min(reached.refused, reached.chose, reached.saved), `seeds 1-${SEEDS} reached ${JSON.stringify(reached)}`).toBeGreaterThan(REACH)
  }, 240_000)

  it('never offers or saves a value again after "Keep the newer value"', async () => {
    Object.assign(reached, { refused: 0, chose: 0, saved: 0, gaveUp: 0 })
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, false, true)
    expect(Math.min(reached.refused, reached.chose, reached.saved, reached.gaveUp), `seeds 1-${SEEDS} reached ${JSON.stringify(reached)}`).toBeGreaterThan(REACH)
  }, 240_000)
})
