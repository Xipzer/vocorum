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
import { api, ApiError, reportLive, type ThreadLive } from './api.ts'
import { toldSession } from './kept-fleet.ts'
import { store } from './store.ts'

export type LiveTool = { id: string; name: string; title: string | null; status: 'running' | 'done' | 'failed'; progress: string | null }
export type LiveRun = { run: string; seq: number; block: string | null; text: string; tools: LiveTool[] }

const runs = new Map<string, LiveRun>()
// The run each thread last saw end, so an answer to an older question does not bring it back.
const ended = new Map<string, { run: string; seq: number }>()
const listeners = new Map<string, Set<() => void>>()
const asking = new Map<string, { gap: boolean }>()
const resume = new Set<string>()
const denied = new Set<string>()
// The hub's owner keeps what he sees of a run while rights are read again (store.ts).
const owns = () => store.data.state?.hub_owner === true
const available = (id: string) => (!store.data.pendingAccess || owns()) && !!store.channel(id)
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

// After a new connection the hub's focus reply carries each watched run, or says there is none.
// It can skip a thread (access, a closed socket, past its limit): one not answered in FOCUS_MS is
// read once, so a run that ended in the gap is not left showing. A hidden window is answered when
// it shows, so its wait starts then.
const FOCUS_MS = 2000
const owed = new Map<string, ReturnType<typeof setTimeout> | null>()
const paid = (id: string) => {
  const timer = owed.get(id)
  if (timer) clearTimeout(timer)
  owed.delete(id)
}
function armOwed() {
  if (hidden()) return
  for (const [id, timer] of owed) if (!timer) owed.set(id, setTimeout(() => {
    owed.delete(id)
    if (watched(id)) askLive(id)
  }, FOCUS_MS))
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', armOwed)

// The whole state, as the hub answers it.
function take(threadId: string, view: ThreadLive) {
  if (!watched(threadId)) return
  const now = runs.get(threadId)
  if (view.run === null) {
    if (now) ended.set(threadId, { run: now.run, seq: now.seq })
    if (runs.delete(threadId)) tell(threadId)
    return
  }
  const previous = ended.get(threadId)
  if ((previous?.run === view.run && view.seq <= previous.seq) || (now?.run === view.run && view.seq < now.seq)) return
  runs.set(threadId, { run: view.run, seq: view.seq, block: view.reasoning?.block ?? null, text: view.reasoning?.text ?? '', tools: view.tools as LiveTool[] })
  tell(threadId)
}

export function askLive(threadId: string, gap = false) {
  if (!available(threadId)) return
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
    if (!available(threadId) || view.thread_id !== threadId) return
    paid(threadId)
    denied.delete(threadId)
    // More of the stream arrived while the read was in flight. One follow-up
    // suffices if this snapshot cannot fill the newest missing prefix.
    const current = runs.get(threadId)
    if (request.gap && current && (view.run !== current.run || view.seq < current.seq)) {
      if (watched(threadId)) askLive(threadId)
      return
    }
    take(threadId, view)
  }, error => {
    if (asking.get(threadId) !== request) return
    asking.delete(threadId)
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      denied.add(threadId)
      forgetLive(threadId)
    }
  })
}

// One event: the reasoning from `offset` on, and the tools.
export function applyLive(threadId: string, d: ThreadLive) {
  if (d.thread_id === threadId) paid(threadId)
  if (!watched(threadId) || !available(threadId) || denied.has(threadId) || d.thread_id !== threadId) return
  if (d.run === null) {
    asking.delete(threadId)
    return take(threadId, d)
  }
  const now = runs.get(threadId)
  if (now?.run === d.run && d.seq <= now.seq) return
  const previous = ended.get(threadId)
  if (previous?.run === d.run && d.seq <= previous.seq) return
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

function forgetLive(id: string) {
  paid(id)
  asking.delete(id)
  ended.delete(id)
  resume.delete(id)
  // Folded thoughts are indexed by message only, without a channel owner.
  kept.clear()
  if (runs.delete(id)) tell(id)
}

function clearLive() {
  for (const id of [...owed.keys()]) paid(id)
  asking.clear()
  ended.clear()
  denied.clear()
  kept.clear()
  const active = [...runs.keys()]
  runs.clear()
  for (const id of active) tell(id)
}

store.onViewerChange(() => {
  resume.clear()
  clearLive()
})

store.onEvent((t, d) => {
  if (t === 'THREAD_LIVE' && d?.thread_id) applyLive(d.thread_id, d as ThreadLive)
  else if (t === 'ACCESS_CHANGED' || t === 'CHANNEL_PERMISSIONS_UPDATE') {
    // Each is read again once the rights are known: preserve only that need, never the old viewer's text or tools.
    for (const id of [...runs.keys(), ...asking.keys(), ...denied]) if (watched(id)) resume.add(id)
    // The hub's owner sees his go on meanwhile. Without the right to a chat its read ends it.
    if (owns()) denied.clear()
    else clearLive()
  } else if (t === 'CHANNEL_DELETE' || t === 'THREAD_DELETE') forgetLive(d.id)
  else if (t === 'RESYNC') {
    // A read started before the gap cannot cover it. A new connection's focus
    // reply carries each watched run or says there is none (shown windows
    // only: a hidden one is answered when it shows). A missing frame on an
    // open socket has no new focus reply, so still ask for the whole run.
    asking.clear()
    for (const id of listeners.keys()) {
      if (!watched(id)) continue
      paid(id)
      if (!d?.focus) askLive(id)
      else owed.set(id, null)
    }
    armOwed()
  }
})

// A thread looked at here starts working: a run may have begun before it was opened. By the hub's word: of what the app only
// opened on, no hub may be there to ask.
const works = (of: typeof store.data.sessions, id: string) => toldSession({ sessions: of }, id)?.state === 'busy'
let sessions = store.data.sessions
store.subscribe(() => {
  if (resume.size && !store.data.pendingAccess) {
    for (const id of resume) if (!store.channel(id)) forgetLive(id)
    else if (watched(id)) askLive(id)
    resume.clear()
  }
  const was = sessions
  sessions = store.data.sessions
  if (was === sessions) return
  for (const id of listeners.keys()) if (watched(id) && !runs.has(id) && works(sessions, id) && !works(was, id)) askLive(id)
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
      if (first && !runs.has(threadId) && works(store.data.sessions, threadId)) askLive(threadId)
      return () => {
        set.delete(listener)
        if (set.size) return
        leaving.set(threadId, setTimeout(() => {
          leaving.delete(threadId)
          if (set.size) return
          runs.delete(threadId)
          ended.delete(threadId)
          paid(threadId)
          asking.delete(threadId)
          denied.delete(threadId)
          resume.delete(threadId)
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
export const liveRun = (threadId: string) => runs.get(threadId) ?? null
export const watchLive = (threadId: string, listener: () => void) => subscribe(threadId)(listener)
export const useLiveActive = (threadId: string) => useLiveFact(threadId, Boolean)

// The reasoning of thoughts already over, by the step line's message, to open again later.
const kept = new Map<string, string>()
const KEEP = 200
export const keepReasoning = (messageId: string, text: string) => {
  if (store.data.pendingAccess || !text || kept.get(messageId) === text) return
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
