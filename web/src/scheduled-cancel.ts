import { useSyncExternalStore } from 'react'
import { api, ApiError, type Schedule } from './api.ts'
import { store } from './store.ts'

// Dashboard tabs and channel scopes remount Scheduled. A DELETE still belongs
// to its viewer and schedule until it settles, even with no panel mounted.
const pending = new Map<string, () => boolean>()
const errors = new WeakMap<Schedule, string>()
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

async function cancel(row: Schedule) {
  const viewer = store.viewerGuard()
  // The same id can already be showing a new occurrence or a failure. Only
  // the exact row the user acted on can be retired by this acknowledgement.
  const current = () => viewer() && store.data.scheduled.includes(row)
  if (!current() || busy(row)) return
  pending.set(row.id, viewer)
  errors.delete(row)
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
      errors.set(row, 'The hub did not confirm this cancellation.')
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
    errors.set(row, error instanceof Error ? error.message : 'Could not cancel this message.')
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
  return { busy, cancel, errors }
}
