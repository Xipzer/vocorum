import { useSyncExternalStore } from 'react'
import { api, ApiError, type Schedule } from './api.ts'
import { because } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { scheduledFiles, type ScheduleRequest } from './schedule-receipt.ts'
import { sessionActions } from './session-actions.ts'
import { store } from './store.ts'

const UNSURE = 'This message may have been sent. Check the chat before you send it again.'
// The failures (a row and the time it failed) the hub could not say arrived or not, and he was asked to
// look for. Kept over a fresh copy of the list, so the next press is his answer.
const unsure = new Set<string>()
const failure = (row: Schedule) => `${row.id}:${row.last_run_at}`

// Returning to a pending cancellation is distinct from a new scoped check.
export function cancellingSchedule(row?: Schedule) {
  return row ? busy(row) : [...pending.values()].some(current => current())
}

// The panel reads its list again as it opens. A row that comes back the same stays the row it is, with the menu he has
// open on it; one with a refusal begins anew, without it.
export const staysWhenRead = (row: Schedule) => busy(row) || !targets.get(row)?.error

// The tabs of Agents and channel scopes remount Scheduled. A DELETE still belongs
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
// it showed. Even an identical replacement starts a new question (but see staysWhenRead).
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

// Compare the whole wire row, including fields the list does not render
// (owner, flags, delivery, zone) and any attached message excerpt.
function sameOccurrence(row: Schedule, next: Schedule) {
  const fields = Object.keys(row)
  return row.status === 'pending' && Number.isSafeInteger(row.next_at) && Number.isSafeInteger(row.created_at) &&
    fields.length === Object.keys(next).length && fields.every(key => Object.hasOwn(next, key) &&
      JSON.stringify(Reflect.get(row, key)) === JSON.stringify(Reflect.get(next, key)))
}

async function cancel(row: Schedule, target: Target) {
  const viewer = store.viewerGuard()
  const current = () => viewer() && store.data.scheduled.includes(row)
  // Losing the question cannot undo a confirmed cancellation or a post.
  // Only the original target may dispatch or show a refusal.
  const attributable = () => targets.get(row) === target
  if (!current() || !attributable() || busy(row)) return
  pending.set(row.id, viewer)
  delete target.error
  changed()
  // The cross of one that failed says Dismiss: there is nothing left to cancel.
  const refused = row.status === 'pending' ? 'Not cancelled.' : 'Not dismissed.'

  // The pending list drops completed posts. Keep their receipt until the
  // response arrives, including while another tab of Agents is selected.
  let receipt: Schedule | undefined
  const stop = store.onEvent((type, data: Schedule) => {
    if (type === 'SCHEDULE_UPDATE' && data.id === row.id && viewer()) receipt = data
  })
  // A reconnect rebuilds the list. Only a positive acknowledgement can
  // follow an identical copy, never a socket replacement or a row that
  // disappeared and returned. Observe every change, even with the panel closed.
  let occurrence: Schedule | undefined = row
  const unwatch = store.onScheduled(() => {
    if (!occurrence) return
    const matches = store.data.scheduled.filter(s => s.id === row.id)
    const next = matches[0]
    if (matches.length !== 1 || !next || !viewer()) occurrence = undefined
    else if (next !== occurrence) {
      occurrence = store.data.inboxReads?.reminders === 'loading' && sameOccurrence(row, next) ? next : undefined
    }
  })
  try {
    const answer = await api.forget(row.id)
    if (!viewer()) return
    const confirmed = !!answer && typeof answer === 'object' && 'cancelled' in answer && answer.cancelled === row.id
    // The hub's event can take the row away before this answer: he pressed, so he is offered it either way.
    if (confirmed) store.notice(row.status === 'pending' ? 'Scheduled message cancelled' : 'Message dismissed', { label: 'Undo', run: () => void (row.status === 'pending' ? scheduleAgain : backInList)(row, viewer) })
    if (!occurrence || receipt) return
    if (!confirmed) {
      if (attributable()) target.error = 'The hub did not confirm this cancellation.'
      return
    }
    store.upsertScheduled({ ...occurrence, status: 'cancelled' })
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
        // Still there: the hub keeps it, so say so on the row that is shown now.
        const kept = receipt && targets.get(receipt)
        if (kept) kept.error = refused
        return
      }
    }
    if (attributable()) target.error = because(refused, error)
  } finally {
    unwatch()
    stop()
    if (pending.get(row.id) === viewer) pending.delete(row.id)
    changed()
    const latest = store.data.scheduled.find(s => s.id === row.id) ?? receipt
    if (viewer() && latest?.kind === 'message' && latest.channel_id === row.channel_id && latest.created_at === row.created_at) {
      if (latest.status === 'done') store.fail('Not cancelled: already posted.')
      else if (latest.last_run_at !== row.last_run_at && /^posted\b/.test(latest.last_result ?? '')) store.fail('Not cancelled: this one was already posted.')
    }
  }
}

