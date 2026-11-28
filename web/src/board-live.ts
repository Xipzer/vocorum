// Live blocks of a thread's latest board version: the writer replaces a step, steps, log or
// progress block by id between publishes. Each drawn block subscribes to its own id, so an
// update redraws that block alone, not the board.
import { useSyncExternalStore } from 'react'

type Live = { v: number; blocks: Map<string, string> }
const threads = new Map<string, Live>()
const listeners = new Map<string, Set<() => void>>()
const key = (thread: string, id: string) => `${thread}\0${id}`
const notify = (thread: string, id: string) => { for (const l of listeners.get(key(thread, id)) ?? []) l() }

// A snapshot's live blocks replace what this device held for the thread.
export function setLive(thread: string, v: number, blocks: Record<string, string>) {
  const before = threads.get(thread)
  threads.set(thread, { v, blocks: new Map(Object.entries(blocks)) })
  for (const id of new Set([...(before?.blocks.keys() ?? []), ...Object.keys(blocks)])) notify(thread, id)
}

// One block from the event socket. An update for an older version than the one held is dropped;
// a newer version starts a fresh set.
export function patchLive(thread: string, v: number, id: string, text: string) {
  const held = threads.get(thread)
  if (held && held.v > v) return
  if (!held || held.v < v) threads.set(thread, { v, blocks: new Map([[id, text]]) })
  else held.blocks.set(id, text)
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
    () => (id === undefined ? undefined : threads.get(thread)?.v === v ? threads.get(thread)!.blocks.get(id) : undefined),
  )
}
