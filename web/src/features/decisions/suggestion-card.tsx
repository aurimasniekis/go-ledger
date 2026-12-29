import { useEffect, useId, useRef, useState } from 'react'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CircleCheck, CircleX, FolderTree, History, Tags, Undo2 } from 'lucide-react'
import { IconBox } from '@/components/card'
import { SuggestionChip } from '@/components/chips'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { Mono } from '@/components/mono'
import { ApiError, apiFetch } from '@/lib/api'
import { formatInstantUtc } from '@/lib/format'
import { cn } from '@/lib/utils'
import { SAVE_PENDING } from '@/components/held-height'
import { holds } from '@/lib/auth'
import { useCommitmentName } from '@/features/matches/api'
import { useMerchant } from '@/features/merchants/api'
import { useAccountNames } from '@/features/matches/review-queue'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { orgKey } from '@/features/organisation/api'
import { budgetsPrefix } from '@/features/spending/api'
import type { Budget } from '@/features/spending/types'
import type { Definition } from '@/features/organisation/types'
import { ACTION_ERRORS, correctSuggestion, decisionsKey, suggestionAction } from './api'
import type { Suggestion, SuggestionState } from './types'

/** What the screen knows about categories and labels, to name choices and to offer corrections. */
export interface Names {
  categories: Definition[]
  labels: Definition[]
  /** false until every page has loaded: a missing name is then "not loaded yet", not "unknown". */
  complete: boolean
  /** The organisation read failed or is not allowed: names stay as identifiers. */
  unavailable: boolean
}

export const TASK_LABEL = { categorisation: 'Category suggestion', label_suggestion: 'Label suggestion' } as const

const STATE_CHIP: Record<Exclude<SuggestionState, 'superseded'>, { label: string; Icon: typeof Bot }> = {
  pending: { label: 'Needs review', Icon: Bot },
  accepted: { label: 'Accepted', Icon: CircleCheck },
  rejected: { label: 'Rejected', Icon: CircleX },
  reverted: { label: 'Reverted', Icon: Undo2 },
}

/** State is the icon and the words together (never colour alone). A superseded suggestion is stale: a newer one replaced it. */
export function SuggestionStateChip({ state }: { state: SuggestionState }) {
  if (state === 'superseded') return <StatusBadge status="stale" label="Superseded by a newer suggestion" />
  const { label, Icon } = STATE_CHIP[state]
  return (
    <span data-state={state} className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">
      <Icon aria-hidden className="size-3.5" />
      {label}
    </span>
  )
}

function categoryName(c: Definition, all: Definition[]) {
  const parent = c.parent_id ? all.find((x) => x.id === c.parent_id) : undefined
  return parent ? `${parent.name} / ${c.name}` : c.name
}

/** The words for one choice id; an id that is not in the loaded list is said to be unknown, never guessed. */
export function choiceName(id: string, list: Definition[], names: Names, kind: 'category' | 'label'): string {
  const d = list.find((x) => x.id === id)
  if (d) return kind === 'category' ? categoryName(d, list) : d.name
  if (names.unavailable) return `a ${kind} whose name was not read (${id})`
  return names.complete ? `an archived or unknown ${kind} (${id})` : `a ${kind} (loading its name)`
}

/** A budget by what it is for; its panel opens on the budgets page. */
function BudgetRef({ id }: { id: string }) {
  const budget = useQuery({ queryKey: [...budgetsPrefix, 'one', id], retry: false, queryFn: ({ signal }) => apiFetch<Budget>('/api/v1/budgets/' + encodeURIComponent(id), { signal }) })
  const name = budget.data && (budget.data.category ?? budget.data.label)?.name
  return (
    <a href={'/spending/budgets?edit=' + encodeURIComponent(id)} className="underline underline-offset-4">
      {name ? name + ' budget' : 'budget'}
    </a>
  )
}

