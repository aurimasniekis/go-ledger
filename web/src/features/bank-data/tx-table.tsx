import { Fragment, memo, useCallback, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronDown, CircleHelp, Hourglass, PenLine, Plus, Shapes, Sparkles, Workflow, type LucideIcon } from 'lucide-react'
import { Card } from '@/components/card'
import { DateText, TextWithAmounts } from '@/components/formatted'
import { CategoryChip, LabelChip } from '@/components/marks'
import { Money } from '@/components/money'
import { useGhost } from '@/lib/ghost'
import { cn } from '@/lib/utils'
import { RowAnswers } from '@/features/assistant/question'
import { accountTitle } from './accounts-page'
import type { EditField, Editing } from './tx-editor'
import { TxMark } from './tx-mark'
import { bookingLabel } from './transaction-panel'
import { byDay, dayName, orderWords, payee, sortedBy, type SortedBy } from './transactions-model'
import type { BankAccountEntry, BankTransaction, TxSearch } from './types'

/** Opens the editor of one value beside the button that was pressed. */
export type OpenEditor = (e: Editing) => void

export interface ListProps {
  items: BankTransaction[]
  accounts: Map<string, BankAccountEntry>
  search: TxSearch
  /** Today in the reporting timezone, for "Today" and "Yesterday". */
  today?: string
  /** What is being edited now, so that its button shows it. */
  editing: Editing | null
  /** Left out where the person may not change anything. */
  edit?: OpenEditor
}

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

const BY: Record<Exclude<SortedBy, null>, { icon: LucideIcon; text: string }> = {
  user: { icon: PenLine, text: 'You' },
  rule: { icon: Workflow, text: 'Your rule' },
  model: { icon: Sparkles, text: 'Assistant' },
  asked: { icon: CircleHelp, text: 'Asks you' },
  waiting: { icon: Hourglass, text: 'Waiting' },
}

/** The quiet second line: what is special about the payment, where it was, its account. */
function Meta({ t, items, account, date, className }: { t: BankTransaction; items: BankTransaction[]; account?: ReactNode; date?: boolean; className?: string }) {
  const { branch, fee_of } = t.presentation
  const parts: ReactNode[] = []
  if (date) parts.push(<DateText value={t.date} />)
  if (t.booking_status !== 'booked') parts.push(<span className="font-semibold text-status-stale group-aria-selected/row:text-secondary-foreground">{bookingLabel(t)}</span>)
  if (fee_of?.id) {
    const of = items.find((x) => x.id === fee_of.id)
    parts.push(of ? 'Fee of ' + payee(of) : 'Fee of another payment')
  }
  const link = t.matches?.find((m) => m.state === t.match_state)
  if (t.match_state === 'suggested') parts.push(<span className="font-semibold text-status-upcoming group-aria-selected/row:text-secondary-foreground">Review: {link?.commitment_name ?? 'payment match'}?</span>)
  if (t.match_state === 'confirmed') parts.push('Paid ' + (link?.commitment_name ?? 'a commitment'))
  if (t.transfer_mark?.mark === 'own_transfer' || t.own_transfer_left_out) parts.push('Own transfer')
  else if (t.possible_own_transfer && t.transfer_mark?.mark !== 'not_own_transfer') parts.push('Possible own transfer?')
  if (branch) parts.push(branch.value)
  if (!t.freshness.reported) parts.push('No longer reported')
  const all = parts.map((p, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      {p}
    </Fragment>
  ))
  return (
    <span className={cn('block text-xs text-muted-foreground', className)}>
      {all}
      {account && (parts.length > 0 ? <span className="@min-[68rem]:hidden"> · {account}</span> : <span className="@min-[68rem]:hidden">{account}</span>)}
    </span>
  )
}

