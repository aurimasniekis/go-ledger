import { Fragment, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronDown, KeyRound, ListFilter, OctagonX, Sparkles, Undo2, User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { RelativeTime } from '@/components/relative-time'
import { useToast } from '@/components/toast'
import { useSession } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { actorPhrase } from './explain'
import { matchesKey } from './api'
import { MatchCard, OFFLINE_NOTE_ID, type MatchCardProps } from './match-card'
import { MatchName, mayUndo, undoConfirmation } from './review-queue'
import type { MatchAction, PaymentMatch } from './types'

/** How a match began, as an icon and a word (spec v2 6.5: engine, rule, you, token). */
export function originOf(m: PaymentMatch, me?: string): { Icon: typeof Bot; label: string } {
  if (m.origin === 'model_suggestion') return { Icon: Sparkles, label: 'Model' }
  if (m.origin === 'auto_rule') return m.reason?.startsWith('rule "') ? { Icon: ListFilter, label: 'Rule' } : { Icon: Bot, label: 'Engine' }
  if (m.created_by.kind === 'token' || m.created_by.via === 'token' || m.created_by.via === 'mcp') return { Icon: KeyRound, label: 'Token' }
  return { Icon: User, label: !m.created_by.user_id || m.created_by.user_id === me ? 'You' : 'A person' }
}

const TH = 'px-3 py-2.5 text-left text-label font-semibold tracking-wider text-muted-foreground uppercase'
const TD = 'px-3 py-2.5 align-top'

/**
 * The Confirmed and Closed lists as a table (spec v2 6.5): date, commitment, bank transaction, amount, origin, who
 * decided and when. Details opens the match's full card in the row below, with every action its state allows; Undo
 * shows while the server may still allow it, and Unmatch (final) opens its own confirmation in the card.
 */
export function MatchTable({ items, label, offline, onSaved, onHold = noop, kept }: { items: PaymentMatch[]; label: string; offline: boolean; onSaved: MatchCardProps['onSaved']; onHold?: MatchCardProps['onHold']; kept?: ReadonlySet<string> }) {
  const me = useSession().data?.user_id
  const box = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(box)
  // Undo and Details sit on one line (design review R1): the actions column is as wide as they need, no wider.
  const anyUndo = items.some((m) => mayUndo(m, me))
  if (narrow)
    return (
      <div ref={box} className="relative min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card">
        <ul aria-label={label} className="divide-y divide-border">
          {items.map((m) => (
            <MatchItem key={m.id} m={m} me={me} offline={offline} onSaved={onSaved} onHold={onHold} kept={!!kept?.has(m.id)} />
          ))}
        </ul>
      </div>
    )
  return (
    <div ref={box} className="@container relative min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card">
      <table className="w-full table-fixed border-collapse text-sm" aria-label={label}>
        <thead className="border-b border-border">
          <tr>
            <th scope="col" className={cn(TH, 'hidden w-28 @min-[40rem]:table-cell')}>Date</th>
            <th scope="col" className={TH}>Commitment</th>
            <th scope="col" className={cn(TH, 'hidden @min-[48rem]:table-cell')}>Bank transaction</th>
            <th scope="col" className={cn(TH, 'w-28 text-right')}>Amount</th>
            {/* Origin and who decided share a column, so the bank transaction gets the width (design review R1). */}
            <th scope="col" className={cn(TH, 'hidden w-44 @min-[56rem]:table-cell')}>Decided</th>
            <th scope="col" className={cn(TH, anyUndo ? 'w-52' : 'w-32')}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {items.map((m) => (
            <MatchRow key={m.id} m={m} me={me} offline={offline} onSaved={onSaved} onHold={onHold} kept={!!kept?.has(m.id)} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

type RowProps = { m: PaymentMatch; me?: string; offline: boolean; onSaved: MatchCardProps['onSaved']; onHold: MatchCardProps['onHold']; kept: boolean }

/** What a row and a list item share: the facts in words, the Undo button, the Details toggle and the full card. */
function useRow({ m, me, offline, onSaved, onHold, kept }: RowProps) {
  const uid = useId()
  const qc = useQueryClient()
  const toast = useToast()
  // A row kept only because its save failed opens with its card, so the failure stays in view.
  const [open, setOpen] = useState<{ form?: MatchAction } | null>(kept ? {} : null)
  const t = m.transaction
  const date = t ? (t.booking_date ?? t.value_date ?? t.date) : m.purged_evidence?.booking_date
  const bank = !t ? 'Bank evidence purged' : m.bank_text_redacted ? 'Bank description hidden' : [t.counterparty, t.description].filter(Boolean).join(' · ') || 'No description from the bank'
  const origin = originOf(m, me)
  const actions = (
    <div className="flex flex-wrap justify-end gap-1 @min-[36rem]:flex-nowrap">
      {mayUndo(m, me) && (
        <Button size="sm" variant="ghost" className="text-link" disabled={offline} aria-describedby={offline ? OFFLINE_NOTE_ID : undefined}
          onClick={async () => {
            try {
              await undoConfirmation(m)
              toast({ title: 'Undone: the match is a suggestion again', description: 'It waits under To review; the occurrence is no longer paid by this transaction.' })
            } catch (e) {
              toast({ title: 'Not undone', tone: 'error', description: e instanceof Error ? e.message : 'The request failed.' })
            } finally {
              void qc.invalidateQueries({ queryKey: matchesKey })
              void qc.invalidateQueries({ queryKey: ['occurrences'] })
            }
          }}>
          <Undo2 aria-hidden className="size-4" />
          Undo<span className="sr-only"> this confirmation</span>
        </Button>
      )}
      <Button size="sm" variant="outline" aria-expanded={!!open} aria-controls={open ? uid : undefined} onClick={() => setOpen((o) => (o ? null : {}))}>
        Details
        <ChevronDown aria-hidden className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
      </Button>
    </div>
  )
  const card = open && <MatchCard match={m} kept={kept} offline={offline} onHold={onHold} onSaved={onSaved} initialForm={open.form} />
  return { uid, date, bank, origin, actions, card, open }
}

/** One match on a narrow screen: the same facts and actions as a table row, stacked. */
function MatchItem(p: RowProps) {
  const { m, me } = p
  const { uid, date, bank, origin, actions, card } = useRow(p)
  return (
    <li data-match-row={m.id} data-state={m.state} className="space-y-2 p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-words"><MatchName m={m} /></p>
          {m.needs_review && <LostMark />}
          <p className="text-small break-words text-muted-foreground">{date && <DateText value={date} />} · {bank}</p>
          <p className="text-small break-words text-muted-foreground">
            <origin.Icon aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
            {origin.label} · {actorPhrase(m.decided_by, me)}
            {m.decided_at && <> · <RelativeTime value={m.decided_at} /></>}
          </p>
        </div>
        <Money amount={m.amount.amount} currency={m.amount.currency} className="shrink-0" />
      </div>
      {actions}
      {card && <div id={uid}>{card}</div>}
    </li>
  )
}

function MatchRow(p: RowProps) {
  const { m, me } = p
  const { uid, date, bank, origin, actions, card } = useRow(p)
  return (
    <Fragment>
      <tr data-match-row={m.id} data-state={m.state} className="border-b border-border last:border-b-0">
        <td className={cn(TD, 'hidden tabular-nums @min-[40rem]:table-cell')}>{date && <DateText value={date} />}</td>
        <td className={cn(TD, 'min-w-0')}>
          <span className="block font-semibold break-words"><MatchName m={m} /></span>
          {m.needs_review && <LostMark />}
          <span className="block text-small break-words text-muted-foreground @min-[48rem]:hidden">
            {date && <DateText value={date} />} · {bank}
          </span>
        </td>
        <td className={cn(TD, 'hidden min-w-0 text-muted-foreground @min-[48rem]:table-cell')}><span className="line-clamp-2 break-words">{bank}</span></td>
        <td className={cn(TD, 'text-right')}><Money amount={m.amount.amount} currency={m.amount.currency} /></td>
        <td className={cn(TD, 'hidden text-small text-muted-foreground @min-[56rem]:table-cell')}>
          <span className="block break-words">{actorPhrase(m.decided_by, me)}</span>
          <span className="inline-flex flex-wrap items-center gap-x-1">
            <span className="inline-flex items-center gap-1"><origin.Icon aria-hidden className="size-3.5" />{origin.label}</span>
            {m.decided_at && <>· <RelativeTime value={m.decided_at} /></>}
          </span>
        </td>
        <td className={cn(TD, 'text-right')}>{actions}</td>
      </tr>
      {card && (
        <tr id={uid} className="border-b border-border bg-background/40 last:border-b-0">
          <td colSpan={6} className="p-3">
            {card}
          </td>
        </tr>
      )}
    </Fragment>
  )
}
const noop = () => {}

/** A confirmed match whose bank transaction the bank no longer reports: said in words, in the error tone (it leads To review too). */
function LostMark() {
  return (
    <span className="mt-0.5 inline-flex items-center gap-1 text-label font-semibold text-status-error">
      <OctagonX aria-hidden className="size-3.5" />
      Bank no longer reports it
    </span>
  )
}

/**
 * True when the list's own width is under 36rem (a phone, or 200 % text): the table's columns would then clip, so the
 * matches stack instead. Measured on the element, not the viewport; without ResizeObserver (tests) it stays a table.
 */
function useNarrow(ref: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const measure = () => setNarrow(el.getBoundingClientRect().width < 36 * rem())
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  })
  return narrow
}
