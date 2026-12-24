// Whether a thread's agent is working, as one live state per thread: the line above the message box
// ("Studio is working · 2m 14s"), its time, the live steps and the ways to send
// (SendWay.tsx) all read it, so none of them can say otherwise than the rest or lag behind them.
// Working while any of these holds: the hub's session summary says busy with a run behind it (its
// clock, or a step posted moments ago; not an unanswered message, and not a step from long ago,
// which the hub goes on calling busy for an hour), the thread's live run is
// going (THREAD_LIVE, live-run.ts), or a bot typed here within its window and a short grace after
// it (typing lasts 10 s, and a working agent can go longer than that between its signals). It ends
// when the run ends: the summary idle, the live run over, and no bot typing. Its time is the run's
// own (the summary's runStartedAt), never the last message's or the last typing's; a hub without
// that clock counts from when this device first saw the run.

import { useEffect, useState } from 'react'
import { useLiveActive } from './live-run.ts'
import { activityState, isWorking } from './activity.ts'
import type { SessionState } from './api.ts'
import { useFormWaits } from './open-forms.ts'
import { lastRun } from './run-clock.ts'
import { authorName, machineOf, store, useAgentName, useStore, useTyping } from './store.ts'

// After a bot's typing lapses, how long it still counts, for a signal that comes late.
export const TYPING_GRACE_MS = 8000
// How long a step the agent posted counts as work by itself, with no clock, live run or typing
// behind it: as long as a typing notice and its grace.
export const STEP_FRESH_MS = 18_000

// When this device first saw a run going, for a hub that sends no run clock.
const seenSince = new Map<string, number>()
// Those whose run the hub has named. When that run is over and the next is not named yet (he sent something into it),
// the next began now, not when this device first saw the thread at work.
const named = new Set<string>()
store.onViewerChange(() => { seenSince.clear(); named.clear() })

/** Who types here now: a bot within its window and the grace after it, a person within its window. */
function useTypers(channelId: string) {
  // Typing has its own listeners in the store, by channel (useTyping), not the store's own.
  const typing = useTyping(channelId)
  const users = useStore((d) => d.state?.users)
  const [, expired] = useState(0)
  const now = performance.now()
  // Not himself, at another device of his.
  const me = useStore((d) => d.state?.me.id)
  const all = Object.entries(typing ?? {}).filter(([id]) => id !== me).map(([id, until]) => {
    const user = users?.find((u) => u.id === id)
    const bot = Boolean(user?.bot)
    return { name: authorName(store.data.state?.machine_bots, user, machineOf(store.data.state, store.channel(channelId))), bot, until: until + (bot ? TYPING_GRACE_MS : 0) }
  })
  const live = all.filter((t) => t.until > now)
  // Read again each second while anyone types: a timer set for the window's end would be late
  // after the device slept or its clock moved, and leave the line up.
  // Drawn again only when who types has changed, so a part that reads it is not redrawn each second.
  const any = live.length > 0
  useEffect(() => {
    if (!any) return
    const id = window.setInterval(() => {
      const now = performance.now()
      const users = store.data.state?.users
      const still = Object.entries(store.data.typing[channelId] ?? {}).filter(([who, until]) => who !== me && until + (users?.find((u) => u.id === who)?.bot ? TYPING_GRACE_MS : 0) > now)
      if (still.length !== live.length) expired((n) => n + 1)
    }, 1000)
    return () => window.clearInterval(id)
  }, [any, channelId, live.length, me])
  return live
}

export type Work = {
  /** The agent works. */
  busy: boolean
  /** Who works: the bots typing, else the thread's agent. Nobody while it does not. */
  names: string[]
  /** The people typing, beside the agent or without it. */
  typing: string[]
  /** How long the run has gone, in ms, now (call again to read it later). */
  elapsed: () => number
  /** When the run began, by the hub, as it says it now; null while it does not. */
  began: () => number | null
}

export function useWork(channelId: string, row = false): Work {
  const typers = useTypers(channelId)
  // The summary's state only: its other fields change with every message.
  // The summary's busy counts where a run backs it: the run's clock, or a step the agent posted
  // moments ago. The hub also says busy for a message of his still unanswered, which is a guess
  // that an agent will take it, not an agent at work: that one does not put up the line.
  const clocked = useStore((d) => {
    const s = channelId ? d.sessions[channelId] : undefined
    return s?.state === 'busy' && s.runStartedAt != null
  })
  // A step with no clock behind it counts while it is fresh; 0 when there is none.
  const stepUntil = useStore((d) => {
    const s = channelId ? d.sessions[channelId] : undefined
    const at = s?.state === 'busy' && s.lastStep && s.since ? Date.parse(s.since) : NaN
    return Number.isFinite(at) ? at + STEP_FRESH_MS : 0
  })
  const [, aged] = useState(0)
  const stepFresh = stepUntil > Date.now()
  useEffect(() => {
    if (!stepFresh) return
    const id = window.setTimeout(() => aged((n) => n + 1), Math.max(0, stepUntil - Date.now()) + 20)
    return () => window.clearTimeout(id)
  }, [stepFresh, stepUntil])
  const summaryBusy = clocked || stepFresh
  const hasActivity = useStore((d) => Boolean(d.sessions[channelId]?.activity))
  const live = useLiveActive(row && hasActivity ? '' : channelId)
  const agent = useAgentName(channelId)
  const bots = typers.filter((t) => t.bot)
  const evidence = summaryBusy || live || bots.length > 0
  const busy = useStore((d) => Boolean(channelId) && isWorking(d.sessions[channelId], evidence))
  if (!busy) seenSince.delete(channelId)
  else if (!seenSince.has(channelId) || (!clocked && named.has(channelId))) seenSince.set(channelId, performance.now())
  if (busy && clocked) named.add(channelId)
  else named.delete(channelId)
  return {
    busy,
    // An explicit agent stop can outlive its last typing pulse: that retired pulse is never a typing line.
    names: busy ? (bots.length ? bots.map(t => t.name) : [agent ?? 'The agent']) : [],
    typing: typers.filter(t => !t.bot).map(t => t.name),
    began: () => { const s = store.data.sessions[channelId]; return s?.runStartedAt ?? s?.runWas ?? null },
    // The hub's clock where it has been sampled (run-clock.ts), else the run's start by this device's
    // clock, else since this device first saw it.
    elapsed: () => {
      const s = store.data.sessions[channelId]
      const now = performance.now()
      const start = s?.state === 'busy' ? s.runStartedAt ?? s.runWas : undefined
      return lastRun(s) ?? Math.max(0, start ? Date.now() - start : now - (seenSince.get(channelId) ?? now))
    },
  }
}

/** The thread's agent works, as the line above the box says it. */
export const useAgentBusy = (channelId: string) => useWork(channelId).busy

// A row never needs the contents of tools or reasoning. Only fall back to
// those subscriptions on hubs that don't publish the compact activity fact.
export function useRowState(id: string, state: SessionState | undefined): SessionState {
  const active = useStore((d) => d.sessions[id]?.activity)
  const fallback = useWork(active?.source === 'agent' ? '' : id, true).busy
  const form = useFormWaits(id)
  const now = activityState(state, active?.source === 'agent' ? active.working : fallback)
  // A form its agent left beside it waits for him as a question does; a run and a failure say more.
  return form && now !== 'busy' && now !== 'failed' ? 'waiting' : now
}
