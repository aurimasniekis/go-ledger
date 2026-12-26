// Some Undos stop working because of what the person does next: the server takes back only the latest payment match
// decision, on an occurrence nothing else has changed since (ADR-0045). The request that ends such an Undo says so
// here, and whatever still offers it (a notification) drops it, instead of offering one the server would refuse.

/** Any decision on a payment match ends the Undo of the one before it, also on another commitment. */
export const MATCH_DECISION = 'match-decision'
/** A manual payment or a status set by hand ends the Undo of a match of the same occurrence. */
export const occurrenceChange = (id: string) => 'occurrence:' + id

type Listener = (what: string) => void
const listeners = new Set<Listener>()

/** Told of every change that ends an Undo; returns how to stop listening. */
export function onUndoEnded(fn: Listener): () => void {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** Passes a saved answer through and says that the Undos waiting for `what` are over. */
export function endsUndo<T>(what: string): (saved: T) => T {
  return (saved) => {
    listeners.forEach((fn) => fn(what))
    return saved
  }
}
