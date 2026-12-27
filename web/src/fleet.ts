// The machines and what their agents do, as Agents and Machines begin with them: the hub's own answer, else what this
// device kept of its last one (kept-fleet.ts), else nothing yet. "No machines", "No agents running" is said only of an answer.

import { useMemo } from 'react'
import type { MachineSummary, SessionSummary } from './api.ts'
import { keptFleet } from './kept-fleet.ts'
import { readable, sameShown, store, useStore } from './store.ts'

const kept = () => { const { state } = store.data; return state ? keptFleet(`${state.bot.id}:${state.me.id}`) : undefined }

const NONE: Record<string, SessionSummary> = {}
/** Those of chats he may read by the hub's word. While there is none they stay as they were; while it is asked again its
 *  last word stands, or what it took away would be back until the answer. */
function useMayRead(kept: Record<string, SessionSummary> | undefined) {
  const chats = useStore((d) => (d.keptAt === undefined ? d.state : null), sameShown)
  return useMemo(() => kept && chats ? Object.fromEntries(Object.entries(kept).filter(([id]) => readable(store.channel(id)))) : kept, [kept, chats])
}
type Read = 'now' | 'earlier' | 'not yet'

/** The sessions of a list, and how far they are the hub's answer. */
export function useSessionsRead(): { sessions: Record<string, SessionSummary>; read: Read } {
  const now = useStore((d) => d.sessionsRead), here = useStore((d) => d.sessionsKept === true)
  const sessions = useStore((d) => d.sessions)
  // While who may see what is asked again the page has none of them: they stand here as they were a moment ago.
  const before = useMayRead(now || here ? undefined : kept()?.sessions)
  if (now || here) return { sessions, read: now ? 'now' : 'earlier' }
  return { sessions: before ?? NONE, read: before ? 'earlier' : 'not yet' }
}

/** The agents and what the machines do could not be read; it is asked again by itself, and by `readFleetAgain`. */
export const useFleetFailed = () => useStore((d) => !d.sessionsRead && d.sessionsFailed === true && d.online)
export const readFleetAgain = () => void store.loadOverview()

// A computer's own counts tell of all its chats: to a person who does not own the hub, of those he may read.
const counted = (machines: MachineSummary[], his: Record<string, SessionSummary>) => machines.map((m) => {
  const its = Object.values(his).filter((s) => s.machine?.toLowerCase() === m.name.toLowerCase()), of = (state: SessionSummary['state']) => its.filter((s) => s.state === state).length
  return { ...m, running: of('busy'), waiting: of('waiting'), failed: of('failed') }
})

/** The machines; not read yet, those the app's own start named, without what they do. */
export function useFleet(): { machines: MachineSummary[]; read: Read } {
  const now = useStore((d) => d.sessionsRead)
  const machines = useStore((d) => d.machines)
  const names = useStore((d) => d.state?.machines), owns = useStore((d) => d.state?.hub_owner !== false)
  const his = useMayRead(owns || now ? undefined : kept()?.sessions)
  if (now || machines.length) return { machines, read: 'now' }
  const before = kept()?.machines.filter((m) => !names || names.includes(m.name))
  if (before) return { machines: his ? counted(before, his) : before, read: 'earlier' }
  return { machines: (names ?? []).map((name) => ({ name, online: true, waiting: 0, running: 0, failed: 0 }) as MachineSummary), read: 'not yet' }
}
