// Whether this hub has an agent, and how each of its computers is: one answer, kept by the hub, for
// the first steps, the line under a message nobody can answer, Setup and health and Connect this
// computer. Nobody works it out from who is online: after every restart of the hub, or of an agent,
// nobody is for a moment, and that is `away`. Only a hub that never had a computer has `none`.

import type { HubPaths } from './config.ts'
import { unfinished } from './connect-machine.ts'

/** `setup`: Connect this computer is at it, or stopped half-way. */
export type ComputerState = 'setup' | 'connected' | 'away'
export type AgentState = 'none' | ComputerState

export type Computers = { agent: AgentState; states: Record<string, ComputerState> }

export function computers(machines: { name: string; online: boolean | null }[], paths: HubPaths, general: { machine: string } | null | undefined): Computers {
  const own = unfinished(paths, general)
  const states: Computers['states'] = Object.fromEntries(machines.map((m) => [m.name, m.name === own ? 'setup' : m.online ? 'connected' : 'away']))
  // Before its bot is made it is in no list yet.
  if (own) states[own] = 'setup'
  const all = Object.values(states)
  return { agent: (['connected', 'away', 'setup'] as const).find((s) => all.includes(s)) ?? 'none', states }
}
