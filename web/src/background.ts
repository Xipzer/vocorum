// What goes on in a thread beside its agent: background shells and subagents (docs/thread-background.md). How many there
// are is always known, from the session. What they are is asked for only while the list is open, and one thing's output
// only while that one is.

import { useEffect, useRef, useState } from 'react'
import { api, type BackgroundItem, type SessionSummary, type ThreadBackground } from './api.ts'
import { steadyEnds, type Ends } from './expected.ts'
import { jobEnds, type Job } from './jobs.ts'
import { sameMoment, sampledEnds } from './run-clock.ts'
import { store, useStore } from './store.ts'

const EVERY_MS = 3000
const NONE: BackgroundItem[] = []

/** How many go on. A machine that is away vouches for none. */
export const backgroundOf = (session: SessionSummary | undefined) => (session?.activity?.source === 'agent' ? session.activity.background ?? 0 : 0)
/** The agent itself rests, and its work goes on. */
export const inBackground = (session: SessionSummary | undefined) => backgroundOf(session) > 0 && !session!.activity!.working
/** A thread's state as its dot shows it. What waits for him, failed or works says more. */
export const shownState = (session: SessionSummary | undefined) => (!session ? 'idle' : (session.state === 'idle' || session.state === 'done') && inBackground(session) ? 'background' : session.state)
export const useInBackground = (id: string) => useStore((d) => inBackground(d.sessions[id]))

// The machine works its times out from the hub's clock anew for each answer, a moment more or less each time: a time told
// once stands, or a row's "14 mins" could go back to "13 mins".
export function steady(item: BackgroundItem, before: readonly BackgroundItem[]): BackgroundItem {
  const was = before.find((b) => b.id === item.id)
  if (!was) return item
  const startedAt = sameMoment(item.startedAt, was.startedAt) ? was.startedAt : item.startedAt
  const ends = item.endsAt !== undefined && steadyEnds({ from: startedAt, to: item.endsAt }, was.endsAt === undefined ? null : { from: was.startedAt, to: was.endsAt })
  return { ...item, startedAt, ...(ends && { endsAt: ends.to }), ...(item.line === was.line && sameMoment(item.lineAt, was.lineAt) && { lineAt: was.lineAt! }) }
}

/** Of what goes on here and says when it ends, what ends last: the open thread's jobs, and what its agent left running beside them. */
export function useBackgroundEnds(id: string, jobs: readonly Job[]): Ends | null {
  const told = useStore((d) => (backgroundOf(d.sessions[id]) > 0 ? sampledEnds(d.sessions[id]) : undefined))
  return jobs.map(jobEnds).reduce<Ends | null>((last, one) => (one && !(last && last.to >= one.to) ? one : last), told ?? null)
}

/** The list while `on`, and with it the output of the one that is `open`. `items` is null until it is first told. */
export function useThreadBackground(thread: string, on: boolean, open: string | null) {
  const count = useStore((d) => backgroundOf(d.sessions[thread]))
  const known = useStore((d) => Boolean(d.state?.features?.includes('thread-background')) && d.online && !d.pendingAccess)
  const access = useStore((d) => d.accessVersion)
  const [told, setTold] = useState<(ThreadBackground & { of: string }) | null>(null)
  const [failed, setFailed] = useState(false)
  const again = useRef(() => {})
  const of = `${thread}:${access}`
  const want = on && known && count > 0
  useEffect(() => {
    if (!want) return
    let live = true, asking = false, timer = 0
    const ask = async () => {
      window.clearTimeout(timer)
      if (asking || document.hidden) return
      asking = true
      try {
        const answer = await api.threadBackground(thread, open)
        if (!live) return
        // Another one's output never stands under the one opened now; its own last stays until the next is there.
        setTold((was) => ({ ...answer, items: was?.of === of ? answer.items.map((item) => steady(item, was.items)) : answer.items, opened: answer.opened ?? (was?.of === of && was.opened?.id === open ? was.opened : undefined), of }))
        setFailed(false)
      } catch {
        if (live) setFailed(true)
      } finally {
        asking = false
        if (live) timer = window.setTimeout(ask, EVERY_MS)
      }
    }
    again.current = () => void ask()
    void ask()
    const back = () => void ask()
    document.addEventListener('visibilitychange', back)
    return () => {
      live = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', back)
    }
    // `count`: one more or less is worth asking at once.
  }, [want, thread, open, of, count])
  const mine = told?.of === of && count > 0 ? told : null
  return { count, items: mine?.items ?? (count ? null : NONE), opened: mine?.opened, failed: failed && !mine, again: () => again.current() }
}

/** Ends one, for the hub's owner. Rejects when it could not be told. */
export async function stopBackground(thread: string, id: string) {
  await api.stopBackground(thread, id)
}
export const mayStopBackground = () => store.data.state?.hub_owner === true
