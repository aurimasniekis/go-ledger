import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CircleCheck, CircleHelp, Copy, FileArchive, LoaderCircle, RefreshCw, SearchX, Server, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react'
import { ApiError, withoutNoChangeClaim, isGone } from '@/lib/api'
import { isNetworkError, useOnline } from '@/lib/connection'
import { formatCount, formatInstantUtc, SEP } from '@/lib/format'
import { methodsQuery } from '@/lib/oidc'
import { useReportingZone } from '@/lib/reporting-zone'
import { useSave, type TrackedSave } from '@/lib/saves'
import { noteSentOut, useSessionEnd } from '@/lib/session-end'
import { cn } from '@/lib/utils'
import { calendarDateIn } from '@/lib/zone'
import { Band } from '@/components/band'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { DateText } from '@/components/formatted'
import { useCloseGuard } from '@/components/leave-guard'
import { Sheet, SheetContent } from '@/components/sheet'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { STICKY, type ToastInput } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { connectionsKey } from './api'
import { countryName } from './countries'
import type { Bank } from './diagnosis'
import { deleteNoted, endedEarlier, forgetBankData, previewKey, purgedHere, readPreview, unanswered, type PurgeAnswer, type PurgeCounts, type Purged, type PurgePreview, type Unanswered } from './purge'

// Deleting a disconnected bank with its data (ADR-0111): the preview, the confirmation and every answer of the server.
// A lost answer or an error Ledger does not explain is never called "deleted" and never "not deleted".

const flat = (c: PurgeCounts) => ({ ...c.deleted, ...c.removed_decisions, ...c.kept_matches, ...c.changed })
type Counts = ReturnType<typeof flat>
type Key = keyof Counts
type Row = [Key, string]
const FROM_BANK: Row[] = [
  ['balances', 'Balances stored over time'],
  ['refresh_runs', 'Refreshes in its history'],
]
const WORKED_OUT: Row[] = [
  ['merchant_enrichments', 'Merchants recognised'],
  ['derived_assignments', 'Categories and labels set automatically'],
  ['derived_matches', 'Payment suggestions you did not act on'],
  ['derived_details', 'Names and details read from the transactions'],
]
const YOURS: Row[] = [
  ['merchant_decisions', 'Merchants you set or corrected'],
  ['assignments', 'Categories and labels you set or removed'],
  ['transfer_marks', 'Transfers between your accounts you marked'],
  ['bucket_members', 'Accounts in your buckets'],
  ['transaction_details', 'Names and details you set'],
  ['account_purposes', 'Account purposes you chose'],
  ['income_links', 'Answers about your expected income'],
]
const FOLDED = [...FROM_BANK, ...WORKED_OUT].map(([k]) => k)
/** Every count the sheet shows; the API's others are part of these. */
const SHOWN: Key[] = ['accounts', 'transactions', ...FOLDED, ...YOURS.map(([k]) => k), 'paid_evidence', 'other_history', 'closed_suggestions', 'suggestions_superseded', 'alerts_resolved', 'income_arrivals', 'incomes_without_account']

const many = (n: number, one: string, more = one + 's') => formatCount(n) + ' ' + (n === 1 ? one : more)
/** The counts now, and the ones the person had read before when they differ. */
interface Figures {
  c: Counts
  was?: Counts
}
const moved = ({ c, was }: Figures, k: Key) => !!was && was[k] !== c[k]

const Title = ({ children }: { children: ReactNode }) => <h3 className="text-sm font-semibold">{children}</h3>
const MARK = 'rounded-sm bg-status-stale-bg px-1 text-status-stale'

function Num({ k, f, big }: { k: Key; f: Figures; big?: boolean }) {
  const differs = moved(f, k)
  return (
    <span className="flex shrink-0 flex-wrap items-baseline gap-x-2 tabular-nums">
      {differs && <span className={cn('text-xs font-normal text-muted-foreground', big && 'order-last')}>was {formatCount(f.was![k])}</span>}
      <span className={cn('font-semibold', differs && MARK)}>{formatCount(f.c[k])}</span>
    </span>
  )
}

/** Marks a count in a sentence that differs from the preview the person had read. */
const Was = ({ k, f }: { k: Key; f: Figures }) =>
  moved(f, k) ? (
    <>
      {' '}
      <span className={cn(MARK, 'text-xs font-semibold tabular-nums')}>
        was {formatCount(f.was![k])}, now {formatCount(f.c[k])}
      </span>
    </>
  ) : null

