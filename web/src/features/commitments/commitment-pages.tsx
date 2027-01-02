import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useOnPage } from '@/lib/on-page'
import { Unread, useUnread } from '@/components/query-state'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FilePlus2, FileText, Undo2 } from 'lucide-react'
import { Breadcrumb } from '@/components/breadcrumb'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DialogContent } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { WaitingNote } from '@/components/waiting-note'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { StatusBadge } from '@/components/status-badge'
import { DisconnectedState, FailedState, LoadingState } from '@/components/state-panels'
import { DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { useAnnounce } from '@/components/announcer'
import { isVersionConflict } from '@/lib/optimistic-save'
import { ChangedElsewhere, type Change } from '@/lib/sheet-form'
import { ApiError, NetworkError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { holdsSent } from '@/lib/same-value'
import { StoredNote } from '@/components/stored-note'
import { isIsoDate } from '@/lib/format'
import { CommitmentForm } from './commitment-form'
import { DueDates } from './due-dates-card'
import { MEMBERS, same, useHeldCommitment, type Draft, isMoney } from './conflict'
import { commitmentKey, createCommitment, deleteCommitment, getCommitment, patchCommitment, useCommitment, useInvalidateCommitments } from './api'
import { changesOccurrences, createBody, describeSchedule, emptyValues, overdueRemovalWarning, patchBody, todayIso, type FormValues } from './form-model'
import { kindLabel, type Commitment } from './types'
import { PageHeader } from '@/components/page-header'
import { acceptProposal, proposalsKey, useContract, useProposals } from '@/features/spending/api'
import type { Proposal } from '@/features/spending/types'
import { PageState } from '@/components/page-state'
import { Card, IconBox, Section } from '@/components/card'
import { Skeleton } from '@/components/skeleton'
import { CONTRACT_KINDS } from '@/features/spending/contract-note'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/toast'
import { changedSince, goneToast, isGone, mayBeSaved, NotSent, maybeSavedText, notConfirmedText, storedText, Unanswered, useSave } from '@/lib/saves'
import { GuardedDialog, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'

const UNSAVED = 'You have unsaved changes in the form above. Save them or reload the page before ending, undoing or deleting, so they are not lost.'
const NO_WRITE = 'Your role can read commitments but not change them (it lacks commitments:write), so the form is read-only. The server decides what is allowed.'

const HELD_FORM = 'The form cannot be changed until they load.'

const BACK = { to: '/commitments', label: 'Commitments' }

function Trail() {
  return (
    <Breadcrumb>
      <Link to={BACK.to}>{BACK.label}</Link>
    </Breadcrumb>
  )
}

/** A proposed series as the form's values: everything stays editable, and nothing is saved until the person saves. */
const proposed = (p: Proposal): FormValues => ({
  ...emptyValues(),
  name: p.draft.name,
  kind: p.draft.kind as FormValues['kind'],
  amount: p.draft.amount.amount,
  currency: p.draft.amount.currency,
  frequency: p.draft.schedule.frequency,
  interval: p.draft.schedule.frequency === 'monthly' ? String(p.draft.schedule.interval) : '1',
  month: p.draft.schedule.frequency === 'annual' ? String(p.draft.schedule.month) : '1',
  day: String(p.draft.schedule.day),
  startDate: p.draft.start_date ?? '',
})

export function NewCommitmentPage({ proposal: proposalId, contract }: { proposal?: string; contract?: boolean }) {
  const me = useMe()
  const proposals = useProposals(!!proposalId && holds(me.data?.grants, 'banking:read'))
  const proposal = proposals.data?.items.find((p) => p.id === proposalId)
  // The form takes its values when it mounts, so it waits for the proposal it is filled from.
  const waiting = !!proposalId && !proposals.isFetched && (me.data === undefined || holds(me.data.grants, 'banking:read'))
  const unread = useUnread(me, 'your permissions')
  const nav = useNavigate()
  const qc = useQueryClient()
  const invalidate = useInvalidateCommitments()
  const announce = useAnnounce()
  const canWrite = holds(me.data?.grants, 'commitments:write')
  // A create that is answered after the person left does not take them back.
  const onPage = useOnPage()
  return (
    <section aria-labelledby="new-commitment-title">
      <Trail />
      <PageHeader
        titleId="new-commitment-title"
        title="New commitment"
        description="A recurring obligation you record. Its due dates (occurrences) are made from the schedule and appear on the monthly view. Nothing is saved until the server confirms it."
      />
      {me.data && !canWrite ? (
        <p role="status" className="text-small">{NO_WRITE}</p>
      ) : (
        <>
          {/* The form is locked until the grants are known: say why when they cannot be read. */}
          {/* Not while /me is first on its way, unless it is slow: a panel that comes and goes would move the form. */}
          {unread && (
            <div className="mb-4">
              <Unread query={me} label="your permissions" held={HELD_FORM} />
            </div>
          )}
          {proposalId && !waiting && !proposal && (
            <p role="status" className="mb-3 text-small">
              That proposal is no longer open, so the form starts empty.
            </p>
          )}
          {proposal && (
            <p role="status" className="mb-3 text-small text-muted-foreground">
              Filled in from {proposal.payments.length} payments in your transactions. Check it before you save{contract ? '; the contract comes next' : ''}.
            </p>
          )}
          {waiting ? (
            <p role="status" className="text-small text-muted-foreground">
              Loading the proposal…
            </p>
          ) : (
          <CommitmentForm
            mode="create"
            initial={proposal ? proposed(proposal) : emptyValues()}
            readOnly={!me.data}
            onCancel={(unasked) => void nav({ to: '/commitments', ignoreBlocker: unasked })}
            onSave={async (v) => {
              const c = await createCommitment(createBody(v))
              announce(`Commitment ${c.name} created.`)
              // So its page opens even when it cannot be read just now.
              qc.setQueryData(commitmentKey(c.id), c)
              // The commitment is saved whatever becomes of the proposal, which would only be proposed again.
              if (proposal) {
                await acceptProposal(proposal, c.id).catch(() => announce('The proposal could not be marked as added.'))
                await qc.invalidateQueries({ queryKey: proposalsKey })
              }
              await invalidate()
              if (!onPage.current) return
              if (contract) await nav({ to: '/commitments/$id/contract', params: { id: c.id }, ignoreBlocker: true })
              else await nav({ to: '/commitments/$id', params: { id: c.id }, search: { created: true }, ignoreBlocker: true })
            }}
          />
          )}
        </>
      )}
    </section>
  )
}

/** The commitment's contract, or the way to add one. It needs no end date. */
function ContractCard({ id, canWrite }: { id: string; canWrite: boolean }) {
  const q = useContract(id)
  const contract = q.data
  if (contract === undefined && !q.isError)
    return (
      <Card className="mb-4 flex flex-wrap items-start gap-3 p-4 sm:p-5" aria-hidden>
        <Skeleton className="size-9" />
        <div className="min-w-[min(10rem,100%)] flex-1 space-y-2">
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-9 w-36" />
        </div>
      </Card>
    )
  if (contract === null && !canWrite) return null
  const [title, words] =
    contract === undefined
      ? ['Contract', 'Whether there is one could not be read.']
      : contract === null
        ? ['No contract yet', 'Signed something for this? Add it to keep its facts and see what was paid so far. It needs no end date.']
        : ['Contract', CONTRACT_KINDS[contract.kind] + (contract.figures ? `, ${contract.figures.paid_count} of ${contract.figures.count} payments paid.` : ', no end yet.')]
  return (
    <Card role="region" aria-label={title} data-testid="commitment-contract" className="mb-4 flex flex-wrap items-start gap-3 p-4 sm:p-5">
      <IconBox icon={FileText} size="md" />
      <div className="min-w-[min(10rem,100%)] flex-1 [overflow-wrap:anywhere]">
        <h2 className="text-heading font-semibold">{title}</h2>
        <p className="mt-1 text-small text-muted-foreground">{words}</p>
        {contract === undefined ? (
          <Button variant="outline" className="mt-3" onClick={() => void q.refetch()}>
            Try again
          </Button>
        ) : (
          <Button asChild variant={contract ? 'outline' : 'default'} className="mt-3">
            <Link to="/commitments/$id/contract" params={{ id }}>
              {!contract && <FilePlus2 aria-hidden className="size-4" />}
              {contract ? 'See the contract' : 'Add a contract'}
            </Link>
          </Button>
        )}
      </div>
    </Card>
  )
}

/** What an edit does to occurrences, following the server (ADR-0027 point 4 and 6). */
export function occurrenceNote(c: Commitment, v: FormValues): string {
  const p = patchBody(c, v)
  if (Object.keys(p).length === 0) return 'Nothing has changed yet.'
  if (!changesOccurrences(p)) {
    return 'These changes do not touch any occurrence: the name, kind, priority, notes, match tolerance and grace do not affect due dates or amounts.'
  }
  const dates = 'start_date' in p || 'end_date' in p
  return `A changed amount or schedule applies from the date below forward (today by default). Occurrences already marked paid keep their amount, and so do unpaid ones due before that date, overdue ones included: tick the ones in the list that shall take a new amount. Unpaid ones on or after it are rewritten to the new terms, or removed when the new terms schedule nothing that month; months with none get the new occurrence.${dates ? ' A changed start or end date is different: whatever the date below, unpaid occurrences due before the new start date or after the new end date are removed (or cancelled when only deleted payments refer to them), overdue ones too. Occurrences with a payment or a status override you set stay.' : ''} Payment records and bank matches stay as they are.`
}

/** A notice card in the form column (B card styling: rounded, hairline border, the card shadow). */
const NOTICE = 'scroll-my-4 rounded-card border border-border bg-surface p-3 text-small shadow-card sm:px-4'

function SavedNote({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} tabIndex={id ? -1 : undefined} role="status" className={cn('flex flex-wrap items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', NOTICE)}>
      <StatusBadge timing={null} status="paid" label="Saved" /> {children}
    </p>
  )
}

const ENDED_NOTICE_ID = 'commitment-ended-notice'
const RESTORED_ID = 'commitment-end-restored'

/** Focuses a notice the page just rendered and brings it into view (it is where the action happened, C-UI-S8-1 in-page Undo). */
function focusNotice(id: string): boolean {
  const el = document.getElementById(id)
  if (!el) return false
  el.focus({ preventScroll: true })
  el.scrollIntoView?.({ block: 'nearest' })
  return true
}

export function EditCommitmentPage({ id, created }: { id: string; created?: boolean }) {
  const me = useMe()
  const unread = useUnread(me, 'your permissions')
  const q = useCommitment(id)
  const qc = useQueryClient()
  const nav = useNavigate()
  const invalidate = useInvalidateCommitments()
  const announce = useAnnounce()
  const toast = useToast()
  const canWrite = holds(me.data?.grants, 'commitments:write')
  const [saved, setSaved] = useState<string | null>(created ? 'Commitment created.' : null)
  /** The Ends and Undos of this page that got no answer. */
  const [ends] = useState(() => new Unanswered())
  const [ended, setEnded] = useState<{ previous: string | null; on: string; after: Commitment } | null>(null)
  // "End date restored." after an Undo: shown in the Stop card, where the Undo was pressed.
  const [restored, setRestored] = useState(false)
  const [endOpen, setEndOpen] = useState(false)
  const [delOpen, setDelOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  // Typing again means the "Saved" note no longer describes what is on screen.
  const onDirty = useCallback((d: boolean) => {
    setDirty(d)
    if (d) {
      setSaved(null)
      setRestored(false)
    }
  }, [])
  // The Undo button goes away with the notice, so focus moves to what replaced it.
  useEffect(() => {
    if (restored) focusNotice(RESTORED_ID)
  }, [restored])

  if (!q.data) {
    if (q.isError && isGone(q.error)) {
      return (
        <PageState back={BACK} titleId="edit-commitment-title" title="Commitment not found" description="It may have been deleted.">
          <Link to="/commitments" className="underline">All commitments</Link>
        </PageState>
      )
    }
    return (
      <PageState back={BACK} titleId="edit-commitment-title" title="Commitment" loading={!q.isError}>
        {!q.isError ? (
          <LoadingState label="the commitment" />
        ) : q.error instanceof NetworkError ? (
          <DisconnectedState onRetry={() => void q.refetch()}>The commitment could not be loaded.</DisconnectedState>
        ) : (
          <FailedState title="Could not load this commitment" error={q.error} onRetry={() => void q.refetch()} />
        )}
      </PageState>
    )
  }
  const c = q.data

  const apply = async (updated: Commitment) => {
    qc.setQueryData(commitmentKey(id), updated)
    await invalidate()
  }
  /** A refused write of End, Delete or Undo: after a version conflict the latest commitment is fetched. */
  const reload = (e: unknown): never => {
    if (isVersionConflict(e)) void q.refetch()
    throw e
  }

  /** End and its Undo: an earlier one whose answer was lost and that was stored is done, not somebody else's change (ADR-0116, point 8). */
  const setEnd = (version: number, end_date: string | null) =>
    ends.save({ version, values: { end_date } }, () => patchCommitment(id, version, { end_date }), () => getCommitment(id)).catch(reload)
  const ownEnd = (was: Commitment, now: Commitment) => (ends.stored(was.version, (v) => holdsSent(v, now)) ? { endDate: now.end_date ?? '' } : undefined)

  const stopCard = (
      canWrite && (
        <Section title="Stop this commitment" bodyClassName="space-y-3">
          <p className="text-small text-muted-foreground">
            <strong>End it</strong> sets its end date: unpaid occurrences due after it are removed, or cancelled when only deleted payments refer to them, even when they are overdue. Occurrences with a payment or a status override you set stay. Undo restores the earlier end date and regenerates occurrences only from today on. <strong>Delete it</strong> removes the commitment, its unpaid occurrences and its category, label and bucket assignments; the server refuses when any occurrence has payment evidence, and there is no undo.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button id="commitment-end-button" variant="outline" disabled={dirty} onClick={() => setEndOpen(true)}>
              End commitment
            </Button>
            <Button variant="outline" disabled={dirty} onClick={() => setDelOpen(true)}>
              Delete commitment
            </Button>
          </div>
          {dirty && <p role="status" className="text-small">{UNSAVED}</p>}
          {ended && (
            <EndedNotice
              key={ended.after.version}
              ended={ended}
              commitment={c}
              blocked={dirty}
              onUndo={(version) => setEnd(version, ended.previous)}
              ownOf={ownEnd}
              onUndone={async (u) => {
                await apply(u)
                setEnded(null)
                setRestored(true)
              }}
              onDismiss={() => {
                setEnded(null)
                document.getElementById('commitment-end-button')?.focus()
              }}
            />
          )}
          {restored && <SavedNote id={RESTORED_ID}>End date restored.</SavedNote>}
        </Section>
      )
  )

  // The same frame as while it loads, so the way back and the heading stay mounted.
  return (
    <PageState
      back={BACK}
      titleId="edit-commitment-title"
      title={<span className="[overflow-wrap:anywhere]">{c.name}</span>}
      description={
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1" data-testid="commitment-summary">
            <span>{kindLabel(c.kind)}</span>
            <span aria-hidden>·</span>
            <Money amount={c.amount.amount} currency={c.amount.currency} />
            <span aria-hidden>·</span>
            <span>{describeSchedule(c.schedule)}</span>
            <span aria-hidden>·</span>
            <span>
              from{' '}
              <span className="whitespace-nowrap">
                <DateText value={c.start_date} />
              </span>
              {c.end_date && (
                <>
                  {' '}
                  to{' '}
                  <span className="whitespace-nowrap">
                    <DateText value={c.end_date} />
                  </span>
                </>
              )}
            </span>
          </span>
        }
    >
      <CommitmentForm
        before={
            <>
              {unread && <Unread query={me} label="your permissions" held={HELD_FORM} />}
              {q.isError && <StatusBadge status="stale" label="Could not refresh; showing the last loaded version" />}
              {saved && <SavedNote>{saved}</SavedNote>}
              {saved === 'Commitment created.' && (
                <p className="text-small">
                  Its occurrences are on the{' '}
                  <Link to="/month" search={{ month: c.start_date.slice(0, 7) }} className="underline">
                    monthly view
                  </Link>{' '}
                  from the start date.
                </p>
              )}
              {me.data && !canWrite && (
                <p role="status" className="text-small">
                  {NO_WRITE}
                </p>
              )}
              <DueDates commitment={c} canWrite={canWrite} dirty={dirty} />
            </>
        }
        key={c.id}
        mode="edit"
        commitment={c}
        readOnly={!canWrite}
        occurrenceNote={(v, on) => occurrenceNote(on, v)}
        consequenceWarning={(v, on) => overdueRemovalWarning(on, v)}
        onDirtyChange={onDirty}
        onReload={() => void q.refetch()}
        onStored={() => {
          setEnded(null)
          void invalidate()
        }}
        onCancel={(unasked) => void nav({ to: '/commitments', ignoreBlocker: unasked })}
        after={stopCard}
        aside={<ContractCard id={c.id} canWrite={canWrite} />}
        onSave={async (v, on, lefts, remove, reprice) => {
          const body: Record<string, unknown> = Object.assign({}, ...(lefts ?? []).map((l) => patchBody(on!, v, l)), patchBody(on!, v))
          if (Object.keys(body).length === 0) throw new NotSent('Nothing has changed, so there is nothing to save.')
          if (remove?.length) body.remove_occurrences = remove
          if (reprice?.length) body.apply_amount_to_occurrences = reprice
          let updated: Commitment
          try {
            updated = await patchCommitment(id, on!.version, body)
          } catch (e) {
            // A conflict means the loaded version is old: the form takes the latest over once it is here.
            if (isVersionConflict(e)) void q.refetch()
            if (e instanceof ApiError && e.code === 'occurrence_not_left_over') {
              void invalidate()
              throw new NotSent('Not saved: a due date you chose to remove is not left over any more, so nothing of this change was saved. See what the change does now and choose again.')
            }
            throw e
          }
          announce('Changes saved.')
          setSaved('Changes saved.')
          setEnded(null)
          setRestored(false)
          await apply(updated)
          return updated
        }}
      />

      <EndDialog
        open={endOpen}
        onOpenChange={setEndOpen}
        commitment={c}
        ownOf={ownEnd}
        onEnd={async (on, held) => {
          const updated = await setEnd(held.version, on)
          setEnded({ previous: held.end_date, on, after: updated })
          setSaved(null)
          setRestored(false)
          announce(`${c.name} ends on ${on}.`)
          await apply(updated)
        }}
      />
      {delOpen && <DeleteDialog
        onOpenChange={setDelOpen}
        commitment={c}
        onDelete={async (held) => {
          let gone = false
          await deleteCommitment(id, held.version).catch((e: unknown) => {
            if (!isGone(e)) return reload(e)
            gone = true
          })
          if (gone) toast(goneToast(c.name))
          else announce(`${c.name} deleted.`)
          qc.removeQueries({ queryKey: commitmentKey(id) })
          await invalidate()
          await nav({ to: '/commitments', ignoreBlocker: true })
        }}
      />}
    </PageState>
  )
}

/** What became of the latest commitment under an open dialog or notice: what changed, with the person's own value where both changed one. */
function Changes({ changes, using, pending, onChoose }: { changes: Change<Draft>[]; using: (c: Change<Draft>) => boolean; pending: boolean; onChoose: (c: Change<Draft>, mine: boolean) => void }) {
  if (changes.length === 0) return null
  return <ChangedElsewhere since="you opened this" changes={changes} label={(k) => MEMBERS[k].label} amounts={isMoney} using={using} pending={pending} onChoose={onChoose} />
}

const WAITING = 'This commitment changed since this page was read. The latest values have not loaded yet; try again.'

/** Deleting what the person was looking at when they asked: after a change elsewhere it lists it and asks again. */
function DeleteDialog({ onOpenChange, commitment, onDelete }: { onOpenChange: (o: boolean) => void; commitment: Commitment; onDelete: (held: Commitment) => Promise<void> }) {
  const h = useHeldCommitment(commitment, commitment, {})
  const qc = useQueryClient()
  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      title={`Delete ${h.held.name}?`}
      description="This removes the commitment, its unpaid occurrences and its category, label and bucket assignments from the monthly view and the outlook. If cancelled history remains the server archives the commitment instead, so it is hidden but its history is kept. If any occurrence has payment evidence the server refuses and nothing changes: end the commitment instead. A deletion cannot be undone here."
      confirmLabel="Delete commitment"
      check="It is not known whether the commitment was deleted: check the list of commitments before you try again."
      // Only marked old: reading it now would swap the page for "not found" under the question.
      reread={() => qc.invalidateQueries({ queryKey: ['commitments'], refetchType: 'none' })}
      destructive
      onConfirm={async () => {
        try {
          await onDelete(h.held)
        } catch (e) {
          if (h.refused(e)) throw new Error(changedSince('Not deleted', 'this commitment', 'It is still there. Look it over before deleting it.'), { cause: e })
          throw e
        }
      }}
    >
      <Changes changes={h.changes} using={() => false} pending={false} onChoose={() => {}} />
    </ConfirmDialog>
  )
}

type OwnOf = (was: Commitment, now: Commitment) => Partial<Draft> | undefined

function EndDialog({ open, onOpenChange, commitment, ownOf, onEnd }: { open: boolean; ownOf: OwnOf; onOpenChange: (o: boolean) => void; commitment: Commitment; onEnd: (on: string, held: Commitment) => Promise<void> }) {
  return (
    <GuardedDialog open={open} onClose={() => onOpenChange(false)}>
      <DialogContent
        // After an End, focus goes to the notice with its Undo in the Stop card (in view), not back to the End button.
        focusInstead={() => focusNotice(ENDED_NOTICE_ID)}
        title={`End ${commitment.name}`}
        description="The last day the commitment applies, inclusive. Unpaid occurrences due after it are removed, or cancelled when only deleted payments refer to them, even when they are overdue. Occurrences with a payment or a status override you set stay."
      >
        {open && <EndForm commitment={commitment} ownOf={ownOf} onCancel={() => onOpenChange(false)} onEnd={onEnd} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </GuardedDialog>
  )
}

function EndForm({ commitment: latest, ownOf, onCancel, onEnd, onDone }: { commitment: Commitment; ownOf: OwnOf; onCancel: () => void; onEnd: (on: string, held: Commitment) => Promise<void>; onDone: () => void }) {
  /** The date the person typed; until then the field follows the commitment the form is about. */
  const [typed, setTyped] = useState<string>()
  const [today] = useState(todayIso)
  /** An end date that was removed elsewhere is not replaced by today's: the person says which date they mean. */
  const [removed, setRemoved] = useState(false)
  const [error, setError] = useState<string>()
  const [fieldError, setFieldError] = useState<string>()
  /** An earlier End whose answer was lost turned out to be stored. */
  const [stored, setStored] = useState(false)
  const [pending, setPending] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [confirmMissing, setConfirmMissing] = useState(false)
  const toast = useToast()
  const h = useHeldCommitment(latest, latest, typed === undefined ? {} : { endDate: typed }, (kept, was, now, own) => {
    // The date that was asked for stands, whoever wrote it: the browser may have sent the request twice.
    if (!own && now.end_date === typed?.trim() && was.end_date !== now.end_date) {
      toast({ tone: 'info', title: `${now.name} already ends on ${now.end_date}.` })
      return onDone()
    }
    setTyped(kept.endDate)
    if (was.end_date) setRemoved(true)
    setConfirmed(false)
    setConfirmMissing(false)
    setStored(!!own)
    setError(own ? undefined : changedSince('Not ended', 'this commitment', `${now.end_date ? 'It ends on ' + now.end_date : 'It has no end date'} now. Review it and end it again.`))
  }, ownOf)
  const commitment = h.held
  const on = typed ?? commitment.end_date ?? (removed ? '' : today)
  const busy = useRef(false)
  // onDone is for the open dialog: it does not run when the save ends after the dialog was closed over it.
  const save = useSave({ what: 'The end date', mutationFn: (v: { on: string; held: Commitment }) => onEnd(v.on, v.held), onSuccess: onDone })
  const opened = commitment.end_date ?? (removed ? '' : today)
  useSheetUnsaved(on.trim() !== opened || h.changes.some((c) => c.mine !== undefined && !same('endDate', on, c.mine.value as string)), save.tracked)
  const retro = isIsoDate(on.trim()) && on.trim() < todayIso()
  return (
    <form
      noValidate
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy.current) return
        setError(undefined)
        setStored(false)
        setFieldError(undefined)
        if (!isIsoDate(on.trim())) return setFieldError('Enter the date as YYYY-MM-DD.')
        if (on.trim() < commitment.start_date) return setFieldError('The end date cannot be before the start date.')
        if (retro && !confirmed) return setConfirmMissing(true)
        // The date sent is the person's, also when they left today's in the field: a refusal offers it back.
        setTyped(on)
        busy.current = true
        setPending(true)
        try {
          await save.mutateAsync({ on: on.trim(), held: commitment })
        } catch (err) {
          if (h.refused(err)) setError(undefined)
          else if (err instanceof ApiError && err.errors.some((x) => x.field === 'end_date')) setFieldError(err.errors.find((x) => x.field === 'end_date')!.message)
          else if (mayBeSaved(err)) setError(notConfirmedText(err, 'It may be saved: check the end date on this page before you try again.'))
          else setError(err instanceof Error ? err.message : 'The end date was not saved.')
          setPending(false)
        } finally {
          busy.current = false
        }
      }}
    >
      <FormError message={h.waiting ? WAITING : error} />
      <WaitingNote show={save.isPaused} />
      {stored && <StoredNote>{storedText(typed !== undefined && typed.trim() !== (commitment.end_date ?? ''), h.changes.length > 0)}</StoredNote>}
      <Changes
        changes={h.changes}
        using={(c) => c.mine !== undefined && same('endDate', on, c.mine.value as string)}
        pending={pending}
        onChoose={(c, mine) => setTyped(mine ? (c.mine!.value as string) : undefined)}
      />
      <Field label="End date" name="end-date" hint="YYYY-MM-DD" error={fieldError}>
        {(c) => <Input {...c} value={on} disabled={pending} autoFocus onChange={(e) => setTyped(e.target.value)} />}
      </Field>
      {retro && (
        <div role="alert" className="space-y-2 rounded-md border border-status-error bg-status-error-bg p-3 text-sm">
          <p className="font-medium text-status-error">
            {on.trim()} is before today. Unpaid occurrences due after it will be removed, including overdue ones, so they disappear from the monthly view and the outlook. Undo does not bring back occurrences before today.
          </p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1 size-4" checked={confirmed} disabled={pending} aria-invalid={confirmMissing && !confirmed ? true : undefined} onChange={(e) => { setConfirmed(e.target.checked); setConfirmMissing(false) }} />
            <span>I understand that these occurrences will be removed.</span>
          </label>
          {confirmMissing && !confirmed && <p className="font-medium text-status-error">Confirm this before ending the commitment.</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <SheetCancel variant="outline" onCancel={onCancel} busy={pending}>
          Cancel
        </SheetCancel>
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'End commitment'}
        </Button>
        {pending && <StatusBadge status="pending" />}
      </div>
    </form>
  )
}

/** The notice after ending: the end is confirmed by the server, and Undo puts the earlier end date (or none) back, also confirmed by the server. */
function EndedNotice({ ended, commitment, blocked, onUndo, ownOf, onUndone, onDismiss }: { ended: { previous: string | null; on: string; after: Commitment }; commitment: Commitment; blocked: boolean; onUndo: (version: number) => Promise<Commitment>; ownOf: OwnOf; onUndone: (c: Commitment) => Promise<void>; onDismiss: () => void }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  /** The undo got no answer, or a 5xx: it may be done. */
  const [unconfirmed, setUnconfirmed] = useState(false)
  /** The person chose to put the earlier end date back over one set elsewhere since. */
  const [mine, setMine] = useState(false)
  // The Undo is of the End as the server confirmed it: a later change to the commitment is shown before anything is put back.
  const previous = ended.previous ?? ''
  const h = useHeldCommitment(
    ended.after,
    commitment,
    // Once the earlier date is listed beside another one, it stays listed until that date is the commitment's again.
    (listed) => (listed.some((c) => c.member === 'endDate' && c.mine) ? {} : { endDate: previous }),
    // A choice made over one end date does not carry over to another.
    (_, was, now) => was.end_date !== now.end_date && setMine(false),
    ownOf,
  )
  // Another end date than the one this End set is somebody else's: Undo waits for the person to choose over it.
  const theirs = h.held.end_date !== ended.after.end_date && h.held.end_date !== ended.previous && !mine
  // The choice is brought into view: it can lie under a phone's bottom bar.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.scrollIntoView?.({ block: 'nearest' })
  }, [h.changes])
  return (
    <>
    <div id={ENDED_NOTICE_ID} tabIndex={-1} role="status" className={cn('space-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', NOTICE)}>
      <p>
        <StatusBadge timing={null} status="paid" label="Saved" /> {commitment.name} {h.held.end_date === ended.after.end_date ? 'now ends on' : 'was ended on'} <DateText value={ended.on} />. Unpaid occurrences due after it were removed, overdue ones included; occurrences with a payment or a status override you set stay. Undo restores the end date and regenerates occurrences only from today on, so an overdue one that was removed does not come back.
      </p>
      {blocked && <p>{UNSAVED}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={pending || blocked || theirs}
          onClick={async () => {
            setPending(true)
            setError(undefined)
            try {
              // From today, as the server does by default: removed occurrences from today on come back from the current terms; earlier ones do not.
              await onUndone(await onUndo(h.held.version))
            } catch (e) {
              if (!h.refused(e)) {
                // Once a try got no answer, a later refusal does not say the end date is still set.
                setUnconfirmed((was) => was || mayBeSaved(e))
                setError(e instanceof Error ? e.message : 'The undo failed.')
              }
              setPending(false)
            }
          }}
        >
          <Undo2 aria-hidden className="size-4" />
          {pending ? 'Undoing…' : ended.previous ? 'Undo (restore the earlier end date)' : 'Undo (run on without an end date)'}
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={onDismiss}>
          Dismiss
        </Button>
        {pending && <StatusBadge status="pending" label="Undo not confirmed yet" />}
      </div>
      {(h.waiting || h.changes.length > 0 || h.takenOver) && (
        <p role="alert">
          <StatusBadge status="error" label="Undo failed" />{' '}
          {h.waiting
            ? WAITING
            : theirs
              ? 'The end date has changed since this notice. Choose below which one you mean before undoing.'
              : h.changes.length > 0
                ? 'This commitment has changed since this notice. Review what changed before undoing.'
                : 'This commitment has changed since this notice and now reads as you last saw it. You can undo again.'}
        </p>
      )}
      {error && (
        <p role="alert">
          <StatusBadge status="error" label={unconfirmed ? 'Undo not confirmed' : 'Undo failed'} /> {unconfirmed ? maybeSavedText(error, 'The end date may be restored: check before you try again.') : `The end date is still set. ${error}`}
        </p>
      )}
    </div>
    {/* Under the notice, not in it: one box fewer around the list leaves room for its words at 320 px with 200 % text. */}
    <div ref={list} className="scroll-my-4 empty:hidden">
      <Changes changes={h.changes} using={() => mine} pending={pending} onChoose={(_, m) => setMine(m)} />
    </div>
    </>
  )
}
