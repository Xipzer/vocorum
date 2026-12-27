// What a chat's card in Unreads shows: how many messages he has not read, the newest of them and
// where they begin. One read when the card opens; after that the live events keep it.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, type Message } from './api.ts'
import { snowflakeGt, store, useLast } from './store.ts'
import { known } from './known.ts'
import { repeats } from './relayed.ts'

const PAGE = 100
export type UnreadLines = {
  /** The newest unread messages, newest first. */
  lines: Message[]
  count: number
  /** There are more than `count`. */
  capped: boolean
  /** The oldest unread message. */
  first?: string
  /** The newest message of the chat, also one that has no line. */
  to?: string
}
const NONE: UnreadLines = { lines: [], count: 0, capped: false }

/** What has a row in the chat is a line here. */
const isLine = (m: Message) => !m.board_carrier && !repeats(m)

const cards = known<UnreadLines>()
/** What the card showed last, while nothing was said or read there since. */
const cardOf = (channelId: string, seen: string | undefined) => {
  const kept = cards.get(`${channelId}:${seen}`)
  return kept?.to && kept.to === store.last(channelId) ? kept : undefined
}
store.onEvent((type, d) => {
  if (type === 'MESSAGE_UPDATE' || type === 'MESSAGE_DELETE' || type === 'MESSAGE_DELETE_BULK') cards.revise((kept, key) => key.startsWith(`${d.channel_id}:`) ? undefined : kept)
})

// The cards whose messages could not be read. They say so once for all of them, above the list.
const failed = new Map<string, () => void>()
const watching = new Set<() => void>()
const fail = (channelId: string, again?: () => void) => {
  if (again ? failed.get(channelId) === again : !failed.has(channelId)) return
  if (again) failed.set(channelId, again)
  else failed.delete(channelId)
  for (const tell of watching) tell()
}
const watch = (tell: () => void) => (watching.add(tell), () => void watching.delete(tell))
export function useUnreadFailed() {
  return { failed: useSyncExternalStore(watch, () => failed.size) > 0, retry: () => { for (const again of [...failed.values()]) again() } }
}

/** null: not read yet. */
export function useUnreadLines(channelId: string, seen: string | undefined, show: number, off: boolean): UnreadLines | null {
  const [shown, setShown] = useState<UnreadLines | null>(() => off ? null : cardOf(channelId, seen) ?? null)
  const last = useLast(channelId)
  const check = useRef<() => void>(undefined)
  useEffect(() => {
    if (off) return
    let live = true
    let reading = 0
    let ids: Set<string> | null = null
    let lines: Message[] = []
    let first: string | undefined
    let to: string | undefined
    let capped = false
    // Changes heard while a read is on its way: its page can be older than they are.
    let heard: Map<string, { m: Message; made: boolean } | null> | null = null
    const fresh = (id: string) => !seen || snowflakeGt(id, seen)
    const publish = () => {
      if (!live) return
      fail(channelId)
      const card = { lines, count: ids!.size, capped, first, to }
      cards.set(`${channelId}:${seen}`, card)
      setShown(card)
    }
    const upTo = (id: string | undefined) => { if (id && (!to || snowflakeGt(id, to))) to = id }
    const add = (m: Message) => {
      if (ids!.has(m.id)) return
      if (ids!.size < PAGE) ids!.add(m.id)
      else capped = true
      if (!first || snowflakeGt(first, m.id)) first = m.id
      lines = [...lines, m].sort((a, b) => (snowflakeGt(a.id, b.id) ? -1 : 1)).slice(0, show)
    }

    const read = async () => {
      const turn = ++reading
      const during = heard = new Map<string, { m: Message; made: boolean } | null>()
      to = undefined
      try {
        const page = await api.newest(channelId, PAGE)
        const unread = page.messages.filter((m) => isLine(m) && fresh(m.id))
        // A page full of unread messages does not reach the first of them.
        const begins = seen && page.hasMore && page.messages.every((m) => fresh(m.id))
          ? (await api.messagesAfter(channelId, seen, 5)).messages.find(isLine)?.id : undefined
        if (!live || turn !== reading) return
        ids = new Set()
        lines = []
        first = undefined
        capped = seen ? Boolean(begins && begins !== unread[0]?.id) : page.hasMore
        for (const m of unread) if (during.get(m.id) !== null) add({ ...m, ...during.get(m.id)?.m })
        for (const h of during.values()) if (h?.made) add(h.m)
        if (begins) first = begins
        upTo(page.messages.findLast((m) => !m.board_carrier)?.id)
        publish()
      } catch {
        if (!live || turn !== reading || ids) return
        setShown(NONE)
        fail(channelId, again)
      } finally {
        if (turn === reading) heard = null
      }
    }

    const again = () => { setShown(null); void read() }
    const gone = (these: string[]) => {
      for (const id of these) heard?.set(id, null)
      if (!ids) return
      // The line under a deleted one, or the next first, is not held here.
      const again = these.some((id) => id === first || lines.some((m) => m.id === id))
      const held = these.filter((id) => ids!.delete(id)).length
      if (again) void read()
      else if (held) publish()
    }
    const stop = store.onEvent((type, d) => {
      if (d?.channel_id !== channelId) return
      if (type === 'MESSAGE_CREATE' && !d.board_carrier && fresh(d.id)) {
        upTo(d.id)
        if (isLine(d)) heard?.set(d.id, { m: d, made: true })
        if (ids) { if (isLine(d)) add(d); publish() }
      } else if (type === 'MESSAGE_UPDATE') {
        const change = (m?: Message): Message => ({ ...m, ...d })
        const before = heard?.get(d.id)
        if (before !== null) heard?.set(d.id, { m: change(before?.m), made: before?.made === true })
        if (lines.some((m) => m.id === d.id)) {
          lines = lines.map((m) => (m.id === d.id ? change(m) : m))
          publish()
        }
      } else if (type === 'MESSAGE_DELETE') gone([d.id])
      else if (type === 'MESSAGE_DELETE_BULK') gone(d.ids)
    })
    // The chat moved past what was heard, as after a reconnect or a read that failed.
    check.current = () => {
      const newest = store.last(channelId)
      if (!heard && newest && (!ids || snowflakeGt(newest, to ?? seen))) void read()
    }
    void read()
    return () => {
      live = false
      check.current = undefined
      fail(channelId)
      stop()
    }
  }, [channelId, seen, show, off])
  useEffect(() => check.current?.(), [last])
  return shown
}
