import { useAllDefinitions } from '@/features/organisation/api'
import type { Definition } from '@/features/organisation/types'

/** The categories and labels by identifier, with their colours and icons; archived ones too, since old values name them. */
export function useLooks(enabled = true) {
  const cats = useAllDefinitions('category', undefined, enabled)
  const labs = useAllDefinitions('label', undefined, enabled)
  const find = (all: Definition[], id: string | null | undefined) => (id ? all.find((d) => d.id === id) : undefined)
  return {
    categories: cats.items,
    labels: labs.items,
    category: (id: string | null | undefined) => find(cats.items, id),
    label: (id: string | null | undefined) => find(labs.items, id),
    ready: cats.complete && labs.complete,
  }
}
export type Looks = ReturnType<typeof useLooks>
