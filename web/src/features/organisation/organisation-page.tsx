import { useDeferredValue, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { Count } from '@/components/count'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FolderTree, PenLine, Plus, Shuffle, Tag, Tags } from 'lucide-react'
import { ApiError, NetworkError, splitErrors } from '@/lib/api'
import { WaitingNote } from '@/components/waiting-note'
import { useSaysMeUnread } from '@/components/me-unread'
import { holds, useMe } from '@/lib/auth'
import { useIconsOn } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { goneToast, isGone, mayBeSaved, notConfirmedText, Unanswered, useSave } from '@/lib/saves'
import { GuardedDialog, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { DialogContent } from '@/components/ui/dialog'
import { AboutThis } from '@/components/about-this'
import { ActionsMenu, backTo, type MenuAction } from '@/components/actions-menu'
import { Card } from '@/components/card'
import { Chip } from '@/components/chips'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { LookPicker, LookPreview, surprise, type Look } from '@/components/icon-picker'
import { CategoryMark, LabelMark } from '@/components/marks'
import { Mono } from '@/components/mono'
import { PageHeader } from '@/components/page-header'
import { QueryState, UpdatedStamp } from '@/components/query-state'
import { SegmentedControl } from '@/components/segmented-control'
import { Sheet, SheetContent } from '@/components/sheet'
import { EmptyState, FailedState } from '@/components/state-panels'
import { useCommitmentName } from '@/features/matches/api'
import { ruleName } from '@/features/sorting/rule-words'
import {
  archiveDefinition,
  createDefinition,
  deleteDefinition,
  getDefinition,
  orgKey,
  patchDefinition,
  removeBucketMember,
  useAllDefinitions,
  useBucketMembers,
  useDefinitions,
  useLoadAll,
} from './api'
import { SpendingSlot } from './slots'
import { KIND_NAME, KINDS, type BucketMember, type Definition, type Kind, type ListedDefinition } from './types'

/** Why a change was not saved, or is not confirmed, in words: nothing is shown as saved until the server accepted it. */
export function problemText(e: unknown): string {
  if (e instanceof NetworkError || (e instanceof ApiError && mayBeSaved(e))) return notConfirmedText(e)
  if (e instanceof ApiError && e.code === 'merchant_archived') return 'This merchant is archived or merged, so nothing new can be put on it. Unarchive it first (a merged merchant stays merged). Nothing was changed.'
  if (e instanceof ApiError && e.code === 'version_conflict') return 'This was changed elsewhere. The list is reloaded: check it and try again. Nothing was changed.'
  if (e instanceof ApiError && e.code === 'sorting_rule_conflict') {
    const other = e.sortingRules?.[0]
    return 'Two sorting rules would then sort the same payments differently' + (other?.match ? ' (' + ruleName({ match: other.match, set: other.set ?? {} }, other.merchant_name) + ')' : '') + '. Change one of them first. Nothing was changed.'
  }
  return e instanceof Error ? e.message : 'Something went wrong. Nothing was changed.'
}

type Notice = { text: string; undo?: () => void }

/** A definition's used_by count in words for the phone feed (the table's column says "Used by"). */
export const usedBy = (n: number) => (n === 0 ? 'Not used' : <>Used by <Count value={n} /></>)

const TITLE: Record<Kind, string> = { category: 'Categories', label: 'Labels', bucket: 'Buckets' }
const ICON = { category: FolderTree, label: Tag, bucket: Tags } as const

/**
 * /organisation (spec v2 6.9, v1 4.12, ADR-0104): the categories (two levels), labels and buckets a person organises
 * with. One card at a time, chosen with the segmented control in the card's header (Categories · Labels · Buckets, each
 * with the number of active ones), so it never stacks with the area's pages row; the choice is in the address
 * (?kind=label or ?kind=bucket; categories have no parameter). The card is a table from lg and a feed below it; every
 * row's actions are in its ⋯ menu. Without organisation:read the page says so and reads nothing.
 */
export function OrganisationPage({ kind = 'category' }: { kind?: Kind }) {
  const me = useMe()
  useSaysMeUnread(!me.data)
  const navigate = useNavigate()
  const canRead = holds(me.data?.grants, 'organisation:read')
  const canWrite = holds(me.data?.grants, 'organisation:write')
  // The counts are the active definitions of each kind, every page loaded (definitions are few); none while loading.
  const cats = useAllDefinitions('category', 'false', canRead)
  const labels = useAllDefinitions('label', 'false', canRead)
  const buckets = useAllDefinitions('bucket', 'false', canRead)
  const all = { category: cats, label: labels, bucket: buckets }
  // The card's own "Add" (it owns the dialog and the notice); set by the card while it is mounted.
  const add = useRef<((trigger: HTMLElement) => void) | null>(null)
  const setKind = (k: Kind) => void navigate({ to: '/organisation', search: k === 'category' ? {} : { kind: k }, replace: true })
  if (me.data && !canRead) {
    return (
      <section aria-labelledby="organisation-title">
        <PageHeader titleId="organisation-title" title="Categories, labels and buckets" />
        <p role="status" className="text-small text-muted-foreground">
          You are not permitted to see these: your token or role does not hold organisation:read.
        </p>
      </section>
    )
  }
  // /me failed and no grant is known: the cards would wait for a grant that never arrives, so say so here, with Retry.
  if (me.isError && !me.data) {
    return (
      <section aria-labelledby="organisation-title">
        <PageHeader titleId="organisation-title" title="Categories, labels and buckets" />
        <FailedState title="Organisation not loaded" error={me.error} onRetry={() => void me.refetch()}>
          Categories, labels and buckets are not shown, because your permissions could not be read.
        </FailedState>
      </section>
    )
  }
  // While /me loads nothing is read (the grant is not known yet): the card's own loading state shows.
  return (
    <section aria-labelledby="organisation-title">
      <PageHeader
        titleId="organisation-title"
        title="Categories, labels and buckets"
        description="Categories and labels describe transactions, commitments and bank accounts; buckets group commitments and bank accounts. A bucket holds no money and allocates none."
        actions={
          canWrite ? (
            <Button data-command={kind} onClick={(e) => add.current?.(e.currentTarget)}>
              <Plus aria-hidden className="size-4" />
              Add {KIND_NAME[kind].one}
            </Button>
          ) : undefined
        }
      />
      <div className="space-y-3">
        <AboutThis>
          <p>
            Categories (one per item, with at most two levels) and labels (any number) describe transactions, commitments and bank accounts. Buckets group commitments and bank accounts; a bucket holds no money and allocates
            none. Assign them where the item is shown: open <strong>Organise</strong> on an occurrence, a bank account or a suggested payment.
          </p>
          <p>
            Archiving keeps a definition and everything assigned to it, and only stops new use. Deleting is for one that nothing uses, or that you move to another first. Merchants are organised on their own page ({'/merchants/<id>'}),
            and that needs the administrator-only merchants:read and merchants:write grants as well.
          </p>
          <p>
            <strong>Used by</strong> counts what each one is assigned to, as a delete counts it: for a category, the items in it (not those in the categories under it); for a label, the items carrying it; for a bucket, its
            members.
          </p>
        </AboutThis>
        {!canWrite && me.data && <p className="text-small text-muted-foreground">You can read these but not change them: your token or role does not hold organisation:write.</p>}
        <DefinitionSection
          key={kind}
          kind={kind}
          canRead={canRead}
          canWrite={canWrite}
          addRef={add}
          switcher={(saving) => (
            <SegmentedControl
              label="Show"
              value={kind}
              onChange={setKind}
              disabled={saving}
              busy={KINDS.some((k) => !all[k].complete && !all[k].query.isError)}
              segments={KINDS.map((k) => ({ key: k, label: TITLE[k], count: all[k].complete ? all[k].items.length : undefined }))}
            />
          )}
        />
      </div>
    </section>
  )
}

/**
 * One kind's card: the kind control (switcher), find and archived filters, the notice with Undo, then the table (lg) or
 * feed. The card is keyed by kind, so while an archive change is with the server the other kinds wait (switcher(true)):
 * switching would unmount the card and drop the notice with its Undo.
 */
function DefinitionSection({
  kind,
  canRead,
  canWrite,
  addRef,
  switcher,
}: {
  kind: Kind
  canRead: boolean
  canWrite: boolean
  addRef: RefObject<((trigger: HTMLElement) => void) | null>
  switcher: (saving: boolean) => ReactNode
}) {
  const qc = useQueryClient()
  const names = KIND_NAME[kind]
  const [showArchived, setShowArchived] = useState(false)
  const [prefix, setPrefix] = useState('')
  const deferred = useDeferredValue(prefix.trim())
  const list = useDefinitions(kind, { archived: showArchived ? undefined : 'false', prefix: deferred || undefined }, canRead)
  useLoadAll(list)
  const [editing, setEditing] = useState<{ d: Definition | 'new'; trigger: HTMLElement | null } | null>(null)
  const [deleting, setDeleting] = useState<{ d: Definition; trigger: HTMLElement | null } | null>(null)
  const [members, setMembers] = useState<{ d: Definition; trigger: HTMLElement | null } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [rowError, setRowError] = useState<string>()
  const noticeBox = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const header = useRef<HTMLDivElement>(null)
  // Set by a change that produced a notice: the closing dialog then leaves focus to the notice instead of the ⋯ button.
  const producedNotice = useRef(false)
  // The ⋯ button (or Add button) that opened the dialog or sheet: focus goes back to it on close, the menu item being gone.
  const opener = useRef<HTMLElement | null>(null)
  // A row that was archived or deleted takes its ⋯ button with it: focus follows the change to its notice (which holds Undo).
  useEffect(() => {
    if (notice) noticeBox.current?.focus()
  }, [notice])
  // The page header's Add button opens the form for this kind.
  useEffect(() => {
    addRef.current = (trigger) => {
      opener.current = trigger
      setEditing({ d: 'new', trigger })
    }
    return () => {
      addRef.current = null
    }
  }, [addRef])
  // A dialog closed over a save leaves focus on the row's ⋯ button. When the reload takes the row away, the card takes it.
  useEffect(() => {
    if (!opener.current || opener.current.isConnected || document.activeElement !== document.body) return
    opener.current = null
    const pressed = header.current?.querySelector<HTMLElement>('[data-segment][aria-pressed="true"]')
    ;(pressed ?? heading.current)?.focus()
  }, [list.data])
  // Children for the parent hint come from the whole list, not the filtered one: archived children and a name filter must not hide them.
  const everyCategory = useAllDefinitions('category', undefined, canRead && kind === 'category')
  const refresh = () => qc.invalidateQueries({ queryKey: orgKey })
  const toNotice = () => {
    const produced = producedNotice.current
    producedNotice.current = false
    if (!produced || !noticeBox.current) return false
    noticeBox.current.focus()
    return true
  }

  // Archiving is reversible, so it needs no confirmation: it says what happened and offers Undo. The notice appears only
  // after the server has accepted the change.
  const archive = useMutation({
    meta: { what: (v: { d: Definition; archive: boolean }) => (v.archive ? 'The archiving of ' : 'The unarchiving of ') + v.d.name },
    mutationFn: (v: { d: Definition; archive: boolean; undo?: boolean }) => archiveDefinition(kind, v.d, v.archive),
    onMutate: () => setRowError(undefined),
    onSuccess: async (d, v) => {
      await refresh()
      setNotice({
        text: v.archive ? `${d.name} is archived. Everything assigned to it is kept and says archived; nothing new can use it.` : `${d.name} is active again.`,
        undo: () => archive.mutate({ d, archive: !v.archive, undo: true }),
      })
    },
    onError: (e, v) => {
      setNotice(null)
      // An Undo refused because the definition changed since its notice: say so, not that it changed elsewhere.
      setRowError(v.undo && e instanceof ApiError && e.code === 'version_conflict' ? `${v.d.name} has changed since that notice. The list is reloaded: check it and try again. Nothing was changed.` : problemText(e))
      void refresh()
    },
  })

  const items = list.data ?? []
  const tree = kind === 'category' && !deferred
  const nameOf = (id: string | null) => items.find((i) => i.id === id)?.name ?? everyCategory.items.find((i) => i.id === id)?.name
  // The groups with what is under them, then the ones on their own (a child whose parent is not listed is one of them).
  const under = (id: string) => items.filter((i) => i.parent_id === id)
  const groups = tree ? items.filter((d) => d.parent_id === null && under(d.id).length > 0).map((d) => ({ d, under: under(d.id) })) : []
  const alone = tree ? items.filter((d) => (d.parent_id === null ? under(d.id).length === 0 : !items.some((p) => p.id === d.parent_id))) : []

  const edit = (d: Definition, from: HTMLElement | null) => {
    opener.current = from
    setEditing({ d, trigger: from })
  }
  const actions = (d: Definition): MenuAction[] => {
    const a: MenuAction[] = []
    if (kind === 'bucket') a.push({ key: 'members', label: 'Members', onSelect: (t) => (opener.current = t, setMembers({ d, trigger: t })) })
    if (!canWrite) return a
    a.push(
      ...(kind === 'bucket' ? [{ key: 'rename', label: 'Rename', onSelect: (t: HTMLElement | null) => edit(d, t) }] : []),
      { key: 'archive', label: d.archived ? 'Unarchive' : 'Archive', disabled: archive.isPending, onSelect: () => archive.mutate({ d, archive: !d.archived }) },
      { key: 'delete', label: 'Delete', destructive: true, onSelect: (t) => (opener.current = t, setDeleting({ d, trigger: t })) },
    )
    return a
  }
  const where = (d: Definition) => (kind !== 'category' ? undefined : d.parent_id ? `In ${nameOf(d.parent_id) ?? 'another category'}` : 'Top level')
  const pendingFor = (d: Definition) => archive.isPending && archive.variables?.d.id === d.id
  const row = (d: ListedDefinition, o: { group?: boolean; where?: string } = {}) => {
    const Name = o.group ? 'h3' : 'p'
    const pending = pendingFor(d)
    // A size container: with large text on a narrow phone the buttons take a line of their own.
    return (
      <div data-definition={d.id} className="@container">
      <div className="flex min-h-14 items-center gap-3 py-2 pr-2 pl-4 sm:pl-5 @max-[15rem]:flex-wrap">
        {kind === 'label' ? <LabelMark label={d} /> : kind === 'category' && <CategoryMark category={d} size={o.group ? 'sm' : 'md'} />}
        <div className="min-w-0 flex-1 @max-[15rem]:basis-[calc(100%-3.5rem)]">
          <Name className="text-sm font-semibold [overflow-wrap:anywhere]">{d.name}</Name>
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            {o.where && <span>{o.where} ·</span>}
            <span data-testid="used-by">{usedBy(d.used_by)}</span>
            {(d.archived || pending) && <State d={d} pending={pending} />}
          </p>
        </div>
        {kind !== 'bucket' && <SpendingSlot d={d} />}
        <span className="ml-auto flex shrink-0 items-center">
          {canWrite && kind !== 'bucket' && (
            <button
              type="button"
              aria-label={'Edit ' + d.name}
              onClick={(e) => edit(d, e.currentTarget)}
              className="grid size-11 place-items-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:size-9"
            >
              <PenLine aria-hidden className="size-4" />
            </button>
          )}
          <ActionsMenu id={`org-menu-${d.id}`} name={d.name} actions={actions(d)} />
        </span>
      </div>
      </div>
    )
  }
  const empty = deferred ? `No ${names.one} starts with that text` : showArchived ? `No ${names.many} yet` : `No active ${names.many}`

  return (
    <div data-page="wide">
      <section aria-labelledby={`org-${kind}`}>
        <div ref={header} className="space-y-3">
          {/* The pressed segment names the card; the heading names it for screen readers. */}
          <h2 id={`org-${kind}`} ref={heading} tabIndex={-1} className="sr-only">
            {TITLE[kind]}
          </h2>
          {switcher(archive.isPending)}
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <Field label={`Find a ${names.one} by name`} name={`${kind}-find`} className="min-w-[min(12rem,100%)] grow sm:max-w-xs">
              {(p) => <Input {...p} type="search" value={prefix} onChange={(e) => setPrefix(e.target.value)} />}
            </Field>
            <label className="flex min-h-11 items-center gap-2 text-sm lg:min-h-9">
              <input type="checkbox" className="size-4" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived {names.many}
            </label>
            {/* From md the stamp ends the filter row; on a phone it goes under the list, so the header stays short. */}
            <UpdatedStamp query={list} label={names.many} className="ml-auto flex min-h-11 items-center max-md:hidden lg:min-h-9" />
          </div>
        </div>
        <div className="space-y-3 pt-3">
          <FormError message={rowError} />
          {notice && (
            <div ref={noticeBox} tabIndex={-1} role="status" data-testid="org-notice" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              <span className="min-w-0 flex-[1_1_12rem]">{notice.text}</span>
              {notice.undo && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={archive.isPending}
                  onClick={() => {
                    const u = notice.undo!
                    setNotice(null)
                    u()
                  }}
                >
                  Undo
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setNotice(null)
                  // Back to the card's visible top, the pressed kind (the heading is visually hidden).
                  const pressed = header.current?.querySelector<HTMLElement>('[data-segment][aria-pressed="true"]')
                  ;(pressed ?? heading.current)?.focus()
                }}
              >
                Dismiss
              </Button>
            </div>
          )}
          {archive.isPending && (
            <p role="status" className="text-xs text-muted-foreground">
              Saving… this change is not confirmed until the server answers.
            </p>
          )}
        </div>
        <div className="pt-3">
          <QueryState bare query={list} label={names.many} stamp="none">
            {() =>
              items.length === 0 ? (
                <div className="pb-4">
                  <EmptyState
                    id={`org-${kind}-empty`}
                    level={3}
                    bare
                    icon={ICON[kind]}
                    title={empty}
                    action={
                      canWrite && !deferred ? (
                        <Button
                          onClick={(e) => {
                            opener.current = e.currentTarget
                            setEditing({ d: 'new', trigger: e.currentTarget })
                          }}
                        >
                          <Plus aria-hidden className="size-4" />
                          Add {names.one}
                        </Button>
                      ) : undefined
                    }
                  >
                    {deferred ? 'Names are matched from their start, ignoring case.' : canWrite ? `Add a ${names.one} to start organising.` : 'Nothing has been created yet.'}
                  </EmptyState>
                </div>
              ) : (
                <>
                  {tree ? (
                    <div className="gap-4 space-y-3 lg:columns-2 lg:space-y-4 2xl:columns-3" data-testid="org-category-list">
                      {groups.map((g) => (
                        <Card key={g.d.id} className="break-inside-avoid">
                          {row(g.d, { group: true })}
                          <ul aria-label={'In ' + g.d.name} className="divide-y divide-border border-t border-border">
                            {g.under.map((d) => (
                              <li key={d.id}>{row(d)}</li>
                            ))}
                          </ul>
                        </Card>
                      ))}
                      {alone.length > 0 && (
                        <Card className="break-inside-avoid">
                          {groups.length > 0 && <h3 className="px-4 py-3 text-sm font-semibold sm:px-5">Without a group</h3>}
                          <ul aria-label="Without a group" className={cn('divide-y divide-border', groups.length > 0 && 'border-t border-border')}>
                            {alone.map((d) => (
                              <li key={d.id}>{row(d)}</li>
                            ))}
                          </ul>
                        </Card>
                      )}
                    </div>
                  ) : (
                    <Card>
                      <ul aria-label={names.many} className="divide-y divide-border" data-testid={`org-${kind}-list`}>
                        {items.map((d) => (
                          <li key={d.id}>{row(d, { where: where(d) })}</li>
                        ))}
                      </ul>
                    </Card>
                  )}
                  {list.hasNextPage && (
                    <p role="status" className="py-3 text-small text-muted-foreground">
                      {list.isFetchNextPageError ? `Could not load every ${names.one}.` : `Loading more ${names.many}…`}
                    </p>
                  )}
                  {list.isFetchNextPageError && (
                    <div className="pb-3">
                      <Button variant="outline" onClick={() => void list.fetchNextPage()}>
                        Try again
                      </Button>
                    </div>
                  )}
                </>
              )
            }
          </QueryState>
          <UpdatedStamp query={list} label={names.many} className="block pt-2 pb-3 md:hidden" />
        </div>
      </section>

      <GuardedDialog open={editing !== null} onClose={() => setEditing(null)}>
        {editing !== null && (
          <DefinitionForm
            kind={kind}
            definition={editing.d === 'new' ? undefined : editing.d}
            hasChildren={editing.d !== 'new' && everyCategory.items.some((c) => c.parent_id === (editing.d as Definition).id)}
            focusInstead={() => toNotice() || backTo(opener.current)()}
            onDone={async (d, created, stillOpen) => {
              await refresh()
              // Closed over while the list reloaded: the toast says it, and a form opened since is left alone.
              if (!stillOpen()) return
              producedNotice.current = true
              setNotice({ text: created ? `${d.name} was added.` : `${d.name} was saved.` })
              setEditing(null)
            }}
            onCancel={() => setEditing(null)}
            onConflict={refresh}
          />
        )}
      </GuardedDialog>
      <GuardedDialog open={deleting !== null} onClose={() => setDeleting(null)}>
        <DialogContent
          focusInstead={() => toNotice() || backTo(opener.current)()}
          title={`Delete ${deleting?.d.name ?? names.one}`}
          description={`Deleting cannot be undone. Archive it instead to keep the history. A ${names.one} that is still assigned is only deleted after you move its assignments to another.`}
        >
          {deleting && (
            <DeleteForm
              kind={kind}
              definition={deleting.d}
              onDone={async (n, rules, gone, stillOpen) => {
                const d = deleting.d
                await refresh()
                if (!stillOpen()) return
                producedNotice.current = true
                const what = [n > 0 && `${n} assignment${n === 1 ? '' : 's'}`, rules > 0 && `${rules} sorting rule${rules === 1 ? '' : 's'}`].filter(Boolean).join(' and ')
                const moved = what && `; ${what} moved to the replacement`
                setNotice({ text: gone === 'already' ? `${d.name} was already deleted.` : `${d.name} was deleted${gone ? ', perhaps by your earlier try' : moved}.` })
                setDeleting(null)
              }}
              onCancel={() => setDeleting(null)}
              onConflict={() => {
                void refresh()
                // Pressed again, the delete names the version and the name read now.
                void getDefinition(kind, deleting.d.id).then(
                  (d) => setDeleting((was) => (was?.d.id === d.id ? { ...was, d } : was)),
                  () => {},
                )
              }}
            />
          )}
        </DialogContent>
      </GuardedDialog>
      <Sheet open={members !== null} onOpenChange={(o) => !o && setMembers(null)}>
        {members && (
          <SheetContent
            title={`Members of ${members.d.name}`}
            description="The commitments and bank accounts grouped in this bucket. Add one from its Organise panel; the bucket holds no money."
            focusInstead={() => backTo(opener.current)()}
          >
            <MembersList bucket={members.d} canWrite={canWrite} />
          </SheetContent>
        )}
      </Sheet>
    </div>
  )
}

