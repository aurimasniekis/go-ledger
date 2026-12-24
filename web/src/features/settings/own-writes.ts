import { useQuery, type QueryClient } from '@tanstack/react-query'

// The settings page's own secret writes, by the version each one named. A secret's Sheet can be closed, and the page
// left, before the answer: the page that is there then must not take the version the write made for somebody else's
// change (ADR-0116). Kept with the cached data, so signing out drops it.

export interface OwnWrite {
  version: number
  member: string
  /** What the group said about that secret when the write was sent, to see later whether it was written since. */
  before: string
  /** 'out': no answer yet. 'saved': answered as saved. 'lost': the answer was lost, so it may be saved. A refused write is taken off. */
  state: 'out' | 'saved' | 'lost'
}

const key = (group: string) => ['own-secret-writes', group] as const

export function useOwnWrites(group: string): readonly OwnWrite[] {
  return useQuery<OwnWrite[]>({ queryKey: key(group), queryFn: () => [], initialData: [], enabled: false }).data
}

/** Notes a write as it goes to the network. Say what became of it with the function returned. */
export function noteOwnWrite(client: QueryClient, group: string, version: number, member: string, before: string) {
  let write: OwnWrite = { version, member, before, state: 'out' }
  client.setQueryData<OwnWrite[]>(key(group), (all = []) => [...all, write])
  return (outcome: 'saved' | 'lost' | 'refused') => {
    const was = write
    write = { ...was, state: outcome === 'saved' ? 'saved' : 'lost' }
    // Nothing is put into a cache that signing out has emptied.
    client.setQueryData<OwnWrite[]>(key(group), (all) => all?.flatMap((w) => (w !== was ? [w] : outcome === 'refused' ? [] : [write])))
  }
}

/** Whether every version from `from` up to `to` was made by such writes: 'out' while one of them has no answer. */
export function ownSteps(writes: readonly OwnWrite[], from: number, to: number): { state: 'out' | 'done'; members: string[] } | undefined {
  if (to <= from) return undefined
  const steps: OwnWrite[] = []
  for (let v = from; v < to; v++) {
    const at = writes.filter((w) => w.version === v)
    if (at.length === 0) return undefined
    steps.push(...at)
  }
  return { state: steps.some((w) => w.state === 'out') ? 'out' : 'done', members: steps.map((w) => w.member) }
}
