// A thread's long jobs (a download, a copy, a training run), as the hub keeps them (docs/live-jobs.md):
// read on entry, kept current from THREAD_JOB, and refreshed for open chats on reconnect.
// No model turn anywhere: a script beside the job tells its machine's bot, the
// bot tells the hub, the hub tells every window that shows the thread. A hub without the feature
// answers nothing and nothing is asked.

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { askMore } from './ahead.ts'
import { keepSame } from './keep-same.ts'
import { ApiError, call } from './api.ts'
import { STOP_WAIT_MS, whenHubAnswers } from './hub-away.ts'
import { lastOwner } from './kept-owner.ts'
import { lastRead } from './last-read.ts'
import { grantGuard, store, useGrant, type PageCards } from './store.ts'
import { numberText } from './time-format.ts'

export type JobState = 'running' | 'stalled' | 'done' | 'failed'
export type Job = {
  id: string
  thread_id: string
  machine: string
  label: string
  state: JobState
  value: number | null
  max: number | null
  unit: string | null
  detail: string | null
  error: string | null
  message_id: string | null
  run_id?: string
  cancellable?: boolean
  cancel?: { id: string; state: 'requested' | 'cancelled' | 'failed'; error?: string }
  /** The bot says the job waits its turn (queued for a slot or a lock): `kimaki job set --waiting`. */
  waiting?: boolean
  stale_after_s: number
  /** Hub-clock ms. */
  started_at: number
  updated_at: number
  ended_at: number | null
  /** When it is through at its pace, by the hub's clock, where that is known. */
  ends_at?: number
}

const FEATURE = 'jobs'
const NONE: Job[] = []
const lists = new Map<string, Job[]>()
// Cache a few recent chats for fast back navigation, but don't subscribe them
// to reconnects. Each mounted chat owns a share, independent of its footer.
const shown = new Map<string, { count: number }>()
const recent = new Set<string>()
const KEEP_RECENT = 32
// A newer read supersedes an older one. While it is in flight remember which
// job ids changed, including deletions (there is no timestamp for those).
const pending = new Map<string, Set<string>>()
const failed = new Set<string>()
const denied = new Set<string>()
const cards = new Map<string, Map<string, Job>>()
const listeners = new Map<string, Set<() => void>>()
function useChanges(key: string) {
  return useCallback((notify: () => void) => {
    const group = listeners.get(key) ?? new Set<() => void>()
    listeners.set(key, group)
    group.add(notify)
    return () => {
      group.delete(notify)
      if (!group.size) listeners.delete(key)
    }
  }, [key])
}
// A chat this device keeps (message-cache.ts) is drawn at once when the app starts, before the hub says which of its
// messages are jobs: each would show its bare words first, and what stands above it moved as the card took their place.
// So the cards are kept too. Only a message begins with one; what is running is said by the hub alone.
type Kept = Record<string, Job[]>
const KEEP_CARDS = 12
const keptJobs: ReturnType<typeof lastRead<Kept>> = lastRead<Kept>('jobs', () => {
  const all = { ...keptJobs.get()?.value } as Kept
  for (const [thread, jobs] of lists) {
    if (some.has(thread)) continue
    delete all[thread]
    const withCard = jobs.filter((j) => j.message_id).slice(0, KEEP_CARDS)
    if (withCard.length) all[thread] = withCard
  }
  return Object.fromEntries(Object.entries(all).filter(([thread]) => available(thread)).slice(-KEEP_RECENT))
})
// The threads of which only what came with a page of messages, or what the line said, is here: a card further up is the one
// the device kept.
const some = new Set<string>()
function keptCard(thread: string, messageId: string) {
  const jobs = keptJobs.get()?.value[thread]
  return jobs && available(thread) && !denied.has(thread) ? jobs.find((j) => j.message_id === messageId) : undefined
}
function dropKept(thread: string) {
  const kept = keptJobs.get()?.value
  if (!kept?.[thread]) return
  const { [thread]: _, ...rest } = kept
  keptJobs.set(rest)
}
// Removed while the thread is read: its card does not stand until that is over.
function dropKeptJob(thread: string, id: string) {
  const kept = keptJobs.get()?.value, gone = kept?.[thread]?.find((j) => j.id === id)
  if (!kept || !gone) return
  keptJobs.set({ ...kept, [thread]: kept[thread]!.filter((j) => j !== gone) })
  tell(`${thread}:${gone.message_id}`)
}
function tell(key: string) {
  // Retire the data now, but let the chat redraw with the rest of the store.
  listeners.get(key)?.forEach((notify) => store.whenTold(notify))
}
function replace(thread: string, read: Job[]) {
  // All are told, also where it is the same: a card the device kept goes once the whole list is read.
  const jobs = keepSame(lists.get(thread) ?? NONE, read)
  for (const old of lists.get(thread) ?? NONE) {
    if (!old.run_id || !requests.has(attempt(old))) continue
    const current = jobs.find(j => j.id === old.id && j.run_id === old.run_id)
    if (!current || !live(current) || current.cancel || !current.cancellable) requests.delete(attempt(old))
  }
  const before = cards.get(thread)
  const next = new Map<string, Job>()
  // Lists are newest first. If two jobs share a message, show the newest.
  for (const job of jobs) if (job.message_id && !next.has(job.message_id)) next.set(job.message_id, job)
  lists.set(thread, jobs)
  cards.set(thread, next)
  tell(thread)
  for (const [id, job] of next) if (before?.get(id) !== job) tell(`${thread}:${id}`)
  const shows = new Set([...(before?.keys() ?? []), ...(keptJobs.get()?.value[thread] ?? NONE).flatMap((j) => j.message_id ?? [])])
  for (const id of shows) if (!next.has(id)) tell(`${thread}:${id}`)
}
const available = (thread: string) => !store.data.pendingAccess && store.data.state?.features?.includes(FEATURE) === true && !!store.channel(thread)
// Newest first, as the hub lists them: the unfinished ones by when they last moved.
const order = (jobs: Job[]) => [...jobs].sort((a, b) => b.updated_at - a.updated_at)

