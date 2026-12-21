import { useSyncExternalStore } from 'react'
import { api, ApiError, type Schedule } from './api.ts'
import { store } from './store.ts'

// Returning to a pending cancellation is distinct from a new scoped check.
export function cancellingSchedule(row?: Schedule) {
  return row ? busy(row) : [...pending.values()].some(current => current())
}

// Dashboard tabs and channel scopes remount Scheduled. A DELETE still belongs
// to its viewer and schedule until it settles, even with no panel mounted.
const pending = new Map<string, () => boolean>()
const listeners = new Set<() => void>()
let revision = 0
function changed() {
  revision++
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const busy = (row: Schedule) => pending.get(row.id)?.() ?? false

// A question and its refusal belong to the exact list row and the access
// it showed. Even an identical replacement starts a new question.
// A fresh question can still cancel an owned message in an inaccessible channel.
type Target = { key: number; access: string; error?: string }
let serial = 0
let targets = new Map<Schedule, Target>()
function destination(row: Schedule) {
  const channel = store.channel(row.channel_id)
  const { pendingAccess } = store.data
  const guild = store.guildOf(row.channel_id)
  if (pendingAccess?.has('*') || (channel && guild && pendingAccess?.has(guild))) return 'checking'
  return channel ? `listed:${guild}` : 'missing'
}
function refresh() {
  if (!targets.size && !store.data.scheduled.length) return
  const next = new Map<Schedule, Target>()
  let retired = targets.size !== store.data.scheduled.length
  for (const row of store.data.scheduled) {
    const old = targets.get(row)
    const access = destination(row)
    if (old?.access === access) next.set(row, old)
    else {
      next.set(row, { key: ++serial, access })
      retired = true
    }
  }
  targets = next
  if (retired) changed()
}
if (typeof window !== 'undefined') {
  refresh()
  store.onScheduled(refresh)
  store.onSnapshot(refresh) // Only after the snapshot and intervening events agree.
  store.onEvent(type => {
    if (type === 'CHANNEL_DELETE' || type === 'THREAD_DELETE' || type === 'CHANNEL_CREATE' || type === 'THREAD_CREATE' ||
        type === 'CHANNEL_UPDATE' || type === 'THREAD_UPDATE') refresh()
  })
}

async function cancel(row: Schedule, target: Target) {
  const viewer = store.viewerGuard()
  // The same id can already be showing a new occurrence or a failure. Only
  // the exact row the user acted on can be retired by this acknowledgement.
  const current = () => viewer() && store.data.scheduled.includes(row)
  // Losing the question cannot undo a confirmed cancellation or a post.
  // Only the original target may dispatch or show a refusal.
  const attributable = () => targets.get(row) === target
  if (!current() || !attributable() || busy(row)) return
  pending.set(row.id, viewer)
  delete target.error
  changed()

  // The pending list drops completed posts. Keep their receipt until the
  // response arrives, including while another Dashboard tab is selected.
  let receipt: Schedule | undefined
  const stop = store.onEvent((type, data: Schedule) => {
    if (type === 'SCHEDULE_UPDATE' && data.id === row.id && viewer()) receipt = data
  })
  try {
    const answer = await api.forget(row.id)
    if (!current()) return
    if (!answer || typeof answer !== 'object' || !('cancelled' in answer) || answer.cancelled !== row.id) {
      if (attributable()) target.error = 'The hub did not confirm this cancellation.'
      return
    }
    store.upsertScheduled({ ...row, status: 'cancelled' })
  } catch (error) {
    if (!current()) return
    // A post can win without its socket event reaching this window. Read
    // once on that conflict, never repeat the DELETE or replace other rows.
    if (error instanceof ApiError && error.status === 404) {
      const result = await api.schedules().catch(() => null)
      if (!current()) return
      if (result) {
        receipt = result.schedules.find(s => s.id === row.id && s.kind === 'message')
        store.upsertScheduled(receipt ?? { ...row, status: 'dismissed' })
        return
      }
    }
    if (attributable()) target.error = error instanceof Error ? error.message : 'Could not cancel this message.'
  } finally {
    stop()
    if (pending.get(row.id) === viewer) pending.delete(row.id)
    changed()
    const latest = store.data.scheduled.find(s => s.id === row.id) ?? receipt
    if (viewer() && latest?.kind === 'message' && latest.channel_id === row.channel_id && latest.created_at === row.created_at) {
      if (latest.status === 'done') store.notice('This message has already been posted.')
      else if (latest.last_run_at !== row.last_run_at && /^posted\b/.test(latest.last_result ?? '')) store.notice('This occurrence has already been posted.')
    }
  }
}

export function useScheduledCancellation() {
  useSyncExternalStore(subscribe, () => revision)
  return (row: Schedule) => {
    const target = targets.get(row)!
    return { key: target.key, busy: busy(row), error: target.error, cancel: () => void cancel(row, target) }
  }
}
