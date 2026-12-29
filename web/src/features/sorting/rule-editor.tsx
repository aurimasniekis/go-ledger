import { useDeferredValue, useId, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Lightbulb, Workflow } from 'lucide-react'
import { AmountInput } from '@/components/amount-input'
import { Amount } from '@/components/formatted'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { CheckRow } from '@/components/form-parts'
import { LabelChip } from '@/components/marks'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet, SheetCancel } from '@/components/sheet-guard'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { WaitingNote } from '@/components/waiting-note'
import { ApiError } from '@/lib/api'
import { useMe } from '@/lib/auth'
import { mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { AmountPlot } from './amount-plot'
import { createRules, patchRule, refreshSorted, startRun, undoRun, usePreview } from './api'
import { CategorySelect } from './category-select'
import { useLooks, type Looks } from './looks'
import type { RuleStart } from './rule-store'
import { ruleName, withCents } from './rule-words'
import type { RuleFields, SortingRule, SortingSet, TriedTransaction } from './types'

const AMOUNT = /^\d{1,12}(\.\d{1,4})?$/
const clean = (text: string) => text.trim().replace(',', '.')
const without = (match: RuleFields['match']) => ({ ...match, amount_from: null, amount_below: null })

/** What a rule conflict or another refusal says, in words. */
export function ruleProblem(e: Error): string {
  if (mayBeSaved(e)) return 'Not confirmed: ' + maybeSavedText(e.message)
  if (e instanceof ApiError && e.code === 'sorting_rule_conflict') {
    const other = e.sortingRules?.[0]
    return 'Not saved: another rule sorts the same payments differently' + (other?.match ? ' (' + ruleName({ match: other.match, set: other.set ?? {} }, other.merchant_name) + ')' : '') + '. Change that one instead.'
  }
  return 'Not saved: ' + e.message
}

/**
 * "Always do this" (mock 4b, ADR-0123): a rule for a merchant or for words of the bank's text, with one category or with
 * two and an amount between them. Before it is saved it shows what it would do to the payments that are there.
 */
export function RuleEditor({ start, onClose }: { start: RuleStart; onClose: () => void }) {
  const me = useMe()
  const looks = useLooks()
  const qc = useQueryClient()
  const toast = useToast()
  const [first, second] = start.rules
  const base = first ?? { match: {}, set: {} }
  const whole = !(base.match.amount_from && base.match.amount_below)
  const onlyFrom = whole && !second && !!base.match.amount_from
  const known = base.match.amount_below ?? base.match.amount_from ?? start.limit?.at
  const currency = known?.currency ?? me.data?.reporting?.currency ?? 'EUR'

  const [words, setWords] = useState(base.match.words ?? '')
  const [direction, setDirection] = useState<string>(base.match.direction ?? '')
  const [byAmount, setByAmount] = useState(whole && (!!start.byAmount || !!second || !!base.match.amount_below || onlyFrom))
  const [typed, setTyped] = useState<string>()
  const [below, setBelow] = useState(onlyFrom ? '' : (base.set.category_id ?? ''))
  const [from, setFrom] = useState(onlyFrom ? (base.set.category_id ?? '') : (second?.set.category_id ?? ''))
  const [labels, setLabels] = useState<string[]>([...new Set(start.rules.flatMap((r) => r.set.label_ids ?? []))])
  const [title, setTitle] = useState(base.set.title ?? '')
  const [also, setAlso] = useState(true)
  const [touched, setTouched] = useState(false)
  const heading = useId()

  const match: RuleFields['match'] = { ...base.match, direction: direction === '' ? null : (direction as 'in' | 'out'), ...(start.merchant ? {} : { words: words.trim() || null }) }
  const set = (category: string, own: SortingSet | undefined): SortingSet => ({ ...own, category_id: category || null, label_ids: labels, title: title.trim() || null })
  // Until a limit is typed the one that fits the past payments stands, which the first preview brings.
  const [found, setFound] = useState(known ? withCents(known.amount) : '')
  const limit = clean(typed ?? found)
  const limitOk = AMOUNT.test(limit) && Number(limit) > 0
  const gives = (s: SortingSet) => !!(s.category_id || s.label_ids?.length || s.title || s.merchant_id)
  const sides: RuleFields[] = [
    { match: { ...without(match), amount_below: { amount: limit, currency } }, set: set(below, onlyFrom ? undefined : base.set) },
    { match: { ...without(match), amount_from: { amount: limit, currency } }, set: set(from, onlyFrom ? base.set : second?.set) },
  ]
  // One side may stay open: its payments are then sorted as if there were no rule.
  const used = byAmount ? sides.map((r, i) => ({ r, i })).filter(({ r }) => r.set.category_id) : [{ r: { match, set: set(below, base.set) }, i: 0 }]
  const rules = used.map(({ r }) => r)
  const complete = rules.length > 0 && rules.every((r) => gives(r.set)) && (!byAmount || limitOk) && (!!start.merchant || words.trim().length >= 3)
  const asked = useDeferredValue(JSON.stringify(rules))
  const preview = usePreview(JSON.parse(asked) as RuleFields[], start.replaces, complete)
  const p = complete ? preview.data : undefined
  const counting = complete && (preview.isFetching || asked !== JSON.stringify(rules))
  // The side a payment falls on, whichever rules were sent.
  const items = (p?.items ?? []).map((i) => ({ ...i, rule: used[i.rule]?.i ?? i.rule }))
  const suggestion = p?.limit ?? start.limit ?? null
  if (byAmount && found === '' && suggestion && suggestion.at.currency === currency) setFound(withCents(suggestion.at.amount))

  const name = start.merchant?.name || p?.items.find((i) => i.transaction.merchant_id === match.merchant_id)?.transaction.merchant_name || ''
  const changes = p?.changes ?? 0
  const willChange = also && changes > 0
  const save = useSave<SortingRule[], void>({
    what: 'The sorting rule',
    mutationFn: async () => (start.editing && rules.length === 1 ? [await patchRule(start.editing, rules[0]!)] : createRules(rules, start.replaces)),
    onSuccess: async (saved) => {
      // The rule is stored from here on: a run that does not start is said on its own.
      const run = willChange ? await startRun({ kind: 'rules', rule_ids: saved.map((r) => r.id) }, changes).catch((e: Error) => e) : undefined
      await refreshSorted(qc)
      onClose()
      if (run instanceof Error) toast({ tone: 'error', title: 'The rule is saved, the earlier payments are not changed', description: run.message, duration: 10000 })
      else
        toast({
          title: 'Rule saved',
          description: run ? `${changes} earlier ${changes === 1 ? 'payment is' : 'payments are'} sorted by it.` : 'It sorts later payments.',
          undoLabel: run ? 'Undo the earlier payments' : undefined,
          undo:
            run &&
            (async () => {
              await undoRun(run.id)
              await refreshSorted(qc)
            }),
        })
    },
  })
  const busy = save.isPending
  const edit = <T,>(fn: (v: T) => void) => (v: T) => {
    setTouched(true)
    fn(v)
  }
  const free = looks.labels.filter((l) => !l.archived && !labels.includes(l.id))
  return (
    <GuardedSheet onClose={onClose} unsaved={touched} save={save.tracked}>
      <SheetContent
        title={start.merchant ? (name ? `Always do this for ${name}` : 'Always do this') : start.editing ? 'Change the rule' : 'New sorting rule'}
        description={start.merchant ? 'Every branch of the brand. Your rule comes first, and the assistant never changes what it sets.' : 'For payments whose bank text has these words. Your rule comes first, and the assistant never changes what it sets.'}
        className="lg:inset-auto lg:top-1/2 lg:left-1/2 lg:max-h-[90vh] lg:w-[42rem] lg:-translate-x-1/2 lg:-translate-y-1/2 lg:overflow-hidden lg:rounded-card lg:border"
        form={{
          'aria-label': 'Sorting rule',
          onSubmit: (e) => {
            e.preventDefault()
            if (complete && !counting && !save.tracked.busy()) save.mutate()
          },
        }}
        footer={
          <>
            <WaitingNote show={save.isPaused} />
            <SheetCancel variant="outline" onCancel={onClose} busy={busy}>
              Cancel
            </SheetCancel>
            <Button type="submit" disabled={busy || !complete || counting}>
              {busy ? 'Saving…' : counting ? 'Counting…' : willChange ? `Save and change ${changes}` : 'Save'}
            </Button>
          </>
        }
      >
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <FormError message={save.error ? ruleProblem(save.error) : undefined} />
          {!start.merchant && (
            <Field label="Words in the bank text" name="words" hint="Whole words, in any case. Three letters at least.">
              {(c) => <Input {...c} data-autofocus value={words} maxLength={200} onChange={(e) => edit(setWords)(e.target.value)} />}
            </Field>
          )}
          {whole && (
            <CheckRow label="The category depends on the amount" checked={byAmount} onChange={edit(setByAmount)} />
          )}
          {byAmount ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor={heading + '-limit'} className="text-small font-medium">
                  Sort by the amount, with the limit at
                </label>
                <span className="flex items-center gap-2">
                  <AmountInput as={Input} id={heading + '-limit'} value={typed ?? found} aria-invalid={typed !== undefined && !limitOk ? true : undefined} className="w-28 font-semibold tabular-nums" onChange={(e) => edit(setTyped)(e.target.value)} />
                  <span className="text-small text-muted-foreground">{currency}</span>
                </span>
              </div>
              {typed !== undefined && !limitOk && <p className="text-xs font-medium text-status-error">Write the limit as an amount above zero, such as 15.00.</p>}
              {items.length > 0 && <AmountPlot items={items} limit={limitOk ? limit : '0'} currency={currency} looks={looks} name={name} onMove={(v) => edit(setTyped)(withCents(v))} />}
              <LimitHint items={items} limit={limit} currency={currency} suggestion={suggestion} onUse={(v) => edit(setTyped)(withCents(v))} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Side title={<>Under {limitOk ? <Amount amount={withCents(limit)} currency={currency} /> : 'the limit'}</>} name="Category under the limit" value={below} onPick={edit(setBelow)} looks={looks} items={items.filter((i) => i.rule === 0)} />
                <Side title={<>{limitOk ? <Amount amount={withCents(limit)} currency={currency} /> : 'The limit'} or more</>} name="Category from the limit on" value={from} onPick={edit(setFrom)} looks={looks} items={items.filter((i) => i.rule === 1)} />
              </div>
            </>
          ) : (
            <Field label="Category" name="category">
              {(c) => <CategorySelect {...c} looks={looks} none="No category" value={below} onPick={edit(setBelow)} />}
            </Field>
          )}
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Labels">
            <span className="text-small font-medium">Add labels</span>
            {labels.map((id) => (
              <LabelChip key={id} label={looks.label(id) ?? { name: id }} onRemove={() => edit(setLabels)(labels.filter((x) => x !== id))} />
            ))}
            {free.length > 0 && (
              <Select aria-label="Add a label" value="" className="w-auto min-w-28" onChange={(e) => edit(setLabels)([...labels, e.target.value])}>
                <option value="">Label…</option>
                {free.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
          <details className="rounded-xl border border-border px-3 py-2" open={!!(title || direction)}>
            <summary className="min-h-7 cursor-pointer text-small font-medium max-lg:min-h-11 max-lg:py-3">Title and direction</summary>
            <div className="grid gap-3 pt-2 pb-1 sm:grid-cols-2">
              <Field label="Title" name="title" hint="Shown in place of the bank's text.">
                {(c) => <Input {...c} value={title} maxLength={120} onChange={(e) => edit(setTitle)(e.target.value)} />}
              </Field>
              <Field label="Direction" name="direction">
                {(c) => (
                  <Select {...c} value={direction} onChange={(e) => edit(setDirection)(e.target.value)}>
                    <option value="">Money in and out</option>
                    <option value="out">Only money out</option>
                    <option value="in">Only money in</option>
                  </Select>
                )}
              </Field>
            </div>
          </details>
          {complete && preview.isError && <FormError message={'What the rule would change could not be counted: ' + preview.error.message} />}
          {p && (
            <div role="status" className="rounded-xl border border-border px-3 py-1.5" data-testid="rule-effect">
              {changes > 0 ? (
                <CheckRow
                  checked={also}
                  onChange={setAlso}
                  label={<b className="font-semibold">Also change the {changes} earlier {changes === 1 ? 'payment' : 'payments'}</b>}
                  hint={'You can undo it in one step. What you set by hand stays' + (p.kept > 0 ? ': ' + p.kept + (p.kept === 1 ? ' payment.' : ' payments.') : '.')}
                />
              ) : (
                <p className="py-1.5 text-small text-muted-foreground">
                  No earlier payment changes: {p.fits} {p.fits === 1 ? 'is' : 'are'} sorted this way already{p.kept > 0 && `, ${p.kept} you set by hand`}.
                </p>
              )}
              {p.other_rule > 0 && (
                <p className="flex items-center gap-1.5 pb-1.5 text-xs text-muted-foreground">
                  <Workflow aria-hidden className="size-3.5 shrink-0" />
                  {p.other_rule} more {p.other_rule === 1 ? 'is' : 'are'} decided by another rule.
                </p>
              )}
            </div>
          )}
        </fieldset>
      </SheetContent>
    </GuardedSheet>
  )
}

/** One side of the limit: its category and what happens to its payments. */
function Side({ title, name, value, onPick, looks, items }: { title: React.ReactNode; name: string; value: string; onPick: (id: string) => void; looks: Looks; items: TriedTransaction[] }) {
  const changed = items.filter((i) => i.verdict === 'changes')
  const before = new Set(changed.map((i) => i.transaction.category_id))
  const was = before.size === 1 ? looks.category([...before][0])?.name : undefined
  return (
    <div className="min-w-0 rounded-xl border border-border p-3">
      <p className="mb-2 text-small text-muted-foreground">{title}</p>
      <CategorySelect aria-label={name} looks={looks} none="Leave as it is" value={value} onPick={onPick} />
      {value && (
        <p className="mt-2 text-small">
          <b className="font-semibold">
            {items.length} {items.length === 1 ? 'payment.' : 'payments.'}
          </b>{' '}
          <span className="text-muted-foreground">{changed.length === 0 ? 'None changes' : was ? `${changed.length} ${changed.length === 1 ? 'was' : 'were'} ${was} until now` : `${changed.length} ${changed.length === 1 ? 'changes' : 'change'}`}</span>
        </p>
      )}
    </div>
  )
}

/** Whether the limit fits what the person chose before, and what a rounder one would get wrong. */
export function LimitHint({ items, limit, currency, suggestion, onUse }: { items: TriedTransaction[]; limit: string; currency: string; suggestion: RuleStart['limit']; onUse: (v: string) => void }) {
  // Without a choice of the person's own there is nothing the limit could fit.
  if (!items.some((i) => i.transaction.category_origin === 'user')) return null
  const wrong = items.filter((i) => i.differs).length
  const best = suggestion?.at.currency === currency ? suggestion : null
  const other = best && withCents(best.at.amount) !== withCents(limit)
  return (
    <p className="flex items-start gap-2 text-small" role="status">
      <Lightbulb aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <span className="min-w-0">
        {wrong === 0 ? <>This limit fits what you chose at every payment.</> : <>With this limit {wrong} {wrong === 1 ? 'payment differs' : 'payments differ'} from what you chose. {wrong === 1 ? 'It stays' : 'They stay'} as you set {wrong === 1 ? 'it' : 'them'}.</>}{' '}
        {other && wrong > 0 && (
          <button type="button" className="font-medium text-link underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring" onClick={() => onUse(best.at.amount)}>
            Use <Amount amount={withCents(best.at.amount)} currency={currency} />, which fits
          </button>
        )}
        {best?.rounder && !other && (
          <>
            At <Amount amount={withCents(best.rounder.at.amount)} currency={currency} /> {best.rounder.wrong === 1 ? 'one payment' : best.rounder.wrong + ' payments'} would be sorted differently, such as the one of <Amount amount={withCents(best.rounder.example_amount.amount)} currency={currency} />.
          </>
        )}
      </span>
    </p>
  )
}