/**
 * Archived as words in a chip (never colour alone); "Saving…" while an archive change is with the server. The default,
 * Active, is not repeated on every row: it is read out but not shown, so the one Archived chip stands out.
 */
function State({ d, pending }: { d: Definition; pending: boolean }) {
  if (pending) return <Chip className="h-5 px-1.5">Saving…</Chip>
  return d.archived ? <Chip className="h-5 px-1.5">Archived</Chip> : <span className="sr-only">Active</span>
}

/** Adds or changes one: its name, for a category its group, and for a category or label its colour and icon (mock 8). */
function DefinitionForm({
  kind,
  definition: opened,
  hasChildren,
  focusInstead,
  onDone,
  onCancel,
  onConflict,
}: {
  kind: Kind
  definition?: Definition
  hasChildren: boolean
  focusInstead: () => boolean
  onDone: (d: Definition, created: boolean, stillOpen: () => boolean) => void | Promise<void>
  onCancel: () => void
  onConflict: () => void
}) {
  const names = KIND_NAME[kind]
  /** This form's saves that got no answer, and the definition it is about: the opened one, or the one an earlier save stored. */
  const [unanswered] = useState(() => new Unanswered())
  /** The names, each under its parent, that an add sent and got no answer for. */
  const [tried] = useState(() => new Set<string>())
  const nameBox = useRef<HTMLInputElement>(null)
  const [definition, setDefinition] = useState(opened)
  const [name, setName] = useState(definition?.name ?? '')
  const [parent, setParent] = useState(definition?.parent_id ?? '')
  const icons = useIconsOn()
  const looks = kind !== 'bucket'
  // A new one starts with a colour of its own, as the server would give it.
  const [first] = useState<Look>(() => (opened ? { color: opened.color, icon: opened.icon } : surprise({ color: '', icon: null }, false)))
  const [look, setLook] = useState(first)
  const [local, setLocal] = useState<Record<string, string>>({})
  const parents = useAllDefinitions('category', 'false', kind === 'category')
  const m = useSave<Definition, { definition: Definition | undefined; named: string; parent: string; look: Look }>({
    what: `The ${names.one}`,
    // All read at the press: a save that waits for the network takes nothing changed after it.
    mutationFn: ({ definition, named, parent, look }) => {
      if (!definition) {
        const key = parent + '/' + named.toLowerCase()
        return createDefinition(kind, { name: named, ...(kind === 'category' && parent ? { parent_id: parent } : {}), ...(looks ? look : {}) }).catch((e: unknown) => {
          if (mayBeSaved(e)) tried.add(key)
          if (!(e instanceof ApiError && e.code === 'duplicate_name' && tried.has(key))) throw e
          throw new ApiError(e.status, { code: e.code, message: `A ${names.one} named ${named} already exists, perhaps from your earlier try: check the list.` })
        })
      }
      // Merge patch: only what changed.
      const patch: { name?: string; parent_id?: string | null; color?: string; icon?: string | null } = {}
      if (named !== definition.name) patch.name = named
      if (kind === 'category' && parent !== (definition.parent_id ?? '')) patch.parent_id = parent || null
      if (looks && look.color !== definition.color) patch.color = look.color
      if (looks && look.icon !== definition.icon) patch.icon = look.icon
      // Compared by all the form says, not by the patch: a name put back to the opened one is in no patch and is still typed.
      const says = { name: named, ...(kind === 'category' ? { parent_id: parent || null } : {}), ...(looks ? look : {}) }
      return unanswered.save({ version: definition.version, values: says }, () => patchDefinition(kind, definition, patch), () => getDefinition(kind, definition.id), (now) => {
        setDefinition(now)
        onConflict()
      })
    },
    onSuccess: (d, v): void | Promise<void> => onDone(d, !v.definition, m.tracked.heard),
    onError: (e) => {
      // A name that is taken is in the list behind once that is read again.
      if (e instanceof ApiError && (e.code === 'version_conflict' || e.code === 'duplicate_name')) onConflict()
    },
  })
  useSheetUnsaved(name.trim() !== (definition?.name ?? '') || parent !== (definition?.parent_id ?? '') || look.color !== first.color || look.icon !== first.icon, m.tracked)
  const { fields, form } = splitErrors(m.error, ['name', 'parent_id'])
  const err = { ...fields, ...local }
  const conflict = m.error instanceof ApiError && m.error.code === 'version_conflict'
  const duplicate = m.error instanceof ApiError && m.error.code === 'duplicate_name'
  // Said at the field, and the button that was pressed was off meanwhile: the field takes the focus.
  useEffect(() => {
    if (duplicate) nameBox.current?.focus()
  }, [duplicate, m.error])
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    const l: Record<string, string> = {}
    if (!name.trim()) l.name = `Enter a name for the ${names.one}.`
    setLocal(l)
    if (!l.name && !m.tracked.busy()) m.mutate({ definition, named: name.trim(), parent, look })
  }
  const problem = <FormError message={conflict || (m.error && mayBeSaved(m.error)) ? problemText(m.error) : duplicate ? undefined : form} />
  const unique = kind === 'category' ? 'Its group has no other of this name, archived ones included.' : `No other of the ${names.many} has this name, archived ones included.`
  const nameField = (
      <Field label="Name" name="name" hint={looks ? `At most 80 characters. ${unique}` : 'Free text, at most 80 characters.'} error={err.name ?? (duplicate ? (m.error as Error).message : undefined)}>
        {(p) => <Input {...p} ref={nameBox} data-autofocus maxLength={80} readOnly={m.isPending} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
  )
  const buttons = (
    <>
      <SheetCancel variant="outline" onCancel={onCancel} busy={m.isPending}>
        Cancel
      </SheetCancel>
      <Button type="submit" disabled={m.isPending}>
        {m.isPending ? 'Saving…' : definition ? 'Save changes' : `Add ${names.one}`}
      </Button>
    </>
  )
  const title = opened ? opened.name : `Add a ${names.one}`
  if (!looks)
    return (
      <DialogContent
        focusInstead={focusInstead}
        title={opened ? `Rename ${opened.name}` : title}
        description={unique}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          nameBox.current?.focus()
        }}
      >
        <form className="space-y-4" noValidate onSubmit={onSubmit}>
          {problem}
          {nameField}
          <div className="flex flex-wrap justify-end gap-2">{buttons}</div>
        </form>
      </DialogContent>
    )
  return (
    <SheetContent
      focusInstead={focusInstead}
      title={title}
      actions={
        <Button type="button" variant="outline" size="sm" disabled={m.isPending} onClick={() => setLook(surprise(look, icons))} className="max-lg:min-h-11">
          <Shuffle aria-hidden className="size-4" />
          Surprise me
        </Button>
      }
      form={{ onSubmit }}
      footer={buttons}
      className="lg:inset-auto lg:top-1/2 lg:left-1/2 lg:max-h-[92dvh] lg:w-[min(56rem,calc(100vw-4rem))] lg:-translate-x-1/2 lg:-translate-y-1/2 lg:overflow-hidden lg:rounded-card lg:border"
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_15.5rem] lg:gap-0">
        <div className="space-y-5 lg:pr-5">
          {problem}
          <div className={cn('grid gap-4', kind === 'category' && 'sm:grid-cols-2')}>
            {nameField}
            {kind === 'category' && (
              <Field
                label="Parent category"
                name="parent_id"
                hint={hasChildren ? 'This category has children, so it stays top-level: categories have two levels.' : 'Leave empty for a top-level category. A parent must be an active top-level category.'}
                error={err.parent_id}
              >
                {(p) => (
                  <Select {...p} value={parent} disabled={hasChildren || m.isPending} onChange={(e) => setParent(e.target.value)}>
                    <option value="">None (top level)</option>
                    {parents.items
                      .filter((c) => c.parent_id === null && c.id !== definition?.id)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
            )}
          </div>
          <LookPicker look={look} onChange={setLook} disabled={m.isPending} />
        </div>
        <div className="max-lg:order-first max-lg:-mx-4 max-lg:-mt-4 max-lg:border-b max-lg:border-border max-lg:bg-muted max-lg:p-4 lg:border-l lg:border-border lg:pl-5">
          <LookPreview name={name.trim()} look={look} kind={kind} />
        </div>
      </div>
    </SheetContent>
  )
}

/** Delete, and when the definition is still assigned (409 definition_in_use) the choice of a replacement to move to. */
function DeleteForm({ kind, definition, onDone, onCancel, onConflict }: { kind: Kind; definition: Definition; onDone: (reassigned: number, rules: number, gone: 'earlier' | 'already' | undefined, stillOpen: () => boolean) => void | Promise<void>; onCancel: () => void; onConflict: () => void }) {
  const names = KIND_NAME[kind]
  const [to, setTo] = useState('')
  const candidates = useAllDefinitions(kind, 'false')
  /** The deletes that got no answer. */
  const [unanswered] = useState(() => new Unanswered())
  const m = useSave<{ reassigned: number; sorting_rules?: number; gone: 'earlier' | 'already' | undefined }, { definition: Definition; to: string }>({
    what: `The deletion of ${definition.name}`,
    deletes: definition.name,
    late: (r) => (r.gone === 'already' ? goneToast(definition.name) : { title: `${definition.name} was deleted` }),
    // The replacement is read at the press: a delete that waits for the network moves the assignments to that one.
    mutationFn: ({ definition, to }) =>
      unanswered
        .send({ version: definition.version, values: {} }, () => deleteDefinition(kind, definition, to || undefined))
        .then((r) => ({ ...r, gone: undefined }))
        .catch((e: unknown) => {
          // Not there any more: after a delete that got no answer, perhaps by that one.
          if (!isGone(e)) throw e
          return { reassigned: 0, gone: unanswered.on(definition.version) ? ('earlier' as const) : ('already' as const) }
        }),
    onSuccess: (r): void | Promise<void> => onDone(r.reassigned, r.sorting_rules ?? 0, r.gone, m.tracked.heard),
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'version_conflict') onConflict()
    },
  })
  useSheetUnsaved(to !== '', m.tracked)
  const inUse = m.error instanceof ApiError && m.error.code === 'definition_in_use'
  const rules = inUse && (m.error as ApiError).sortingRules?.length
  const others = candidates.items.filter((c) => c.id !== definition.id)
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!m.tracked.busy()) m.mutate({ definition, to })
      }}
    >
      {inUse ? (
        <p role="alert" className="rounded-md border-2 border-warning bg-warning-bg p-3 text-sm text-warning">
          {m.error?.message} Archive it to keep the history, or move what uses it to another {names.one} and delete this one.{!!rules && ' Its sorting rules move along; one that then says the same as another is removed.'}
        </p>
      ) : (
        <FormError message={m.error ? problemText(m.error) : undefined} />
      )}
      {(inUse || to !== '') && (
        <Field label={`Move the assignments to`} name="reassign_to" hint={`Only an active ${names.one} can take them. The people's own choices stay theirs; automatic ones stay automatic.`}>
          {(p) => (
            <Select {...p} value={to} disabled={m.isPending} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a {names.one}</option>
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <WaitingNote show={m.isPaused} />
      <div className="flex flex-wrap justify-end gap-2">
        <SheetCancel variant="outline" onCancel={onCancel} busy={m.isPending}>
          Cancel
        </SheetCancel>
        <Button type="submit" variant="destructive" disabled={m.isPending || (inUse && to === '')}>
          {m.isPending ? 'Deleting…' : inUse ? 'Move assignments and delete' : `Delete ${definition.name}`}
        </Button>
      </div>
    </form>
  )
}

function MemberName({ m }: { m: BucketMember }) {
  const name = useCommitmentName(m.object_type === 'commitment' ? m.object_id : undefined)
  return (
    <span className="min-w-0 break-words">
      {m.object_type === 'commitment' ? `Commitment ${name.data ?? ''}` : 'Bank account'} <Mono>{m.object_id}</Mono>
    </span>
  )
}

function MembersList({ bucket, canWrite }: { bucket: Definition; canWrite: boolean }) {
  const qc = useQueryClient()
  const q = useBucketMembers(bucket.id)
  useLoadAll(q)
  const remove = useMutation({
    meta: { what: 'The removal of a member from ' + bucket.name },
    mutationFn: (m: BucketMember) => removeBucketMember(bucket.id, m.object_type, m.object_id),
    onSettled: () => qc.invalidateQueries({ queryKey: orgKey }),
  })
  return (
    <div className="space-y-3">
      <FormError message={remove.isError ? problemText(remove.error) : undefined} />
      <QueryState query={q} label="members">
        {(members) =>
          members.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is in this bucket.</p>
          ) : (
            <ul className="space-y-2" aria-label="Members">
              {members.map((m) => (
                <li key={m.object_type + m.object_id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words"><MemberName m={m} /></span>
                  {canWrite && (
                    <Button variant="outline" size="sm" className="min-h-8 shrink-0 whitespace-nowrap" disabled={remove.isPending} aria-label={`Remove ${m.object_type} ${m.object_id} from ${bucket.name}`} onClick={() => remove.mutate(m)}>
                      {remove.isPending && remove.variables?.object_id === m.object_id ? 'Removing…' : 'Remove'}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </QueryState>
    </div>
  )
}
