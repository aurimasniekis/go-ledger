import { useLeaveGuard } from '@/components/leave-guard'
import { changedSince, goneToast, isGone, kindOfUnsaved, mayBeSaved, orGone, StoredBefore, Unanswered, useSave, type TrackedSave, lostAnswer, NotSent } from '@/lib/saves'
import { changesSince } from './changes'
import { useToast } from '@/components/toast'
import { WaitingNote } from '@/components/waiting-note'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { CountWord } from '@/components/count'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Merge, PenLine, Store, Tags } from 'lucide-react'
import { ApiError, NetworkError, splitErrors } from '@/lib/api'
import { GuardedDialog, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { holds, useMe } from '@/lib/auth'
import { useMediaQuery } from '@/lib/media'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { DialogContent } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { InstantText } from '@/components/formatted'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Mono } from '@/components/mono'
import { QueryState, UpdatedStamp } from '@/components/query-state'
import { CategoryChip, LabelChip } from '@/components/marks'
import { useAllDefinitions, useLoadAll, useObjectOrganisation } from '@/features/organisation/api'
import { OrganiseDisclosure } from '@/features/organisation/organise-panel'
import { addAlias, archiveMerchant, deleteMerchant, getMerchant, mergeMerchants, merchantKey, merchantsKey, removeAlias, renameMerchant, useMerchant, useMerchants } from './api'
import { Badge } from './merchants-page'
import { isConflict, merchantProblem, Unconfirmed } from './problems'
import type { ListedMerchantRecord, MergeResult, MerchantRecord, MerchantUsage } from './types'
import { MerchantTransactions } from './merchant-transactions'
import { MerchantWebsite } from './merchant-website'
import { ActionsMenu, type MenuAction } from '@/components/actions-menu'
import { Breadcrumb } from '@/components/breadcrumb'
import { Section } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { NoAccess, PageState } from '@/components/page-state'
import { EmptyState } from '@/components/state-panels'
import { openRule } from '@/features/sorting/rule-store'

type Notice = { text: string; undo?: () => void }

const ORIGIN = { user: 'added by you', decision: 'from a decision of yours', upgrade: 'from an earlier version' } as const

const BACK = { to: '/merchants', label: 'Merchants' }

/** /merchants/$id: one merchant record: its name, aliases, archive state, and merging another merchant into it. */
export function MerchantDetailPage({ id }: { id: string }) {
  const me = useMe()
  const q = useMerchant(id)
  const canWrite = holds(me.data?.grants, 'merchants:write')
  if (me.data && !holds(me.data.grants, 'merchants:read')) {
    return (
      <PageState back={BACK} titleId="merchant-title" title="Merchant">
        <NoAccess>Merchants are shown to administrators only. Your token or role does not hold merchants:read.</NoAccess>
      </PageState>
    )
  }
  if (q.isError && isGone(q.error)) {
    return (
      <section aria-labelledby="merchant-title">
        <Breadcrumb>
          <Link to="/merchants">Merchants</Link>
        </Breadcrumb>
        <PageHeader titleId="merchant-title" title="Merchant not found" description="No merchant has this identifier. It may have been deleted." />
        <EmptyState id="merchant-missing" level={2} icon={Store} title="Nothing to show" action={<Button asChild variant="outline"><Link to="/merchants">Back to the merchants</Link></Button>} />
      </section>
    )
  }
  return (
    <section aria-labelledby="merchant-title">
      <Breadcrumb>
        <Link to="/merchants">Merchants</Link>
      </Breadcrumb>
      {/* The "updated" stamp sits in the record's description line, not between the breadcrumb and the name. */}
      <QueryState query={q} label="the merchant" stamp="none" head={<PageHeader titleId="merchant-title" title="Merchant" pending={q.isPending} />}>
        {(m) => <Detail key={m.id} m={m} canWrite={canWrite} stamp={<UpdatedStamp query={q} label="the merchant" inline />} />}
      </QueryState>
    </section>
  )
}

/** "A, B and C" over counted phrases. */
function joinAnd(parts: ReactNode[]): ReactNode {
  return parts.map((p, i) => (
    <Fragment key={i}>
      {i === 0 ? null : i === parts.length - 1 ? ' and ' : ', '}
      {p}
    </Fragment>
  ))
}

/** What blocks a delete (ADR-0105), each counted in words: decisions, assignments and merged merchants. Empty when nothing does. */
function blockingParts(u: MerchantUsage): ReactNode[] {
  return (
    [
      [u.decisions, 'decision of yours', 'decisions of yours'],
      [u.assignments, 'category or label assignment', 'category and label assignments'],
      [u.merged_merchants, 'merged merchant', 'merged merchants'],
    ] as const
  )
    .filter(([v]) => v > 0)
    .map(([v, one, many], i) => <CountWord key={i} value={v} one={one} many={many} />)
}

/**
 * The booked transactions that resolve to the merchant (ADR-0105). They block nothing, so the refusal does not name them;
 * the Delete dialog gives them after the refusal (ADR-0104 item 3). `startsSentence` capitalises the words for no transaction.
 */
