import { useDeferredValue, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Count } from '@/components/count'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CornerDownRight, FolderTree, Plus, Tag, Tags } from 'lucide-react'
import { ApiError, NetworkError, splitErrors } from '@/lib/api'
import { WaitingNote } from '@/components/waiting-note'
import { useSaysMeUnread } from '@/components/me-unread'
import { holds, useMe } from '@/lib/auth'
import { DESKTOP, useMediaQuery } from '@/lib/media'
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
import { Mono } from '@/components/mono'
import { PageHeader } from '@/components/page-header'
import { QueryState, UpdatedStamp } from '@/components/query-state'
import { SegmentedControl } from '@/components/segmented-control'
import { Sheet, SheetContent } from '@/components/sheet'
import { EmptyState, FailedState } from '@/components/state-panels'
import { useCommitmentName } from '@/features/matches/api'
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
import { KIND_NAME, KINDS, type BucketMember, type Definition, type Kind, type ListedDefinition } from './types'

/** Why a change was not saved, or is not confirmed, in words: nothing is shown as saved until the server accepted it. */
export function problemText(e: unknown): string {
  if (e instanceof NetworkError || (e instanceof ApiError && mayBeSaved(e))) return notConfirmedText(e)
  if (e instanceof ApiError && e.code === 'merchant_archived') return 'This merchant is archived or merged, so nothing new can be put on it. Unarchive it first (a merged merchant stays merged). Nothing was changed.'
  if (e instanceof ApiError && e.code === 'version_conflict') return 'This was changed elsewhere. The list is reloaded: check it and try again. Nothing was changed.'
  return e instanceof Error ? e.message : 'Something went wrong. Nothing was changed.'
}

type Notice = { text: string; undo?: () => void }

/** A definition's used_by count in words for the phone feed (the table's column says "Used by"). */
export const usedBy = (n: number) => (n === 0 ? 'Not used' : <>Used by <Count value={n} /></>)

