import { useRef, useState } from 'react'
import { lostAnswer, isGone } from '@/lib/saves'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Laptop, LogOut, Smartphone } from 'lucide-react'
import { apiFetch, setCsrfToken } from '@/lib/api'
import { api } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import type { Page, Session } from '@/lib/types'
import { describeAgent } from '@/lib/user-agent'
import { Card, IconBox } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { SignOutDialog } from '@/components/sign-out-dialog'
import { releasePerson } from '@/lib/page-person'
import { keepLateSaves, useSignOutRequest } from '@/lib/sign-out'
import { InstantText } from '@/components/formatted'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Pairs, RecordHead, Records, Sub } from '@/components/records'
import { RelativeTime } from '@/components/relative-time'
import { Button } from '@/components/ui/button'
import { Outcome } from '@/features/settings/shared'

const addressOf = (s: Session) => s.address || 'Unknown address'

function Browser({ s, address = false }: { s: Session; /** On a phone the address of another session is under its name. */ address?: boolean }) {
  const { label, phone } = describeAgent(s.user_agent)
  return (
    <span className="flex min-w-0 items-center gap-3">
      <IconBox icon={phone ? Smartphone : Laptop} className="@max-[12rem]:hidden" />
      <span className="min-w-0">
        <span className="font-medium [overflow-wrap:anywhere]" title={s.user_agent || undefined}>
          {label}
        </span>
        {s.current ? <Sub className="font-medium text-foreground">This session</Sub> : address && <Sub className="[overflow-wrap:anywhere]">{addressOf(s)}</Sub>}
      </span>
    </span>
  )
}
const Seen = ({ s }: { s: Session }) => (s.current ? <>Now</> : <span className="tabular-nums"><RelativeTime value={s.last_seen_at} className="!whitespace-normal" /></span>)
const Since = ({ s }: { s: Session }) => <span className="tabular-nums">{formatInstant(s.created_at)}</span>
const Ends = ({ s }: { s: Session }) => (
  <>
    <span className="block tabular-nums">{formatInstant(s.idle_expires_at)} if idle</span>
    <Sub>Latest <InstantText value={s.expires_at} wrap="whole-date" /></Sub>
  </>
)

/**
 * Where the person is signed in (ADR-0110). Ending your own sessions protects your account and changes no ledger data, so
 * every role has the same page and buttons, the read-only one included (decision C-S10-SESS-1).
 */
