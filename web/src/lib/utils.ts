import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The type scale's named sizes (index.css @theme): without this, tailwind-merge reads text-small or text-label as a
// colour and drops it when a text colour such as text-muted-foreground follows. Without the named radii it keeps both
// rounded-md and rounded-card, and the first one wins (a loading block of a whole card had a control's corners).
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ['hero', 'hero-sm', 'tile', 'tile-sm', 'stat', 'page', 'page-sm', 'heading', 'small', 'label'], radius: ['card', 'chip'] },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
