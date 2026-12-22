// The machines and what their agents do, as Agents and Machines begin with them: the hub's own answer, else what this
// device read last, else nothing yet. "No machines", "No agents running" is said only of an answer.

import type { MachineSummary, SessionSummary } from './api.ts'
import { lastRead } from './last-read.ts'
import { store, useStore } from './store.ts'

const machinesRead = lastRead<MachineSummary[]>('machines', () => (store.data.sessionsRead ? store.data.machines : undefined), true)
const sessionsRead = lastRead<Record<string, SessionSummary>>('sessions', () => (store.data.sessionsRead ? Object.fromEntries(Object.entries(store.data.sessions).filter(([, s]) => s.state !== 'idle')) : undefined), true)

const NONE: Record<string, SessionSummary> = {}
type Read = 'now' | 'earlier' | 'not yet'

/** The sessions of a list, and how far they are the hub's answer. */
export function useSessionsRead(): { sessions: Record<string, SessionSummary>; read: Read } {
  const now = useStore((d) => d.sessionsRead)
  const sessions = useStore((d) => d.sessions)
  if (now) return { sessions, read: 'now' }
  const kept = sessionsRead.get()?.value
  return { sessions: kept ?? NONE, read: kept ? 'earlier' : 'not yet' }
}

/** The machines; not read yet, those the app's own start named, without what they do. */
export function useFleet(): { machines: MachineSummary[]; read: Read } {
  const now = useStore((d) => d.sessionsRead)
  const machines = useStore((d) => d.machines)
  const names = useStore((d) => d.state?.machines)
  if (now || machines.length) return { machines, read: 'now' }
  const kept = machinesRead.get()?.value
  if (kept) return { machines: kept, read: 'earlier' }
  return { machines: (names ?? []).map((name) => ({ name, online: true, waiting: 0, running: 0, failed: 0 }) as MachineSummary), read: 'not yet' }
}
