// A thread's long jobs (a download, a copy, a training run), as the hub keeps them (docs/live-jobs.md):
// read once per thread when it is first shown, then kept current from THREAD_JOB, and read again
// after a reconnect. No model turn anywhere: a script beside the job tells its machine's bot, the
// bot tells the hub, the hub tells every window that shows the thread. A hub without the feature
// answers nothing and nothing is asked.

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { call } from './api.ts'
import { store } from './store.ts'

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
  stale_after_s: number
  /** Hub-clock ms. */
  started_at: number
  updated_at: number
  ended_at: number | null
}

const FEATURE = 'jobs'
const NONE: Job[] = []
const lists = new Map<string, Job[]>()
const asked = new Set<string>()
// How long each job took between its last two reports (hub clock both, so no clock of this device in it),
// learned as the reports arrive: the time its bar takes to reach the newer one.
const gaps = new Map<string, number>()
const gapKey = (j: Pick<Job, 'thread_id' | 'id'>) => `${j.thread_id}/${j.id}`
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
function tell(key: string) {
  listeners.get(key)?.forEach((notify) => notify())
}
function replace(thread: string, jobs: Job[]) {
  const before = cards.get(thread)
  const next = new Map<string, Job>()
  // Lists are newest first. If two jobs share a message, show the newest.
  for (const job of jobs) if (job.message_id && !next.has(job.message_id)) next.set(job.message_id, job)
  lists.set(thread, jobs)
  cards.set(thread, next)
  tell(thread)
  for (const [id, job] of next) if (before?.get(id) !== job) tell(`${thread}:${id}`)
  if (before) for (const id of before.keys()) if (!next.has(id)) tell(`${thread}:${id}`)
}
const has = () => store.data.state?.features?.includes(FEATURE) === true
// Newest first, as the hub lists them: the unfinished ones by when they last moved.
const order = (jobs: Job[]) => [...jobs].sort((a, b) => b.updated_at - a.updated_at)

function read(thread: string) {
  if (!has()) return
  asked.add(thread)
  void call<{ jobs: Job[] }>(`/client/threads/${thread}/jobs`).then(
    ({ jobs }) => {
      replace(thread, order(jobs))
    },
    // Out of reach: what was read stays; the reconnect reads again.
    () => {},
  )
}

if (typeof window !== 'undefined')
  store.onEvent((type, data) => {
    if (type === 'RESYNC') for (const thread of asked) read(thread)
    if (type !== 'THREAD_JOB') return
    const d = data as { thread_id: string; job?: Job; id?: string; deleted?: boolean }
    const now = lists.get(d.thread_id) ?? NONE
    if (d.deleted) {
      replace(d.thread_id, now.filter((j) => j.id !== d.id))
      if (d.id) gaps.delete(gapKey({ thread_id: d.thread_id, id: d.id }))
    } else if (d.job) {
      const before = now.find((j) => j.id === d.job!.id)
      // A report moves updated_at; the hub calling the job stalled does not.
      if (before && d.job.updated_at > before.updated_at) gaps.set(gapKey(d.job), d.job.updated_at - before.updated_at)
      replace(d.thread_id, order([d.job, ...now.filter((j) => j.id !== d.job!.id)]))
    }
  })

/** One feature subscription per chat, even when the footer is hidden. */
export function useReadJobs(thread: string) {
  const feature = useSyncExternalStore(store.subscribe, has)
  useEffect(() => {
    if (feature && !asked.has(thread)) read(thread)
  }, [thread, feature])
}

/** A thread's jobs, newest first; empty until read and on a hub without them. */
export function useJobs(thread: string): Job[] {
  return useSyncExternalStore(useChanges(thread), () => lists.get(thread) ?? NONE)
}

/** The job whose card is this message (the bot's text bar), if any. */
export function useJobFor(thread: string, messageId: string): Job | null {
  return useSyncExternalStore(useChanges(`${thread}:${messageId}`), () => cards.get(thread)?.get(messageId) ?? null)
}

export const live = (j: Job) => j.state === 'running' || j.state === 'stalled'

/** How far, in words: "33.2 of 304.5 GB · 11%", "33.2 GB" with no max, "" with no value. */
export function amount(j: Job) {
  if (j.value === null) return ''
  const unit = j.unit ? ` ${j.unit}` : ''
  if (j.max === null) return `${j.value}${unit}`
  return `${j.value} of ${j.max}${unit} · ${percent(j)}%`
}
export const percent = (j: Job) => (j.value === null || j.max === null ? null : Math.floor(part(j)!))
/** How far of 100, not rounded: where the bar stands (the words round down to a whole percent). */
export const part = (j: Job) => (j.value === null || j.max === null ? null : Math.max(0, Math.min(100, (j.value / j.max) * 100)))

// A job that reports every ten minutes does not keep its bar ten minutes behind its number.
const GLIDE_MAX_MS = 30_000
/** How long a running job's bar takes to reach its newest report: the time the job took to get there, so
 *  the bar moves at the job's own pace and is still moving when the next report comes. Null until two
 *  reports were seen, and for a job that is not running. */
export function glide(j: Job): number | null {
  const gap = j.state === 'running' ? gaps.get(gapKey(j)) : undefined
  return gap === undefined ? null : Math.min(gap, GLIDE_MAX_MS)
}