export function ObjectRef({ type, id }: { type: string; id: string }) {
  const commitment = useCommitmentName(type === 'commitment' ? id : undefined)
  const merchant = useMerchant(id, type === 'merchant')
  if (type === 'commitment')
    return (
      <span>
        commitment{' '}
        <Link to="/commitments/$id" params={{ id }} className="underline underline-offset-4">
          {commitment.data ?? <Mono>{id}</Mono>}
        </Link>
      </span>
    )
  if (type === 'merchant')
    return (
      <span>
        merchant{' '}
        <Link to="/merchants/$id" params={{ id }} className="underline underline-offset-4">
          {merchant.data?.display_name ?? <Mono>{id}</Mono>}
        </Link>
      </span>
    )
  if (type === 'transaction')
    return (
      <span>
        transaction{' '}
        <Link to="/transactions/$id" params={{ id }} className="underline underline-offset-4">
          <Mono>{id}</Mono>
        </Link>
      </span>
    )
  if (type === 'bank_account')
    return (
      <Link to="/accounts/$id" params={{ id }} className="underline underline-offset-4">
        account
      </Link>
    )
  if (type === 'budget') return <BudgetRef id={id} />
  if (type === 'commitment_proposal')
    return (
      <a href="/spending/recurring" className="underline underline-offset-4">
        payments that repeat
      </a>
    )
  if (type === 'job')
    return (
      <Link to="/settings/jobs" className="underline underline-offset-4">
        background job
      </Link>
    )
  if (type === 'bank_connection')
    return (
      <span>
        <Link to="/connections" className="underline underline-offset-4">bank connection</Link> <Mono>{id}</Mono>
      </span>
    )
  return (
    <span>
      {type.replace('_', ' ')} <Mono>{id}</Mono>
    </span>
  )
}

/**
 * The transaction a suggestion is about, so that it can be judged: who with, when, how much (hidden by Ghost mode, as
 * every Money) and on which account, as the bank reported it, with a link to it. The account's name needs
 * connections:read, which the transaction itself needs too.
 */
function TransactionFacts({ s }: { s: Suggestion }) {
  const t = s.transaction!
  const account = useAccountNames().get(t.account_id)
  const redacted = t.description === null && t.counterparty === null
  const payee = t.counterparty || t.description
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1" data-testid="suggestion-transaction">
      <div className="min-w-[min(8rem,100%)] flex-1">
        <p className="font-semibold break-words">
          <Link to="/transactions/$id" params={{ id: t.id }} className="rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {redacted ? 'Open the transaction' : payee || 'No description from the bank'}
          </Link>
        </p>
        {redacted && <p className="text-small text-muted-foreground">Bank description hidden: it needs the banking:read grant.</p>}
        {t.counterparty && t.description && t.description !== t.counterparty && <p className="text-small break-words">{t.description}</p>}
        <p className="text-small text-muted-foreground">
          <DateText value={t.booking_date ?? t.value_date ?? t.date} />
          {account && <> · {account}</>}
          {t.booking_status !== 'booked' && (
            <>
              {' · '}
              <StatusBadge status="pending" label="Pending at the bank" />
            </>
          )}
        </p>
      </div>
      <Money amount={t.amount.amount} currency={t.amount.currency} wrapCode fit className="ml-auto max-w-full shrink-0 font-semibold" />
    </div>
  )
}

/** Accept, correct and revert write an assignment, so they also need organisation:write (and merchants:write for a merchant). */
function canAssign(grants: readonly string[] | undefined, s: Suggestion) {
  return holds(grants, 'organisation:write') && (s.object_type !== 'merchant' || holds(grants, 'merchants:write'))
}

export interface CardProps {
  suggestion: Suggestion
  names: Names
  grants: readonly string[] | undefined
  offline: boolean
  /** The server answered with the decided suggestion: the card keeps its place and shows it. */
  onAnswered: (saved: Suggestion) => void
  /** No longer in the list, and not because of a decision made on this card. */
  gone?: boolean
}

/**
 * One model suggestion. It is a proposal, never an assignment: the provider and model that made it are shown with it
 * and stay after it is decided. Nothing is saved until the server answers; a refusal says why and changes nothing.
 * What happened is said on the card itself, where the buttons were (ADR-0101, point 12).
 */
