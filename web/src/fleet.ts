// The machines and what their agents do, as Agents and Machines begin with them: the hub's own answer, else what this
// device read last, else nothing yet. "No machines", "No agents running" is said only of an answer.

import { useMemo } from 'react'
import type { MachineSummary, SessionSummary } from './api.ts'
import { lastRead } from './last-read.ts'
import { readable, sameButCounts, store, useStore } from './store.ts'

const machinesRead = lastRead<MachineSummary[]>('machines', () => (store.data.sessionsRead ? store.data.machines : undefined), true)
const sessionsNow = () => (store.data.sessionsRead ? Object.fromEntries(Object.entries(store.data.sessions).filter(([, s]) => s.state !== 'idle')) : undefined)
const sessionsRead = lastRead<Record<string, SessionSummary>>('sessions', sessionsNow, true)
// While who may see what is asked again, an open list stands as it was a moment ago, not as the app was last put away.
// Only the sessions, which go one by one with the hub's word (useMayRead): a machine's counts tell of all its chats.
store.onEmptying(() => { const now = sessionsNow(); if (now) sessionsRead.set(now) })

const NONE: Record<string, SessionSummary> = {}
/** Those of chats he may read by the hub's word. While there is none they stay as they were; while it is asked again its
 *  last word stands, or what it took away would be back until the answer. */
function useMayRead(kept: Record<string, SessionSummary> | undefined) {
  const chats = useStore((d) => (d.keptAt === undefined ? d.state : null), sameButCounts)
  return useMemo(() => kept && chats ? Object.fromEntries(Object.entries(kept).filter(([id]) => readable(store.channel(id)))) : kept, [kept, chats])
}
type Read = 'now' | 'earlier' | 'not yet'

/** The sessions of a list, and how far they are the hub's answer. */
export function useSessionsRead(): { sessions: Record<string, SessionSummary>; read: Read } {
  const now = useStore((d) => d.sessionsRead)
  const sessions = useStore((d) => d.sessions)
  const kept = useMayRead(now ? undefined : sessionsRead.get()?.value)
  if (now) return { sessions, read: 'now' }
  return { sessions: kept ?? NONE, read: kept ? 'earlier' : 'not yet' }
}

/** The agents and what the machines do could not be read; it is asked again by itself, and by `readFleetAgain`. */
export const useFleetFailed = () => useStore((d) => !d.sessionsRead && d.sessionsFailed === true && d.online)
export const readFleetAgain = () => void store.loadOverview()

/** The machines; not read yet, those the app's own start named, without what they do. */
export function useFleet(): { machines: MachineSummary[]; read: Read } {
  const now = useStore((d) => d.sessionsRead)
  const machines = useStore((d) => d.machines)
  const names = useStore((d) => d.state?.machines)
  if (now || machines.length) return { machines, read: 'now' }
  const kept = machinesRead.get()?.value.filter((m) => !names || names.includes(m.name))
  if (kept) return { machines: kept, read: 'earlier' }
  return { machines: (names ?? []).map((name) => ({ name, online: true, waiting: 0, running: 0, failed: 0 }) as MachineSummary), read: 'not yet' }
}
