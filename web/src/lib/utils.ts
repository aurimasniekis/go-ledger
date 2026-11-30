import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The type scale's named sizes (index.css @theme): without this, tailwind-merge reads text-small or text-label as a
// colour and drops it when a text colour such as text-muted-foreground follows.
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ['hero', 'hero-sm', 'tile', 'tile-sm', 'stat', 'page', 'page-sm', 'heading', 'small', 'label'] },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
