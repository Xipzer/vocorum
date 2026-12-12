// What an agent is doing right now, beside its step lines: the reasoning it streams and its tools
// with their progress, many times a second while it works (docs/live-runs.md). The hub keeps it for
// the run only and so does this: in memory, for the threads someone here is looking at. Nothing
// of it is in the chat's history, which keeps only the step lines. Each part of the chat listens
// to its own thread, so an update draws the rows that show it and nothing else.
//
// THREAD_LIVE {thread_id, run, seq, reasoning: {block, offset, text} | null, tools} replaces the
// reasoning from `offset` on; {thread_id, run: null} ends the run. GET /client/threads/{id}/live is
// the whole state: asked for when a working thread is opened (or one open starts working), after a
// reconnect, and when an event starts past the text held here. The hub sends a window the events of
// the threads it says it shows ({op: 'focus', d: {live: [...]}}), and the whole state of one it adds.

import { useSyncExternalStore } from 'react'
import { api, reportLive, type ThreadLive } from './api.ts'
import { store } from './store.ts'

export type LiveTool = { id: string; name: string; title: string | null; status: 'running' | 'done' | 'failed'; progress: string | null }
export type LiveRun = { run: string; seq: number; block: string | null; text: string; tools: LiveTool[] }

const runs = new Map<string, LiveRun>()
// The run each thread last saw end, so an answer to an older question does not bring it back.
const ended = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()
const asking = new Map<string, { gap: boolean }>()
// A thread nobody here looks at any more is let go a little later (a row that moves remounts).
const leaving = new Map<string, ReturnType<typeof setTimeout>>()
const LET_GO_MS = 5000

// Told with the state (store.whenTold): not in the middle of a slide, once at its end.
const tellers = new Map<string, () => void>()
function tell(threadId: string) {
  let told = tellers.get(threadId)
  if (!told) tellers.set(threadId, (told = () => { for (const listener of listeners.get(threadId) ?? []) listener() }))
  store.whenTold(told)
}

const watched = (threadId: string) => Boolean(listeners.get(threadId)?.size)

// The hub is told which threads are looked at here, and sends the live runs of those only: none
// while the page is hidden, and the run so far when it shows again.
const hidden = () => typeof document !== 'undefined' && document.visibilityState !== 'visible'
const tellHub = () => reportLive(hidden() ? [] : [...listeners].filter(([id, set]) => set.size || leaving.has(id)).map(([id]) => id).sort())
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', tellHub)

// The whole state, as the hub answers it.
function take(threadId: string, view: ThreadLive) {
  if (!watched(threadId)) return
  const now = runs.get(threadId)
  if (view.run === null) {
    if (now) ended.set(threadId, now.run)
    if (runs.delete(threadId)) tell(threadId)
    return
  }
  if (ended.get(threadId) === view.run || (now?.run === view.run && view.seq < now.seq)) return
  runs.set(threadId, { run: view.run, seq: view.seq, block: view.reasoning?.block ?? null, text: view.reasoning?.text ?? '', tools: view.tools as LiveTool[] })
  tell(threadId)
}

export function askLive(threadId: string, gap = false) {
  const pending = asking.get(threadId)
  if (pending) {
    pending.gap ||= gap
    return
  }
  const request = { gap: false }
  asking.set(threadId, request)
  void api.threadLive(threadId).then((view) => {
    if (asking.get(threadId) !== request) return
    asking.delete(threadId)
    // More of the stream arrived while the read was in flight. One follow-up
    // suffices if this snapshot cannot fill the newest missing prefix.
    const current = runs.get(threadId)
    if (request.gap && current && (view.run !== current.run || view.seq < current.seq)) {
      if (watched(threadId)) askLive(threadId)
      return
    }
    take(threadId, view)
  }, () => {
    if (asking.get(threadId) === request) asking.delete(threadId)
  })
}

