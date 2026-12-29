import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Popover } from 'radix-ui'
import { ChoiceList, type Choice, type ChoiceGroup } from '@/components/choice-list'
import { FormError } from '@/components/form-error'
import { Field } from '@/components/field'
import { CategoryMark, LabelMark, MerchantMark } from '@/components/marks'
import { OpenPopover, PopoverContent } from '@/components/menu-roots'
import { Money } from '@/components/money'
import { Sheet, SheetContent } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { hideFigures } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { apiFetch } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { useSave } from '@/lib/saves'
import type { Page } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useMerchants, useTransactionMerchant } from '@/features/merchants/api'
import { createDefinition, useAllDefinitions, useLoadAll } from '@/features/organisation/api'
import { problemText } from '@/features/organisation/organisation-page'
import type { Definition } from '@/features/organisation/types'
import { bankDataKey, useMerchantHistory } from './api'
import type { TransactionEdits } from './edits'
import { payee } from './transactions-model'
import { TxMark } from './tx-mark'
import type { BankTransaction } from './types'

export type EditField = 'category' | 'labels' | 'title' | 'merchant' | 'fee'
/** What is being changed, and the button it was opened from: the choices stand beside it and the focus goes back to it. */
export interface Editing {
  id: string
  field: EditField
  from: HTMLElement
}

const WHAT: Record<EditField, string> = { category: 'Category', labels: 'Labels', title: 'Title', merchant: 'Merchant', fee: 'Fee' }

/**
 * Changes one value of a transaction where it stands: beside the button on a laptop, from the bottom on a phone. One for
 * the whole page, whatever row or panel it was opened from.
 */
export function TransactionEditor({ t, editing, edits, onEdit, onClose }: { t: BankTransaction; editing: Editing; edits: TransactionEdits; onEdit: (e: Editing) => void; onClose: () => void }) {
  useGhost() // the payee hides its amounts in Ghost mode
  const desktop = useMediaQuery(DESKTOP)
  // Read once: the button may be gone when the choice is made (a row that no longer fits).
  const from = useRef<HTMLElement>(editing.from)
  const name = WHAT[editing.field] + ' of ' + payee(t)
  const Body = BODY[editing.field]
  const body = <Body key={editing.field} t={t} edits={edits} close={onClose} change={(field) => onEdit({ ...editing, field })} />
  if (!desktop)
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetContent title={name} className="max-lg:top-auto max-lg:max-h-[88dvh] max-lg:rounded-t-[20px]">
          {body}
        </SheetContent>
      </Sheet>
    )
  return (
    <OpenPopover onClose={onClose}>
      <Popover.Anchor virtualRef={from} />
      <Popover.Portal>
        <PopoverContent
          role="dialog"
          aria-label={name}
          align="start"
          // A notification on top would take the key for itself: one Escape always leaves the editor.
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-autofocus]')?.focus()
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            if (from.current.isConnected) from.current.focus({ preventScroll: true })
          }}
          className={cn('flex max-h-[min(var(--radix-popover-content-available-height),30rem)] w-80 flex-col rounded-2xl p-2', editing.field === 'title' && 'w-96 p-4', editing.field === 'fee' && 'w-[26rem]')}
        >
          {body}
        </PopoverContent>
      </Popover.Portal>
    </OpenPopover>
  )
}

interface BodyProps {
  t: BankTransaction
  edits: TransactionEdits
  close: () => void
  change: (f: EditField) => void
}

/** Under the list: the answers that are no choice of it. */
const Foot = ({ children }: { children: ReactNode }) => <div className="mt-1 flex shrink-0 flex-wrap gap-1 border-t border-border pt-2">{children}</div>
const FootButton = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <Button variant="ghost" size="sm" className="px-2 text-small" onClick={onClick}>
    {children}
  </Button>
)
const said = (text: string, alert?: boolean) => (
  <p role={alert ? 'alert' : 'status'} className="px-2 py-4 text-center text-small text-muted-foreground">
    {text}
  </p>
)

/** "9 times here", from the merchant's newest transactions: of how many, when there are more than were read. */
function counted(n: number, of: number, more: boolean) {
  return more ? `${n} of the last ${of}` : n === 1 ? 'once here' : `${n} times here`
}

