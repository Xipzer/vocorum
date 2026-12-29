// Where a person can send a message: the channels, threads and DMs they may post in,
// best match first, then the ones they visited last.

import { useMemo } from 'react'
import type { Channel } from './api.ts'
import { parentName } from './guests/frames.ts'
import { dmName, isDm, snowflakeGt, store, THREAD_TYPES, useLasts, useStore } from './store.ts'
import { FITS, recentVisits, score } from './Switcher.tsx'
import { plain } from './text.ts'
import { refusesMessage } from './takes-message.ts'
import { hasNews } from './notify.ts'

export type Destination = { channel: Channel; label: string; parent: string; server: string; dm: boolean; thread: boolean; unread: boolean }

const PRIVATE_THREAD = 12
const writable = (c: Channel) => {
  if (THREAD_TYPES.has(c.type) ? c.thread_metadata?.archived : !(c.type === 0 || c.type === 5 || isDm(c))) return false
  return !refusesMessage(c)
}

/** `threadsBut`: threads alone, to be read and not written to, so archived ones too, without these. */
export function useDestinations(query: string, threadsBut?: string): Destination[] {
  const state = useStore((d) => d.state)
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  return useMemo(() => {
    if (!state) return []
    const guilds = store.guilds()
    const q = query.trim().toLowerCase().replace(/^[#@]/, '')
    const recent = recentVisits()
    const ids = new Set(q.match(/\d{16,20}/g))
    const out: Array<Destination & { rank: number }> = []
    let best = 0
    const rows = (guess: boolean) => {
    out.length = 0
    for (const c of [...state.channels, ...state.threads]) {
      if (threadsBut === undefined ? !writable(c) : !THREAD_TYPES.has(c.type) || c.type === PRIVATE_THREAD || threadsBut.includes(c.id)) continue
      const dm = isDm(c)
      const thread = THREAD_TYPES.has(c.type)
      const label = dm ? dmName(c, state.me.id) : plain(c.name ?? '', () => null, () => null) || 'untitled'
      const above = dm ? undefined : state.channels.find((p) => p.id === c.parent_id && (thread || p.type === 4))
      const parent = above?.name ?? (thread ? parentName(state, c) : null) ?? '', server = dm ? '' : (guilds.find((g) => g.id === c.guild_id)?.name ?? '')
      const s = ids.has(c.id) ? 120 : score({ names: [label], beside: `${parent} ${server}` }, q, guess)
      if (!s) continue
      best = Math.max(best, s)
      const at = recent.indexOf(c.id)
      out.push({ channel: c, label, parent, server, dm, thread, unread: hasNews(state, c), rank: s * 100 + (at >= 0 ? 60 - at : 0) })
    }
    }
    rows(false)
    if (q && best < FITS) rows(true)
    const last = (d: Destination) => lasts[d.channel.id] ?? '0'
    return out.sort((a, b) => b.rank - a.rank || (snowflakeGt(last(a), last(b)) ? -1 : snowflakeGt(last(b), last(a)) ? 1 : 0)).slice(0, 50)
  }, [state, seen, lasts, query, threadsBut])
}