// One that was not sent, dismissed a moment ago: it stands there again as not sent, its words with it.
async function backInList(row: Schedule, viewer: () => boolean) {
  if (!viewer()) return
  try {
    const back = await api.undismiss(row.id)
    if (viewer()) store.upsertScheduled(back)
  } catch (error) {
    if (viewer()) store.fail(because('The message is not back.', error))
  }
}

// The message he cancelled a moment ago, as it was. Its time may have come meanwhile: then it does not go,
// and where it was not taken its words stay in the list, to be read and copied.
async function scheduleAgain(row: Schedule, viewer: () => boolean) {
  if (!viewer()) return
  const { channel_id, content, files, cron, next_at, message_id } = row
  const { flags, zone, delivery, ping } = row as Schedule & { flags?: number; zone?: string | null; delivery?: ScheduleRequest['delivery'] | null; ping?: false }
  const keep = (why: string) => {
    edits.set(row.id, { viewer, channel: channel_id, was: content, text: content })
    changed()
    store.fail(why)
  }
  if (!cron && !(next_at && next_at > hubNow())) return keep('Not scheduled again: its time has passed.')
  try {
    await api.schedule({ channel_id, content, ...(flags && { flags }), ...(cron ? { cron, ...(zone && { zone }) } : { at: next_at! }), ...(delivery && { delivery }), ...(files && scheduledFiles(files)),
      ...(message_id && { message_id, ...(ping === false && { ping }) }) } as ScheduleRequest)
  } catch (error) {
    if (!viewer()) return
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) keep(because('Not scheduled again.', error))
    else store.fail('Could not confirm the schedule.', { action: { label: 'Check scheduled', run: () => sessionActions.scheduled?.(channel_id) } })
  }
}

// A failed message goes again only by his press, now or at a time: never by itself, and never as a
// repeat of a press whose answer was lost. Resolves when it is taken; a refusal stands on the row.
const sendingNow = new Set<string>()
async function resend(row: Schedule, target: Target, at: number | 'now', look: () => void) {
  const viewer = store.viewerGuard()
  const current = () => viewer() && store.data.scheduled.includes(row)
  if (row.status !== 'failed' || !current() || targets.get(row) !== target || busy(row)) return
  pending.set(row.id, viewer)
  if (at === 'now') sendingNow.add(row.id)
  delete target.error
  changed()
  try {
    const next = await api.resend(row.id, at, { status: row.status, next_at: row.next_at, last_run_at: row.last_run_at }, unsure.has(failure(row)))
    // A newer event already told what became of it.
    if (current() && next?.id === row.id) store.upsertScheduled(next)
  } catch (error) {
    if (!current()) return
    const now = error instanceof ApiError && error.status === 409 ? (error.body as { schedule?: Schedule | null } | undefined)?.schedule : undefined
    if (error instanceof ApiError && error.reason === 'may_have_sent') {
      unsure.add(failure(row))
      look()
    } else if (now?.id === row.id) {
      store.upsertScheduled(now)
      const shown = targets.get(now)
      if (shown) shown.error = 'This message changed. Here is the latest.'
    } else target.error = because('Not sent.', error)
  } finally {
    sendingNow.delete(row.id)
    if (pending.get(row.id) === viewer) pending.delete(row.id)
    changed()
  }
}

