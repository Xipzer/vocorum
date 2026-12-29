// The document owns the five seconds. Rows can disappear, move into selection or
// be shown in two places. Only the deadline may start a delete.
import { useSyncExternalStore } from 'react'
import { api, ApiError, type Channel, type Message } from './api.ts'
import { lostByReload } from './busy.ts'
import { whenHubAnswers } from './hub-away.ts'
import { currentInput } from './input-owner.ts'
import { can, P } from './perms.ts'
import { grantGuard, store } from './store.ts'
import { writtenOn } from './text.ts'
import { hubAway, isCalledOff } from './writes.ts'

export const UNDO_MS = 5000
type Entry = {
  id: string
  channel: string
  expected: string
  author: string
  revision: string
  words: string
  /** More has come to it since: an answer under way. */
  goesOn?: boolean
  around: string
  viewer: () => boolean
  granted: () => boolean
  timer: number
  rows: number
  state: 'waiting' | 'sent' | 'failed'
  /** Takes back what was said of its failure: a closer reason comes in its place. */
  unsay?: () => void
}
const entries = new Map<string, Entry>()
lostByReload(() => entries.size > 0)
const watchers = new Set<() => void>()
let snapshot: Entry[] = []
function changed() {
  snapshot = [...entries.values()]
  for (const w of watchers) w()
}
function watch(w: () => void) {
  watchers.add(w)
  return () => { watchers.delete(w) }
}
export const useDeletes = () => useSyncExternalStore(watch, () => snapshot)
export function useDeleteState(id: string) {
  return useSyncExternalStore(watch, () => entries.get(id)?.state)
}

// Compare what was selected, excluding read receipts, reactions and refreshed file URLs.
const revision = (m: Message) => JSON.stringify([m.edited_timestamp, m.content, around(m)])
const around = (m: Message) => JSON.stringify([
  m.id, m.channel_id, m.author.id, m.timestamp, m.type,
  m.attachments.map(a => [a.id, a.filename, a.description, a.spoiler, a.flags]), m.components ?? [], m.embeds,
])
function allowed(e: Entry, channel: Channel | undefined) {
  const mine = e.author === store.data.state?.me.id
  return channel?.id === e.channel && channel.permissions != null &&
    can(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | (mine ? 0n : P.MANAGE_MESSAGES), channel)
}
function sameTarget(e: Entry, row: Message | undefined): row is Message {
  return !!row && row.id === e.id && row.channel_id === e.channel && row.author?.id === e.author &&
    typeof row.delete_revision === 'string' && !!row.delete_revision.trim() && Array.isArray(row.attachments)
}
function unchanged(e: Entry, row: Message) {
  // An answer still being written is the one he deletes, with what has come to it since.
  if (sameTarget(e, row) && row.author.bot && writtenOn(e.words, row.content) && around(row) === e.around) {
    e.goesOn = true
    e.words = row.content
    e.expected = row.delete_revision!
    e.revision = revision(row)
  }
  return row.delete_revision === e.expected && revision(row) === e.revision
}
function valid(e: Entry) {
  const d = store.data
  if (!d.state?.features?.includes('delete-if-unchanged')) return false
  if (!e.viewer() || d.pendingAccess || !e.granted() || !allowed(e, store.channel(e.channel))) return false
  // Leaving a long history can evict its older rows. A missing cache entry is
  // checked against the hub at expiry, just like one still on screen.
  const row = d.messages[e.channel]?.list.find(m => m.id === e.id)
  return !row || unchanged(e, row)
}
function clear(e: Entry) {
  if (entries.get(e.id) !== e) return
  window.clearTimeout(e.timer)
  entries.delete(e.id)
  changed()
}
export function undoDelete(id: string) {
  const e = entries.get(id)
  if (e && e.state !== 'sent') clear(e)
}

// A split chat can show two copies, and switching panels can remove both
// without changing the main route. Offer the app's Undo while no row has it.
export function showInlineUndo(id: string) {
  const e = entries.get(id)
  if (!e || e.state !== 'waiting') return
  if (++e.rows === 1) changed()
  return () => {
    if (--e.rows === 0 && entries.get(id) === e) changed()
  }
}

// A regrant never revives an earlier decision. Keep checking during the reads
// at expiry too, so a delayed response cannot submit for a new entry or viewer.
function check() {
  for (const e of entries.values()) {
    if (e.state === 'waiting' ? !valid(e) : !e.viewer()) clear(e)
  }
}
store.subscribe(check)
store.onEvent((type, data) => {
  if (type === 'MESSAGE_DELETE') undoDelete(data.id)
  if (type === 'MESSAGE_DELETE_BULK') for (const id of data.ids) undoDelete(id)
  if (type === 'MESSAGE_UPDATE') {
    const e = entries.get(data.id)
    if (e?.state === 'waiting' && !unchanged(e, data)) clear(e)
  }
})
window.addEventListener('storage', check)
window.addEventListener('pagehide', () => {
  for (const e of entries.values()) if (e.state === 'waiting') clear(e)
})

