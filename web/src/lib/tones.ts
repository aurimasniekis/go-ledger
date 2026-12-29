// The twelve colours a category or a label can have (ADR-0121), as the API names them. Classes are written out in full
// so that Tailwind sees them. A colour never stands alone: the name is always beside it or read out.
export const TONES = ['slate', 'red', 'orange', 'amber', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'violet', 'pink'] as const
export type ToneName = (typeof TONES)[number]

export interface ToneClasses {
  /** Ink on its own tint: chips and tiles. */
  chip: string
  /** Ink alone, on a card. */
  ink: string
  /** A chart mark. */
  fill: string
}

export const TONE: Record<ToneName, ToneClasses> = {
  slate: { chip: 'bg-tone-slate-bg text-tone-slate', ink: 'text-tone-slate', fill: 'bg-tone-slate-fill' },
  red: { chip: 'bg-tone-red-bg text-tone-red', ink: 'text-tone-red', fill: 'bg-tone-red-fill' },
  orange: { chip: 'bg-tone-orange-bg text-tone-orange', ink: 'text-tone-orange', fill: 'bg-tone-orange-fill' },
  amber: { chip: 'bg-tone-amber-bg text-tone-amber', ink: 'text-tone-amber', fill: 'bg-tone-amber-fill' },
  lime: { chip: 'bg-tone-lime-bg text-tone-lime', ink: 'text-tone-lime', fill: 'bg-tone-lime-fill' },
  green: { chip: 'bg-tone-green-bg text-tone-green', ink: 'text-tone-green', fill: 'bg-tone-green-fill' },
  teal: { chip: 'bg-tone-teal-bg text-tone-teal', ink: 'text-tone-teal', fill: 'bg-tone-teal-fill' },
  cyan: { chip: 'bg-tone-cyan-bg text-tone-cyan', ink: 'text-tone-cyan', fill: 'bg-tone-cyan-fill' },
  blue: { chip: 'bg-tone-blue-bg text-tone-blue', ink: 'text-tone-blue', fill: 'bg-tone-blue-fill' },
  indigo: { chip: 'bg-tone-indigo-bg text-tone-indigo', ink: 'text-tone-indigo', fill: 'bg-tone-indigo-fill' },
  violet: { chip: 'bg-tone-violet-bg text-tone-violet', ink: 'text-tone-violet', fill: 'bg-tone-violet-fill' },
  pink: { chip: 'bg-tone-pink-bg text-tone-pink', ink: 'text-tone-pink', fill: 'bg-tone-pink-fill' },
}

/** The classes of a colour; a name this version does not know looks like slate. */
export const toneOf = (color: string | null | undefined): ToneClasses => TONE[color as ToneName] ?? TONE.slate