// One event: the reasoning from `offset` on, and the tools.
export function applyLive(threadId: string, d: ThreadLive) {
  if (!watched(threadId)) return
  if (d.run === null) {
    asking.delete(threadId)
    return take(threadId, d)
  }
  const now = runs.get(threadId)
  if (now?.run === d.run && d.seq <= now.seq) return
  ended.delete(threadId)
  const same = now?.run === d.run ? now : null
  const r = d.reasoning
  const held = r && same?.block === r.block ? same.text : ''
  // A usable socket update supersedes an earlier HTTP read, even one that
  // returns an empty snapshot or a different run with a higher sequence.
  if (r && r.offset > held.length) askLive(threadId, true)
  else asking.delete(threadId)
  const text = r ? (r.offset > held.length ? held : held.slice(0, r.offset) + r.text) : ''
  runs.set(threadId, { run: d.run, seq: d.seq, block: r?.block ?? null, text, tools: d.tools as LiveTool[] })
  tell(threadId)
}

store.onEvent((t, d) => {
  if (t === 'THREAD_LIVE' && d?.thread_id) applyLive(d.thread_id, d as ThreadLive)
  // Back from a lost connection: what changed meanwhile is unknown.
  else if (t === 'RESYNC') for (const id of listeners.keys()) if (watched(id)) askLive(id)
})

// A thread looked at here starts working: a run may have begun before it was opened.
let sessions = store.data.sessions
store.subscribe(() => {
  const was = sessions
  sessions = store.data.sessions
  if (was === sessions) return
  for (const id of listeners.keys()) if (watched(id) && !runs.has(id) && sessions[id]?.state === 'busy' && was[id]?.state !== 'busy') askLive(id)
})

const subscribers = new Map<string, (listener: () => void) => () => void>()
const subscribe = (threadId: string) => {
  let fn = subscribers.get(threadId)
  if (!fn) {
    fn = (listener) => {
      const set = listeners.get(threadId) ?? new Set()
      const first = !set.size
      set.add(listener)
      listeners.set(threadId, set)
      clearTimeout(leaving.get(threadId))
      leaving.delete(threadId)
      if (first) tellHub()
      // Opened mid-run: the events so far are not here.
      if (first && !runs.has(threadId) && store.data.sessions[threadId]?.state === 'busy') askLive(threadId)
      return () => {
        set.delete(listener)
        if (set.size) return
        leaving.set(threadId, setTimeout(() => {
          leaving.delete(threadId)
          if (set.size) return
          runs.delete(threadId)
          ended.delete(threadId)
          asking.delete(threadId)
          listeners.delete(threadId)
          subscribers.delete(threadId)
          tellers.delete(threadId)
          tellHub()
        }, LET_GO_MS))
      }
    }
    subscribers.set(threadId, fn)
  }
  return fn
}

const none = () => () => {}

export function useLiveRun(threadId: string): LiveRun | null {
  return useSyncExternalStore(threadId ? subscribe(threadId) : none, () => (threadId ? (runs.get(threadId) ?? null) : null))
}

// One fact about the thread's run (a boolean or a string): a part that reads it is drawn again
// only when that fact changes, not at every update.
export function useLiveFact<T extends boolean | string>(threadId: string, read: (run: LiveRun | null) => T): T {
  return useSyncExternalStore(threadId ? subscribe(threadId) : none, () => read(threadId ? (runs.get(threadId) ?? null) : null))
}
export const useLiveActive = (threadId: string) => useLiveFact(threadId, Boolean)

// The reasoning of thoughts already over, by the step line's message, to open again later.
const kept = new Map<string, string>()
const KEEP = 200
export const keepReasoning = (messageId: string, text: string) => {
  if (!text || kept.get(messageId) === text) return
  kept.delete(messageId)
  kept.set(messageId, text)
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!)
}
export const keptReasoning = (messageId: string) => kept.get(messageId) ?? null

// Shown or folded, remembered on this device: one choice for reasoning, one for tool progress.
const KEYS = { reasoning: 'vocorum.steps.reasoning', progress: 'vocorum.steps.progress' }
const shownListeners = new Set<() => void>()
const onShown = (l: () => void) => (shownListeners.add(l), () => void shownListeners.delete(l))
export function useShown(kind: keyof typeof KEYS): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(onShown, () => localStorage.getItem(KEYS[kind]) === '1')
  return [on, (next) => {
    localStorage.setItem(KEYS[kind], next ? '1' : '0')
    for (const l of shownListeners) l()
  }]
}
