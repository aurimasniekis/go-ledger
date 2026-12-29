import { useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { X } from 'lucide-react'
import { useIconsOn } from '@/lib/icons'
import { toneOf } from '@/lib/tones'
import { cn } from '@/lib/utils'

// How a category, a label and a merchant look (ADR-0121). A category is filled and a label is outlined, so that the two are
// never taken for each other. A tile keeps its size while an icon or a logo loads, and shows a letter when none comes.

export interface CategoryLook {
  name: string
  color?: string | null
  /** An Iconify name such as "mdi:basket". */
  icon?: string | null
}
export type LabelLook = CategoryLook
export interface MerchantLook {
  name: string
  /** The logo as Ledger serves it; never another host's address. */
  logo_url?: string | null
}
export type MarkSize = 'sm' | 'md' | 'lg'

const TILE: Record<MarkSize, { box: string; icon: string }> = {
  sm: { box: 'size-6 rounded-lg text-label', icon: 'size-3.5' },
  md: { box: 'size-9 rounded-xl text-small', icon: 'size-4.5' },
  lg: { box: 'size-12 rounded-xl text-heading', icon: 'size-6' },
}

/** The first letter or digit of a name, in upper case. */
export const letterOf = (name: string) => (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase()

/** An Iconify icon by name, or `fallback` while it is not there: no name, icons off, no network. Decorative. */
export function NamedIcon({ name, className, fallback = null }: { name?: string | null; className?: string; fallback?: ReactNode }) {
  const on = useIconsOn()
  if (!on || !name) return fallback
  return <Icon icon={name} aria-hidden className={cn('shrink-0', className)} fallback={fallback} />
}

/** A category's tile: its icon, or its first letter, on its colour. Decorative: the name stands beside it. */
export function CategoryMark({ category, size = 'md', className }: { category: CategoryLook; size?: MarkSize; className?: string }) {
  const t = TILE[size]
  return (
    <span aria-hidden data-mark="category" className={cn('grid shrink-0 place-items-center overflow-hidden font-semibold', t.box, toneOf(category.color).chip, className)}>
      <NamedIcon name={category.icon} className={t.icon} fallback={letterOf(category.name)} />
    </span>
  )
}

/** A category as a filled chip with its icon and name. */
export function CategoryChip({ category, size = 'md', className, children }: { category: CategoryLook; size?: 'sm' | 'md'; className?: string; children?: ReactNode }) {
  return (
    <span
      data-chip
      data-mark="category"
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-chip font-semibold',
        size === 'md' ? 'min-h-7 px-2.5 text-small' : 'min-h-6 px-2 text-label',
        toneOf(category.color).chip,
        className,
      )}
    >
      <NamedIcon name={category.icon} className={size === 'md' ? 'size-4' : 'size-3.5'} fallback={<Dot color={category.color} />} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{category.name}</span>
      {children}
    </span>
  )
}

const Dot = ({ color }: { color?: string | null }) => <span aria-hidden className={cn('size-2 shrink-0 rounded-full', toneOf(color).fill)} />

/** A label's tile: outlined, with its icon or a dot in its colour. Decorative. */
export function LabelMark({ label, className }: { label: LabelLook; className?: string }) {
  return (
    <span aria-hidden data-mark="label" className={cn('grid size-9 shrink-0 place-items-center rounded-xl border border-border bg-surface', className)}>
      <NamedIcon name={label.icon} className={cn('size-4.5', toneOf(label.color).ink)} fallback={<span className={cn('size-2.5 rounded-full', toneOf(label.color).fill)} />} />
    </span>
  )
}

/** A label as an outlined chip; with `onRemove` it has a button that takes it off. */
export function LabelChip({ label, onRemove, disabled, className }: { label: LabelLook; onRemove?: () => void; disabled?: boolean; className?: string }) {
  return (
    <span data-chip data-mark="label" className={cn('inline-flex min-h-6 max-w-full items-center gap-1 rounded-chip border border-border bg-surface px-2 text-xs font-medium text-foreground', className)}>
      <NamedIcon name={label.icon} className={cn('size-3.5', toneOf(label.color).ink)} fallback={<Dot color={label.color} />} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{label.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={'Remove label ' + label.name}
          disabled={disabled}
          onClick={onRemove}
          className="-mr-1.5 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
        >
          <X aria-hidden className="size-3" />
        </button>
      )}
    </span>
  )
}

/** A merchant's tile: its logo, else the category's icon and colour, else its first letter. Decorative. */
export function MerchantMark({ merchant, category, size = 'md', className }: { merchant: MerchantLook; category?: CategoryLook | null; size?: MarkSize; className?: string }) {
  const [broken, setBroken] = useState<string>()
  const url = merchant.logo_url
  if (url && url !== broken) {
    return <img src={url} alt="" data-mark="merchant" onError={() => setBroken(url)} className={cn('shrink-0 bg-surface object-contain', TILE[size].box, className)} />
  }
  return <CategoryMark category={{ name: merchant.name, color: category?.color, icon: category?.icon }} size={size} className={className} />
}
