import { Fragment, useState } from 'react'
import { CircleOff, TriangleAlert } from 'lucide-react'
import { formatInstant } from '@/lib/format'
import type { ApiToken } from '@/lib/types'
import { Pairs, RecordHead, Records, Settled, Sub, type Column } from '@/components/records'
import { RelativeTime } from '@/components/relative-time'
import { Button } from '@/components/ui/button'
import { Flag, Tag } from '@/features/settings/shared'

const STATUS_TEXT: Record<ApiToken['status'], string> = { active: 'Active', expired: 'Expired', revoked: 'Revoked' }
const SHOWN = 2

/** The first grants, and a button that opens the rest in place. A root token has a flag instead. */
function Grants({ t }: { t: ApiToken }) {
  const [all, setAll] = useState(false)
  if (t.root)
    return (
      <Flag tone="stale" icon={TriangleAlert}>
        Root: everything its owner may do
      </Flag>
    )
  const more = t.grants.length - SHOWN
  return (
    <span className="flex flex-wrap items-center gap-1">
      {(all ? t.grants : t.grants.slice(0, SHOWN)).map((g) => (
        <Tag key={g} className="font-mono font-medium">
          {/* Too long for a phone with large text, it breaks after the colon and not inside a word. */}
          {g.split(/(?<=:)/).map((part, i) => (
            <Fragment key={i}>
              {i > 0 && <wbr />}
              {part}
            </Fragment>
          ))}
        </Tag>
      ))}
      {more > 0 && (
        <button
          type="button"
          aria-expanded={all}
          aria-label={all ? `Show fewer grants of ${t.name}` : `+${more} more grants of ${t.name}`}
          onClick={() => setAll(!all)}
          className="min-h-6 rounded-sm px-1 text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11"
        >
          {all ? 'Show fewer' : `+${more} more`}
        </button>
      )}
    </span>
  )
}
const Status = ({ t }: { t: ApiToken }) =>
  t.status === 'active' ? (
    <Settled>{STATUS_TEXT.active}</Settled>
  ) : (
    <>
      <Settled icon={CircleOff} off>
        {STATUS_TEXT[t.status]}
      </Settled>
      {t.revoked_at && <Sub>{formatInstant(t.revoked_at)}</Sub>}
    </>
  )
const Never = () => <span className="text-muted-foreground">Never</span>
const Expires = ({ t }: { t: ApiToken }) => (t.expires_at ? <span className="tabular-nums">{formatInstant(t.expires_at)}</span> : <Never />)
const Used = ({ t }: { t: ApiToken }) =>
  t.last_used_at ? (
    <span className="tabular-nums">
      <RelativeTime value={t.last_used_at} wrap="whole-date" />
    </span>
  ) : (
    <Never />
  )
const Name = ({ t }: { t: ApiToken }) => (
  <>
    <span className="font-medium [overflow-wrap:anywhere]">{t.name}</span>
    <Sub className="font-mono [overflow-wrap:anywhere]">{t.hint}</Sub>
  </>
)

/** API tokens, one person's or everyone's (ADR-0110). It never holds a token, only the hint the server returns. */
export function TokenTable({
  tokens,
  caption,
  empty = 'No API tokens yet.',
  ownerLabel,
  onRevoke,
}: {
  tokens: ApiToken[]
  caption: string
  empty?: string
  /** Shows the owner when set (administrators' list of every token), under the filter row of its card. */
  ownerLabel?: (ownerId: string) => string
  onRevoke?: (t: ApiToken) => void
}) {
  if (tokens.length === 0) return <p className="border-t border-border px-[min(1rem,5vw)] py-6 text-sm first:border-0 sm:px-5">{empty}</p>
  const revoke = (t: ApiToken) =>
    onRevoke && t.status !== 'revoked' ? (
      <Button variant="outline" size="sm" aria-label={`Revoke token ${t.name}`} onClick={() => onRevoke(t)}>
        Revoke
      </Button>
    ) : null
  const owner = (t: ApiToken) => <span className="[overflow-wrap:anywhere]">{ownerLabel?.(t.owner_id)}</span>
  const columns: Column<ApiToken>[] = [
    { head: 'Token', width: 'w-[15%]', cell: (t) => <Name t={t} /> },
    ...(ownerLabel ? [{ head: 'Owner', width: 'w-[7%]', cell: owner }] : []),
    { head: 'May do', cell: (t) => <Grants t={t} /> },
    { head: 'Status', width: 'w-[13%]', cell: (t) => <Status t={t} /> },
    { head: 'Expires', width: 'w-[16%]', cell: (t) => <Expires t={t} /> },
    // Wide enough for a whole date at every table width.
    { head: 'Last used', width: onRevoke ? 'w-30' : 'w-32', cell: (t) => <Used t={t} /> },
    ...(onRevoke ? [{ head: 'Actions', width: 'w-28', actions: true, cell: revoke }] : []),
  ]
  return (
    <Records
      top={ownerLabel !== undefined}
      caption={caption}
      rows={tokens}
      keyOf={(t) => t.id}
      columns={columns}
      block={(t) => (
        <>
          <RecordHead actions={revoke(t)}>
            <Name t={t} />
          </RecordHead>
          <Pairs
            items={[
              ...(ownerLabel ? [['Owner', owner(t)] as [string, React.ReactNode]] : []),
              ['May do', <Grants key="g" t={t} />],
              ['Status', <Status key="s" t={t} />],
              ['Expires', <Expires key="e" t={t} />],
              ['Last used', <Used key="u" t={t} />],
            ]}
          />
        </>
      )}
    />
  )
}