/** What was chosen at this merchant before, most often first. */
function useLikely(t: BankTransaction, of: (x: BankTransaction) => string[]) {
  const grants = useMe().data?.grants
  const q = useMerchantHistory(t.presentation.merchant?.id, holds(grants, 'merchants:read') && holds(grants, 'connections:read'))
  const n = new Map<string, number>()
  for (const x of q.data?.items ?? []) if (x.id !== t.id) for (const id of of(x)) n.set(id, (n.get(id) ?? 0) + 1)
  const total = q.data?.items.length ?? 0
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, times]) => ({ id, note: counted(times, total, !!q.data?.more) }))
}

const categoryMark = (c: Definition) => <CategoryMark category={c} size="sm" className="size-7" />
const labelMark = (l: Definition) => <LabelMark label={l} className="size-7 rounded-lg" />

/** Categories in two levels: a group with its categories under its name, the ones without a group last. */
function categoryGroups(all: Definition[]): ChoiceGroup[] {
  const ids = new Set(all.map((c) => c.id))
  const top = all.filter((c) => !c.parent_id || !ids.has(c.parent_id))
  const under = (id: string) => all.filter((c) => c.parent_id === id)
  const choice = (c: Definition, note?: string): Choice => ({ id: c.id, name: c.name, mark: categoryMark(c), note })
  const parents = top.filter((c) => under(c.id).length > 0)
  const alone = top.filter((c) => under(c.id).length === 0)
  return [
    ...parents.map((p) => ({ name: p.name, choices: [...under(p.id).map((c) => choice(c)), choice(p, 'the whole group')] })),
    ...(alone.length > 0 ? [{ name: parents.length > 0 ? 'Without a group' : undefined, choices: alone.map((c) => choice(c)) }] : []),
  ]
}

function useCreate(kind: 'category' | 'label', edits: TransactionEdits, done: (d: Definition) => void) {
  return useSave<Definition, string>({
    what: `The new ${kind}`,
    mutationFn: (name) => createDefinition(kind, { name }),
    onSuccess: (d) => {
      void edits.definitionsChanged()
      done(d)
    },
  })
}

function CategoryBody({ t, edits, close }: BodyProps) {
  const { items, complete, query } = useAllDefinitions('category', 'false')
  const byId = new Map(items.map((c) => [c.id, c]))
  const likely = useLikely(t, (x) => (x.presentation.category ? [x.presentation.category.id] : [])).filter((l) => byId.has(l.id))
  const canCreate = holds(useMe().data?.grants, 'organisation:write')
  const now = t.presentation.category
  const pick = (c: Definition | undefined) => {
    if (!c) return
    if (c.id !== now?.id || now.origin !== 'user') edits.setCategory(t, c, c.parent_id ? byId.get(c.parent_id)?.name : undefined)
    close()
  }
  const create = useCreate('category', edits, pick)
  const groups: ChoiceGroup[] = [
    ...(likely.length > 0 ? [{ name: 'Likely here', choices: likely.map((l) => ({ id: l.id, name: byId.get(l.id)!.name, mark: categoryMark(byId.get(l.id)!), note: l.note })) }] : []),
    ...categoryGroups(items),
  ]
  return (
    <>
      <FormError message={create.isError ? problemText(create.error) : undefined} />
      <ChoiceList
        label="Find or create a category"
        placeholder={canCreate ? 'Find or create a category' : 'Find a category'}
        groups={groups}
        chosen={now ? [now.id] : []}
        onChoose={(c) => pick(byId.get(c.id))}
        onCreate={canCreate ? (name) => create.mutate(name) : undefined}
        state={create.isPending ? said('Creating…') : query.isError && !query.data ? said('Categories not loaded. Close and try again.', true) : !complete && items.length === 0 ? said('Loading…') : undefined}
      />
      <Foot>
        <FootButton
          onClick={() => {
            edits.setCategory(t, null)
            close()
          }}
        >
          No category
        </FootButton>
        {now?.origin === 'user' && !now.inherited && (
          <FootButton
            onClick={() => {
              edits.resetCategory(t)
              close()
            }}
          >
            Take my choice back
          </FootButton>
        )}
      </Foot>
    </>
  )
}