// Compare snapshots of the same thread/job, irrespective of how they arrived.
// Older reporters have no run id: the hub starts a new clock on a retry.
// Neither the display label nor the message carrying the card identifies a run.
function freshness(next: Job, current: Job) {
  if (next.run_id !== current.run_id || (!next.run_id && next.started_at !== current.started_at)) {
    return next.started_at - current.started_at
  }
  if (live(current) !== live(next)) return live(next) ? -1 : 1
  if (live(next) && current.cancel && (!next.cancel ||
    (current.cancel.state === 'failed' && next.cancel.state !== 'failed'))) return -1
  return next.updated_at - current.updated_at
}

function read(thread: string, retry = true, ahead = false) {
  if (!available(thread) || (!ahead && !shown.has(thread))) {
    if (recent.has(thread)) {
      pending.delete(thread)
      failed.add(thread)
    }
    return
  }
  failed.delete(thread)
  const changed = new Set<string>()
  pending.set(thread, changed)
  void call<{ jobs: Job[] }>(`/client/threads/${thread}/jobs`).then(
    ({ jobs }) => {
      if (pending.get(thread) !== changed) return
      pending.delete(thread)
      if (!available(thread)) return forget(thread)
      denied.delete(thread)
      // A frame during reconnect may be newer than our cache but older than
      // the read. Keep event-only additions and deletions, compare overlaps.
      const current = new Map((lists.get(thread) ?? NONE).map(j => [j.id, j]))
      const merged = new Map<string, Job>()
      for (const id of changed) {
        const job = current.get(id)
        if (job) merged.set(id, job)
      }
      for (const job of jobs) {
        if (job.thread_id !== thread) continue
        const old = current.get(job.id)
        if (!old && changed.has(job.id)) continue
        const age = old ? freshness(job, old) : 1
        merged.set(job.id, old && (age < 0 || (age === 0 && changed.has(job.id))) ? old : job)
      }
      some.delete(thread)
      replace(thread, order([...merged.values()]))
    },
    // Keep the last good list. Retry once, then on re-entry or reconnect.
    (error) => {
      if (pending.get(thread) !== changed) return
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        forget(thread)
        denied.add(thread)
        return
      }
      if (retry && shown.has(thread)) window.setTimeout(() => {
        if (pending.get(thread) === changed) read(thread, false)
      }, 1500)
      else {
        pending.delete(thread)
        failed.add(thread)
      }
    },
  )
}