export function deleteAfterUndo(channel: string, message: Message) {
  const { id, author } = message
  if (message.local || message.pending || message.private_reply || !/^\d+$/.test(id)) return
  const prior = entries.get(id)
  if (prior && prior.state !== 'failed') return
  // Bind the decision to the revision on screen. A later read must never
  // supply a missing precondition or authorise a different revision.
  const expected = message.delete_revision
  if (!store.data.state?.features?.includes('delete-if-unchanged') || channel !== message.channel_id ||
      typeof expected !== 'string' || !expected.trim()) {
    return store.fail('Shift Delete isn’t available for this message.')
  }
  const viewer = store.viewerGuard(), owner = store.settingsViewer()
  const e: Entry = {
    id, channel, expected, author: author.id, words: message.content, around: around(message), revision: revision(message), state: 'waiting', timer: 0, rows: 0,
    viewer: () => viewer() && owner === store.settingsViewer() && currentInput(),
    granted: grantGuard(channel),
  }
  if (!valid(e)) return store.fail('Could not delete this message. Check the chat and try again.')
  e.timer = window.setTimeout(() => void expire(e), UNDO_MS)
  entries.set(id, e)
  changed()
}

// Said over the box; the entry goes once nothing more is to be learned of it (expire).
function failed(e: Entry, failure: string) {
  if (entries.get(e.id) !== e || !e.viewer()) return clear(e)
  e.state = 'failed'
  e.unsay?.()
  e.unsay = store.fail(failure, { chat: e.channel })
  changed()
}

function missing(e: Entry) {
  failed(e, 'Couldn’t delete the message.')
  if (entries.get(e.id) !== e) return
  return store.recheckHistoryRow(e.channel, e.id, () =>
    (!entries.has(e.id) || entries.get(e.id) === e) && valid(e))
}

// Distinguish a missing message from a missing channel. The channel check
// must still succeed before an expiry read can trigger a history refresh.
function readTarget(e: Entry) {
  return api.message(e.channel, e.id).catch(error => {
    if (error instanceof ApiError && error.status === 404) return error
    throw error
  })
}

// A conflict can be an edit or a change in access. Never retry the write.
async function stale(e: Entry, target?: Message) {
  failed(e, 'Couldn’t delete the message.')
  if (entries.get(e.id) !== e || !valid(e)) return
  const latest = target ?? await readTarget(e).catch(() => undefined)
  if (latest instanceof ApiError) return missing(e)
  if (!sameTarget(e, latest) || !valid(e) || (entries.has(e.id) && entries.get(e.id) !== e) || unchanged(e, latest)) return
  store.replaceMessage(latest, row => unchanged(e, row))
  failed(e, 'The message changed. It wasn’t deleted.')
}

// An answer under way has a new revision several times a second, one more by the time its last is named. Where it has only gone
// on since, it goes by its id, as the menu's Delete does.
async function wentOn(e: Entry) {
  if (!e.goesOn) return false
  const was = e.expected, now = await readTarget(e)
  return !(now instanceof ApiError) && entries.get(e.id) === e && e.viewer() && e.granted() && unchanged(e, now) && e.expected !== was
}

// With the hub away as the time runs out (a restart) it waits, its Undo still there, and goes once the hub is back.
async function expire(e: Entry) {
  if (entries.get(e.id) !== e || e.state !== 'waiting') return
  if (!valid(e)) return clear(e)
  const done = () => {
    if (e.viewer()) store.removeMessages(e.channel, [e.id])
    clear(e)
  }
  // It went out and its answer was lost: a message that is gone by then was deleted by it.
  let unsure = false
  const send = async () => {
    const [channel, target] = await Promise.all([api.channel(e.channel), readTarget(e)])
    if (entries.get(e.id) !== e || !valid(e)) return clear(e)
    if (!allowed(e, channel)) throw new Error('You no longer have permission to delete this message.')
    if (target instanceof ApiError) return unsure ? done() : missing(e)
    if (!sameTarget(e, target)) return failed(e, 'Couldn’t verify the message. It wasn’t deleted.')
    if (!unchanged(e, target)) return stale(e, target)
    e.state = 'sent'
    const request = api.removeIfUnchanged(e.channel, e.id, e.expected)
    changed()
    await request.catch(async error => {
      if (error instanceof ApiError && error.status === 409 && await wentOn(e)) return api.remove(e.channel, e.id)
      throw error
    }).then(done, error => {
      if (error instanceof ApiError && error.status === 404) return missing(e)
      if (error instanceof ApiError && error.status === 409) return stale(e)
      unsure ||= hubAway(error)
      throw error
    })
  }
  try {
    await whenHubAnswers(send, { gone: () => (entries.get(e.id) === e && valid(e) ? undefined : '') })
  } catch (error) {
    if (isCalledOff(error)) return clear(e)
    const detail = error instanceof Error ? error.message : undefined
    failed(e, detail === 'You can only delete your own messages' ? detail : 'Couldn’t delete the message.')
  } finally {
    if (entries.get(e.id) === e && (e as Entry).state === 'failed') clear(e)
  }
}