function LabelsBody({ t, edits, close }: BodyProps) {
  const { items, complete, query } = useAllDefinitions('label', 'false')
  const byId = new Map(items.map((l) => [l.id, l]))
  const on = t.presentation.labels
  const likely = useLikely(t, (x) => x.presentation.labels.map((l) => l.id)).filter((l) => byId.has(l.id))
  const canCreate = holds(useMe().data?.grants, 'organisation:write')
  const create = useCreate('label', edits, (l) => edits.addLabel(t, l))
  const choice = (l: Definition, note?: string): Choice => ({ id: l.id, name: l.name, mark: labelMark(l), note })
  const rest = items.filter((l) => !likely.some((x) => x.id === l.id))
  const groups: ChoiceGroup[] = likely.length > 0 ? [{ name: 'Likely here', choices: likely.map((l) => choice(byId.get(l.id)!, l.note)) }, { name: 'All labels', choices: rest.map((l) => choice(l)) }] : [{ choices: rest.map((l) => choice(l)) }]
  return (
    <>
      <FormError message={create.isError ? problemText(create.error) : undefined} />
      <ChoiceList
        multiple
        label="Find or create a label"
        placeholder={canCreate ? 'Find or create a label' : 'Find a label'}
        groups={groups}
        chosen={on.map((l) => l.id)}
        onChoose={(c) => (on.some((l) => l.id === c.id) ? edits.removeLabel(t, c) : edits.addLabel(t, byId.get(c.id)!))}
        onCreate={canCreate ? (name) => create.mutate(name) : undefined}
        state={create.isPending ? said('Creating…') : query.isError && !query.data ? said('Labels not loaded. Close and try again.', true) : !complete && items.length === 0 ? said('Loading…') : undefined}
      />
      <Foot>
        <FootButton onClick={close}>Done</FootButton>
      </Foot>
    </>
  )
}

function MerchantBody({ t, edits, close }: BodyProps) {
  const list = useMerchants(false)
  useLoadAll(list)
  const was = useTransactionMerchant(t.id, true)
  const now = t.presentation.merchant
  const e = was.data?.enrichment
  const suggested = e?.status === 'identified' && e.name && !now ? e.name : undefined
  const groups: ChoiceGroup[] = [
    ...(suggested ? [{ name: 'Suggested', choices: [{ id: 'suggested', name: suggested, note: `by ${e!.source}` }] }] : []),
    {
      name: suggested ? 'All merchants' : undefined,
      choices: (list.data ?? []).map((m) => ({ id: m.id, name: m.display_name, words: m.aliases.map((a) => a.name).join(' '), mark: <MerchantMark merchant={{ name: m.display_name, logo_url: m.logo_url }} size="sm" className="size-7" /> })),
    },
  ]
  const set = (to: { id: string; name: string } | { name: string } | null) => {
    edits.setMerchant(t, was.data, to)
    close()
  }
  return (
    <>
      <ChoiceList
        label="Find or add a merchant"
        placeholder="Find or add a merchant"
        groups={groups}
        chosen={now?.id ? [now.id] : []}
        onChoose={(c) => (c.id === 'suggested' ? set({ name: c.name }) : set({ id: c.id, name: c.name }))}
        onCreate={(name) => set({ name })}
        state={(list.isError && !list.data) || was.isError ? said('Merchants not loaded. Close and try again.', true) : list.isPending || was.isPending ? said('Loading…') : undefined}
      />
      <Foot>
        <FootButton onClick={() => set(null)}>Not a merchant</FootButton>
        {was.data?.review && !was.data.review_inherited && (
          <FootButton
            onClick={() => {
              edits.clearMerchant(t, was.data)
              close()
            }}
          >
            Take my choice back
          </FootButton>
        )}
      </Foot>
    </>
  )
}

/** The server's limit for a title or a branch (internal/domain/presentation). */
const TEXT_MAX = 120

