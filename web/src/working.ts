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

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { liveRun, useLiveActive, watchLive } from './live-run.ts'
import { activityState, isWorking } from './activity.ts'
import type { SessionState, SessionSummary } from './api.ts'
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

// The summary's busy counts where a run backs it: the run's clock, or a step the agent posted
// moments ago. The hub also says busy for a message of his still unanswered, which is a guess
// that an agent will take it, not an agent at work: that one does not put up the line.
const isClocked = (s: SessionSummary | undefined) => s?.state === 'busy' && s.runStartedAt != null
// A step with no clock behind it counts while it is fresh; 0 when there is none.
const freshUntil = (s: SessionSummary | undefined) => {
  const at = s?.state === 'busy' && s.lastStep && s.since ? Date.parse(s.since) : NaN
  return Number.isFinite(at) ? at + STEP_FRESH_MS : 0
}
function sawRun(id: string, busy: boolean, clocked: boolean) {
  if (!busy) seenSince.delete(id)
  else if (!seenSince.has(id) || (!clocked && named.has(id))) seenSince.set(id, performance.now())
  if (busy && clocked) named.add(id)
  else named.delete(id)
}

export function useWork(channelId: string): Work {
  const typers = useTypers(channelId)
  // The summary's state only: its other fields change with every message.
  const clocked = useStore((d) => isClocked(d.sessions[channelId]))
  const stepUntil = useStore((d) => freshUntil(d.sessions[channelId]))
  const [, aged] = useState(0)
  const stepFresh = stepUntil > Date.now()
  useEffect(() => {
    if (!stepFresh) return
    const id = window.setTimeout(() => aged((n) => n + 1), Math.max(0, stepUntil - Date.now()) + 20)
    return () => window.clearTimeout(id)
  }, [stepFresh, stepUntil])
  const summaryBusy = clocked || stepFresh
  const live = useLiveActive(channelId)
  const agent = useAgentName(channelId)
  const bots = typers.filter((t) => t.bot)
  const evidence = summaryBusy || live || bots.length > 0
  const busy = useStore((d) => Boolean(channelId) && isWorking(d.sessions[channelId], evidence))
  sawRun(channelId, busy, clocked)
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

// The same for one row of a list, of which hundreds stand on the page: one listener each, on what is about this thread
// alone. `left`: ms until it may end with nothing coming in, 0 when it cannot.
function rowWork(id: string) {
  const d = store.data, s = d.sessions[id], me = d.state?.me.id
  const step = freshUntil(s) - Date.now()
  let typed = 0
  for (const [who, until] of Object.entries(d.typing[id] ?? {})) if (who !== me && d.state?.users.find((u) => u.id === who)?.bot) typed = Math.max(typed, until + TYPING_GRACE_MS - performance.now())
  const busy = isWorking(s, isClocked(s) || step > 0 || typed > 0 || (!s?.activity && Boolean(liveRun(id))))
  return { busy, left: Math.max(step, typed, 0) }
}
// A timer set for the end alone would be late after the device slept.
const LOOK_MS = 1000
function useRowBusy(id: string, watched: boolean) {
  const subscribe = useCallback((listener: () => void) => {
    if (!id) return () => {}
    let timer = 0
    const look = () => {
      window.clearTimeout(timer)
      const { busy, left } = rowWork(id)
      sawRun(id, busy, isClocked(store.data.sessions[id]))
      if (left) timer = window.setTimeout(look, Math.min(LOOK_MS, left + 20))
      listener()
    }
    const off = [store.onSession(id, look), store.onTyping(id, look), ...(watched ? [watchLive(id, look)] : [])]
    look()
    return () => { window.clearTimeout(timer); for (const end of off) end() }
  }, [id, watched])
  return useSyncExternalStore(subscribe, () => id !== '' && rowWork(id).busy)
}

// A row never needs the contents of tools or reasoning. Only fall back to
// those subscriptions on hubs that don't publish the compact activity fact.
export function useRowState(id: string, session: SessionSummary | undefined, state = session?.state): SessionState {
  const active = session?.activity
  const fallback = useRowBusy(active?.source === 'agent' ? '' : id, !active)
  const form = useFormWaits(id)
  const now = activityState(state, active?.source === 'agent' ? active.working : fallback)
  // A form its agent left beside it waits for him as a question does; a run and a failure say more.
  return form && now !== 'busy' && now !== 'failed' ? 'waiting' : now
}
