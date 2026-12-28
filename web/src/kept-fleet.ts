// What his agents did last, and the computers they run on, as the hub said it: kept on this device beside what the app
// opens on (kept-start.ts), and the one copy of it here. So a row opens in the colour and the place it had, with no hub in
// reach and before the hub's second answer, and Agents, Today and Machines begin with the same (fleet.ts).
//
// Only of agents that do something, so it is a few kilobytes, written in one go: soon after one of them does something else,
// and not only as the app is put away, for an app that the phone ends never is. Of the person signed in here last, not older
// than his chats may be, and gone with them (forgetMessages).

import type { MachineSummary, SessionSummary } from './api.ts'
import { KEEP_DAYS } from './kept-owner.ts'

export type KeptFleet = { /** When the hub last said something. */ at: number; sessions: Record<string, SessionSummary>; machines: MachineSummary[] }

// Among what each panel read last (last-read.ts), whose sign-out and whose shape it shares.
const KEY = 'lastRead:fleet'
// Two of those, before they were one.
const BEFORE = ['lastRead:sessions', 'lastRead:machines']

let held: { owner: string; fleet: KeptFleet | undefined } | undefined
let written = ''
let over = false

const moves = (s: SessionSummary) => s.state === 'busy' || Boolean(s.activity?.background)
/** What an agent does, as far as it is worth writing it anew: not each step of a run. Empty while it does nothing. */
export const doing = (s: SessionSummary | undefined) => (s && (s.state !== 'idle' || moves(s)) ? [s.id, s.state, s.activity?.working, s.activity?.background, s.ask?.messageId, s.retrying].join() : '')

/** Nobody vouches for it any more, `at` being when the hub last said it. What moves by itself may have ended since; a
 *  question that waits for him has not. `said`: the app says so too, and then this does (unheard.ts). */
export function unvouched(s: SessionSummary, at: number, said = false): SessionSummary {
  const runs = s.runStartedAt != null
  if (!runs && (!moves(s) || (s.asOf !== undefined && (!said || s.unheard)))) return s
  return { ...s, ...(moves(s) && { asOf: s.asOf ?? at, ...(said && { unheard: true as const }) }), ...(runs && { runStartedAt: null, runWas: s.runStartedAt! }) }
}

/** What an agent does by the hub's word. Of one the app only opened on (`kept`) nothing is said as it goes on, nor offered
 *  beside it: only its colour and its place in a list are what it had last. */
export const toldSession = ({ sessions }: { sessions: Record<string, SessionSummary> }, id: string) => (sessions[id]?.kept ? undefined : sessions[id])

/** `may`: whether he may read this chat. `now`: written as it stands, also where nobody does anything else than when it was written last. */
export function keepFleet(owner: string, { at, sessions, machines }: KeptFleet, may: (id: string) => boolean, now = false) {
  if (over) return
  const busy = Object.values(sessions).filter((s) => doing(s) && may(s.id))
  const says = [owner, ...busy.map(doing).sort(), ...machines.map((m) => `${m.name},${m.online}`)].join('\n')
  if (!now && says === written) return
  written = says
  // That the app has said the hub is away (`unheard`) is of now: the next start says it for itself.
  const fleet = { at, sessions: Object.fromEntries(busy.map(({ unheard: _, ...s }) => [s.id, s])), machines }
  held = { owner, fleet }
  try {
    localStorage.setItem(KEY, JSON.stringify({ owner, at, value: { sessions: fleet.sessions, machines } }))
    for (const key of BEFORE) localStorage.removeItem(key)
  } catch { /* The device is full: a start then begins without it. */ }
}

/** What was kept for `owner`. */
export function keptFleet(owner: string): KeptFleet | undefined {
  if (over) return
  if (held?.owner !== owner) {
    held = { owner, fleet: undefined }
    try {
      const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { owner: string; at: number; value: Omit<KeptFleet, 'at'> } | null
      if (kept?.owner === owner && Date.now() - kept.at <= KEEP_DAYS * 86_400_000) held.fleet = { at: kept.at, ...kept.value }
    } catch { /* Nothing usable was kept. */ }
  }
  return held.fleet
}

/** The hub has said anew what he may read: the rest goes at once, and not only with its next list of the agents, which can be
 *  long in coming. */
export function onlyReadable(owner: string, may: (id: string) => boolean) {
  const fleet = keptFleet(owner), left = fleet && Object.entries(fleet.sessions).filter(([id]) => may(id))
  if (!left || left.length === Object.keys(fleet.sessions).length) return
  held = { owner, fleet: { ...fleet, sessions: Object.fromEntries(left) } }
  written = ''
  try {
    // Signed out in another window: nothing of him is written again.
    if (localStorage.getItem(KEY) !== null) localStorage.setItem(KEY, JSON.stringify({ owner, at: fleet.at, value: { sessions: held.fleet!.sessions, machines: fleet.machines } }))
  } catch { forgetFleet() }
}

/** `forGood`: the app could not be drawn, and this may be why. Nor does this page write it again. */
export function forgetFleet(forGood = false) {
  held = undefined
  written = ''
  over ||= forGood
  try { for (const key of [KEY, ...BEFORE]) localStorage.removeItem(key) } catch { /* Nothing is kept there. */ }
}
