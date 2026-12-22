// What his next message in a chat answers, as Discord keeps it: leaving the chat leaves it there, and here a restart
// does too, as for the words typed under it (draft.ts). On the device it is the message's id alone, never its text.
import { useEffect, useSyncExternalStore } from 'react'
import { api, ApiError, type Message } from './api.ts'
import { draftOf } from './input-owner.ts'
import { keepText } from './keep-text.ts'
import { store } from './store.ts'

export type Reply = { id: string; ping: boolean; message?: Message }
const PREFIX = 'reply:'
const replies = new Map<string, Reply | null>()
const watchers = new Set<() => void>()
const tell = () => watchers.forEach((notify) => notify())
const keyOf = (channelId: string) => PREFIX + draftOf(channelId).slice('draft:'.length)

function kept(key: string): Reply | null {
  try {
    const r = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Reply> | null
    return typeof r?.id === 'string' && typeof r.ping === 'boolean' ? { id: r.id, ping: r.ping } : null
  } catch { return null }
}
export function replyIn(channelId: string): Reply | null {
  const key = keyOf(channelId)
  if (!replies.has(key)) replies.set(key, kept(key))
  return replies.get(key)!
}
export function setReply(channelId: string, reply: Reply | null) {
  const key = keyOf(channelId)
  replies.set(key, reply)
  try {
    if (reply) keepText(key, JSON.stringify({ id: reply.id, ping: reply.ping }))
    else localStorage.removeItem(key)
  } catch { /* kept for as long as this page is open */ }
  tell()
}

// The same chat's box in another window is this box (draft.ts onOtherDraft).
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => {
  if (e.key !== null && !e.key.startsWith(PREFIX)) return
  if (e.key === null) replies.clear()
  else replies.delete(e.key)
  tell()
})
store.onViewerChange(() => { replies.clear(); tell() })
// Nothing is left to answer, as in Discord.
store.onEvent((type, data) => {
  if (type !== 'MESSAGE_DELETE' && type !== 'MESSAGE_DELETE_BULK' || !data.channel_id) return
  const reply = replyIn(data.channel_id)
  if (reply && (type === 'MESSAGE_DELETE' ? data.id === reply.id : data.ids?.includes(reply.id))) setReply(data.channel_id, null)
})

/** The message answered in this chat, once it is known. `read`: `list` is what the hub has, no longer only what this device kept. */
export function useReply(channelId: string, list: Message[] | undefined, read: boolean) {
  const reply = useSyncExternalStore((notify) => { watchers.add(notify); return () => void watchers.delete(notify) }, () => replyIn(channelId))
  const to = reply ? list?.find((m) => m.id === reply.id) ?? reply.message ?? null : null
  const missing = reply && !to && read
  useEffect(() => {
    if (!missing) return
    let on = true
    api.message(channelId, reply.id).then(
      (message) => { if (on) setReply(channelId, { ...reply, message }) },
      (error) => { if (on && error instanceof ApiError && error.status === 404) setReply(channelId, null) },
    )
    return () => { on = false }
  }, [channelId, reply, missing])
  return { replyTo: to, replyPing: reply?.ping ?? true }
}