export function SessionsPage() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const q = useQuery({
    queryKey: ['sessions'],
    queryFn: async () => (await apiFetch<Pick<Page<Session>, 'items'>>(api('/auth/sessions'))).items,
  })
  const [ending, setEnding] = useState<Session | 'others' | null>(null)
  const [notice, setNotice] = useState<string>()
  const signOut = useSignOutRequest()
  const titleRef = useRef<HTMLHeadingElement>(null)
  /** The button that opened the question is gone once the session is. */
  const ended = useRef(false)
  const one = ending === 'others' ? null : ending

  const toTitle = (e: Event) => {
    if (!ended.current) return
    ended.current = false
    e.preventDefault()
    titleRef.current?.focus()
  }
  const ask = (what: Session | 'others') => {
    setNotice(undefined)
    setEnding(what)
  }
  const end = (s: Session) =>
    s.current ? (
      <Button variant="ghost" size="sm" aria-label="Sign out of this session" className="whitespace-nowrap" onClick={() => ask(s)}>
        <LogOut aria-hidden className="size-4 shrink-0" />
        Sign out
      </Button>
    ) : (
      <Button variant="outline" size="sm" aria-label={`End the session on ${describeAgent(s.user_agent).label} from ${addressOf(s)}, signed in ${formatInstant(s.created_at)}`} onClick={() => ask(s)}>
        End
      </Button>
    )

  return (
    <section aria-labelledby="sessions-title">
      <PageHeader
        title="Sessions"
        titleId="sessions-title"
        titleRef={titleRef}
        description="Where you are signed in. An ended session is signed out on its next request."
        actions={
          q.data?.some((s) => !s.current) && (
            <Button variant="outline" onClick={() => ask('others')}>
              End all other sessions
            </Button>
          )
        }
      />
      <Outcome
        text={notice}
        onDismiss={() => {
          setNotice(undefined)
          titleRef.current?.focus()
        }}
      />
      <QueryState query={q} label="your sessions" stamp="none">
        {(sessions) => (
          <Card>
            <Records
              top={false}
              caption="Your sessions"
              rows={[...sessions].sort((a, b) => Number(b.current) - Number(a.current))}
              keyOf={(s) => s.id}
              columns={[
                { head: 'Browser', width: 'w-[24%]', cell: (s) => <Browser s={s} /> },
                { head: 'Address', width: 'w-[14%]', cell: (s) => <span className="[overflow-wrap:anywhere]">{addressOf(s)}</span> },
                { head: 'Signed in', width: 'w-[17%]', cell: (s) => <Since s={s} /> },
                { head: 'Last active', width: 'w-[11%]', cell: (s) => <Seen s={s} /> },
                { head: 'Ends', cell: (s) => <Ends s={s} /> },
                { head: 'Actions', width: 'w-36', actions: true, cell: end },
              ]}
              block={(s) => (
                <>
                  <RecordHead actions={end(s)}>
                    <Browser s={s} address />
                  </RecordHead>
                  <Pairs
                    items={[
                      ...(s.current ? [['Address', addressOf(s)] as [string, string]] : []),
                      ['Last active', <Seen key="l" s={s} />],
                      ['Signed in', <Since key="s" s={s} />],
                      ['Ends', <Ends key="e" s={s} />],
                    ]}
                  />
                </>
              )}
            />
            {!sessions.some((s) => !s.current) && <p className="border-t border-border px-[min(1rem,5vw)] py-3 text-small text-muted-foreground sm:px-5">You are not signed in anywhere else.</p>}
          </Card>
        )}
      </QueryState>
      <SignOutDialog
        signsOut={!!one?.current}
        open={one !== null}
        onOpenChange={(o) => !o && setEnding(null)}
        title={one?.current ? 'Sign out of this session?' : 'End this session?'}
        description={
          one?.current
            ? 'You will be signed out of this browser and taken to the sign-in page.'
            : 'The browser using it is signed out on its next request. This cannot be undone; it would sign in again.'
        }
        confirmLabel={one?.current ? 'Sign out' : 'End session'}
        check={one?.current ? undefined : 'It is not known whether this session was ended: check the list before you try again.'}
        reread={() => qc.invalidateQueries({ queryKey: ['sessions'] })}
        onCloseAutoFocus={toTitle}
        onConfirm={async () => {
          const { id, current } = one!
          const send = () => apiFetch(api(`/auth/sessions/${id}`), { method: 'DELETE' })
          let unsaved: (() => number) | undefined
          try {
            if (current) unsaved = await signOut(send)
            else await send()
          } catch (e) {
            // It had already ended: the question says so, and the list behind it must not show it any longer.
            if (isGone(e)) {
              ended.current = true
              void qc.invalidateQueries({ queryKey: ['sessions'] })
            }
            if (current && e instanceof Error && !lostAnswer(e)) throw new Error(`Sign-out failed: ${e.message}`, { cause: e })
            throw e
          }
          if (unsaved) {
            setCsrfToken(null)
            releasePerson()
            keepLateSaves({ count: unsaved() })
            qc.clear()
            await navigate({ to: '/sign-in', search: { notice: 'signed_out' } })
          } else {
            ended.current = true
            await qc.invalidateQueries({ queryKey: ['sessions'] })
          }
        }}
      />
      <ConfirmDialog
        open={ending === 'others'}
        onOpenChange={(o) => !o && setEnding(null)}
        title="End all other sessions?"
        description="Every other browser you are signed in on is signed out on its next request. This one stays signed in. Your API tokens are not sessions: they keep working until you revoke them."
        confirmLabel="End other sessions"
        check="It is not known whether the other sessions were ended: check the list before you try again."
        reread={() => qc.invalidateQueries({ queryKey: ['sessions'] })}
        onCloseAutoFocus={toTitle}
        onConfirm={async () => {
          const { sessions_ended: n } = await apiFetch<{ sessions_ended: number }>(api('/auth/sessions/end-others'), { method: 'POST' })
          ended.current = true
          await qc.invalidateQueries({ queryKey: ['sessions'] })
          setNotice(n === 0 ? 'No other session was open any more.' : n === 1 ? '1 other session was ended.' : n + ' other sessions were ended.')
        }}
      />
    </section>
  )
}