/** `kept`: only this window lets go of it, his device keeps its cards (retire). */
function forget(thread: string, kept = false) {
  if (!kept) dropKept(thread)
  denied.delete(thread)
  recent.delete(thread)
  pending.delete(thread)
  failed.delete(thread)
  some.delete(thread)
  if (lists.has(thread)) replace(thread, NONE)
  lists.delete(thread)
  cards.delete(thread)
}

function retire(thread: string) {
  // Don't lose the in-flight attempt guard. A failed POST is reconciled on
  // return, never by replaying it or trusting the old snapshot after a gap.
  if (lists.get(thread)?.some(job => requests.has(attempt(job)))) {
    pending.delete(thread)
    failed.add(thread)
  } else forget(thread, true)
}

function clearJobs() {
  denied.clear()
  pending.clear()
  requests.clear()
  shown.clear()
  recent.clear()
  failed.clear()
  some.clear()
  for (const thread of lists.keys()) replace(thread, NONE)
  lists.clear()
  cards.clear()
}
// Whether the person signed in here had jobs when the hub last said how things stand: a guest has none, nor has a hub without
// them, and as the app starts nobody asks for what is refused.
const HAS = 'jobsFor'
let noted: string | null | undefined
function note() {
  const { state, keptAt } = store.data
  if (!state?.me || keptAt !== undefined) return
  const now = state.features?.includes(FEATURE) ? `${state.bot.id}:${state.me.id}` : null
  if (now === noted) return
  noted = now
  askMore(now ? '&jobs=1' : '')
  try { if (now) localStorage.setItem(HAS, now); else localStorage.removeItem(HAS) } catch { /* storage unavailable: read after the messages */ }
}
const had = () => {
  try { const who = localStorage.getItem(HAS); return who !== null && who === lastOwner() } catch { return false }
}
// The pages on their way with the jobs whose cards stand on them, and what the line said of those jobs meanwhile: undefined
// for one removed. The page may be from before that.
const coming = new Map<string, Set<Map<string, Job | undefined>>>()
/** The jobs of a page of messages, where this window has not read the thread's. */
function pageCards(thread: string): PageCards | undefined {
  if (lists.has(thread) || !(store.data.state ? available(thread) && !denied.has(thread) : had())) return
  const told = new Map<string, Job | undefined>(), all = coming.get(thread) ?? new Set()
  coming.set(thread, all.add(told))
  return {
    land(jobs = NONE) {
      // Its own reading is whole, and newer than any page.
      if (!available(thread) || denied.has(thread) || (lists.has(thread) && !pending.has(thread))) return
      const now = new Map((lists.get(thread) ?? NONE).map((j) => [j.id, j]))
      for (const job of jobs) {
        if (job.thread_id !== thread || told.has(job.id) || pending.get(thread)?.has(job.id)) continue
        const old = now.get(job.id)
        if (!old || freshness(job, old) > 0) now.set(job.id, job)
      }
      for (const [id, job] of told) if (job && !now.has(id)) now.set(id, job)
      if (!now.size) return
      // These are some of its jobs: what opens the thread reads them all.
      if (!lists.has(thread)) some.add(thread)
      if (!shown.has(thread)) { recent.add(thread); failed.add(thread) }
      replace(thread, order([...now.values()]))
    },
    drop() {
      all.delete(told)
      if (!all.size && coming.get(thread) === all) coming.delete(thread)
    },
  }
}
if (typeof window !== 'undefined') {
  store.onPageCards(pageCards)
  store.onViewerChange(clearJobs)
  store.onSnapshot(() => {
    note()
    for (const thread of new Set([...lists.keys(), ...pending.keys(), ...shown.keys()])) {
      if (available(thread)) continue
      const view = shown.get(thread)
      forget(thread)
      // A slide can hide the entire loss from the mounted reader's effect.
      // Resume it once at release. Recent chats wait for their next mount.
      if (view) store.whenTold(() => {
        if (shown.get(thread) === view && available(thread) && !pending.has(thread)) read(thread)
      })
    }
  })
}
if (typeof window !== 'undefined')
  store.onEvent((type, data) => {
    if (type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE') return clearJobs()
    if (type === 'CHANNEL_DELETE' || type === 'THREAD_DELETE') return forget(data.id)
    if (type === 'RESYNC') {
      for (const thread of shown.keys()) read(thread)
      for (const thread of recent) retire(thread)
      return
    }
    if (type !== 'THREAD_JOB') return
    const d = data as { thread_id: string; job?: Job; id?: string; deleted?: boolean }
    for (const told of coming.get(d.thread_id) ?? []) if (d.deleted ? d.id : d.job) told.set(d.deleted ? d.id! : d.job!.id, d.deleted ? undefined : d.job)
    if (!shown.has(d.thread_id) && !recent.has(d.thread_id)) return
    if (!available(d.thread_id) || denied.has(d.thread_id)) return
    const now = lists.get(d.thread_id) ?? NONE
    if (!lists.has(d.thread_id)) some.add(d.thread_id)
    if (d.deleted && d.id) {
      pending.get(d.thread_id)?.add(d.id)
      dropKeptJob(d.thread_id, d.id)
      replace(d.thread_id, now.filter((j) => j.id !== d.id))
    } else if (d.job && (!d.job.thread_id || d.job.thread_id === d.thread_id)) {
      // A delayed gateway snapshot must not resurrect a finished attempt,
      // replace a newer run, or turn an answered request back into a button.
      const incoming = d.job
      const current = now.find(j => j.id === incoming.id)
      if (current) {
        const age = freshness(incoming, current)
        if (age < 0) return
        // Two commits can share a millisecond. Only a read begun after this
        // frame can resolve the tie, including two different run ids.
        if (age === 0) {
          if (JSON.stringify(incoming) !== JSON.stringify(current)) read(d.thread_id)
          return
        }
      }
      pending.get(d.thread_id)?.add(d.job.id)
      replace(d.thread_id, order([d.job, ...now.filter((j) => j.id !== d.job!.id)]))
    }
  })

/** His press on what opens a chat asks for its messages (App.tsx), and for its jobs with them: asked for only once the chat
 *  stood there, they came after the messages, and what stands above a card moved as it took its message's place. */
export function readJobsAhead(thread: string) {
  if (!available(thread) || shown.has(thread) || pending.has(thread) || (lists.has(thread) && !failed.has(thread))) return
  recent.add(thread)
  read(thread, true, true)
}

/** One feature subscription per chat, even when the footer is hidden. */
export function useReadJobs(thread: string) {
  // Permission refresh retires the old view before the new channel list is
  // authorised. Reacquire the mounted reader only when that list is ready.
  const feature = useSyncExternalStore(store.subscribe, () => available(thread))
  const viewer = useSyncExternalStore(store.subscribe, () => store.data.viewerVersion)
  useEffect(() => {
    if (!feature) return
    const view = shown.get(thread) ?? { count: 0 }
    shown.set(thread, view)
    recent.delete(thread)
    if (++view.count === 1 && !pending.has(thread) && (!lists.has(thread) || failed.has(thread))) read(thread)
    return () => {
      if (shown.get(thread) !== view || --view.count) return
      shown.delete(thread)
      if (!available(thread)) return forget(thread)
      recent.add(thread)
      for (const id of recent) {
        if (recent.size <= KEEP_RECENT) break
        retire(id)
      }
    }
  }, [thread, feature, viewer])
}

/** A thread's jobs, newest first; empty until read and on a hub without them. */
export function useJobs(thread: string): Job[] {
  return useSyncExternalStore(useChanges(thread), () => lists.get(thread) ?? NONE)
}

/** The job whose card is this message (the bot's text bar), if any. */
export function useJobFor(thread: string, messageId: string): Job | null {
  return useSyncExternalStore(useChanges(`${thread}:${messageId}`), () => cards.get(thread)?.get(messageId) ?? (!cards.has(thread) || some.has(thread) ? keptCard(thread, messageId) : undefined) ?? null)
}

export const live = (j: Job) => j.state === 'running' || j.state === 'stalled'

// Both buttons address one attempt. A message or a job id alone can outlive it.
const attempt = (j: Job) => `cancel:${j.thread_id}:${j.id}:${j.run_id}`
const requests = new Map<string, { state: 'sending' | 'failed' }>()
const permitted = () => store.data.state?.hub_owner === true && store.data.state.features?.includes('job-cancel') === true
// A runner can withdraw support after refusing. Its answer still belongs to this run.
export const hasCancelStatus = (j: Job) => !!j.run_id && live(j) && (j.cancellable === true || j.cancel?.state === 'failed')
export function useJobCancel(j: Job) {
  const allowed = useSyncExternalStore(store.subscribe, permitted)
  const online = useSyncExternalStore(store.subscribe, () => store.data.online || store.data.quiet)
  // Bind the action to the rights that displayed the card or list row. After
  // loss and restoration the very same run can be visible again.
  useGrant(j.thread_id)
  const granted = grantGuard(j.thread_id)
  const key = attempt(j)
  const request = useSyncExternalStore(useChanges(key), () => requests.get(key)?.state)
  if (!allowed || !hasCancelStatus(j)) return null
  return { online, request, send: () => cancel(j, granted) }
}

async function cancel(j: Job, granted: () => boolean) {
  const viewer = store.data.viewerVersion
  const { thread_id: thread, id, run_id } = j
  if (!granted() || !available(thread) || denied.has(thread)) return
  const key = attempt(j)
  const current = () => lists.get(thread)?.find(job => job.id === id && job.run_id === run_id)
  const active = current()
  if (!permitted() || !(store.data.online || store.data.quiet) || !run_id || !active?.cancellable || !live(active) || active.cancel || requests.get(key)?.state === 'sending') return
  // A thread removal can retire a request without changing the viewer. Its
  // reply must never complete or clear a later request under the same key.
  const sending = { state: 'sending' } as const
  const owns = () => viewer === store.data.viewerVersion && requests.get(key) === sending
  requests.set(key, sending)
  tell(key)
  try {
    const { job } = await whenHubAnswers(() => call<{ job: Job }>(`/client/threads/${thread}/jobs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST', json: { run_id }, signal: AbortSignal.timeout(15_000),
    }), { again: false, within: STOP_WAIT_MS, gone: () => (owns() ? undefined : '') })
    if (!owns()) return
    const now = current()
    if (!now || !live(now) || now.cancel || !now.cancellable) return
    if (job.thread_id !== thread || job.id !== id || job.run_id !== run_id || !job.cancel) throw new Error('Unconfirmed request')
    // A late acknowledgement must not roll back progress or a finished run.
    pending.get(thread)?.add(id)
    replace(thread, lists.get(thread)!.map(item => item !== now ? item : live(job) ? { ...now, cancel: job.cancel } : job))
  } catch {
    if (!owns()) return
    requests.set(key, { state: 'failed' })
    tell(key)
    // The POST may have arrived. Reconcile, but never replay it automatically.
    read(thread)
  } finally {
    if (owns()) {
      requests.delete(key)
      tell(key)
    }
  }
}

export type Progress = Pick<Job, 'label' | 'value' | 'max' | 'unit' | 'state' | 'detail'>

/** A job with a number to reach: it draws its track and says how far, the track empty at 0, on the
 *  card and in the Jobs dock alike (before, the card drew nothing at 0 of 5 while the dock drew an
 *  empty bar). A job with no max has no track; its card keeps the clock instead. */
export const measured = (j: Pick<Progress, 'value' | 'max'>) => j.value !== null && j.max !== null && j.max > 0
/** A running job its bot says waits its turn reads as waiting, not as running. Only the bot's word
 *  counts: the detail's wording is never read for it. */
export const waits = (j: Pick<Job, 'state' | 'waiting'>) => j.state === 'running' && j.waiting === true

/** How far, in words. Zero is a meaningful position for a job with a max, and the last one of a failed job. */
export function amount(j: Progress) {
  if (j.state === 'done' && (j.max === null || j.value === null)) return j.value ? `${numberText(j.value)}${j.unit ? ` ${j.unit}` : ''} · 100%` : '100%'
  if (j.value === null || (j.value === 0 && !measured(j) && j.state !== 'failed')) return ''
  if (j.max === null) return `${numberText(j.value)}${j.unit ? ` ${j.unit}` : ''}`
  const pct = percent(j), far = reached(j)
  return far !== `${pct}%` && (pct || j.state === 'failed') ? `${far} · ${pct}%` : far
}
/** The same without its percent, of a job with a number to reach: "512 of 1,204 pictures". */
export const reached = (j: Progress) => (j.unit === '%' && j.max === 100 ? `${percent(j)}%` : `${numberText(j.value!)} of ${numberText(j.max!)}${j.unit ? ` ${j.unit}` : ''}`)
export const percent = (j: Progress) => (j.value === null || j.max === null ? null : Math.floor(part(j)!))
/** How far of 100, not rounded: where the bar stands (the words round down to a whole percent). */
export const part = (j: Progress) => (j.value === null || j.max === null ? null : Math.max(0, Math.min(100, (j.value / j.max) * 100)))
