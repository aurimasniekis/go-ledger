// What the page says when Ledger cannot end the access at the bank because the bank application is not in force
// (C-BANK-NOAPP-1). The words are decided; change them only with that decision.
import { TriangleAlert } from 'lucide-react'
import { Band } from '@/components/band'
import { DateText } from '@/components/formatted'
import { Mono } from '@/components/mono'
import { useReportingZone } from '@/lib/reporting-zone'
import { calendarDateIn } from '@/lib/zone'
import type { BankConnection } from './types'

const CONSENTS = 'enablebanking.com/data-sharing-consents'

function useEndDay(c: BankConnection) {
  const zone = useReportingZone()
  return c.consent_valid_until ? calendarDateIn(Date.parse(c.consent_valid_until), zone) : undefined
}

/** In the disconnect dialog, before the person agrees. Spans, because a dialog's description is a paragraph. */
export function WillNotEnd({ c }: { c: BankConnection }) {
  const until = useEndDay(c)
  return (
    <span className="mt-4 block space-y-2 text-foreground [overflow-wrap:anywhere]">
      <span className="block">
        <strong className="font-semibold">Ledger will not end the access at your bank.</strong> That needs the bank application <Mono>{c.application}</Mono>, which is turned off, removed or not working. The access can stay open
        {until && (
          <>
            {' '}
            until <DateText value={until} />
          </>
        )}
        .
      </span>
      <span className="block">
        To end it yourself, look in your online bank for the list of services that may read your accounts.
        {c.provider === 'enablebanking' && (
          <>
            {' '}
            If your bank has no such list, use Enable Banking’s page:{' '}
            <a href={'https://' + CONSENTS} target="_blank" rel="noreferrer" className="rounded-sm text-link underline underline-offset-4">
              {CONSENTS}
            </a>
          </>
        )}
      </span>
      <span className="block">If you can still turn the application on, do that first. Ledger can then end the access when you disconnect. If you disconnect now, it will not try again later.</span>
    </span>
  )
}

/** The words after a disconnect that ended nothing at the bank, as one sentence for the live region. */
export const notEndedWords = (name: string, until: string | undefined) =>
  `${name} is disconnected in Ledger. Ledger did not end the access at your bank. It can stay open${until ? ' until ' + until : ''}, unless you end it there.`

/** After a disconnect whose answer says the access was not ended. */
export function NotEndedNotice({ c }: { c: BankConnection }) {
  const until = useEndDay(c)
  return (
    <Band tone="stale" icon={TriangleAlert} title={`${c.institution.name} is disconnected in Ledger.`} className="mb-0">
      Ledger did not end the access at your bank. It can stay open
      {until && (
        <>
          {' '}
          until <DateText value={until} />
        </>
      )}
      , unless you end it there.
    </Band>
  )
}
