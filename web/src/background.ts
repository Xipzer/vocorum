// What goes on in a thread beside its agent: background shells and subagents (docs/thread-background.md). How many there
// are is always known, from the session. What they are is asked for only while the list is open, and one thing's output
// only while that one is.

import { createContext, useEffect, useRef, useState } from 'react'
import { api, type BackgroundItem, type SessionSummary, type ThreadBackground } from './api.ts'
import { store, useStore } from './store.ts'

const EVERY_MS = 3000
const NONE: BackgroundItem[] = []

/** How many go on. A machine that is away vouches for none. */
export const backgroundOf = (session: SessionSummary | undefined) => (session?.activity?.source === 'agent' ? session.activity.background ?? 0 : 0)
/** The agent itself rests, and its work goes on. */
export const inBackground = (session: SessionSummary | undefined) => backgroundOf(session) > 0 && !session!.activity!.working
/** The thread whose history this is drawn in, for a run's footer that names what it left running. */
export const BackgroundThread = createContext('')
const lists = new Map<string, Set<() => void>>()
/** Opens the list over that thread's message box, where one is drawn. */
export const openBackground = (thread: string) => lists.get(thread)?.forEach((open) => open())
export function onOpenBackground(thread: string, open: () => void) {
  const all = lists.get(thread) ?? new Set()
  lists.set(thread, all.add(open))
  return () => { all.delete(open); if (!all.size && lists.get(thread) === all) lists.delete(thread) }
}
/** A thread's state as its dot shows it. What waits for him, failed or works says more. */
export const shownState = (session: SessionSummary | undefined) => (!session ? 'idle' : (session.state === 'idle' || session.state === 'done') && inBackground(session) ? 'background' : session.state)
export const useInBackground = (id: string) => useStore((d) => inBackground(d.sessions[id]))

// The machine works its times out from the hub's clock anew for each answer, a moment more or less each time: a time told
// once stands, or a row's "14m" could go back to "13m".
const MOMENT_MS = 10_000
export function steady(item: BackgroundItem, before: readonly BackgroundItem[]): BackgroundItem {
  const was = before.find((b) => b.id === item.id)
  if (!was) return item
  const same = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) < MOMENT_MS
  return { ...item, ...(same(item.startedAt, was.startedAt) && { startedAt: was.startedAt }), ...(item.line === was.line && same(item.lineAt, was.lineAt) && { lineAt: was.lineAt! }) }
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