/** The button that opens an editor from a list; it does not select the row it is in. */
function EditButton({ t, field, name, editing, edit, tabIndex, className, children }: { t: BankTransaction; field: EditField; name: string; editing: Editing | null; edit: OpenEditor; tabIndex?: number; className?: string; children: ReactNode }) {
  const open = editing?.id === t.id && editing.field === field
  return (
    <button
      type="button"
      aria-label={name}
      aria-haspopup="dialog"
      aria-expanded={open}
      tabIndex={tabIndex}
      data-edit={field}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation()
        edit({ id: t.id, field, from: e.currentTarget })
      }}
      className={cn('max-w-full rounded-chip text-left', FOCUS, open && 'outline-2 outline-offset-2 outline-ring', className)}
    >
      {children}
    </button>
  )
}

const DASHED = 'inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-chip border border-dashed px-2.5 text-small font-medium [overflow-wrap:anywhere]'

function CategoryCell({ t, editing, edit, tabIndex }: { t: BankTransaction } & Pick<ListProps, 'editing' | 'edit'> & { tabIndex?: number }) {
  const { category, question } = t.presentation
  const ghost = useGhost()
  const by = sortedBy(t.presentation)
  if (t.category_redacted) return <span className="text-label text-muted-foreground">Hidden for your role</span>
  const open = editing?.id === t.id && editing.field === 'category'
  const chip = category ? (
    <CategoryChip category={category}>{open && <ChevronDown aria-hidden className="size-3.5 shrink-0" />}</CategoryChip>
  ) : by === 'asked' ? (
    <span data-chip className={cn(DASHED, 'border-status-upcoming text-status-upcoming group-aria-selected/row:border-secondary-foreground group-aria-selected/row:text-secondary-foreground')}>
      <CircleHelp aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{question ? <TextWithAmounts text={question.text} every /> : 'Asks you'}</span>
    </span>
  ) : by === 'waiting' ? (
    <span data-chip className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-chip bg-muted px-2.5 text-label font-semibold text-muted-foreground">
      <Hourglass aria-hidden className="size-3.5 shrink-0" />
      Waiting for the assistant
    </span>
  ) : (
    <span data-chip className={cn(DASHED, 'border-border-control text-muted-foreground')}>
      <Shapes aria-hidden className="size-3.5 shrink-0" />
      {edit ? 'Choose a category' : 'No category'}
    </span>
  )
  const answers = by === 'asked' && <RowAnswers t={t} tabIndex={tabIndex} />
  if (!edit)
    return (
      <>
        {chip}
        {answers}
      </>
    )
  return (
    <>
      <EditButton t={t} field="category" editing={editing} edit={edit} tabIndex={tabIndex} name={(category ? `Change category: ${category.name}` : by === 'asked' ? ((!ghost && question?.text) || 'Asks you.') + ' Choose a category' : by === 'waiting' ? 'Waiting for the assistant. Choose a category' : 'Choose a category') + ' of ' + payee(t)} className="inline-flex">
        {chip}
      </EditButton>
      {answers}
    </>
  )
}

/** At most two labels, then how many more. */
const LABELS_SHOWN = 2

function Labels({ t, editing, edit, tabIndex }: { t: BankTransaction } & Pick<ListProps, 'editing' | 'edit'> & { tabIndex?: number }) {
  const { labels } = t.presentation
  const rest = labels.slice(LABELS_SHOWN).map((l) => l.name).join(', ')
  if (labels.length === 0)
    return edit ? (
      <EditButton
        t={t}
        field="labels"
        editing={editing}
        edit={edit}
        tabIndex={tabIndex}
        name={'Add a label to ' + payee(t)}
        className="grid size-6 place-items-center rounded-full border border-dashed border-border-control text-muted-foreground hover:text-foreground"
      >
        <Plus aria-hidden className="size-3.5" />
      </EditButton>
    ) : null
  const chips = (
    <>
      {/* The spaces take no room: they part the names in the button's text. */}
      {labels.slice(0, LABELS_SHOWN).map((l) => (
        <Fragment key={l.id}>
          <LabelChip label={l} />{' '}
        </Fragment>
      ))}
      {rest && (
        <span title={rest} className="inline-flex min-h-6 items-center rounded-chip border border-border bg-surface px-2 text-xs font-medium">
          <span aria-hidden>+{labels.length - LABELS_SHOWN}</span>
          <span className="sr-only">and {rest}</span>
        </span>
      )}
    </>
  )
  if (!edit) return chips
  return (
    <EditButton t={t} field="labels" editing={editing} edit={edit} tabIndex={tabIndex}
      // As it reads on the screen, so that speech input finds it (WCAG 2.5.3).
      name={'Change labels: ' + labels.slice(0, LABELS_SHOWN).map((l) => l.name).join(' ') + (rest && ` +${labels.length - LABELS_SHOWN}, ` + rest) + ' of ' + payee(t)}
      className="flex flex-wrap items-center gap-1.5"
    >
      {chips}
    </EditButton>
  )
}

