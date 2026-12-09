// A thread's long jobs (a download, a copy, a training run), as the hub keeps them (docs/live-jobs.md):
// read once per thread when it is first shown, then kept current from THREAD_JOB, and read again
// after a reconnect. No model turn anywhere: a script beside the job tells its machine's bot, the
// bot tells the hub, the hub tells every window that shows the thread. A hub without the feature
// answers nothing and nothing is asked.

import { useEffect, useSyncExternalStore } from 'react'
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
const listeners = new Set<() => void>()
const tell = () => {
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const has = () => store.data.state?.features?.includes(FEATURE) === true
// Newest first, as the hub lists them: the unfinished ones by when they last moved.
const order = (jobs: Job[]) => [...jobs].sort((a, b) => b.updated_at - a.updated_at)

function read(thread: string) {
  if (!has()) return
  asked.add(thread)
  void call<{ jobs: Job[] }>(`/client/threads/${thread}/jobs`).then(
    ({ jobs }) => {
      lists.set(thread, order(jobs))
      tell()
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
    if (d.deleted) lists.set(d.thread_id, now.filter((j) => j.id !== d.id))
    else if (d.job) lists.set(d.thread_id, order([d.job, ...now.filter((j) => j.id !== d.job!.id)]))
    tell()
  })

/** A thread's jobs, newest first; empty until read and on a hub without them. */
export function useJobs(thread: string): Job[] {
  const feature = useSyncExternalStore(store.subscribe, has)
  useEffect(() => {
    if (feature && !asked.has(thread)) read(thread)
  }, [thread, feature])
  return useSyncExternalStore(subscribe, () => lists.get(thread) ?? NONE)
}

/** The job whose card is this message (the bot's text bar), if any. */
export function useJobFor(thread: string, messageId: string): Job | null {
  return useJobs(thread).find((j) => j.message_id === messageId) ?? null
}

export const live = (j: Job) => j.state === 'running' || j.state === 'stalled'

/** How far, in words: "33.2 of 304.5 GB · 11%", "33.2 GB" with no max, "" with no value. */
export function amount(j: Job) {
  if (j.value === null) return ''
  const unit = j.unit ? ` ${j.unit}` : ''
  if (j.max === null) return `${j.value}${unit}`
  return `${j.value} of ${j.max}${unit} · ${percent(j)}%`
}
export const percent = (j: Job) => (j.value === null || j.max === null ? null : Math.max(0, Math.min(100, Math.floor((j.value / j.max) * 100))))
