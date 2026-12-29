// What goes on in a thread beside its agent: background shells and subagents (docs/thread-background.md). How many there
// are is always known, from the session. What they are is asked for only while the list is open, and one thing's output
// only while that one is.

import { useEffect, useRef, useState } from 'react'
import { api, type BackgroundItem, type SessionSummary, type ThreadBackground } from './api.ts'
import { steadyEnds } from '../../src/ends.ts'
import type { OpenForm } from '../../src/form-types.ts'
import { whenMissSaid } from './hub-away.ts'
import { toldSession } from './kept-fleet.ts'
import { formIn, openForms } from './open-forms.ts'
import { sameMoment } from './run-clock.ts'
import { stateWord, type StateWord } from './state-words.ts'
import { store, useGrant, useStore } from './store.ts'
import { askWords } from './text.ts'
import { isUnheard, workedLast } from './unheard.ts'

type Data = typeof store.data
const EVERY_MS = 3000
const NONE: BackgroundItem[] = []

/** How many go on. A machine that is away vouches for none. */
export const backgroundOf = (session: SessionSummary | undefined) => (session?.activity?.source === 'agent' ? session.activity.background ?? 0 : 0)
/** The agent itself rests, and its work goes on. */
export const inBackground = (session: SessionSummary | undefined) => backgroundOf(session) > 0 && !session!.activity!.working
/** A thread's state as its dot shows it, and the words beside it: every place that shows one takes it from here. What waits
 *  for him, failed or works says more. `state`: as a row knows it, by more than the summary (working.ts). `id`: of a thread
 *  that may have no summary. A form its agent left beside it waits for him as a question does; a run and a failure say more. */
export function shownState(session: SessionSummary | undefined, state = session?.state ?? 'idle', id = session?.id): StateWord {
  if (state === 'waiting' || state === 'failed') return state
  if (state !== 'busy' && formIn(id)) return 'waiting'
  if (isUnheard(session)) return 'unheard'
  return state !== 'busy' && inBackground(session) ? 'background' : state
}
/** Where a list, its filter and its order have it: one nobody hears of stays where it was. */
export type Placed = Exclude<StateWord, 'unheard'>
export function placedAs(session: SessionSummary | undefined, id = session?.id): Placed {
  const state = shownState(session, undefined, id)
  return state !== 'unheard' ? state : workedLast(session!) ? 'busy' : 'background'
}
/** `of`: where each thread is placed. `listed`: those that stay in the list however old: at work, in the background too, or
 *  waiting for him. `waiting`, `failed`: of these a folded row counts its own. Asked at every change of the store. */
type Kept = { of: Record<string, Placed>; listed: string; waiting: string[]; failed: string[] }
const placed = new WeakMap<Data['sessions'], { forms: OpenForm[]; kept: Kept }>()
export function placedThreads(d: Pick<Data, 'sessions' | 'state'>): Kept {
  const forms = openForms(d.state), was = placed.get(d.sessions)
  if (was?.forms === forms) return was.kept
  const all = [...new Set([...Object.keys(d.sessions), ...forms.map((f) => f.thread_id)])].sort().map((id) => [id, placedAs(d.sessions[id], id)] as const)
  const those = (...states: Placed[]) => all.filter(([, state]) => states.includes(state)).map(([id]) => id)
  const kept = { of: Object.fromEntries(all), listed: those('busy', 'background', 'waiting').join(' '), waiting: those('waiting'), failed: those('failed') }
  placed.set(d.sessions, { forms, kept })
  return kept
}
/** What it asks of him, in its words; the name of the form where it left one. */
export const asksHim = (session: SessionSummary | undefined, id = session?.id) => (session?.state === 'waiting' && askWords(session.ask)) || formIn(id)?.title
/** The same in a few words, of an agent he may give something to: "working", "needs you", "was working", "idle". */
export function doesNow(session: SessionSummary | undefined) {
  const state = shownState(session)
  return state === 'done' ? 'idle' : stateWord(state, session)
}
/** A thread's stage as the hub gives it. "Live" says that its agent works: not of one nobody hears of. */
export const lifeOf = <T extends string>(stage: T | undefined, session: SessionSummary | undefined) => (stage === 'live' && shownState(session) === 'unheard' ? undefined : stage)
export const useInBackground = (id: string) => useStore((d) => inBackground(toldSession(d, id)))

// The machine works its times out from the hub's clock anew for each answer, a moment more or less each time: a time told
// once stands, or a row's "14 mins" could go back to "13 mins".
export function steady(item: BackgroundItem, before: readonly BackgroundItem[]): BackgroundItem {
  const was = before.find((b) => b.id === item.id)
  if (!was) return item
  const startedAt = sameMoment(item.startedAt, was.startedAt) ? was.startedAt : item.startedAt
  const ends = item.endsAt !== undefined && steadyEnds({ from: startedAt, to: item.endsAt }, was.endsAt === undefined ? null : { from: was.startedAt, to: was.endsAt })
  return { ...item, startedAt, ...(ends && { endsAt: ends.to }), ...(item.line === was.line && sameMoment(item.lineAt, was.lineAt) && { lineAt: was.lineAt! }) }
}

// What the last threads told, so that a list opened again is there with it: as long as the count says as many.
const LATEST = 20
const latest = new Map<string, Told>()
type Told = ThreadBackground & { of: string }
function keep(told: Told) {
  latest.delete(told.of)
  latest.set(told.of, { items: told.items, of: told.of })
  if (latest.size > LATEST) latest.delete(latest.keys().next().value!)
}
const kept = (of: string, count: number) => { const was = latest.get(of); return was?.items.length === count ? was : null }

/** The list while `on`, and with it the output of the one that is `open`. `items` is null until it is first told. */
export function useThreadBackground(thread: string, on: boolean, open: string | null) {
  const count = useStore((d) => backgroundOf(toldSession(d, thread)))
  const known = useStore((d) => Boolean(d.state?.features?.includes('thread-background')) && d.online && !d.pendingAccess)
  const [told, setTold] = useState<Told | null>(null)
  const [failed, setFailed] = useState(false)
  const again = useRef(() => {})
  const of = `${thread}:${useGrant(thread)}`
  const want = on && known && count > 0
  useEffect(() => {
    if (!want) return
    let live = true, asking = false, timer = 0, missed: number | undefined, unsaid = () => {}
    const ask = async () => {
      window.clearTimeout(timer)
      if (asking || document.hidden) return
      asking = true
      unsaid()
      try {
        const answer = await api.threadBackground(thread, open)
        if (!live) return
        const items = answer.items.map((item) => steady(item, latest.get(of)?.items ?? NONE))
        keep({ items, of })
        // Another one's output never stands under the one opened now; its own last stays until the next is there.
        setTold((was) => ({ items, opened: answer.opened ?? (was?.of === of && was.opened?.id === open ? was.opened : undefined), of }))
        missed = undefined
        setFailed(false)
      } catch {
        if (live) unsaid = whenMissSaid(() => setFailed(true), missed ??= performance.now())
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
      unsaid()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', back)
    }
    // `count`: one more or less is worth asking at once.
  }, [want, thread, open, of, count])
  const mine = !count ? null : told?.of === of ? told : kept(of, count)
  return { count, items: mine?.items ?? (count ? null : NONE), opened: mine?.opened, failed: failed && !mine, again: () => again.current() }
}

/** Ends one, for the hub's owner. Rejects when it could not be told. */
export async function stopBackground(thread: string, id: string) {
  await api.stopBackground(thread, id)
}
export const mayStopBackground = () => store.data.state?.hub_owner === true