// Shown with the pointer or the keyboard focus on the row (the chosen one has its panel); always where nothing can hover.
const ON_ROW = 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100'

const TH = 'py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'
const STACKED_HEAD = '@max-[50rem]:sr-only'

function AmountHeader({ dir, onClick }: { dir: 'ascending' | 'descending' | 'none'; onClick: () => void }) {
  const Icon = dir === 'ascending' ? ArrowUp : dir === 'descending' ? ArrowDown : ArrowDownUp
  return (
    <th scope="col" aria-sort={dir} className={cn(TH, 'pr-5 pl-2 text-right @max-[50rem]:pr-4')}>
      <button type="button" onClick={onClick} className={cn('-mx-1 ml-auto flex items-center gap-1 rounded-sm px-1 uppercase hover:text-foreground', FOCUS)}>
        Amount
        <Icon aria-hidden className="size-3.5" />
      </button>
    </th>
  )
}

/** The characters of a signed amount's figure: the sign, the digits with their group separators, and the fraction. */
function signedLength(amount: string) {
  const [whole, fraction] = amount.trim().replace(/^[-+]/, '').split('.')
  return 1 + whole!.length + Math.floor((whole!.length - 1) / 3) + (fraction === undefined ? 0 : 1 + fraction.length)
}

const TxRow = memo(function TxRow({ t, ruled, last, on, tab, account, search, byAmount, feeOf, editing, edit, press, keys }: { t: BankTransaction; ruled: boolean; last: boolean; on: boolean; tab: number; account?: BankAccountEntry; search: TxSearch; byAmount: boolean; feeOf?: BankTransaction; editing: Editing | null; edit?: OpenEditor; press: (id: string) => void; keys: (e: KeyboardEvent<HTMLTableRowElement>, id: string) => void }) {
  useGhost()
  const items = feeOf ? [feeOf] : []
    const by = sortedBy(t.presentation)
    const By = by && BY[by]
    const quiet = on ? 'text-secondary-foreground' : 'text-muted-foreground'
    return (
      <tr
        tabIndex={tab}
        aria-selected={on}
        data-transaction-id={t.id}
        data-booking-status={t.booking_status}
        onClick={() => press(t.id)}
        onKeyDown={(e) => keys(e, t.id)}
        className={cn(
          // No outline-none here: it sets the outline style that outline-2 reads, so no ring would be drawn.
          'group/row h-13 cursor-pointer align-middle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
          '@max-[50rem]:flex @max-[50rem]:h-auto @max-[50rem]:flex-wrap @max-[50rem]:items-center @max-[50rem]:gap-y-1.5 @max-[50rem]:px-4 @max-[50rem]:py-2.5',
          // The day's heading belongs to its first row.
          ruled && 'border-t border-border',
          on ? SELECTED_ROW : 'hover:bg-muted/60',
          // The last row lies in the card's rounded corners, which would cut its focus ring.
          last && 'rounded-b-[calc(var(--radius-card)-1px)]',
        )}
      >
        <td className="py-2 pr-2 pl-5 @max-[50rem]:min-w-0 @max-[50rem]:basis-[calc(100%-9rem)] @max-[50rem]:p-0 @max-[50rem]:pr-3 @max-[22rem]:basis-full">
          {/* The box the hidden button is placed in; not the cell, which would then be drawn over the row's focus ring. */}
          <span className="relative flex min-w-0 items-center gap-3">
            <TxMark t={t} className="@max-[22rem]:hidden" />
            <span className="min-w-0 flex-1 @max-[22rem]:pr-7">
              <span className="block leading-5">
                <Link
                  to="/transactions/$id"
                  params={{ id: t.id }}
                  search={search}
                  replace
                  resetScroll={false}
                  tabIndex={-1}
                  data-payee
                  className={cn('min-w-0 text-sm font-semibold [overflow-wrap:anywhere] hover:underline', (t.bank_text_redacted || by === 'waiting') && 'font-medium text-muted-foreground')}
                >
                  {payee(t)}
                </Link>
              </span>
              <Meta t={t} items={items} date={byAmount} account={account ? accountTitle(account) : 'Unknown account'} className={cn('@min-[50rem]:truncate', quiet, !!edit && !t.presentation.redacted && 'group-focus-within/row:pr-7 group-hover/row:pr-7')} />
            </span>
            {/* Over the cell's end, so that a hidden button takes no room from the title. */}
            {edit && !t.presentation.redacted && (
              <EditButton
                t={t}
                field="title"
                editing={editing}
                edit={edit}
                tabIndex={tab}
                name={'Change the title and merchant of ' + payee(t)}
                className={cn('absolute top-1/2 right-0 grid size-6 -translate-y-1/2 place-items-center rounded-md border border-border bg-surface text-muted-foreground hover:text-foreground', ON_ROW)}
              >
                <PenLine aria-hidden className="size-3.5" />
              </EditButton>
            )}
          </span>
        </td>
        <td colSpan={by === 'asked' ? 2 : undefined} className="py-2 pr-4 @max-[50rem]:order-3 @max-[50rem]:p-0 @max-[50rem]:pr-1.5 @max-[50rem]:pl-12 @max-[22rem]:pl-0">
          {by === 'asked' ? (
            // The question and its answers take the room of both columns, so that the row stays low.
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
              <CategoryCell t={t} editing={editing} edit={edit} tabIndex={tab} />
              <Labels t={t} editing={editing} edit={edit} tabIndex={tab} />
            </span>
          ) : (
            <CategoryCell t={t} editing={editing} edit={edit} tabIndex={tab} />
          )}
        </td>
        {by !== 'asked' && (
          <td className="py-2 pr-4 @max-[50rem]:order-4 @max-[50rem]:min-w-0 @max-[50rem]:p-0">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Labels t={t} editing={editing} edit={edit} tabIndex={tab} />
            </span>
          </td>
        )}
        <td className={cn('hidden py-2 pr-4 text-small [overflow-wrap:anywhere] @min-[68rem]:table-cell', quiet)}>{account ? accountTitle(account) : 'Unknown account'}</td>
        <td className={cn('hidden py-2 pr-4 text-small @min-[68rem]:table-cell', quiet)}>
          {By ? (
            <span className="flex items-center gap-1.5">
              <By.icon aria-hidden className="size-3.5 shrink-0" />
              {By.text}
            </span>
          ) : (
            <span aria-label="Not sorted">—</span>
          )}
        </td>
        <td className="py-2 pr-5 pl-2 text-right @max-[50rem]:order-2 @max-[50rem]:w-36 @max-[50rem]:p-0 @max-[22rem]:order-1 @max-[22rem]:w-full @max-[22rem]:text-left">
          <Money amount={t.amount.amount} currency={t.amount.currency} signed direction wrapCode alignEnd className="block text-sm @min-[22rem]:whitespace-nowrap" />
        </td>
      </tr>
    )
})

