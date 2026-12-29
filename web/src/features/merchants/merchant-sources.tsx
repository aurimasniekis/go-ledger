import { Radar } from 'lucide-react'
import { Section } from '@/components/card'
import { Chip } from '@/components/chips'
import { DateText } from '@/components/formatted'
import { useMerchantSources } from './api'
import type { MerchantSource } from './types'

/** The licence of the free plan asks for a link, not only the words. */
const LINKS: Record<string, string> = { 'logo.dev': 'https://logo.dev' }

/** The sources by the words of this page; one it does not know keeps its own name. */
const NAMES: Record<string, string> = { curated: 'Built-in list', local_mapping: 'Your earlier choices', remote: 'Merchant service' }

function Paused({ s }: { s: MerchantSource }) {
  if (!s.paused) return null
  return (
    <p role="note" className="text-small font-medium text-status-stale">
      {s.paused === 'out_of_credits' ? 'Paused: the account is out of credits.' : 'Paused: the key was refused. Save a valid one in Settings.'}
      {s.paused_until && (
        <>
          {' '}
          It goes on by itself on <DateText value={s.paused_until.slice(0, 10)} />.
        </>
      )}
    </p>
  )
}

/** Where merchant names and logos come from, what each source is sent, and the words it asks to be named with. */
export function MerchantSources() {
  const q = useMerchantSources()
  if (!q.data || q.data.length === 0) return null
  return (
    <Section title="Where names and logos come from" icon={Radar}>
      <ul className="-my-1 divide-y divide-border" data-testid="merchant-sources">
        {q.data.map((s) => (
          <li key={s.name} className="space-y-1 py-3">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              {NAMES[s.name] ?? s.name}
              {!s.enabled && <Chip className="h-5 px-1.5">Off</Chip>}
            </p>
            <p className="text-small text-muted-foreground">{s.description}</p>
            <p className="text-xs text-muted-foreground">{s.sends_off_machine.length === 0 ? 'Nothing leaves this machine.' : 'Is sent: ' + s.sends_off_machine.join(', ') + '.'}</p>
            <Paused s={s} />
            {s.attribution && (
              <p className="text-xs text-muted-foreground">
                {LINKS[s.name] ? (
                  <a href={LINKS[s.name]} target="_blank" rel="noreferrer" className="text-link underline underline-offset-4">
                    {s.attribution}
                  </a>
                ) : (
                  s.attribution
                )}
              </p>
            )}
          </li>
        ))}
      </ul>
    </Section>
  )
}
