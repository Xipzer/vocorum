// Channels and categories he moved stand in their new place from the drop, or the press, on. The hub's answer puts them
// there for good, and a refusal back. Each move is where a row ends, so the hub's own word of it in between moves nothing.

import { useMemo, useSyncExternalStore } from 'react'
import type { Channel } from './api.ts'

export type ChannelMove = { id: string; position?: number; parent_id?: string | null }
let held: ReadonlyArray<readonly ChannelMove[]> = []
const watchers = new Set<() => void>()
const change = (to: typeof held) => { held = to; for (const tell of [...watchers]) tell() }

export function arranged(channels: Channel[], moved = held): Channel[] {
  if (!moved.length) return channels
  const to = new Map<string, ChannelMove>()
  for (const { id, ...place } of moved.flat()) to.set(id, { ...to.get(id), id, ...place })
  return channels.map((c) => { const place = to.get(c.id); return place ? { ...c, ...place } : c })
}

export function useArranged(channels: Channel[]): Channel[] {
  const moved = useSyncExternalStore((tell) => (watchers.add(tell), () => void watchers.delete(tell)), () => held)
  return useMemo(() => arranged(channels, moved), [channels, moved])
}

/** Shows these moves until the returned function is called: the hub has answered. */
export function holdMoves(moves: readonly ChannelMove[]): () => void {
  change([...held, moves])
  return () => { if (held.includes(moves)) change(held.filter((m) => m !== moves)) }
}