/**
 * The desktop list (mocks 1a to 1c): what it was, its category and labels, and the amount, under a heading for each day.
 * A row is chosen with a press or ↑ ↓ Home End, and Enter goes to the panel. One row is in the tab order (the chosen
 * one, else the first), with its own buttons after it, so that each value is changed from the row by keyboard too.
 *
 * The columns follow the list's own width: from 68rem also the account and who sorted it; below 50rem (beside the panel on
 * a small laptop, or with large text) a row is a block with the category and labels under the title.
 */
export function TxTable({ items, accounts, search, today, editing, edit, selected, select, open, setOrder, table }: ListProps & { selected?: string; select: (id: string) => void; open: (id: string) => void; setOrder: (o: TxSearch['order']) => void; table: RefObject<HTMLTableElement | null> }) {
  // The amount column holds the longest amount whole. In Ghost mode every amount is the same dots, so the column must not
  // follow the figures behind them.
  const longest = useGhost() ? 0 : Math.max(...items.map((t) => signedLength(t.amount.amount)))
  const amountWidth = Math.max(8.5, longest * 0.55 + 3.75) + 'rem'
  const tabbable = selected && items.some((t) => t.id === selected) ? selected : items[0]?.id
  const byAmount = search.order === 'amount_asc' || search.order === 'amount_desc'
  const move = (e: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    const i = items.findIndex((t) => t.id === id)
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null
    if (to !== null) {
      e.preventDefault()
      const t = items[Math.max(0, Math.min(items.length - 1, to))]!
      select(t.id)
      table.current?.querySelector<HTMLElement>('tr[data-transaction-id="' + t.id + '"]')?.focus()
    } else if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault()
      open(id)
    }
  }
  const now = useRef({ move, select })
  useLayoutEffect(() => { now.current = { move, select } })
  const press = useCallback((id: string) => now.current.select(id), [])
  const keys = useCallback((e: KeyboardEvent<HTMLTableRowElement>, id: string) => now.current.move(e, id), [])
  const last = items.at(-1)?.id
  const row = (t: BankTransaction, i: number) => (
    <TxRow key={t.id} t={t} ruled={byAmount || i > 0} last={t.id === last} on={t.id === selected} tab={t.id === tabbable ? 0 : -1} account={accounts.get(t.account_id)} search={search} byAmount={byAmount}
      feeOf={t.presentation.fee_of?.id ? items.find((x) => x.id === t.presentation.fee_of!.id) : undefined} editing={editing?.id === t.id ? editing : null} edit={edit} press={press} keys={keys} />
  )
  return (
    <Card className="overflow-hidden">
      <table ref={table} className="w-full table-fixed text-left @max-[50rem]:block">
        <caption className="sr-only">Bank transactions, {orderWords(search)}. Select a row to see its details beside the list.</caption>
        <colgroup className="@max-[50rem]:hidden">
          <col />
          <col className="w-[11.75rem]" />
          <col className="w-[15.5rem] @min-[68rem]:w-[25%]" />
          <col className="hidden w-32 @min-[68rem]:table-column" />
          <col className="hidden w-32 @min-[68rem]:table-column" />
          <col style={{ width: amountWidth }} />
        </colgroup>
        <thead className="@max-[50rem]:block">
          <tr className="@max-[50rem]:flex @max-[50rem]:justify-end">
            <th scope="col" className={cn(TH, 'pl-5', STACKED_HEAD)}>
              What it was
            </th>
            <th scope="col" className={cn(TH, STACKED_HEAD)}>
              Category
            </th>
            <th scope="col" className={cn(TH, STACKED_HEAD)}>
              Labels
            </th>
            <th scope="col" className={cn(TH, 'hidden @min-[68rem]:table-cell')}>
              Account
            </th>
            <th scope="col" className={cn(TH, 'hidden @min-[68rem]:table-cell')}>
              Sorted by
            </th>
            <AmountHeader dir={search.order === 'amount_asc' ? 'ascending' : search.order === 'amount_desc' ? 'descending' : 'none'} onClick={() => setOrder(search.order === 'amount_desc' ? 'amount_asc' : 'amount_desc')} />
          </tr>
        </thead>
        {byAmount ? (
          <tbody className="@max-[50rem]:block">{items.map(row)}</tbody>
        ) : (
          byDay(items).map((d) => (
            <tbody key={d.date} className="@max-[50rem]:block">
              <tr className="border-t border-border @max-[50rem]:block">
                <th scope="rowgroup" colSpan={4} className="px-5 pt-3 pb-1 text-xs font-normal @max-[50rem]:block @max-[50rem]:px-4">
                  <Day date={d.date} today={today} />
                </th>
              </tr>
              {d.items.map(row)}
            </tbody>
          ))
        )}
      </table>
    </Card>
  )
}

