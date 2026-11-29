// Live blocks of a thread's latest board version: the writer replaces a step, steps, log or
// progress block by id between publishes. Each drawn block subscribes to its own id, so an
// update redraws that block alone, not the board.
import { useSyncExternalStore } from 'react'

// `at` is when the hub wrote the block (0 from a hub that does not say).
type Entry = { text: string; at: number }
type Live = { carrier?: string; v: number; blocks: Map<string, Entry> }
const threads = new Map<string, Live>()
const listeners = new Map<string, Set<() => void>>()
const key = (thread: string, id: string) => `${thread}\0${id}`
const notify = (thread: string, id: string) => { for (const l of listeners.get(key(thread, id)) ?? []) l() }
const time = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0)

// A snapshot's live blocks. Of the same board and version, each block is kept or replaced by
// its time, so a snapshot read before a live update and received after it never puts the older
// block back; a block the snapshot does not have yet stays. Another board or a newer version
// replaces everything held.
export function setLive(thread: string, carrier: string, v: number, blocks: Record<string, string>, times: Record<string, string> = {}) {
  const held = threads.get(thread)
  const same = held && held.v === v && (held.carrier === undefined || held.carrier === carrier)
  if (held && held.v > v && (held.carrier === undefined || held.carrier === carrier)) return
  const next: Live = { carrier, v, blocks: same ? held.blocks : new Map() }
  const changed = new Set(same ? [] : held?.blocks.keys())
  for (const [id, text] of Object.entries(blocks)) {
    const at = time(times[id]), mine = next.blocks.get(id)
    if (mine && mine.at > at) continue
    if (mine?.text !== text) changed.add(id)
    next.blocks.set(id, { text, at })
  }
  threads.set(thread, next)
  for (const id of changed) notify(thread, id)
}

// The thread has no board any more.
export function clearLive(thread: string) {
  const held = threads.get(thread)
  threads.delete(thread)
  for (const id of held?.blocks.keys() ?? []) notify(thread, id)
}

// One block from the event socket. An update for an older version than the one held, or older
// than the block held, is dropped; a newer version starts a fresh set.
export function patchLive(thread: string, v: number, id: string, text: string, updatedAt?: string) {
  const held = threads.get(thread), at = time(updatedAt)
  if (held && held.v > v) return
  if (!held || held.v < v) threads.set(thread, { v, blocks: new Map([[id, { text, at }]]) })
  else if ((held.blocks.get(id)?.at ?? 0) > at) return
  else held.blocks.set(id, { text, at })
  notify(thread, id)
}

export function useLiveBlock(thread: string, v: number, id: string | undefined) {
  return useSyncExternalStore(
    (change) => {
      if (id === undefined) return () => {}
      const k = key(thread, id), set = listeners.get(k) ?? new Set()
      set.add(change); listeners.set(k, set)
      return () => { set.delete(change); if (!set.size) listeners.delete(k) }
    },
    () => (id === undefined ? undefined : threads.get(thread)?.v === v ? threads.get(thread)!.blocks.get(id)?.text : undefined),
  )
}