const TITLE: Record<Kind, string> = { category: 'Categories', label: 'Labels', bucket: 'Buckets' }
const ICON = { category: FolderTree, label: Tag, bucket: Tags } as const
const TH = 'px-3 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'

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
  const desktop = useMediaQuery(DESKTOP)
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
  // Categories in tree order: each top-level one followed by its children (a child whose parent is not listed stands alone).
  const rows: { d: ListedDefinition; depth: number }[] = []
  if (tree) {
    const roots = items.filter((i) => i.parent_id === null || !items.some((p) => p.id === i.parent_id))
    for (const r of roots) {
      rows.push({ d: r, depth: r.parent_id === null ? 0 : 1 })
      if (r.parent_id === null) for (const c of items.filter((i) => i.parent_id === r.id)) rows.push({ d: c, depth: 1 })
    }
  } else rows.push(...items.map((d) => ({ d, depth: 0 })))

  const actions = (d: Definition): MenuAction[] => {
    const a: MenuAction[] = []
    if (kind === 'bucket') a.push({ key: 'members', label: 'Members', onSelect: (t) => (opener.current = t, setMembers({ d, trigger: t })) })
    if (!canWrite) return a
    a.push(
      { key: 'rename', label: kind === 'category' ? 'Rename or move' : 'Rename', onSelect: (t) => (opener.current = t, setEditing({ d, trigger: t })) },
      { key: 'archive', label: d.archived ? 'Unarchive' : 'Archive', disabled: archive.isPending, onSelect: () => archive.mutate({ d, archive: !d.archived }) },
      { key: 'delete', label: 'Delete', destructive: true, onSelect: (t) => (opener.current = t, setDeleting({ d, trigger: t })) },
    )
    return a
  }
  const where = (d: Definition, depth: number) => (kind !== 'category' ? undefined : d.parent_id ? `Under ${nameOf(d.parent_id) ?? 'another category'}` : depth === 0 ? 'Top level' : undefined)
  const pendingFor = (d: Definition) => archive.isPending && archive.variables?.d.id === d.id
  const empty = deferred ? `No ${names.one} starts with that text` : showArchived ? `No ${names.many} yet` : `No active ${names.many}`

  return (
    <Card>
      <section aria-labelledby={`org-${kind}`}>
        <div ref={header} className="space-y-3 px-4 pt-4 sm:px-5 sm:pt-5">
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
        <div className="space-y-3 px-4 pt-3 sm:px-5">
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
        <div className="px-4 pt-3 pb-1 has-[[role=alert]]:pb-4 sm:px-5">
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
<div className="-mx-4 sm:-mx-5">
                    {desktop ? (
                      <table className="w-full table-fixed border-t border-border text-left text-small" data-testid={`org-${kind}-table`}>
                        <caption className="sr-only">
                          {TITLE[kind]}
                          {showArchived ? ', archived included' : ', active only'}
                          {tree ? ', each top-level category followed by the ones under it' : ''}
                        </caption>
                        <thead className="border-b border-border">
                          <tr>
                            <th scope="col" className={cn(TH, 'pl-5')}>
                              Name
                            </th>
                            {kind === 'category' && (
                              <th scope="col" className={cn(TH, 'w-60')}>
                                Level
                              </th>
                            )}
                            <th scope="col" className={cn(TH, 'w-28 text-right')}>
                              Used by
                            </th>
                            <th scope="col" className={cn(TH, 'w-36')}>
                              State
                            </th>
                            <th scope="col" className="w-16 pr-5">
                              <span className="sr-only">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {rows.map(({ d, depth }) => (
                            <tr key={d.id} data-definition={d.id} className="h-13 align-middle hover:bg-muted/40">
                              <td className={cn('py-2 pr-3', depth ? 'pl-11' : 'pl-5')}>
                                <span className="flex min-w-0 items-center gap-2">
                                  {depth > 0 && <CornerDownRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                                  <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{d.name}</span>
                                </span>
                              </td>
                              {kind === 'category' && <td className="truncate px-3 py-2 text-muted-foreground">{where(d, depth) ?? '—'}</td>}
                              <td className="px-3 py-2 text-right tabular-nums" data-testid="used-by">
                                <Count value={d.used_by} />
                              </td>
                              <td className="px-3 py-2">
                                <State d={d} pending={pendingFor(d)} />
                              </td>
                              <td className="py-2 pr-5 pl-1">
                                <span className="flex justify-end">
                                  <ActionsMenu id={`org-menu-${d.id}`} name={d.name} actions={actions(d)} />
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <ul aria-label={names.many} className="divide-y divide-border border-t border-border" data-testid={`org-${kind}-feed`}>
                        {rows.map(({ d, depth }) => {
                          const w = where(d, depth)
                          return (
                            <li key={d.id} data-definition={d.id} className={cn('flex items-center gap-2 py-2.5 pr-2', depth ? 'pl-9' : 'pl-4')}>
                              {depth > 0 && <CornerDownRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                              <div className="min-w-0 flex-1">
                                <p className="text-small font-semibold [overflow-wrap:anywhere]">{d.name}</p>
                                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
                                  {w && <span>{w}</span>}
                                  {w && <span aria-hidden>·</span>}
                                  <span data-testid="used-by">{usedBy(d.used_by)}</span>
                                  {(d.archived || pendingFor(d)) && <State d={d} pending={pendingFor(d)} />}
                                </p>
                              </div>
                              <ActionsMenu id={`org-menu-${d.id}`} name={d.name} actions={actions(d)} />
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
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
        <DialogContent
          focusInstead={() => toNotice() || backTo(opener.current)()}
          title={editing === null || editing.d === 'new' ? `Add a ${names.one}` : `Rename ${editing.d.name}`}
          description={kind === 'category' ? 'Names are unique among sibling categories, ignoring case, archived ones included.' : `Names are unique among ${names.many}, ignoring case, archived ones included.`}
        >
          {editing !== null && (
            <DefinitionForm
              kind={kind}
              definition={editing.d === 'new' ? undefined : editing.d}
              hasChildren={editing.d !== 'new' && everyCategory.items.some((c) => c.parent_id === (editing.d as Definition).id)}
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
        </DialogContent>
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
              onDone={async (n, gone, stillOpen) => {
                const d = deleting.d
                await refresh()
                if (!stillOpen()) return
                producedNotice.current = true
                const moved = n > 0 ? `; ${n} assignment${n === 1 ? '' : 's'} moved to the replacement` : ''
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
    </Card>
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

function DefinitionForm({
  kind,
  definition: opened,
  hasChildren,
  onDone,
  onCancel,
  onConflict,
}: {
  kind: Kind
  definition?: Definition
  hasChildren: boolean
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
  const [local, setLocal] = useState<Record<string, string>>({})
  const parents = useAllDefinitions('category', 'false', kind === 'category')
  const m = useSave<Definition, { definition: Definition | undefined; named: string; parent: string }>({
    what: `The ${names.one}`,
    // All read at the press: a save that waits for the network takes nothing changed after it.
    mutationFn: ({ definition, named, parent }) => {
      if (!definition) {
        const key = parent + '/' + named.toLowerCase()
        return createDefinition(kind, { name: named, ...(kind === 'category' && parent ? { parent_id: parent } : {}) }).catch((e: unknown) => {
          if (mayBeSaved(e)) tried.add(key)
          if (!(e instanceof ApiError && e.code === 'duplicate_name' && tried.has(key))) throw e
          throw new ApiError(e.status, { code: e.code, message: `A ${names.one} named ${named} already exists, perhaps from your earlier try: check the list.` })
        })
      }
      // Merge patch: only what changed.
      const patch: { name?: string; parent_id?: string | null } = {}
      if (named !== definition.name) patch.name = named
      if (kind === 'category' && parent !== (definition.parent_id ?? '')) patch.parent_id = parent || null
      // Compared by all the form says, not by the patch: a name put back to the opened one is in no patch and is still typed.
      const says = { name: named, ...(kind === 'category' ? { parent_id: parent || null } : {}) }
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
  useSheetUnsaved(name.trim() !== (definition?.name ?? '') || parent !== (definition?.parent_id ?? ''), m.tracked)
  const { fields, form } = splitErrors(m.error, ['name', 'parent_id'])
  const err = { ...fields, ...local }
  const conflict = m.error instanceof ApiError && m.error.code === 'version_conflict'
  const duplicate = m.error instanceof ApiError && m.error.code === 'duplicate_name'
  // Said at the field, and the button that was pressed was off meanwhile: the field takes the focus.
  useEffect(() => {
    if (duplicate) nameBox.current?.focus()
  }, [duplicate, m.error])
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const l: Record<string, string> = {}
        if (!name.trim()) l.name = `Enter a name for the ${names.one}.`
        setLocal(l)
        if (!l.name && !m.tracked.busy()) m.mutate({ definition, named: name.trim(), parent })
      }}
    >
      <FormError message={conflict || (m.error && mayBeSaved(m.error)) ? problemText(m.error) : duplicate ? undefined : form} />
      <Field label="Name" name="name" hint="Free text, at most 80 characters." error={err.name ?? (duplicate ? (m.error as Error).message : undefined)}>
        {(p) => <Input {...p} ref={nameBox} autoFocus maxLength={80} readOnly={m.isPending} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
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
      <div className="flex flex-wrap justify-end gap-2">
        <SheetCancel variant="outline" onCancel={onCancel} busy={m.isPending}>
          Cancel
        </SheetCancel>
        <Button type="submit" disabled={m.isPending}>
          {m.isPending ? 'Saving…' : definition ? 'Save changes' : `Add ${names.one}`}
        </Button>
      </div>
    </form>
  )
}

/** Delete, and when the definition is still assigned (409 definition_in_use) the choice of a replacement to move to. */
function DeleteForm({ kind, definition, onDone, onCancel, onConflict }: { kind: Kind; definition: Definition; onDone: (reassigned: number, gone: 'earlier' | 'already' | undefined, stillOpen: () => boolean) => void | Promise<void>; onCancel: () => void; onConflict: () => void }) {
  const names = KIND_NAME[kind]
  const [to, setTo] = useState('')
  const candidates = useAllDefinitions(kind, 'false')
  /** The deletes that got no answer. */
  const [unanswered] = useState(() => new Unanswered())
  const m = useSave<{ reassigned: number; gone: 'earlier' | 'already' | undefined }, { definition: Definition; to: string }>({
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
    onSuccess: (r): void | Promise<void> => onDone(r.reassigned, r.gone, m.tracked.heard),
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'version_conflict') onConflict()
    },
  })
  useSheetUnsaved(to !== '', m.tracked)
  const inUse = m.error instanceof ApiError && m.error.code === 'definition_in_use'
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
          {m.error?.message} Archive it to keep the history, or move what is assigned to another {names.one} and delete this one.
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
