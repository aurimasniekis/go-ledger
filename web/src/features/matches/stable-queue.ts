import type { ManualPayment } from '@/features/month/types'
import type { Subject } from './match-card'
import type { PaymentMatch } from './types'

// The review queue keeps every card in its place (ADR-0101, point 12): a decided card never gives way to the next one,
// so the second press of a double press, at any speed, cannot decide another match. This module is the pure part.

/** A decision saved from this view. A list entry at `version` or older is the copy from before it. */
export interface Decision {
  version: number
  /** 'corrected' changes the amount only: the suggestion stays open. */
  kind: 'confirmed' | 'rejected' | 'corrected'
  /** The server's copy, where the save returned one (not for "Reject both"). */
  saved?: PaymentMatch
  subject?: Subject
  /** Set by "This is the payment I recorded". */
  replaced?: ManualPayment[]
}

export type Decisions = Readonly<Record<string, Decision>>

export interface Slot {
  key: string
  /** A confirmed match that lost its bank transaction; otherwise the suggestions of one occurrence. */
  lost: boolean
  ids: string[]
  /** The open suggestions; on a decided or gone card, the ones it last showed. */
  matches: PaymentMatch[]
  /** 'gone': no longer waiting, and not because of a decision made on this view. */
  status: 'open' | 'decided' | 'gone'
}

/**
 * The next cards from the previous ones and the server's lists. A card never moves or leaves: it becomes decided or
 * gone in place. Whatever no card holds yet (a new suggestion, the next page, the other transactions of a confirmed
 * occurrence) gets a new card at the end.
 */
export function arrange(prev: readonly Slot[], lost: readonly PaymentMatch[], open: readonly PaymentMatch[], decisions: Decisions): Slot[] {
  const isLive = (m: PaymentMatch) => {
    const d = decisions[m.id]
    return !d || d.kind === 'corrected' || m.version > d.version
  }
  const lists = [new Map(lost.filter(isLive).map((m) => [m.id, m])), new Map(open.filter(isLive).map((m) => [m.id, m]))]
  const claimed = [new Set<string>(), new Set<string>()]
  const out: Slot[] = prev.map((slot) => {
    const i = slot.lost ? 0 : 1
    const live = lists[i]!
    const confirmed = slot.ids.find((id) => decisions[id]?.kind === 'confirmed' && !live.has(id))
    // A confirmed card holds that match only: its competitors must not become decidable in the same place.
    const ids = confirmed ? [confirmed] : slot.ids
    for (const id of ids) claimed[i]!.add(id)
    const found = confirmed ? [] : ids.flatMap((id) => live.get(id) ?? [])
    const decided = ids.some((id) => !!decisions[id] && !live.has(id))
    const status = found.length > 0 ? 'open' : decided ? 'decided' : 'gone'
    let matches = found.length > 0 ? found : slot.matches
    if (confirmed) {
      // The copy the card showed; the saved one when the list dropped it first.
      const shown = slot.matches.filter((m) => m.id === confirmed)
      matches = shown.length > 0 ? shown : [decisions[confirmed]!.saved!]
    }
    return { ...slot, ids, matches, status }
  })
  lists.forEach((live, i) => {
    const groups = new Map<string, PaymentMatch[]>()
    for (const m of live.values()) {
      if (claimed[i]!.has(m.id)) continue
      const by = i === 0 ? m.id : m.occurrence_id
      groups.set(by, [...(groups.get(by) ?? []), m])
    }
    for (const [by, matches] of groups) {
      let key = (i === 0 ? 'lost-' : 'occ-') + by
      while (out.some((s) => s.key === key)) key += '+'
      out.push({ key, lost: i === 0, ids: matches.map((m) => m.id), matches, status: 'open' })
    }
  })
  return out
}

/** Same cards, same content (the query cache keeps the identity of an unchanged match). */
export function sameSlots(a: readonly Slot[], b: readonly Slot[]): boolean {
  return (
    a.length === b.length &&
    a.every((s, i) => {
      const t = b[i]!
      return s.key === t.key && s.status === t.status && s.ids.join() === t.ids.join() && s.matches.length === t.matches.length && s.matches.every((m, j) => m === t.matches[j])
    })
  )
}

/** A card of a list whose entries are decided one by one (model suggestions): the same rule, one entry per card. */
export interface Place<T> {
  id: string
  item: T
  /** No longer in the list, and not because of a decision made on this view. */
  gone: boolean
}

/** As `arrange`: a card never moves or leaves, and whatever no card holds yet gets one at the end. */
export function keepPlaces<T extends { id: string; version: number }>(prev: readonly Place<T>[], list: readonly T[], saved: Readonly<Record<string, T>>): Place<T>[] {
  const live = new Map(list.map((x) => [x.id, x]))
  const out = prev.map(({ id, item }): Place<T> => {
    const listed = live.get(id)
    live.delete(id)
    const answer = saved[id]
    // The server's answer to the decision stands until the list has caught up with it.
    if (answer && (!listed || listed.version < answer.version)) return { id, item: answer, gone: false }
    return { id, item: listed ?? item, gone: !listed }
  })
  for (const item of live.values()) out.push({ id: item.id, item: saved[item.id] ?? item, gone: false })
  return out
}