function TitleBody({ t, edits, close, change }: BodyProps) {
  const { title, branch } = t.presentation
  // Ghost mode: a title made from the bank's text that holds an amount is not put into the field.
  const [was] = useState(() => (title?.origin === 'fallback' && hideFigures(title.value) !== title.value ? '' : (title?.value ?? '')))
  const [name, setName] = useState(was)
  const [place, setPlace] = useState(branch?.value ?? '')
  const canMerchant = holds(useMe().data?.grants, 'merchants:write')
  const clean = (s: string) => s.trim().replace(/\s+/g, ' ')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (clean(name) !== was) {
      if (clean(name)) edits.setTitle(t, clean(name))
      else if (title && title.origin !== 'fallback') edits.resetTitle(t)
    }
    if (clean(place) !== (branch?.value ?? '')) {
      if (clean(place)) edits.setBranch(t, clean(place))
      else edits.resetBranch(t)
    }
    close()
  }
  return (
    <form noValidate onSubmit={submit} className="space-y-3">
      <Field label="Title" name="tx-title" hint="What this payment was, in your words.">
        {(p) => <Input {...p} data-autofocus maxLength={TEXT_MAX} autoComplete="off" value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />}
      </Field>
      <Field label="Branch or place" name="tx-branch" hint="Optional.">
        {(p) => <Input {...p} maxLength={TEXT_MAX} autoComplete="off" value={place} onChange={(e) => setPlace(e.target.value)} />}
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {canMerchant && (
          <Button type="button" variant="ghost" size="sm" className="-ml-2 px-2 text-link" onClick={() => change('merchant')}>
            Change the merchant
          </Button>
        )}
        <Button type="submit" size="sm" className="ml-auto">
          Save
        </Button>
      </div>
      {title?.origin === 'user' && !title.inherited && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 px-2 text-link"
          onClick={() => {
            edits.resetTitle(t)
            close()
          }}
        >
          Take my title back
        </Button>
      )}
    </form>
  )
}

/** An ISO date some days later (or earlier). */
const shift = (iso: string, days: number) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)

function FeeBody({ t, edits, close }: BodyProps) {
  // A bank books a fee within days of its payment, on the same account.
  const params = { account_id: t.account_id, 'date[gte]': shift(t.date, -10), 'date[lte]': shift(t.date, 3), limit: '100' }
  const q = useQuery({
    queryKey: [...bankDataKey, 'transactions', 'fee-candidates', params],
    queryFn: async ({ signal }) => (await apiFetch<Page<BankTransaction>>('/api/v1/transactions?' + new URLSearchParams(params).toString(), { signal })).items,
  })
  const now = t.presentation.fee_of
  const others = (q.data ?? []).filter((x) => x.id !== t.id && !x.presentation.fee_of?.id && x.presentation.kind?.value !== 'fee')
  return (
    <>
      <ChoiceList
        label="Find the payment"
        placeholder="Which payment is this a fee of?"
        groups={[
          {
            name: 'Same account, around that day',
            choices: others.map((x) => ({
              id: x.id,
              name: payee(x),
              words: x.date,
              mark: <TxMark t={x} size="sm" className="size-7" />,
              note: (
                <span className="flex flex-col items-end">
                  <Money amount={x.amount.amount} currency={x.amount.currency} signed />
                  {x.date}
                </span>
              ),
            })),
          },
        ]}
        chosen={now?.id ? [now.id] : []}
        onChoose={(c) => {
          edits.setFeeOf(t, others.find((x) => x.id === c.id)!)
          close()
        }}
        state={q.isError ? said('Payments not loaded. Close and try again.', true) : q.isPending ? said('Loading…') : undefined}
      />
      <Foot>
        <FootButton
          onClick={() => {
            edits.setFeeOf(t, null)
            close()
          }}
        >
          Not a fee of a payment
        </FootButton>
        {now?.origin === 'user' && !now.inherited && (
          <FootButton
            onClick={() => {
              edits.setFeeOf(t, undefined)
              close()
            }}
          >
            Take my choice back
          </FootButton>
        )}
      </Foot>
    </>
  )
}

const BODY: Record<EditField, (p: BodyProps) => ReactNode> = { category: CategoryBody, labels: LabelsBody, title: TitleBody, merchant: MerchantBody, fee: FeeBody }