const Day = ({ date, today }: { date: string; today?: string }) => (
  <>
    <span className="mr-1 font-semibold">{dayName(date, today)}</span>{' '}
    <DateText value={date} className="text-muted-foreground tabular-nums" />
  </>
)

// The selected row's tint and 4 px bar: on the first cell in the table, on the whole row where it is stacked. With the
// keyboard focus the bar is 6 px, so that it still shows inside the 2 px ring.
const SELECTED_ROW = cn(
  'bg-secondary',
  '@min-[50rem]:[&>td:first-child]:shadow-[inset_4px_0_0_var(--color-primary)] @min-[50rem]:focus-visible:[&>td:first-child]:shadow-[inset_6px_0_0_var(--color-primary)]',
  '@max-[50rem]:shadow-[inset_4px_0_0_var(--color-primary)] @max-[50rem]:focus-visible:shadow-[inset_6px_0_0_var(--color-primary)]',
  // Forced colours drop the tint and the shadow, so the bar is a border there.
  '@min-[50rem]:forced-colors:[&>td:first-child]:border-l-4 @min-[50rem]:forced-colors:[&>td:first-child]:border-l-[Highlight]',
  '@max-[50rem]:forced-colors:border-l-4 @max-[50rem]:forced-colors:border-l-[Highlight]',
)