function Rows({ title, rows, f }: { title: string; rows: Row[]; f: Figures }) {
  const shown = rows.filter(([k]) => f.c[k] > 0 || (f.was?.[k] ?? 0) > 0)
  if (shown.length === 0) return null
  return (
    <div className="border-t border-border px-3.5 py-2.5">
      <h4 className="text-xs text-muted-foreground">{title}</h4>
      <dl className="mt-1 space-y-1.5">
        {shown.map(([k, label]) => (
          <div key={k} className="flex items-baseline justify-between gap-4 text-small">
            <dt className="min-w-0">{label}</dt>
            <dd>
              <Num k={k} f={f} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** What goes: the two figures a person knows the bank by, their own work on it, and Ledger's own records folded away. A zero is left out. */
function Deleted({ f, title }: { f: Figures; title: string }) {
  const others = FOLDED.reduce((n, k) => n + f.c[k], 0)
  const open = FOLDED.some((k) => moved(f, k))
  return (
    <section>
      <Title>{title}</Title>
      <div className="mt-2 overflow-clip rounded-xl border border-border bg-surface">
        <dl className="grid grid-cols-2 divide-x divide-border">
          {(
            [
              ['accounts', 'account'],
              ['transactions', 'transaction'],
            ] as const
          ).map(([k, word]) => (
            <div key={k} className="flex min-w-0 flex-col-reverse justify-end px-[min(0.875rem,4vw)] py-3">
              <dt className="text-xs text-muted-foreground">{f.c[k] === 1 ? word : word + 's'}</dt>
              <dd className="text-stat font-semibold tabular-nums">
                <Num k={k} f={f} big />
              </dd>
            </div>
          ))}
        </dl>
        <Rows title="Your own work on this data" rows={YOURS} f={f} />
        {(others > 0 || open) && (
          <details key={String(open)} open={open} className="group border-t border-border">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3.5 py-2 text-small -outline-offset-2 hover:bg-muted lg:min-h-9 [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
              <span className="min-w-0">
                Also deleted: <span className="font-semibold tabular-nums">{formatCount(others)}</span> other {others === 1 ? 'record' : 'records'}
              </span>
            </summary>
            <Rows title="Also from the bank" rows={FROM_BANK} f={f} />
            <Rows title="Worked out by Ledger" rows={WORKED_OUT} f={f} />
          </details>
        )}
      </div>
    </section>
  )
}

type Item = [ReactNode, ReactNode?]
const List = ({ title, icon: Icon, items }: { title: string; icon: LucideIcon; items: Item[] }) =>
  items.length === 0 ? null : (
    <section>
      <Title>{title}</Title>
      <ul className="mt-2 space-y-2.5">
        {items.map(([lead, rest], i) => (
          <li key={i} className="flex items-start gap-2.5 text-small">
            <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="font-medium">{lead}</span>
              {rest && <span className="block text-muted-foreground">{rest}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )

function changes(f: Figures, done?: boolean): Item[] {
  const { paid_evidence: paid, transactions, suggestions_superseded: suggestions, alerts_resolved: alerts, income_arrivals: arrivals, incomes_without_account: incomes } = f.c
  const closed = [suggestions > 0 && many(suggestions, 'open suggestion'), alerts > 0 && many(alerts, 'open alert')].filter(Boolean)
  const out: Item[] = []
  if (paid > 0)
    out.push([
      <>
        {paid === 1 ? '1 payment is locked' : many(paid, 'payment') + ' are locked'}
        <Was k="paid_evidence" f={f} />
      </>,
      (paid === 1 ? 'It' : 'They') + ' can no longer be corrected or undone.',
    ])
  else if (moved(f, 'paid_evidence')) out.push([<>No payment is locked<Was k="paid_evidence" f={f} /></>])
  if (incomes > 0 || moved(f, 'incomes_without_account'))
    out.push([
      <>
        {incomes === 0 ? 'No expected income loses its account' : many(incomes, 'expected income') + (incomes === 1 ? ' loses its account' : ' lose their account')}
        <Was k="incomes_without_account" f={f} />
      </>,
      incomes > 0 && `No outlook counts ${incomes === 1 ? 'it' : 'them'} until you choose another account.`,
    ])
  if (arrivals > 0 || moved(f, 'income_arrivals'))
    out.push([
      <>
        {arrivals === 0 ? 'No arrival of expected income changes' : many(arrivals, 'arrival') + ' of expected income ' + (arrivals === 1 ? 'keeps' : 'keep') + ' only amount, currency and date'}
        <Was k="income_arrivals" f={f} />
      </>,
    ])
  if (transactions > 0) out.push(['Cash flow, this month included', `It is worked out from stored transactions, so its figures ${done ? 'changed' : 'change'}.`])
  if (closed.length > 0 || moved(f, 'suggestions_superseded') || moved(f, 'alerts_resolved'))
    out.push([
      <>
        {closed.length === 0 ? 'No suggestion or alert' : closed.join(' and ')} about this bank {closed.length > 1 || suggestions > 1 || alerts > 1 ? 'are' : 'is'} closed
        <Was k="suggestions_superseded" f={f} />
        <Was k="alerts_resolved" f={f} />
      </>,
    ])
  return out
}

function stays(f: Figures): Item[] {
  const { paid_evidence: paid, other_history: history, closed_suggestions: rejected } = f.c
  const earlier = [history > 0 && many(history, 'other match', 'other matches') + ' kept as history', rejected > 0 && many(rejected, 'suggestion') + ' you had worked on closed as rejected'].filter(Boolean)
  const out: Item[] = [['Your commitments and the payments you entered', 'Not touched.']]
  if (paid > 0)
    out.push([
      <>
        What is paid stays paid
        <Was k="paid_evidence" f={f} />
      </>,
      `${many(paid, 'payment')} matched to this bank’s transactions ${paid === 1 ? 'keeps its' : 'keep their'} amount, booking date and provider, without the bank’s text.`,
    ])
  if (earlier.length > 0 || moved(f, 'other_history') || moved(f, 'closed_suggestions'))
    out.push([
      <>
        Earlier decisions about payments
        <Was k="other_history" f={f} />
        <Was k="closed_suggestions" f={f} />
      </>,
      earlier.length > 0 && earlier.join(', ') + '.',
    ])
  out.push(['Your merchants and the reasons you typed'], ['Balance and the Outlook totals', 'A disconnected bank is already left out of them.'])
  return out
}

/** The look of the app's Notice, with a title: the one thing a deletion leaves for the person to do. */
const Backup = ({ title, children }: { title: string; children: ReactNode }) => (
  <section data-notice="warning" className="rounded-xl border-2 border-warning bg-warning-bg px-[min(0.875rem,4vw)] py-3 text-warning">
    <h3 className="flex items-start gap-2 text-sm font-semibold">
      <FileArchive aria-hidden className="mt-0.5 size-[min(1rem,6vw)] shrink-0" />
      <span className="min-w-0">{title}</span>
    </h3>
    <div className="mt-1.5 space-y-2 text-small">{children}</div>
  </section>
)

function CopyLine({ text, name }: { text: string; name: string }) {
  const [note, setNote] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setNote('Copied to the clipboard.')
    } catch {
      setNote('Copying failed. Select the text and copy it yourself.')
    }
  }
  return (
    <div>
      <div className="flex items-start gap-1 rounded-lg border border-border bg-surface py-1 pr-1 pl-3 text-foreground">
        <code className="min-w-0 flex-1 py-2 font-mono text-xs [overflow-wrap:anywhere]">{text}</code>
        <Button type="button" variant="ghost" size="icon" aria-label={'Copy ' + name} className="shrink-0 text-muted-foreground" onClick={() => void copy()}>
          <Copy aria-hidden className="size-4" />
        </Button>
      </div>
      <p role="status" className="text-xs">
        {note}
      </p>
    </div>
  )
}

const WELL = {
  ok: 'bg-secondary text-secondary-foreground',
  off: 'bg-muted text-muted-foreground',
  stale: 'bg-status-stale-bg text-status-stale',
}

/** A result takes the whole sheet, so nothing of the question is left to press. Its heading takes the focus. */
const Result = ({ icon: Icon, tone, title, spin, children }: { icon: LucideIcon; tone: keyof typeof WELL; title: string; spin?: boolean; children: ReactNode }) => (
  <div className="flex flex-wrap items-start gap-3.5">
    <span aria-hidden className={cn('grid size-11 shrink-0 place-items-center rounded-xl', WELL[tone])}>
      <Icon className={cn('size-5', spin && 'motion-safe:animate-spin')} />
    </span>
    <div className="min-w-[min(12rem,100%)] flex-1">
      <h3 data-arrive tabIndex={-1} className="rounded-sm text-heading font-semibold break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {title}
      </h3>
      <div className="mt-1 space-y-2 text-small text-muted-foreground">{children}</div>
    </div>
  </div>
)

const Steps = ({ items }: { items: ReactNode[] }) => (
  <ol className="space-y-4">
    {items.map((x, i) => (
      <li key={i} className="flex items-start gap-[min(0.75rem,3vw)] text-small">
        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground tabular-nums">
          {i + 1}
        </span>
        <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">{x}</div>
      </li>
    ))}
  </ol>
)

/**
 * The top of what the sheet shows now. When it changes, the sheet scrolls to its start and the focus goes to what is
 * marked data-arrive, or to this block: what had the focus before is often gone.
 */
function Arrive({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const go = () => {
      const sheet = ref.current?.closest('[data-sheet]')
      if (!sheet) return
      for (const e of [sheet, sheet.querySelector('[data-sheet-body]')]) if (e) e.scrollTop = 0
      if (!ref.current!.contains(document.activeElement)) (sheet.querySelector<HTMLElement>('[data-arrive]') ?? ref.current!).focus({ preventScroll: true })
    }
    go()
    // The ⋯ menu or the password dialog that just closed gives the focus back in a timer of its own.
    const t = setTimeout(go)
    return () => clearTimeout(t)
  }, [])
  return (
    <div ref={ref} tabIndex={-1} className={cn('focus:outline-none', className)}>
      {children}
    </div>
  )
}

/** Leaving the page while the deletion runs: the browser's prompt, or a question; the answer then comes as a notice. */
function RunGuard({ save, onClose }: { save: TrackedSave; onClose: () => void }) {
  const saves = useMemo(() => [save], [save])
  return useCloseGuard({ unsaved: false, saves, onClose, onKeep: () => document.querySelector<HTMLElement>('[data-sheet] [data-arrive], [data-sheet]')?.focus() }).question
}

type Blocked = 'connected' | 'refreshing' | 'other'
const BLOCKS: Record<string, Blocked> = { connection_not_disconnected: 'connected', refresh_in_progress: 'refreshing' }
type Note = 'cancelled' | 'backup' | 'changed' | 'refused'
type Step =
  /** `blocked` and `note` are the answer to a confirmation; `from` is the preview it was about. */
  | { at: 'ask'; note?: Note; said?: string; was?: PurgePreview; blocked?: Blocked; from?: number }
  /** It is not known what became of a deletion sent from here; `from` is -1 when the sheet was opened on that. */
  | { at: 'lost'; how: Unanswered; from: number }
  | { at: 'host' }
  | { at: 'done'; answer: Purged }
  | { at: 'gone'; checked: number }

/** What every backup before a deletion has in its name. It never breaks at its hyphen. */
const MARKED = <span className="whitespace-nowrap">.pre-purge-</span>
/** How long an answer may take before the sheet says that the deletion runs: a refusal comes sooner. */
const SHOW_RUNNING_MS = 300
/** What is true of an earlier request that had no answer, after a new one was refused. */
const EARLIER = 'It is still not known what became of your earlier request: it may still finish.'
const LOST_WORDS: Record<Unanswered, string> = {
  sent: 'Your earlier request to delete it has had no answer yet. The deletion may have finished, may still be running, or may not have happened.',
  broke: 'The connection to Ledger broke before its answer came. The deletion may have finished, may still be running, or may not have happened.',
  error: 'Ledger answered with an error that does not say whether the bank was deleted.',
}
const same = (a: string, b: string) => a.normalize().trim().toLowerCase() === b.normalize().trim().toLowerCase()

export function DeleteBankSheet({ b, onClose, focusInstead }: { b: Bank; onClose: () => void; focusInstead: () => boolean }) {
  const { c } = b
  const name = c.institution.name
  const qc = useQueryClient()
  const zone = useReportingZone()
  const online = useOnline()
  const byProvider = useQuery(methodsQuery).data?.password.enabled === false
  const [step, setStep] = useState<Step>(() => {
    const how = unanswered(qc, c.id)
    return how ? { at: 'lost', how, from: -1 } : { at: 'ask' }
  })
  /** Each time the preview is read. `keep` leaves the last one on the screen meanwhile. */
  const [read, setRead] = useState({ n: 0, keep: false })
  /** A deletion sent from this page had no answer: until a check says what happened, nothing here says that it did not delete. */
  const [unsure, setUnsure] = useState(() => !!unanswered(qc, c.id))
  const [typed, setTyped] = useState('')
  const [wrong, setWrong] = useState(false)
  const [asking, setAsking] = useState(false)
  const [round, setRound] = useState(0)
  const sending = useRef(false)
  /** Aborted when the sheet goes: a password question for a deletion nobody waits for is given up. */
  const gone = useRef<AbortController>(null)
  useEffect(() => {
    const leaving = new AbortController()
    gone.current = leaving
    return () => leaving.abort()
  }, [])
  const notKnown = `The deletion of ${name} was sent, and its result was not known when your session ended. After you sign in, look at Bank connections to see whether the bank is still there.`

  const q = useQuery<PurgePreview>({
    queryKey: [...previewKey, c.id, read.n],
    queryFn: async ({ signal }) => {
      try {
        return await readPreview(c.id, signal)
      } catch (e) {
        if (isGone(e)) forgetBankData(qc, c.id)
        throw e
      }
    },
    // Only the person reads it again: the figures never change under what they are reading or confirming.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    ...(unsure && { retry: false }),
    placeholderData: read.keep ? (before: PurgePreview | undefined) => before : undefined,
  })
  const readAgain = (keep: boolean) => setRead(({ n }) => ({ n: n + 1, keep }))

  const deletedText = (a: Purged): ToastInput => ({
    title: name + ' was deleted',
    description: `The backup file ${a.backup_file}, next to the database on Ledger’s host, still holds its data until someone deletes it there.`,
    duration: STICKY,
  })
  const save = useSave<PurgeAnswer, PurgePreview>({
    what: 'The deletion of ' + name,
    // Never held back for later: a deletion that starts by itself when the network returns is not what was confirmed.
    networkMode: 'always',
    mutationFn: async (shown) => {
      // Said by the notice if the session ends while the request is out, also after the sheet is closed. While the
      // password is asked for, nothing is out.
      let back: (() => void) | undefined = noteSentOut(notKnown)
      try {
        const answer = await deleteNoted(qc, shown, {
          text: `Deleting ${name} needs your password again. The deletion starts when you confirm.`,
          confirm: 'Confirm and delete',
          destructive: true,
          provider: 'Deleting a bank needs a recent sign-in, so this request deletes nothing. You go to your provider and come back to Bank connections; then open Delete again and confirm it there.',
          gone: gone.current?.signal,
          onAsk: (open) => {
            back?.()
            back = open ? undefined : noteSentOut(notKnown)
            setAsking(open)
          },
        })
        if ('deleted' in answer || isGone(answer.refused)) forgetBankData(qc, c.id)
        return answer
      } catch (e) {
        // It may be deleted, so what was read before is not shown again without asking.
        forgetBankData(qc)
        throw e
      } finally {
        back?.()
      }
    },
    onSuccess: (answer, shown) => {
      setRound((n) => n + 1)
      setUnsure(!!unanswered(qc, c.id))
      if ('deleted' in answer) return setStep({ at: 'done', answer: answer.deleted })
      const e = answer.refused
      if (isGone(e)) return setStep({ at: 'gone', checked: Date.now() })
      switch (e.code) {
        case 'purge_preview_changed':
        case 'version_conflict':
          setTyped('')
          setStep({ at: 'ask', note: 'changed', was: shown })
          return readAgain(false)
        case 'refresh_in_progress':
        case 'connection_not_disconnected':
          // A refresh may have added data: the name is asked again, over figures that are marked where they differ.
          setTyped('')
          return setStep({ at: 'ask', blocked: BLOCKS[e.code], from: read.n, was: shown })
        case 'purge_backup_failed':
          return setStep({ at: 'ask', note: 'backup' })
        case 'dependency_unavailable':
          return setStep({ at: 'host' })
        case 'reauthentication_required':
          return setStep({ at: 'ask', note: 'cancelled' })
        default:
          return setStep({ at: 'ask', note: 'refused', said: e.message })
      }
    },
    onError: (e) => {
      setRound((n) => n + 1)
      setTyped('')
      setUnsure(true)
      setStep({ at: 'lost', how: e instanceof ApiError ? 'error' : 'broke', from: read.n })
    },
    onSettled: () => {
      sending.current = false
    },
    late: (a) => {
      if ('deleted' in a) return deletedText(a.deleted)
      const { code, message } = a.refused
      // An earlier deletion, from before a reload, may still run: only some refusals prove that the bank is still there.
      const refused = endedEarlier(code) ? name + ' was not deleted' : `The request to delete ${name} was not carried out`
      const about = (title: string, description?: string): ToastInput => ({ tone: 'error', title, description, duration: STICKY })
      if (isGone(a.refused)) return about(name + ' is no longer in Ledger')
      if (unanswered(qc, c.id)) return about(`It is not known whether ${name} was deleted`, 'Your new request was not carried out. Open Bank connections in a few minutes to see whether the bank is still listed.')
      if (code === 'refresh_in_progress') return about('Ledger is busy with ' + name, 'A refresh or a deletion of it is running. Open Bank connections in a few minutes.')
      if (code === 'reauthentication_required') return about(refused, `Deleting it needs a recent ${byProvider ? 'sign-in' : 'password check'}, and you left before it. Open Delete again.`)
      return about(refused, withoutNoChangeClaim(message))
    },
    asks: {
      sent: 'The deletion was sent and cannot be stopped from here. Closing does not take it back. Ledger will tell you the result while this page stays open in your browser.',
      unanswered: `It is not known whether ${name} was deleted.`,
    },
    unconfirmed: () => ({ tone: 'error', title: `It is not known whether ${name} was deleted`, description: 'Open Bank connections in a few minutes. If the bank is no longer listed, it was deleted. If it is still listed, it has not been deleted so far, and your request may still finish.', duration: STICKY }),
  })

  const busy = save.isPending && !asking
  const { over: sessionOver } = useSessionEnd()
  // The same after the answer was lost, for as long as this sheet says that it does not know.
  const open = unsure && step.at !== 'gone' && step.at !== 'done'
  useEffect(() => (open ? noteSentOut(notKnown) : undefined), [open, notKnown])
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) return
    const t = setTimeout(() => setSlow(true), SHOW_RUNNING_MS)
    return () => {
      clearTimeout(t)
      setSlow(false)
    }
  }, [busy])

  const close = () => {
    if (save.isPending) return
    // The list behind may be older than what this sheet found out.
    void qc.invalidateQueries({ queryKey: connectionsKey })
    onClose()
  }

  const shown = q.data
  const checking = q.isPending || q.isPlaceholderData
  const figures: Figures | undefined = shown && { c: flat(shown), was: step.at === 'ask' && step.was ? flat(step.was) : undefined }
  // An entry that never connected has nothing to lose, so its name is not asked for.
  const entry = !c.consent_granted_at && !!figures && Object.values(figures.c).every((n) => n === 0)
  const ready = !!shown?.confirmation && !q.isPlaceholderData && online && (entry || same(typed, name))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    // The ref, not the drawn state: a second press can come before the next render.
    if (!ready || sending.current) return
    sending.current = true
    save.mutate(shown)
  }

  const about = (
    <>
      {countryName(c.institution.country)}
      {SEP}
      {c.application}
      {SEP}
      {b.fetchedAt ? (
        <>
          fetched <DateText value={calendarDateIn(Date.parse(b.fetchedAt), zone)} />
        </>
      ) : (
        'never fetched'
      )}
    </>
  )
  const question = `Delete ${name}?`
  const closeButton = (
    <Button type="button" variant="outline" onClick={close}>
      Close
    </Button>
  )
  const again = (onAgain: () => void) => (
    <Button type="button" variant="outline" size="sm" aria-disabled={checking || undefined} onClick={() => !checking && onAgain()}>
      <RefreshCw aria-hidden className={cn('size-4', checking && 'motion-safe:animate-spin')} />
      {checking ? 'Checking…' : 'Check again'}
    </Button>
  )
  const sheet = ({ view, title, description = name, footer, form, locked, top, children }: { view: string; title: string; description?: ReactNode; footer: ReactNode; form?: boolean; locked?: boolean; top: ReactNode; children?: ReactNode }) => {
    const handlers = { onSubmit: submit, 'data-own-unsaved': '' }
    return (
      <Sheet open onOpenChange={(o) => !o && close()}>
        {/* While the password is asked for, the server has refused the request and nothing runs: leaving is not asked. */}
        {save.isPending && !asking && <RunGuard save={save.tracked} onClose={onClose} />}
        <SheetContent
          title={title}
          description={description}
          focusInstead={focusInstead}
          footer={footer}
          form={form ? handlers : undefined}
          locked={locked}
          // On a phone with very large text two buttons one above the other would hide a third of the screen: there they scroll along.
          className="@container"
          footerClassName="@max-[14rem]:!static"
        >
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
            <Arrive key={view} className="grid grid-cols-[minmax(0,1fr)] gap-3 *:mb-0">
              {top}
            </Arrive>
            {children}
          </div>
        </SheetContent>
      </Sheet>
    )
  }

  if (busy && slow)
    return sheet({
      view: 'running',
      title: 'Deleting ' + name,
      description: about,
      locked: true,
      footer: (
        <Button type="button" variant="destructive" disabled>
          Deleting…
        </Button>
      ),
      top: (
        <Result icon={LoaderCircle} tone="off" spin title="Backup first, then the deletion">
          <p>Ledger writes the backup and then deletes everything in one go, or nothing. It does not report how far it is.</p>
          {/* Once the session has ended this page learns nothing more, and the notice above says to sign in again. */}
          {!sessionOver && <p className="font-medium text-foreground">Keep this page open. It cannot be stopped from here, and if you leave you do not learn whether the bank was deleted.</p>}
        </Result>
      ),
    })

  const missing = isGone(q.error)
  // A request this sheet did not send may have been answered since it was opened: its result is better than "gone".
  const result = step.at === 'done' ? step.answer : step.at === 'gone' || missing ? purgedHere(qc, c.id) : undefined
  if (result) {
    const answer = result
    const f = { c: flat(answer) }
    const nothing = Object.values(f.c).every((n) => n === 0)
    return sheet({
      view: 'done',
      title: nothing ? 'Entry deleted' : 'Bank deleted',
      footer: (
        <Button type="button" onClick={close}>
          Done
        </Button>
      ),
      top: (
        <Result icon={CircleCheck} tone="ok" title={name + ' is deleted'}>
          <p>
            {formatInstantUtc(answer.purged_at)}. {nothing ? 'The entry is' : 'The bank and the data below are'} no longer in Ledger.
          </p>
        </Result>
      ),
      children: (
        <>
          <Backup title={nothing ? 'Ledger wrote a backup file' : 'The backup file still holds this data'}>
            <CopyLine text={answer.backup_file} name="the file name" />
            <p>It is next to the database on Ledger’s host. Ledger never deletes it. Delete it there once you no longer need a way back; restoring it returns the whole database to the moment before the deletion.</p>
          </Backup>
          {!nothing && (
            <>
              <Deleted f={f} title="Deleted" />
              <List title="Changed" icon={RefreshCw} items={changes(f, true)} />
              <List title="Kept" icon={CircleCheck} items={stays(f)} />
            </>
          )}
        </>
      ),
    })
  }

  if (step.at === 'host')
    return sheet({
      view: 'host',
      title: 'Not deleted',
      footer: closeButton,
      top: (
        <Result icon={Server} tone="stale" title="This has to be done on the host">
          <p>
            The backup and the deletion did not finish in the time a request has, so <span className="font-medium text-foreground">nothing was deleted</span>. The same deletion on Ledger’s host has no such limit.
          </p>
        </Result>
      ),
      children: (
        <>
          <Steps
            items={[
              <p key="1">Stop Ledger on its host.</p>,
              <>
                <p>See what would be deleted. This changes nothing.</p>
                <CopyLine text={'ledger purge connection ' + c.id} name="the command that shows what would be deleted" />
              </>,
              <>
                <p>Delete. The ID stands there twice on purpose.</p>
                <CopyLine text={`ledger purge connection --confirm ${c.id} ${c.id}`} name="the command that deletes" />
              </>,
              <p key="4">Start Ledger again.</p>,
            ]}
          />
          <p className="text-small text-muted-foreground">Run both with the same configuration as the server.</p>
          <Backup title="This also leaves a backup file">
            <p>The command writes one next to the database and prints its name. It holds this bank’s data until someone deletes it on the host.</p>
          </Backup>
        </>
      ),
    })

  if (step.at === 'gone' || missing) {
    const checked = formatInstantUtc(step.at === 'gone' ? step.checked : q.errorUpdatedAt)
    return sheet({
      view: 'gone',
      title: 'No longer in Ledger',
      footer: (
        <Button type="button" onClick={close}>
          Close
        </Button>
      ),
      top: unsure ? (
        <Result icon={CircleCheck} tone="ok" title={name + ' is deleted'}>
          <p>Checked {checked}: the bank is no longer in Ledger. The counts and the name of the backup file did not reach this page.</p>
        </Result>
      ) : (
        // The page may have been loaded again since a deletion it sent: it cannot know who deleted the bank.
        <Result icon={SearchX} tone="off" title={name + ' is no longer in Ledger'}>
          <p>Checked {checked}.</p>
        </Result>
      ),
      children: (
        <Backup title={unsure ? 'A backup file still holds its data' : 'A backup file may still hold its data'}>
          {unsure ? (
            <p>Look on the host, next to the database, for a file with {MARKED} in its name. The server log names it too. It holds the data until someone deletes it there.</p>
          ) : (
            <p>Ledger writes one before a deletion unless it is told not to on the host. Look there, next to the database, for a file with {MARKED} in its name. It stays until someone deletes it.</p>
          )}
        </Backup>
      ),
    })
  }

  const still = step.at === 'lost' && read.n > step.from && !!shown
  // Without figures, an unknown earlier request is all there is to say, whatever a later one was answered.
  if (step.at === 'lost' ? !still : unsure && !figures) {
    const from = step.at === 'lost' ? step.from : -1
    const how = step.at === 'lost' ? step.how : (unanswered(qc, c.id) ?? 'sent')
    const looking = read.n > from && q.isPending
    const failed = read.n > from && q.isError
    return sheet({
      view: 'lost-' + round,
      title: 'Not confirmed',
      footer: (
        <>
          {closeButton}
          <Button type="button" aria-disabled={looking || undefined} onClick={() => !looking && readAgain(false)}>
            <RefreshCw aria-hidden className={cn('size-4', looking && 'motion-safe:animate-spin')} />
            {looking ? 'Checking…' : 'Check now'}
          </Button>
        </>
      ),
      top: (
        <Result icon={CircleHelp} tone="stale" title={`It is not known whether ${name} was deleted`}>
          <p>{LOST_WORDS[how]}</p>
        </Result>
      ),
      children: (
        <>
          {failed && (
            <FormError key={read.n} message={`Checked ${formatInstantUtc(q.errorUpdatedAt)}: Ledger ${isNetworkError(q.error) ? 'still cannot be reached' : 'answered with an error'}, so it is still not known.`} />
          )}
          <div className="space-y-2 text-small">
            <p>Check now asks Ledger whether the bank is still there. It deletes nothing.</p>
            <p className="text-muted-foreground">If Ledger cannot be reached, open Bank connections again in a few minutes. If the bank is no longer listed, it was deleted. If it is still listed, it has not been deleted so far, and your request may still finish.</p>
          </div>
          <p className="text-small text-muted-foreground">If the bank was deleted, a backup file with its data is next to the database on Ledger’s host, with {MARKED} in its name. The server log names it.</p>
        </>
      ),
    })
  }

  const note = step.at === 'ask' ? step.note : undefined
  const changedBand = (text: string) => (
    <Band tone="stale" icon={RefreshCw} title="Not deleted: something changed since you looked">
      {text}
    </Band>
  )

  if (!figures) {
    const changed = note === 'changed'
    if (q.isError)
      return sheet({
        view: 'failed-' + read.n,
        title: question,
        description: about,
        footer: closeButton,
        top: (
          <>
            {changed && changedBand('The new figures are needed before you can confirm again.')}
            <FailedState title="What would be deleted is not loaded" error={q.error} onRetry={() => readAgain(false)} />
          </>
        ),
        children: <p className="text-small text-muted-foreground">Without it the bank cannot be deleted.</p>,
      })
    return sheet({
      view: 'loading',
      title: question,
      description: about,
      footer: (
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
      ),
      top: (
        <>
          {changed && changedBand('Loading the new figures.')}
          <p role="status" className="text-small text-muted-foreground">
            Counting what would be deleted.
          </p>
        </>
      ),
      children: (
        <div aria-hidden className="space-y-4">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      ),
    })
  }

  // The refusal to a confirmation holds until the preview has been read again; then the preview says it itself.
  const blocked = step.at === 'ask' && step.blocked && (step.from === read.n || q.isPlaceholderData) ? step.blocked : shown!.confirmation === null ? (BLOCKS[shown!.refusals[0] ?? ''] ?? 'other') : undefined
  const settled = q.isPlaceholderData ? read.n - 1 : read.n
  if (blocked)
    return sheet({
      view: ['blocked', blocked, settled, round].join('-'),
      title: question,
      description: about,
      footer: closeButton,
      top:
        blocked === 'connected' ? (
          <Band tone="stale" icon={TriangleAlert} title="This bank is not disconnected">
            {unsure ? EARLIER : 'Nothing was deleted.'} Only a disconnected bank can be deleted. Close this and choose Disconnect in the bank’s menu.
          </Band>
        ) : blocked === 'refreshing' ? (
          // The server gives this answer too while an earlier deletion runs, so it says no more than that.
          <Band tone="stale" icon={LoaderCircle} title="Ledger is busy with this bank" action={again(() => readAgain(true))}>
            A refresh or a deletion of it is running. {unsure ? EARLIER : 'Check again once it has ended.'}
          </Band>
        ) : (
          <Band tone="stale" icon={TriangleAlert} title="This bank cannot be deleted now" action={again(() => readAgain(true))}>
            {unsure ? EARLIER + ' ' : ''}Ledger’s reason: {shown!.refusals.join(', ') || 'none given'}.
          </Band>
        ),
    })

  // While an earlier request is unknown, what a new one was answered is said under that, never instead of it.
  const answered = unsure ? 'still' : note
  const refusedNew =
    note === 'cancelled'
      ? `Your new request was not carried out: the ${byProvider ? 'sign-in' : 'password'} check was cancelled.`
      : note === 'refused' && step.at === 'ask'
        ? `Your new request was refused: ${withoutNoChangeClaim(step.said!).replace(/(\. Try again)?\.+$/, '')}.`
        : undefined
  const differ = !!figures.was && SHOWN.some((k) => moved(figures, k))
  const band =
    answered === 'still' ? (
      <Band
        tone="stale"
        icon={CircleHelp}
        title={'Still in Ledger, checked ' + formatInstantUtc(q.isPlaceholderData ? shown!.as_of : q.dataUpdatedAt)}
        action={again(() => {
          setTyped('')
          readAgain(true)
        })}
      >
        {refusedNew
          ? `${refusedNew} ${EARLIER} Check again before you confirm once more.`
          : 'This bank has not been deleted so far. If your earlier request is still running, it can still finish. Check again before you confirm once more.'}
      </Band>
    ) : answered === 'changed' ? (
      changedBand(
        differ
          ? 'The figures below are new, and the ones that differ are marked. Read them and type the name again.'
          : 'The counts are the same, but something behind them is not, such as a payment you confirmed or corrected. Check it and type the name again.',
      )
    ) : answered === 'cancelled' ? (
      <Band tone="neutral" icon={Undo2} title={`Your request was not carried out: the ${byProvider ? 'sign-in' : 'password'} check was cancelled.`} />
    ) : answered === 'backup' ? (
      <FormError message="Not deleted: the backup before the deletion could not be written, so nothing was deleted. The server log says why." />
    ) : answered === 'refused' ? (
      <FormError message={'Your request was refused: ' + withoutNoChangeClaim((step.at === 'ask' && step.said) || '')} />
    ) : differ ? (
      <Band tone="stale" icon={RefreshCw} title="New figures since you confirmed">
        The ones that differ are marked. Read them and type the name again.
      </Band>
    ) : undefined
  const warning = 'This cannot be undone in Ledger'

  return sheet({
    view: ['ask', answered ?? '', settled, round].join('-'),
    title: question,
    description: about,
    form: true,
    footer: (
      <>
        <Button type="button" variant="outline" data-arrive={entry && !band ? '' : undefined} onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="destructive" disabled={!ready}>
          {busy ? 'Deleting…' : entry ? 'Delete entry' : 'Delete bank and data'}
        </Button>
      </>
    ),
    top: (
      <>
        {band}
        {entry ? (
          <p className="text-small">This entry never connected, so no accounts or transactions are stored for it.</p>
        ) : band ? (
          <p className="flex items-start gap-2 text-small">
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-status-error" />
            <span className="min-w-0">
              <span className="font-semibold text-status-error">{warning}.</span> Read what goes and what stays{typed ? ' before you try again.' : '. To delete, type the bank’s name at the end.'}
            </span>
          </p>
        ) : (
          <Band title={warning} icon={TriangleAlert} className="mb-0">
            Ledger deletes this bank with everything stored from it, and your own work on that data. Connecting the bank again fetches only what the bank still gives, without your work.
          </Band>
        )}
        {/* Under "cannot be undone" (C-BANK-NOAPP-3). */}
        {!entry && b.appOff && (
          <Band tone="stale" icon={TriangleAlert} title="Deleting does not end access at your bank." className="mb-0">
            If it is still open, end it there. After deleting, Ledger no longer shows its end date.
          </Band>
        )}
        {!entry && !band && <p className="text-small text-muted-foreground">Read what goes and what stays. To delete, type the bank’s name at the end.</p>}
      </>
    ),
    children: (
      <>
        {!entry && (
          <>
            <Deleted f={figures} title="Deleted from Ledger" />
            <List title="What changes" icon={RefreshCw} items={changes(figures)} />
            <List title="What stays" icon={CircleCheck} items={stays(figures)} />
          </>
        )}
        <Backup title={entry ? 'Ledger writes a backup file first' : 'A backup file will still hold this data'}>
          <p>
            {entry
              ? 'It is a copy of the whole database, next to it on Ledger’s host. It stays there until someone deletes it on the host.'
              : 'Before it deletes, Ledger writes a copy of the whole database next to it on its host. This bank’s data stays in that file, and in older backups, until someone deletes them. Restoring the file brings back the whole database as it was then, not just this bank.'}
          </p>
        </Backup>
        {!entry && (
          <section className="border-t border-border pt-5">
            <Field
              label={
                <>
                  Type <span className="font-semibold">{name}</span> to confirm
                </>
              }
              name="confirm"
              error={wrong ? `This is not the bank’s name. Type ${name}.` : undefined}
              hint={wrong ? undefined : 'Capital letters do not matter.'}
            >
              {(p) => (
                <Input
                  {...p}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={typed}
                  readOnly={save.isPending}
                  onChange={(e) => {
                    setTyped(e.target.value)
                    setWrong(false)
                  }}
                  onBlur={() => setWrong(typed.trim() !== '' && !same(typed, name))}
                  // The button is off until the name is right, and then Enter alone does nothing: it says why.
                  onKeyDown={(e) => e.key === 'Enter' && setWrong(typed.trim() !== '' && !same(typed, name))}
                />
              )}
            </Field>
          </section>
        )}
        {!online && (
          <p role="status" className="text-small text-muted-foreground">
            This browser reports no network. {entry ? 'The entry' : 'The bank'} can be deleted once it is back.
          </p>
        )}
      </>
    ),
  })
}