function transactionsText(u: MerchantUsage, startsSentence = false): ReactNode {
  if (!u.transactions) return startsSentence ? 'No booked transaction resolves to it' : 'no booked transaction resolves to it'
  return (
    <>
      <CountWord value={u.transactions} one="booked transaction" /> {u.transactions === 1 ? 'resolves' : 'resolve'} to it
    </>
  )
}

/**
 * What refers to the merchant (ADR-0105), in words: what blocks a delete and the booked transactions that resolve to it,
 * which block nothing.
 */
export function usageText(u: MerchantUsage): ReactNode {
  const blocking = blockingParts(u)
  const refs = blocking.length ? <>Referred to by {joinAnd(blocking)}</> : 'Nothing refers to it'
  return (
    <>
      {refs}; {transactionsText(u)}.
    </>
  )
}

function Detail({ m, canWrite, stamp }: { m: ListedMerchantRecord; canWrite: boolean; stamp?: ReactNode }) {
  const qc = useQueryClient()
  // On a phone Rename and ⋯ share the first row and Merge takes the next one, full width; the order in the page follows.
  const wide = useMediaQuery('(min-width: 40rem)')
  const navigate = useNavigate()
  const deleted = useRef(false)
  const [renaming, setRenaming] = useState(false)
  const [merging, setMerging] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [rowError, setRowError] = useState<string>()
  const noticeBox = useRef<HTMLDivElement>(null)
  const pendingBox = useRef<HTMLParagraphElement>(null)
  const undoing = useRef(false)
  const toast = useToast()
  /** The merchant a delete got no answer for. */
  const unansweredDelete = useRef<string>(undefined)
  // Set by a dialog's onDone just before it closes: only a change that produced a notice moves focus to it.
  const producedNotice = useRef(false)
  const merged = m.merged_into !== null
  const active = !m.archived

  // A change that removed the focused button moves focus to the notice, which holds Undo.
  useEffect(() => {
    if (notice) noticeBox.current?.focus()
  }, [notice])
  // Undo removes the focused button while the server answers: focus the "Saving…" status so the wait is announced and focus is not on BODY.
  // A refusal then lands on the error, an acceptance on the new notice.
  // A dialog that produced a notice hands focus to it rather than back to the button that opened the dialog.
  // A cancel (or Escape) leaves producedNotice unset, so focus goes to the opener even while an older notice is showing.
  const toNotice = () => {
    const produced = producedNotice.current
    producedNotice.current = false
    if (!produced || !noticeBox.current) return false
    noticeBox.current.focus()
    return true
  }

  // Every accepted change replaces the cached record (the server's answer, with its new version) and reloads the record
  // and the lists. A write answers without usage, category and labels (ADR-0105): the earlier ones stay until the reload.
  const accepted = (r: MerchantRecord) => {
    qc.setQueryData<ListedMerchantRecord>(merchantKey(r.id), (old) => (old ? { ...old, ...r } : old))
    return qc.invalidateQueries({ queryKey: merchantsKey })
  }
  /** After the delete, here or before: to the list. */
  const leave = async () => {
    qc.removeQueries({ queryKey: merchantKey(m.id) })
    await qc.invalidateQueries({ queryKey: merchantsKey })
    deleted.current = true
    // The merchant's page is gone, so focus would fall to BODY: the list's heading takes it when it mounts (one-shot router state).
    // What is typed on the page went with the merchant: nothing to ask (ADR-0118).
    await navigate({ to: '/merchants', state: { focusTitle: true } as never, ignoreBlocker: true })
  }
  const failed = (e: unknown) => {
    setNotice(null)
    setRowError(merchantProblem(e))
    if (isConflict(e)) void qc.invalidateQueries({ queryKey: merchantKey(m.id) })
  }
  const archive = useMutation({
    meta: { what: (v: { to: boolean }) => (v.to ? 'The archiving of ' : 'The unarchiving of ') + m.display_name },
    mutationFn: (v: { to: boolean; undo?: boolean }) => archiveMerchant(m, v.to),
    onMutate: () => setRowError(undefined),
    onSuccess: async (r, v) => {
      await accepted(r)
      setNotice({
        text: v.to ? `${r.display_name} is archived. Everything that refers to it is kept; nothing new can be attached to it.` : `${r.display_name} is active again.`,
        undo: () => archive.mutate({ to: !v.to, undo: true }),
      })
    },
    onError: (e, v) => {
      if (!v.undo || !isConflict(e)) return failed(e)
      // An Undo refused because the merchant changed since its notice: say so, and load it again.
      setNotice(null)
      setRowError(`${m.display_name} has changed since that notice. It is reloaded: check it and try again. Nothing was changed.`)
      void qc.invalidateQueries({ queryKey: merchantKey(m.id) })
    },
  })
  const alias = useSave<MerchantRecord, { add: string } | { remove: string; name: string }>({
    what: 'The alias',
    mutationFn: (v) => ('add' in v ? addAlias(m, v.add) : removeAlias(m, v.remove)),
    onMutate: () => setRowError(undefined),
    onSuccess: async (r, v) => {
      await accepted(r)
      setNotice('remove' in v ? { text: `The alias ${v.name} was removed. Transactions with that name no longer resolve to ${r.display_name}. Undo adds it back as an alias you added, not with its earlier origin or date.`, undo: () => alias.mutate({ add: v.name }) } : { text: `The alias ${v.add} was added.` })
    },
    // A failed add is shown beside its field; a failed removal at the top.
    onError: (e, v) => {
      if ('remove' in v) failed(e)
    },
  })
  const pending = archive.isPending || alias.isPending
  useEffect(() => {
    if (pending && undoing.current) pendingBox.current?.focus()
    if (!pending) undoing.current = false
  }, [pending])

  const menuTrigger = useRef<HTMLElement | null>(null)
  const actions: MenuAction[] = [
    { key: 'archive', label: m.archived ? 'Unarchive' : 'Archive', disabled: pending, onSelect: () => archive.mutate({ to: !m.archived }) },
    {
      key: 'delete',
      label: 'Delete',
      destructive: true,
      disabled: pending,
      onSelect: (t) => {
        menuTrigger.current = t
        setDeleting(true)
      },
    },
  ]

  const menu = <ActionsMenu id={`merchant-menu-${m.id}`} name={m.display_name} actions={actions} className="border border-border-control bg-surface lg:size-9" />

  return (
    <div>
      <PageHeader
        titleId="merchant-title"
        title={
          <span className="[overflow-wrap:anywhere]">
            {m.display_name}
            {merged ? <Badge>Merged</Badge> : m.archived ? <Badge>Archived</Badge> : null}
          </span>
        }
        description={
          <span className="text-xs">
            Identifier <Mono className="break-all">{m.id}</Mono> · created <InstantText value={m.created_at} wrap /> · changed <InstantText value={m.updated_at} wrap /> · version {m.version}
            {stamp}
          </span>
        }
        actions={
          canWrite && !merged ? (
            <>
              <Button variant="outline" onClick={() => setRenaming(true)} disabled={pending}>
                <PenLine aria-hidden className="size-4" />
                Rename
              </Button>
              {!wide && menu}
              <Button variant="outline" disabled={pending || !active} aria-describedby={active ? undefined : 'merge-why'} onClick={() => setMerging(true)} className="h-auto min-h-9 whitespace-normal max-sm:w-full">
                <Merge aria-hidden className="size-4" />
                Merge another merchant into this one
              </Button>
              {wide && menu}
            </>
          ) : undefined
        }
      />
      <div className="space-y-3">
        {merged && (
          <p role="status" className="rounded-xl border border-border bg-surface p-3 text-sm shadow-card">
            This merchant was merged into{' '}
            <Link to="/merchants/$id" params={{ id: m.merged_into! }} className="text-link underline underline-offset-4">
              another merchant
            </Link>
            . Its aliases, decisions and assignments moved there; this record stays so old references resolve. It cannot be changed.
          </p>
        )}
        {m.archived && !merged && <p className="text-small text-muted-foreground">Archived: nothing new can be attached to it by identifier, but its aliases still resolve names to it.</p>}
        {canWrite && !merged && !active && (
          <p id="merge-why" className="text-xs text-muted-foreground">
            Unarchive this merchant to merge another into it: only an active merchant can remain.
          </p>
        )}
        <p className="text-small text-muted-foreground" data-testid="merchant-usage">
          {usageText(m.usage)}
        </p>
        <FormError message={rowError} />
        {notice && (
          <div ref={noticeBox} tabIndex={-1} role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3 text-sm shadow-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <span className="min-w-0 flex-[1_1_12rem]">{notice.text}</span>
            {notice.undo && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => {
                  const u = notice.undo!
                  undoing.current = true
                  setNotice(null)
                  u()
                }}
              >
                Undo
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              Dismiss
            </Button>
          </div>
        )}
        {pending && (
          <p ref={pendingBox} tabIndex={-1} role="status" className="rounded-sm text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Saving… this change is not confirmed until the server answers.
          </p>
        )}

        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Aliases key={m.id} m={m} canWrite={canWrite && !merged} save={alias.tracked} pending={pending} onAdd={(name) => alias.mutateAsync({ add: name })} onRemove={(a) => alias.mutate({ remove: a.id, name: a.name })} />
          {!merged && (
            <div className="min-w-0 space-y-4">
            <Section title="Category and labels" icon={Tags}>
              <p className="mb-3 text-small text-muted-foreground">
                Assigned to this merchant record, so they survive a rename or a new alias. A category or label you choose here is your own word; automatic assignment never changes it.
              </p>
              <OrganisationChips m={m} />
              <SortingRuleOffer m={m} />
              <OrganiseDisclosure
                objectType="merchant"
                objectId={m.id}
                subject={m.display_name}
                trigger={{ text: 'Change', name: `Change the category and labels of ${m.display_name}` }}
                locked={m.archived ? 'This merchant is archived: assignments can be read but not changed. Unarchive it to change them.' : undefined}
              />
            </Section>
            <MerchantWebsite m={m} canWrite={canWrite} onSaved={accepted} />
            </div>
          )}
          <MerchantTransactions m={m} />
        </div>
      </div>

      <GuardedDialog open={renaming} onClose={() => setRenaming(false)}>
        <DialogContent focusInstead={toNotice} title={`Rename ${m.display_name}`} description="The new name is also added as an alias. A name another merchant already has is refused: merge the two instead.">
          {renaming && (
            <RenameForm
              m={m}
              onCancel={() => setRenaming(false)}
              onConflict={() => void qc.invalidateQueries({ queryKey: merchantKey(m.id) })}
              onDone={async (r, stillOpen) => {
                await accepted(r)
                // Closed over while the merchant reloaded: the toast says it, and a form opened since is left alone.
                if (!stillOpen()) return
                setNotice({ text: `Renamed to ${r.display_name}.` })
                producedNotice.current = true
                setRenaming(false)
              }}
            />
          )}
        </DialogContent>
      </GuardedDialog>
      <GuardedDialog open={merging} onClose={() => setMerging(false)}>
        <DialogContent focusInstead={toNotice} title={`Merge another merchant into ${m.display_name}`} description="Choose the merchant to absorb. Nothing changes until you confirm the merge.">
          {merging && (
            <MergeForm
              into={m}
              onCancel={() => setMerging(false)}
              onConflict={() => void qc.invalidateQueries({ queryKey: merchantsKey })}
              onDone={async (r, fromName, stillOpen) => {
                // An earlier try's answer is lost, and with it what it moved.
                const now = 'earlier' in r ? r.earlier : r.merchant
                await (now ? accepted(now) : qc.invalidateQueries({ queryKey: merchantsKey }))
                if (!stillOpen()) return
                const into = now?.display_name ?? m.display_name
                const merged = `${fromName} was merged into ${into} and archived.`
                if ('earlier' in r) setNotice({ text: `${fromName} was merged into ${into} and archived, perhaps by your earlier try. This cannot be undone in place.` })
                else {
                  const mv = r.moved
                  setNotice({
                    text: `${merged} Moved: ${mv.aliases} alias${mv.aliases === 1 ? '' : 'es'}, ${mv.decisions} decision${mv.decisions === 1 ? '' : 's'}, ${mv.enrichments} source answer${mv.enrichments === 1 ? '' : 's'}, ${mv.categories} category and ${mv.labels} label assignment${mv.labels === 1 ? '' : 's'}. Left where they were because ${into} already had one: ${r.kept}. This cannot be undone in place.`,
                  })
                }
                producedNotice.current = true
                setMerging(false)
              }}
            />
          )}
        </DialogContent>
      </GuardedDialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${m.display_name}`}
        description={
          blockingParts(m.usage).length ? (
            // Something blocks the delete: say so first, with what it is, and what to do instead.
            <>
              Deleting {m.display_name} will be refused: it is referred to by {joinAnd(blockingParts(m.usage))}. Archive it or merge it instead. Deleting cannot be undone.{' '}
              {transactionsText(m.usage, true)}.
            </>
          ) : (
            <>
              Deleting cannot be undone. It is refused while a decision, an assignment or a merged merchant still refers to this merchant: archive it to keep the history, or merge it into another.{' '}
              {usageText(m.usage)}
            </>
          )
        }
        confirmLabel={`Delete ${m.display_name}`}
        check="It is not known whether the merchant was deleted: check the list of merchants before you try again."
        reread={() => qc.invalidateQueries({ queryKey: merchantsKey, refetchType: 'none' })}
        version={m.version}
        standing={async () => {
          const now = await orGone(getMerchant(m.id))
          if (now) {
            void accepted(now)
            return { version: now.version, changed: changedSince('Not deleted', 'this merchant', 'It is still there. Check it before you try again.') }
          }
          const done = String(goneToast(m.display_name, unansweredDelete.current === m.id).title)
          await leave()
          return { done }
        }}
        destructive
        // Once deleted, the list heading takes focus when it mounts: the closing dialog must not pull it back to the main region.
        onCloseAutoFocus={(e) => {
          if (deleted.current) return e.preventDefault()
          // Cancel or Escape: back to the ⋯ button that opened it (the menu item is gone).
          if (menuTrigger.current?.isConnected) {
            e.preventDefault()
            menuTrigger.current.focus()
          }
        }}
        onConfirm={async () => {
          try {
            await deleteMerchant(m)
          } catch (e) {
            if (!isGone(e)) {
              if (mayBeSaved(e)) unansweredDelete.current = m.id
              throw lostAnswer(e) ? e : new Error(merchantProblem(e), { cause: e })
            }
            toast(goneToast(m.display_name, unansweredDelete.current === m.id))
          }
          await leave()
        }}
      />
    </div>
  )
}

/**
 * The record's category and labels as chips, read once for this record (the same read the Change panel makes, so a
 * change there shows here at once). "No category" and "No labels" when empty; an automatic assignment says so.
 */
function OrganisationChips({ m }: { m: MerchantRecord }) {
  const me = useMe()
  const readable = holds(me.data?.grants, 'organisation:read') && holds(me.data?.grants, 'merchants:read')
  const q = useObjectOrganisation('merchant', m.id, readable)
  const cat = q.data?.category?.category ?? null
  // A child category is named with its parent ("Food › Groceries"): read the categories only then.
  const cats = useAllDefinitions('category', undefined, readable && !!cat?.parent_id)
  if (!me.data) return null
  if (!readable) return <p className="mb-3 text-small text-muted-foreground">Your token or role does not hold organisation:read, so the category and labels are not shown.</p>
  if (q.isPending) return <p className="mb-3 text-small text-muted-foreground">Loading the category and labels…</p>
  if (!q.data) return <FormError message={`Could not read the category and labels: ${q.error?.message ?? 'unknown error'}`} />
  const a = q.data
  const parent = cat?.parent_id ? cats.items.find((c) => c.id === cat.parent_id) : undefined
  const auto = (origin: string) => (origin === 'user' ? null : <span className="font-normal"> · automatic</span>)
  return (
    // A size container: narrower than 18rem (a phone at 200 % text) each term sits over its chips, so a chip keeps the width.
    <dl className="@container mb-3 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 text-small" data-testid="merchant-organisation">
      <dt className="pt-0.5 text-muted-foreground @max-[18rem]:col-span-full">Category</dt>
      <dd className="flex flex-wrap gap-1.5 @max-[18rem]:col-span-full">
        {a.category && cat ? (
          <CategoryChip category={{ ...cat, name: parent ? `${parent.name} › ${cat.name}` : cat.name }}>
            {cat.archived && <span className="font-normal"> · archived</span>}
            {auto(a.category.origin)}
          </CategoryChip>
        ) : (
          <span className="pt-0.5 text-muted-foreground">{a.category ? 'No category (you chose none)' : 'No category'}</span>
        )}
      </dd>
      <dt className="pt-0.5 text-muted-foreground @max-[18rem]:col-span-full">Labels</dt>
      <dd className="@max-[18rem]:col-span-full">
        {a.labels.length === 0 ? (
          <span className="block pt-0.5 text-muted-foreground">No labels</span>
        ) : (
          <ul className="flex flex-wrap gap-1.5" aria-label="Labels">
            {a.labels.map((l) => (
              <li key={l.label.id}>
                <LabelChip label={l.label} />
                {l.label.archived && <span className="text-xs text-muted-foreground"> · archived</span>}
                {auto(l.origin) && <span className="text-xs text-muted-foreground">{auto(l.origin)}</span>}
              </li>
            ))}
          </ul>
        )}
      </dd>
    </dl>
  )
}

/** Offers a sorting rule with the category this merchant already has (ADR-0123). Nothing is saved before the editor is. */
function SortingRuleOffer({ m }: { m: MerchantRecord }) {
  const grants = useMe().data?.grants
  const readable = holds(grants, 'organisation:read') && holds(grants, 'merchants:read')
  const category = useObjectOrganisation('merchant', m.id, readable).data?.category?.category
  if (m.archived || !category || category.archived || !holds(grants, 'sorting:write') || !holds(grants, 'banking:read')) return null
  return (
    <Button variant="outline" size="sm" className="mb-3 h-auto min-h-9 whitespace-normal" onClick={() => openRule({ merchant: { id: m.id, name: m.display_name }, rules: [{ match: { merchant_id: m.id }, set: { category_id: category.id } }], replaces: [] })}>
      Always sort its payments as {category.name}…
    </Button>
  )
}

function Aliases({ m, canWrite, save, pending, onAdd, onRemove }: { m: MerchantRecord; canWrite: boolean; save: TrackedSave; pending: boolean; onAdd: (name: string) => Promise<unknown>; onRemove: (a: MerchantRecord['aliases'][number]) => void }) {
  const [name, setName] = useState('')
  const [local, setLocal] = useState<string>()
  const [err, setErr] = useState<string>()
  const [adding, setAdding] = useState(false)
  // An add that got no answer may be stored, so emptying the field does not make leaving silent (ADR-0118).
  const [unanswered, setUnanswered] = useState(false)
  const leaveDialog = useLeaveGuard(canWrite && (name.trim() !== '' || adding || unanswered), () => (unanswered ? 'sent' : kindOfUnsaved([save])), save.drop)
  return (
    <Section title="Aliases" icon={Store} count={m.aliases.length}>
      <p className="mb-3 text-small text-muted-foreground">A transaction whose merchant name matches an alias (ignoring capital letters and extra spaces; accents and other characters must match exactly) resolves to this merchant. An alias belongs to one merchant at most.</p>
      {m.aliases.length === 0 ? (
        <p className="text-small text-muted-foreground">This merchant has no aliases, so no transaction name resolves to it.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border" aria-label="aliases">
          {m.aliases.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-[1_1_10rem] [overflow-wrap:anywhere]">
                <span className="font-medium">{a.name}</span> <span className="block text-xs text-muted-foreground">{ORIGIN[a.origin]}, <InstantText value={a.created_at} wrap /></span>
              </span>
              {canWrite && (
                <Button variant="outline" size="sm" disabled={pending} aria-label={`Remove the alias ${a.name}`} onClick={() => onRemove(a)}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <form
          className="mt-3 flex flex-wrap items-start gap-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            setErr(undefined)
            if (!name.trim()) return setLocal('Enter the alias to add.')
            setLocal(undefined)
            setAdding(true)
            onAdd(name.trim()).then(
              () => {
                setName('')
                setUnanswered(false)
              },
              (e2) => {
                setErr(merchantProblem(e2))
                if (mayBeSaved(e2)) setUnanswered(true)
              },
            ).finally(() => setAdding(false))
          }}
        >
          <Field label="Add an alias" name="alias" className="min-w-[min(12rem,100%)] grow sm:max-w-sm" error={local}>
            {(p) => <Input {...p} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Button type="submit" className="mt-6" disabled={pending || adding}>{adding ? 'Saving…' : 'Add alias'}</Button>
          <div className="basis-full"><FormError message={err} /></div>
        </form>
      )}
      {leaveDialog}
    </Section>
  )
}

function RenameForm({ m, onDone, onCancel, onConflict }: { m: MerchantRecord; onDone: (r: MerchantRecord, stillOpen: () => boolean) => void | Promise<void>; onCancel: () => void; onConflict: () => void }) {
  const [name, setName] = useState(m.display_name)
  const [local, setLocal] = useState<string>()
  /** The renames that got no answer: one that was stored is not a change made elsewhere (ADR-0116, point 8). */
  const [unanswered] = useState(() => new Unanswered())
  const mut = useSave<MerchantRecord, { m: MerchantRecord; name: string }>({
    what: 'The new name',
    // Read at the press: a save that waits for the network takes nothing that changed after it.
    mutationFn: ({ m, name }) => unanswered.save({ version: m.version, values: { display_name: name } }, () => renameMerchant(m, name), () => getMerchant(m.id), onConflict),
    onSuccess: (r): void | Promise<void> => onDone(r, mut.tracked.heard),
    onError: (e) => {
      if (isConflict(e)) onConflict()
    },
  })
  useSheetUnsaved(name.trim() !== m.display_name, mut.tracked)
  const { fields } = splitErrors(mut.error, ['display_name'])
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const l = name.trim() ? undefined : 'Enter a display name.'
        setLocal(l)
        if (!l && !mut.tracked.busy()) mut.mutate({ m, name: name.trim() })
      }}
    >
      <FormError message={mut.error && !fields.display_name ? merchantProblem(mut.error) : undefined} />
      <Field label="Display name" name="display_name" hint="At most 200 characters." error={local ?? fields.display_name}>
        {(p) => <Input {...p} autoFocus maxLength={200} readOnly={mut.isPending} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <SheetCancel variant="outline" onCancel={onCancel} busy={mut.isPending}>Cancel</SheetCancel>
        <Button type="submit" disabled={mut.isPending}>{mut.isPending ? 'Saving…' : 'Save name'}</Button>
      </div>
    </form>
  )
}

/** The two merchants could not be read, so what the form shows may be old. */
class NotReread extends NotSent {}

/** A merge refusal that another change to one of the two can explain: a new read says which and how. */
const refusedByAChange = (e: unknown): e is ApiError =>
  e instanceof ApiError && (isConflict(e) || isGone(e) || e.code === 'merchant_archived' || (e.status === 400 && e.field === 'merchant_id'))

/** A merge's answer, or that an earlier try turns out to have merged: then the merchant that remains, if it could be read. */
type Merged = MergeResult | { earlier: MerchantRecord | undefined }

/**
 * Choose the merchant to absorb, read what moves, acknowledge that it cannot be undone in place, then merge. The tick is
 * for the two merchants as shown: when either changes, the form says what did, takes the tick away and sends nothing.
 */
function MergeForm({ into, onDone, onCancel, onConflict }: { into: MerchantRecord; onDone: (r: Merged, fromName: string, stillOpen: () => boolean) => void | Promise<void>; onCancel: () => void; onConflict: () => void }) {
  const [fromId, setFromId] = useState('')
  const [ack, setAck] = useState(false)
  const list = useMerchants(false)
  useLoadAll(list)
  const candidates = (list.data ?? []).filter((c) => c.id !== into.id)
  const listed = candidates.find((c) => c.id === fromId)
  /** The two as the form shows them: what the tick is about, and what is sent. */
  const [shown, setShown] = useState<{ into: MerchantRecord; from?: MerchantRecord }>({ into })
  const from = shown.from
  /** The one that remains was found deleted: nothing can be merged into it, and the page reads it again once the form closes. */
  const [intoGone, setIntoGone] = useState(false)
  const deletedInto = useRef(false)
  useEffect(
    () => () => {
      if (deletedInto.current) onConflict()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the form goes.
    [],
  )
  /** What a read of the page's own found changed, until the next choice or press. */
  const [notice, setNotice] = useState<{ said: string[]; then: string }>({ said: [], then: '' })
  /** The merges that got no answer: the absorbed merchant and its name. */
  const [lost] = useState(() => new Map<string, string>())
  /**
   * A refusal after a lost answer says nothing about the merge sent earlier, which may be why it is refused: each
   * merchant it was to absorb is read (ADR-0116, point 8). Nothing is sent again.
   */
  const merge = async (from: MerchantRecord): Promise<Merged> => {
    const fromId = from.id
    try {
      // Read just before sending: the lists may be old, and reading says what changed in words.
      await check(from)
      return await mergeMerchants(shown.into, from)
    } catch (e) {
      if (mayBeSaved(e)) {
        lost.set(fromId, from.display_name)
        throw e
      }
      for (const [id, name] of lost) {
        const unchecked = `Not confirmed: your earlier merge of ${name} may be saved, and it could not be checked. Reload the page to check before you try again.`
        // A merged merchant cannot be deleted: one that is gone was not merged.
        const was = await getMerchant(id).catch((e2: unknown) => (isGone(e2) ? null : undefined))
        if (was === undefined) throw new Unconfirmed(unchecked)
        if (was?.merged_into !== into.id) {
          // Merging the one that remains into a third moves what it absorbed there too: that does not tell whether ours was stored.
          if (was?.merged_into) {
            const kept = await getMerchant(into.id).catch(() => undefined)
            if (!kept) throw new Unconfirmed(unchecked)
            if (kept.merged_into === was.merged_into) {
              const third = (await getMerchant(kept.merged_into).catch(() => undefined))?.display_name
              onConflict()
              throw new Unconfirmed(`Not confirmed: your earlier merge of ${name} may be saved. Since then ${into.display_name} was itself merged into ${third ?? 'another merchant'}, so it cannot be checked here. Check ${third ?? 'that merchant'} before you try again.`)
            }
          }
          continue
        }
        if (id === fromId) return { earlier: await getMerchant(into.id).catch(() => undefined) }
        lost.delete(id)
        onConflict()
        throw new StoredBefore(`${name} was merged into ${into.display_name}, perhaps by your earlier try. This one was not saved: check it and press Merge again.`)
      }
      if (refusedByAChange(e)) {
        // Changed after the read above: read both again and show them as they are now. Nothing is sent again.
        // Only a refusal that names the absorbed merchant proves that no request merged them: a request that arrived
        // twice is refused the second time.
        // Nor "elsewhere", or "not merged": the change may be the one this request made, the first time it arrived.
        const refused = `The merge was refused: ${e.field === 'merchant_version' || e.field === 'merchant_id' ? from.display_name : e.code === 'merchant_archived' ? 'one of the two merchants' : shown.into.display_name} was changed`
        await check(from, refused)
      }
      throw e
    }
  }
  /**
   * Takes over what was read, and says how it differs from what was shown and what to do then. A merchant that cannot be
   * merged any more is unchosen.
   */
  const take = async (was: MerchantRecord | undefined, nowInto: MerchantRecord | null, nowFrom: MerchantRecord | null | undefined) => {
    const active = !!nowInto && !nowInto.archived && !nowInto.merged_into
    const here = active && nowFrom?.merged_into === shown.into.id
    // After a merge of this pair, what the remaining one gained is the merge itself: only a new name is news.
    const said = here && nowInto.display_name === shown.into.display_name ? [] : await changesSince(shown.into, here ? { ...shown.into, version: nowInto.version, display_name: nowInto.display_name } : nowInto, shown.into)
    if (was && nowFrom === undefined) said.push(`${was.display_name} is no longer listed among the active merchants.`)
    else if (was && nowFrom !== undefined) said.push(...(await changesSince(was, nowFrom, shown.into, lost.has(was.id))))
    const keep = nowFrom && !nowFrom.archived && !nowFrom.merged_into ? nowFrom : undefined
    let then = ''
    if (said.length) {
      setAck(false)
      setShown({ into: nowInto ?? shown.into, from: keep })
      if (!keep) setFromId('')
      if (nowInto === null) {
        deletedInto.current = true
        setIntoGone(true)
        then = 'There is nothing to merge into.'
      } else if (!active) then = 'Only an active merchant can remain.'
      else if (was && !here) then = keep ? 'Check what the merge does and tick the box again.' : 'Choose a merchant again.'
    }
    return { said, then, here }
  }
  /** Reads both and throws when either is not as shown. `refused`: what to say of a merge the server has just refused. */
  const check = async (from: MerchantRecord, refused?: string) => {
    const [nowInto, nowFrom] = await Promise.all([orGone(getMerchant(into.id)), orGone(getMerchant(from.id))]).catch((e: unknown) => {
      const why = e instanceof NetworkError ? 'there is no connection to the server' : e instanceof Error ? e.message.replace(/[.\s]+$/, '') : 'the read failed'
      if (!refused) throw new NotReread(`Not merged: the two merchants could not be checked first (${why}), so nothing was sent. Try again.`)
      onConflict()
      throw new NotReread(`${refused}, and the two merchants could not be read again (${why}), so it is not known whether they are merged. Try again.`)
    })
    const { said, then, here } = await take(from, nowInto, nowFrom)
    if (said.length === 0) return
    // A deleted merchant's page would take the form, and what it says, with it: it is read again when the form closes.
    if (nowInto) onConflict()
    const nothing = refused ? 'Nothing was merged.' : 'Nothing was sent.'
    // Both in the same third merchant: they may have been merged with each other on the way there.
    const together = !!refused && !!nowFrom?.merged_into && (nowFrom.merged_into === nowInto?.merged_into || nowFrom.merged_into === into.id)
    throw new NotSent([...said, lost.size || here || together ? '' : nothing, then].filter(Boolean).join(' '))
  }
  const mut = useSave({
    what: 'The merge',
    late: () => ({ title: `The merge into ${into.display_name} was saved` }),
    mutationFn: merge,
    onSuccess: (r, from): void | Promise<void> => onDone(r, from.display_name, mut.tracked.heard),
    onError: (e) => {
      if (isConflict(e)) onConflict()
    },
  })
  // With the one that remains deleted there is no choice left to lose.
  useSheetUnsaved(fromId !== '' && !intoGone, mut.tracked)
  // The page's own reads (on focus, after a change) can find either one changed behind the open form.
  const gone = !!from && !!list.data && !list.isFetching && !list.isError && !list.hasNextPage && !listed
  const moved = into.version > shown.into.version || gone || (!!from && !!listed && listed.version > from.version)
  const busy = mut.isPending || mut.isSuccess
  useEffect(() => {
    if (!moved || busy) return
    let stale = false
    void (async () => {
      // One that left the list is read, to say why.
      const nowFrom = from && (gone ? await orGone(getMerchant(from.id)).catch(() => undefined) : (listed ?? from))
      if (stale) return
      const now = await take(from, into, nowFrom)
      setNotice((before) => ({ said: [...before.said, ...now.said], then: now.then }))
      // The read has answered what the lost answer left open, or what a failed read could not.
      if (now.said.some((s) => s.endsWith('perhaps by your earlier try.')) || (now.said.length && mut.error instanceof NotReread)) mut.reset()
    })()
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- what was read decides; the rest is read as it then is.
  }, [moved, busy, into.version, listed?.version, gone])
  const usable = !intoGone && !shown.into.archived && !shown.into.merged_into
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!from || !ack || moved || !usable || mut.tracked.busy()) return
        setNotice({ said: [], then: '' })
        mut.mutate(from)
      }}
    >
      <FormError message={mut.error ? merchantProblem(mut.error) : undefined} />
      <FormError message={notice.said.length ? [...notice.said, notice.then].filter(Boolean).join(' ') : undefined} />
      {intoGone ? (
        // Nothing can be merged into a deleted merchant: only the message above, and the way out.
        <div className="flex justify-end">
          <SheetCancel variant="outline" onCancel={onCancel} busy={mut.isPending}>Close</SheetCancel>
        </div>
      ) : (
        <>
          {list.isError && !list.data && <FormError message={`Could not load the merchants: ${list.error.message}`} />}
          <Field label="Merchant to merge into this one" name="merge_from" hint="Only active merchants are listed. Merging an archived merchant is not offered here.">
            {(p) => (
              <Select
                {...p}
                value={fromId}
                disabled={mut.isPending}
                onChange={(e) => {
                  setFromId(e.target.value)
                  setAck(false)
                  setNotice({ said: [], then: '' })
                  setShown({ into, from: candidates.find((c) => c.id === e.target.value) })
                }}
              >
                <option value="">{list.isPending ? 'Loading…' : 'Choose a merchant'}</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>{c.display_name}</option>
                ))}
              </Select>
            )}
          </Field>
          {from && (
            <div className="space-y-3 text-sm sm:rounded-md sm:border sm:border-border sm:bg-muted sm:p-3" aria-label="What the merge does">
              <p className="font-medium">
                <span>{from.display_name}</span> will be merged into <span>{shown.into.display_name}</span>, which remains.
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  Its {from.aliases.length} {from.aliases.length === 1 ? 'alias moves' : 'aliases move'} to {shown.into.display_name}: {from.aliases.length ? from.aliases.map((a) => a.name).join(', ') : 'none'}.
                </li>
                <li>Your confirmations and corrections that name it, the source answers that resolve to it, and the categories and labels you assigned to it move too. The server counts them and tells you when it is done.</li>
                <li>If both have an assignment for the same category or label, {shown.into.display_name}&apos;s stands, unless the other one is yours and {shown.into.display_name}&apos;s is automatic. Anything left behind is counted.</li>
                <li>{from.display_name} is archived and points to {shown.into.display_name}. It keeps its identifier so older references still resolve.</li>
              </ul>
              <p className="font-medium" role="note">
                A merge cannot be undone in place. The audit log keeps what moved; separating them again means creating a merchant and re-assigning by hand.
              </p>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={ack && !moved} disabled={mut.isPending} onChange={(e) => {
                    setAck(e.target.checked)
                    // Ticked again: what changed has been read.
                    setNotice({ said: [], then: '' })
                    if (mut.error instanceof NotSent) mut.reset()
                  }}
                />
                <span>I understand this merge cannot be undone in place.</span>
              </label>
            </div>
          )}
          <WaitingNote show={mut.isPaused} />
          <div className="flex flex-wrap justify-end gap-2">
            <SheetCancel variant="outline" onCancel={onCancel} busy={mut.isPending}>Cancel</SheetCancel>
            <Button type="submit" disabled={mut.isPending || !from || !ack || moved || !usable}>{mut.isPending ? 'Merging…' : 'Merge'}</Button>
          </div>
        </>
      )}
    </form>
  )
}