// The last row's focus ring follows the card's rounded corners.
const LAST_IN_FEED = '[&_[data-payee]]:after:rounded-b-[calc(var(--radius-card)-1px)]'

/** The phone's list: the same rows under each day; a tap opens the transaction, a tap on the category changes it here. */
export function TxFeed({ items, accounts, search, today, editing, edit, list, onOpen }: ListProps & { list: RefObject<HTMLDivElement | null>; onOpen: () => void }) {
  const byAmount = search.order === 'amount_asc' || search.order === 'amount_desc'
  useGhost() // the payee hides its amounts in Ghost mode
  const row = (t: BankTransaction) => {
    const account = accounts.get(t.account_id)
    return (
      // A size container: narrower than 17rem (a phone at 200 % text) the tile goes and the amount moves under the title,
      // so that nothing is cut (WCAG 1.4.4, 1.4.10).
      <li key={t.id} data-transaction-id={t.id} className={cn('@container relative border-t border-border first:border-t-0', t.id === items.at(-1)?.id && LAST_IN_FEED)}>
        <div className="flex items-start gap-3 px-4 py-2.5">
          <TxMark t={t} className="size-10 @max-[17rem]:hidden" />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-x-3 @max-[17rem]:flex-wrap">
              <Link
                to="/transactions/$id"
                params={{ id: t.id }}
                search={search}
                onClick={onOpen}
                data-payee
                // The whole row is the link's; the category button lies above it.
                className={cn(
                  'min-w-0 text-sm font-semibold [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:outline-transparent focus-visible:after:rounded-xl focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring',
                  (t.bank_text_redacted || sortedBy(t.presentation) === 'waiting') && 'font-medium text-muted-foreground',
                )}
              >
                {payee(t)}
              </Link>
              <Money amount={t.amount.amount} currency={t.amount.currency} signed direction wrapCode className="max-w-full text-sm @min-[17rem]:shrink-0 @min-[17rem]:whitespace-nowrap" />
            </div>
            <Meta t={t} items={items} date={byAmount} account={account ? accountTitle(account) : 'Unknown account'} />
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="relative z-10 inline-flex max-w-full flex-col items-start gap-1">
                <CategoryCell t={t} editing={editing} edit={edit} />
              </span>
              <Labels t={t} editing={editing} />
            </div>
          </div>
        </div>
      </li>
    )
  }
  return (
    <Card className="overflow-hidden" data-testid="tx-feed">
      <div ref={list}>
        {byAmount ? (
          <ul>{items.map(row)}</ul>
        ) : (
          byDay(items).map((d) => (
            <section key={d.date} aria-label={dayName(d.date, today) + ' ' + d.date} className="border-t border-border first:border-t-0">
              <h2 className="px-4 pt-3 pb-0.5 text-xs">
                <Day date={d.date} today={today} />
              </h2>
              <ul>{d.items.map(row)}</ul>
            </section>
          ))
        )}
      </div>
    </Card>
  )
}