export function SuggestionCard({ suggestion: s, names, grants, offline, onAnswered, gone: unlisted }: CardProps) {
  const qc = useQueryClient()
  const titleId = useId()
  const [correcting, setCorrecting] = useState(false)
  const correctBtn = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  // Cancel unmounts the form: focus goes back to the button that opened it, not to the top of the page.
  useEffect(() => {
    if (restoreFocus.current && !correcting) {
      restoreFocus.current = false
      correctBtn.current?.focus()
    }
  }, [correcting])
  const isCategory = s.task === 'categorisation'
  const choiceText = isCategory
    ? s.decision.choice
      ? choiceName(s.decision.choice, names.categories, names, 'category')
      : 'no category'
    : s.decision.choices.length
      ? s.decision.choices.map((c) => choiceName(c, names.labels, names, 'label')).join(', ')
      : 'no labels'
  const nothing = isCategory ? false : s.decision.choices.length === 0
  // Each proposed category or label as its own SuggestionChip ("Review: Groceries?"): a question, not an assignment.
  const chosen = isCategory ? (s.decision.choice ? [choiceName(s.decision.choice, names.categories, names, 'category')] : []) : s.decision.choices.map((c) => choiceName(c, names.labels, names, 'label'))

  // What this card's last action came to. `closed`: nothing can be done from this card any more.
  const [result, setResult] = useState<{ text: string; refused: boolean; closed: boolean } | null>(null)
  const resultBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (result) resultBox.current?.focus({ preventScroll: true })
  }, [result])

  const run = useMutation({
    meta: { what: 'The answer to a suggestion' },
    mutationFn: (a: { kind: 'accept' | 'reject' | 'revert' } | { kind: 'correct'; answer: Parameters<typeof correctSuggestion>[1] }) =>
      a.kind === 'correct' ? correctSuggestion(s.id, a.answer) : suggestionAction(s.id, a.kind),
    onMutate: () => setResult(null),
    onSuccess: (saved, a) => {
      setCorrecting(false)
      onAnswered(saved)
      const what = isCategory ? `category ${choiceText}` : `labels ${choiceText}`
      const text =
        a.kind === 'accept'
          ? `Accepted: ${what} is assigned as your own decision. It stays recorded as ${s.provenance}.`
          : a.kind === 'reject'
            ? `Rejected: nothing was assigned. The suggestion (${s.provenance}) stays recorded as rejected.`
            : a.kind === 'revert'
              ? `Reverted: the automatic assignment was taken back (${s.provenance}).`
              : `Corrected: your own answer was assigned instead. The suggestion (${s.provenance}) is recorded as rejected.`
      setResult({ text, refused: false, closed: true })
    },
    onError: (e) => {
      const text = !(e instanceof ApiError) ? 'Could not reach the server, so this is not confirmed. It may be saved: check before you try again.' : mayBeSaved(e) ? 'Not confirmed: ' + maybeSavedText(e.message) : (ACTION_ERRORS[e.code] ?? e.message)
      setResult({ text, refused: true, closed: e instanceof ApiError && e.code === 'suggestion_not_pending' && !mayBeSaved(e) })
    },
    // Whatever the outcome, the server's list is the truth: reload it.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: decisionsKey })
      void qc.invalidateQueries({ queryKey: orgKey })
    },
  })
  const busy = run.isPending
  // While a decision of this card is out, the list may show it made already: nothing is said about it until the answer.
  const gone = unlisted && !busy
  const off = offline || busy
  const assign = canAssign(grants, s)
  const reject = holds(grants, 'decisions:write')
  const closed = !!gone || !!result?.closed
  const open = s.state === 'pending' && !closed
  // Never where Accept or Reject just was: a second press would take the answer back at once.
  const revertible = s.state === 'accepted' && s.auto_apply && !closed

  return (
    <article tabIndex={-1} aria-labelledby={titleId} className="flex min-w-0 items-start gap-3 grow rounded-card border border-border bg-surface p-4 text-sm shadow-card outline-none focus-visible:ring-2 focus-visible:ring-primary sm:p-5">
      <IconBox icon={isCategory ? FolderTree : Tags} size="md" className="max-sm:hidden" />
      <div className="min-w-0 flex-1 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} className="min-w-0 text-heading font-semibold break-words">
          {TASK_LABEL[s.task]} for {s.transaction ? 'a transaction' : <ObjectRef type={s.object_type} id={s.object_id} />}
        </h2>
        {gone && s.state === 'pending' ? <StatusBadge status="stale" label="No longer waiting" /> : <SuggestionStateChip state={s.state} />}
      </div>
      {s.transaction ? (
        <TransactionFacts s={s} />
      ) : (
        s.object_type === 'transaction' && (
          <p className="text-small text-muted-foreground">
            {grants && !holds(grants, 'connections:read')
              ? 'Its payee, date and amount are not shown: reading transactions needs the connections:read grant.'
              : 'Its payee, date and amount could not be read.'}
          </p>
        )
      )}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted-foreground">{isCategory ? 'Suggested category:' : 'Suggested labels:'}</span>
        {chosen.length === 0 ? <strong>{choiceText}</strong> : chosen.map((c) => <SuggestionChip key={c} className="h-auto min-h-6 whitespace-normal">{c}</SuggestionChip>)}
        {s.decision.confidence && <span className="text-muted-foreground">the model's confidence: {s.decision.confidence}</span>}
      </p>
      <p className="flex flex-wrap items-center gap-1 text-small text-muted-foreground" data-testid="provenance">
        <span data-chip className="inline-flex min-h-5 items-center gap-1 rounded-chip bg-muted px-1.5 text-label font-semibold">
          <Bot aria-hidden className="size-3" />
          Model output
        </span>
        <span>{s.provenance}</span>
        {s.suggested_by.label && s.suggested_by.label !== `${s.suggested_by.provider}/${s.suggested_by.model}` && <span>({s.suggested_by.label})</span>}
        <span>
          · made <time dateTime={s.created_at}>{formatInstantUtc(s.created_at)}</time>
        </span>
        {s.decided_at && (
          <span>
            · decided <time dateTime={s.decided_at}>{formatInstantUtc(s.decided_at)}</time>
          </span>
        )}
      </p>
      {s.auto_apply && (
        <p className="text-xs text-muted-foreground">
          {s.state === 'reverted' ? 'It was applied automatically as a model-origin assignment, and has been taken back' : 'Applied automatically as a model-origin assignment: a category you set yourself always wins over it'}
          {s.reversal && ` (reverted ${formatInstantUtc(s.reversal.at)})`}.
        </p>
      )}
      {s.auto_apply_blocked && s.auto_apply_floor && (
        <p className="text-xs text-muted-foreground" data-testid="floor-note">
          Not applied automatically: the model's confidence is below the auto-apply floor {s.auto_apply_floor}, so it waits for your review.
        </p>
      )}
      {s.state === 'rejected' && <p className="text-xs text-muted-foreground">Rejected, or replaced by a person's own answer (a correction is recorded as a rejection of this suggestion).</p>}
      {open && (
        <p className="text-xs text-muted-foreground">Model output is a proposal. Accepting makes it your own assignment; nothing is assigned until you do. Accept, Give my own and Reject are final: they cannot be undone from here.</p>
      )}
      {open && correcting && (
        <CorrectForm s={s} names={names} busy={off} onCancel={() => { restoreFocus.current = true; setCorrecting(false) }} onSubmit={(answer) => run.mutate({ kind: 'correct', answer })} />
      )}
      {open && !correcting && (
        <div className="flex flex-wrap gap-2">
          {assign && (
            <Button size="sm" className="min-h-9" disabled={off || nothing} onClick={(e) => { if (e.detail <= 1) run.mutate({ kind: 'accept' }) }}>
              Accept
            </Button>
          )}
          {assign && (
            <Button ref={correctBtn} size="sm" variant="outline" className="min-h-9" disabled={off || names.unavailable} onClick={() => setCorrecting(true)}>
              Give my own…
            </Button>
          )}
          {reject && (
            <Button size="sm" variant="outline" className="min-h-9" disabled={off} onClick={(e) => { if (e.detail <= 1) run.mutate({ kind: 'reject' }) }}>
              Reject
            </Button>
          )}
          {grants && !assign && !reject && <p className="text-xs text-muted-foreground">Your grants do not allow deciding suggestions.</p>}
          {!assign && reject && <p className="w-full text-xs text-muted-foreground">Accepting or correcting also needs the organisation write grant{s.object_type === 'merchant' ? ' and the merchants write grant' : ''}; you can reject only.</p>}
          {offline && <p className="w-full text-xs text-muted-foreground">You are offline: every action is off until the connection is back.</p>}
        </div>
      )}
      {revertible && assign && (
        <Button size="sm" variant="outline" className="min-h-9" disabled={off} onClick={(e) => { if (e.detail <= 1) run.mutate({ kind: 'revert' }) }}>
          <History aria-hidden className="size-4" />
          Revert automatic assignment
        </Button>
      )}
      {/* Below the buttons, so that they do not move while the save is out. */}
      {busy && (
        <div {...SAVE_PENDING}>
          <StatusBadge status="pending" label="Not confirmed yet" />
        </div>
      )}
      {result ? (
        <div ref={resultBox} tabIndex={-1} role={result.refused ? 'alert' : 'status'} className={cn('rounded-xl border bg-surface p-3', result.refused ? 'border-status-error/50' : 'border-border')}>
          {result.text}
        </div>
      ) : (
        gone && s.state === 'pending' && <p role="status" className="text-small text-muted-foreground">It was decided or changed elsewhere. Nothing was done from this card.</p>
      )}
      </div>
    </article>
  )
}

/** The person's own answer. A category: one of the active categories, or none. Labels: at least one. */
function CorrectForm({ s, names, busy, onCancel, onSubmit }: { s: Suggestion; names: Names; busy: boolean; onCancel: () => void; onSubmit: (a: { categoryId: string | null } | { labelIds: string[] }) => void }) {
  const selectId = useId()
  const firstRef = useRef<HTMLSelectElement>(null)
  const fieldsetRef = useRef<HTMLFieldSetElement>(null)
  // Opening the form moves focus into it.
  useEffect(() => {
    ;(firstRef.current ?? fieldsetRef.current)?.focus()
  }, [])
  const [category, setCategory] = useState<string>(s.decision.choice ?? '')
  const [labels, setLabels] = useState<string[]>([])
  const isCategory = s.task === 'categorisation'
  const cats = names.categories.filter((c) => !c.archived)
  const submitOk = isCategory || labels.length > 0
  return (
    <form
      className="space-y-2 rounded-md border border-border-control p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!submitOk) return
        onSubmit(isCategory ? { categoryId: category || null } : { labelIds: labels })
      }}
    >
      {isCategory ? (
        <div className="space-y-1">
          <label htmlFor={selectId} className="font-medium">Your category</label>
          <select ref={firstRef} id={selectId} className="block min-h-10 w-full max-w-xs rounded-md border border-border-control bg-background px-2" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">No category</option>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>{categoryName(c, names.categories)}</option>
            ))}
          </select>
        </div>
      ) : (
        <fieldset ref={fieldsetRef} tabIndex={-1} className="space-y-1">
          <legend className="font-medium">Your labels</legend>
          {names.labels.filter((l) => !l.archived).map((l) => (
            <label key={l.id} className="flex min-h-8 items-center gap-2">
              <input type="checkbox" checked={labels.includes(l.id)} onChange={(e) => setLabels((cur) => (e.target.checked ? [...cur, l.id] : cur.filter((x) => x !== l.id)))} />
              {l.name}
            </label>
          ))}
          {!submitOk && <p className="text-xs text-muted-foreground">Choose at least one label.</p>}
        </fieldset>
      )}
      <p className="text-xs text-muted-foreground">Saving assigns your answer as your own decision, even if it is the same as the model's, and records this suggestion as rejected. This cannot be undone from here.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className="min-h-9" disabled={busy || !submitOk} onClick={(e) => { if (e.detail > 1) e.preventDefault() }}>Save my answer</Button>
        <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}
