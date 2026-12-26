import { describe, expect, it } from 'vitest'
import { oldestFetchOf, pillReading, type PillReading } from '@/components/shell/freshness-pill'
import type { BankConnection } from '@/features/banking/types'
import { serverWords, words } from './bank-line'
import table from './bank-readings.json'
import type { MonthBankFreshness } from './types'

// One table of bank states for the server and the screens. The Go test that writes it
// (internal/httpapi/monthbank_test.go) holds what the server says about each state; here the screens read the same
// connections, and must say the same.
const cases = table as unknown as { name: string; now: string; zone: string; connections: BankConnection[]; bank: MonthBankFreshness }[]

const SERVER_NAME: Partial<Record<PillReading['state'], string>> = {
  reconnect: 'reconnect_required',
  'app-off': 'application_off',
  'old-bank-date': 'old_bank_date',
  'bank-date-unknown': 'bank_date_unknown',
  never: 'never_refreshed',
  'no-accounts': 'no_accounts',
}

describe('the server reads the bank data as the screens do', () => {
  it.each(cases)('$name', ({ now, zone, connections, bank }) => {
    const reading = pillReading(connections, { online: true, now: Date.parse(now), timeZone: zone })
    expect(bank.reading).toBe(SERVER_NAME[reading.state] ?? reading.state)
    // The month view's words: from the connections, and from the server's summary.
    expect(serverWords(bank)).toBe(connections.length ? words(reading) : 'no bank connected')
    const oldest = oldestFetchOf(connections)
    expect(bank.oldest_success_at === null ? undefined : Date.parse(bank.oldest_success_at)).toBe(oldest === undefined ? undefined : Date.parse(oldest))
  })
})