// The words being edited, by message. Kept while the list is closed or read again, and when the message
// was sent or cancelled meanwhile: what he typed goes only when he says so.
type Edit = { viewer: () => boolean; channel: string; was: string; text: string; saving?: boolean; error?: string }
const edits = new Map<string, Edit>()
async function save(id: string, edit: Edit) {
  const row = store.data.scheduled.find(s => s.id === id)
  if (!row || edit.saving || !(edit.text.trim() || row.files)) return
  if (edit.text === row.content) return leave(id)
  edit.saving = true
  delete edit.error
  changed()
  try {
    const next = await api.editScheduled(id, edit.text, edit.was)
    if (!edit.viewer()) return
    if (next?.content !== edit.text) edit.error = 'The hub did not confirm this change.'
    else {
      edits.delete(id)
      // It can have been sent or cancelled since: only the row that still stands takes the words.
      const now = store.data.scheduled.find(s => s.id === id)
      if (now) store.upsertScheduled({ ...now, content: next.content })
    }
  } catch (error) {
    if (!edit.viewer()) return
    const now = error instanceof ApiError && error.status === 409 ? (error.body as { schedule?: Schedule | null } | undefined)?.schedule : undefined
    if (now?.id === id) {
      store.upsertScheduled(now)
      edit.was = now.content
      edit.error = `Changed on another device to: ${now.content}. Save again to keep yours.`
    } else edit.error = because('Not saved.', error)
  } finally {
    edit.saving = false
    changed()
  }
}
function leave(id: string) {
  const edit = edits.get(id)
  edits.delete(id)
  changed()
  if (edit && edit.text !== edit.was) store.notice('Changes not saved', { label: 'Undo', run: () => {
    if (!edit.viewer() || edits.has(id)) return
    edits.set(id, edit)
    changed()
  } }, { plain: true })
}
export type ScheduledWords = { id: string; channel: string; text: string; busy: boolean; error?: string; onText: (text: string) => void; onSave: () => void; onCancel: () => void }
export function useScheduledEdits() {
  useSyncExternalStore(subscribe, () => revision)
  const shown = (id: string, edit: Edit): ScheduledWords => ({
    id, channel: edit.channel, text: edit.text, busy: !!edit.saving, error: edit.error,
    onText: (text: string) => { edit.text = text; changed() }, onSave: () => void save(id, edit), onCancel: () => leave(id),
  })
  for (const [id, edit] of edits) if (!edit.viewer()) edits.delete(id)
  return {
    of: (id: string) => { const edit = edits.get(id); return edit && shown(id, edit) },
    start: (row: Schedule) => {
      if (!edits.has(row.id)) edits.set(row.id, { viewer: store.viewerGuard(), channel: row.channel_id, was: row.content, text: row.content })
      changed()
    },
    // Edited here, and not in the list any more.
    gone: () => [...edits].filter(([id]) => !store.data.scheduled.some(s => s.id === id)).map(([id, edit]) => shown(id, edit)),
  }
}

export function useScheduledCancellation() {
  useSyncExternalStore(subscribe, () => revision)
  return (row: Schedule) => {
    const target = targets.get(row)!
    const asked = unsure.has(failure(row))
    return {
      key: target.key, busy: busy(row), sending: busy(row) && sendingNow.has(row.id), error: target.error ?? (asked ? UNSURE : undefined), asked,
      cancel: () => cancel(row, target).then(() => !target.error),
      resend: (at: number | 'now', look: () => void) => resend(row, target, at, look),
    }
  }
}
