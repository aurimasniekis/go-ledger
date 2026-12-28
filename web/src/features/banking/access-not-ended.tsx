// What the page says when Ledger cannot end the access at the bank because the bank application is not in force
// (C-BANK-NOAPP-1). The words are decided; change them only with that decision.
import { TriangleAlert } from 'lucide-react'
import { Band } from '@/components/band'
import { DateText } from '@/components/formatted'
import { Mono } from '@/components/mono'
import { useNow } from '@/components/relative-time'
import { useReportingZone } from '@/lib/reporting-zone'
import { calendarDateIn } from '@/lib/zone'
import { cn } from '@/lib/utils'
import { accessEnded } from './diagnosis'
import type { BankConnection } from './types'

const CONSENTS = 'enablebanking.com/data-sharing-consents'

function useEndDay(c: BankConnection) {
  const zone = useReportingZone()
  return c.consent_valid_until ? calendarDateIn(Date.parse(c.consent_valid_until), zone) : undefined
}

/**
 * What is known of the access that cannot be ended. Ended, as the bank or provider said, wins over a passed end date.
 * The date is compared to the moment, not the day.
 */
function useAccess(c: BankConnection): 'open' | 'ended' | 'ran_out' {
  const now = useNow()
  if (accessEnded(c)) return 'ended'
  return c.consent_valid_until && Date.parse(c.consent_valid_until) <= now ? 'ran_out' : 'open'
}

/** Where a person ends the access, or looks that it is gone. */
export function Ways({ lead, provider }: { lead: string; provider: string }) {
  return (
    <>
      {lead}, look in your online bank for the list of services that may read your accounts.
      {provider === 'enablebanking' && (
        <>
          {' '}
          If your bank has no such list, use Enable Banking’s page:{' '}
          <a href={'https://' + CONSENTS} target="_blank" rel="noopener noreferrer" className="rounded-sm text-link underline underline-offset-4">
            {CONSENTS}
          </a>
        </>
      )}
    </>
  )
}

/** First in the disconnect dialog: the main point. Spans, because a dialog's description is a paragraph. */
export function WillNotEnd({ c }: { c: BankConnection }) {
  const until = useEndDay(c)
  const access = useAccess(c)
  const cannot = (
    <>
      the bank application <Mono>{c.application}</Mono> is turned off, removed or not working
    </>
  )
  const day = until && <DateText value={until} />
  return (
    <span className={cn('mb-4 block space-y-2 rounded-xl border px-3 py-2.5 text-small text-foreground [overflow-wrap:anywhere]', access === 'open' ? 'border-status-stale bg-status-stale-bg' : 'border-border bg-surface')}>
      {access === 'open' ? (
        <>
          <span className="block">
            <strong className="font-semibold text-status-stale">Ledger will not end the access at your bank.</strong> That needs the bank application <Mono>{c.application}</Mono>, which is turned off, removed or not working. The access
            can stay open{day && <> until {day}</>}.
          </span>
          <span className="block">If you can still turn the application on, do that first. Ledger can then end the access when you disconnect. If you disconnect now, it will not try again later.</span>
        </>
      ) : (
        <span className="block">
          <strong className="font-semibold">{access === 'ended' ? 'The access at your bank has already ended, as far as Ledger knows.' : <>The access at your bank ran out on {day}.</>}</strong> Ledger cannot check this, because {cannot}.
        </span>
      )}
    </span>
  )
}

/** Later in the dialog, after what ends and what stays. */
export function HowToEnd({ c }: { c: BankConnection }) {
  const access = useAccess(c)
  return (
    <span className="mt-4 block text-foreground [overflow-wrap:anywhere]">
      <Ways lead={access === 'open' ? 'To end it yourself' : 'To be sure'} provider={c.provider} />
    </span>
  )
}

/** The words after a disconnect that ended nothing at the bank, as one sentence for the live region. */
export const notEndedWords = (name: string, until: string | undefined) =>
  `${name} is disconnected in Ledger. Ledger did not end the access at your bank. If it is still open, ${until ? 'it ends on ' + until + ' unless you end it there' : 'end it there'}.`

/** After a disconnect whose answer says the access was not ended. */
export function NotEndedNotice({ c }: { c: BankConnection }) {
  const until = useEndDay(c)
  return (
    <Band tone="stale" icon={TriangleAlert} title={`${c.institution.name} is disconnected in Ledger.`} className="mb-0">
      <p>
        Ledger did not end the access at your bank. If it is still open,{' '}
        {until ? (
          <>
            it ends on <DateText value={until} /> unless you end it there.
          </>
        ) : (
          'end it there.'
        )}
      </p>
      <p className="mt-1">
        <Ways lead="To end it" provider={c.provider} />
      </p>
    </Band>
  )
}
