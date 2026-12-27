// A fresh pin announcement, not older history or an edit to a pinned message.
// Keep the targets across channel changes until the pin list has shown them.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { onIncoming, store, useStore } from './store.ts'
import { api, type Message } from './api.ts'
import { couldNotRead } from './failure.ts'
import { keptAt } from './kept.ts'
import { known, refused, saysFailed, useWhenBack } from './known.ts'

type News = Readonly<Record<string, readonly string[]>>
const NONE: News = {}
// On the device too, for the account of now: a page opened again still has them to show.
let place: ReturnType<typeof keptAt<News>> | undefined
let pending = NONE
const news = () => {
  if (place?.mine()) return pending
  place = keptAt<News>('pin-news', (all) => (Object.keys(all).length ? all : null))
  return (pending = place.get() ?? NONE)
}
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function update(channelId: string, ids: readonly string[]) {
  const { [channelId]: _, ...rest } = news()
  pending = ids.length ? { ...rest, [channelId]: ids } : rest
  place!.set(pending)
  for (const notify of listeners) notify()
}

export function clearPinNews(channelId: string, ids: readonly string[]) {
  const current = news()[channelId]
  if (!current) return
  const left = current.filter(id => !ids.includes(id))
  if (left.length !== current.length) update(channelId, left)
}

onIncoming(message => {
  const id = message.message_reference?.message_id
  if (message.type !== 6 || !id) return
  const current = news()[message.channel_id] ?? []
  if (!current.includes(id)) update(message.channel_id, [...current, id])
})

store.onEvent((type, data) => {
  if (!news()[data?.channel_id]) return
  if (type === 'MESSAGE_DELETE_BULK') clearPinNews(data.channel_id, data.ids)
  if (type === 'MESSAGE_DELETE' || (type === 'MESSAGE_UPDATE' && !data.pinned)) clearPinNews(data.channel_id, [data.id])
})

export function usePinNews(channelId: string) {
  return useSyncExternalStore(subscribe, () => news()[channelId])
}

const lists = known<Message[]>()
store.onEvent((type, data) => {
  const gone: string[] = type === 'MESSAGE_DELETE' || (type === 'MESSAGE_UPDATE' && !data.pinned) ? [data.id] : type === 'MESSAGE_DELETE_BULK' ? data.ids : []
  if (gone.length) lists.revise((pins, id) => id === data.channel_id ? pins.filter(m => !gone.includes(m.id)) : pins)
  else if (type === 'MESSAGE_UPDATE') lists.revise((pins, id) => id === data.channel_id ? pins.map(m => m.id === data.id ? { ...m, ...data } : m) : pins)
})

// Panels, command cards and pinned output must all discard the old response
// before a permissions change can show private content (known.ts says what a lost connection leaves).
export function usePins(channelId: string, key = '', acknowledge = false) {
  const access = useStore(d => (channelId ? d.accessVersion : undefined))
  const [attempt, setAttempt] = useState(0)
  const [view, setView] = useState<{ channelId: string; access?: number; pins?: Message[]; error?: string }>()
  useEffect(() => {
    if (!channelId) return
    let live = true
    // The list can hold messages the chat has not loaded, so it hears of them itself: also of those while it is read.
    const changed = new Map<string, Message | null>()
    const follow = (m: Message) => { const now = changed.get(m.id); return now === undefined ? [m] : now?.pinned ? [{ ...m, ...now }] : [] }
    const off = store.onEvent((type, data) => {
      if (data?.channel_id !== channelId) return
      if (type === 'MESSAGE_UPDATE') changed.set(data.id, data as Message)
      else if (type === 'MESSAGE_DELETE') changed.set(data.id, null)
      else if (type === 'MESSAGE_DELETE_BULK') for (const id of data.ids) changed.set(id, null)
      else return
      setView(previous => previous?.pins && previous.channelId === channelId && previous.access === access ? { ...previous, pins: previous.pins.flatMap(follow) } : previous)
    })
    setView(previous => previous?.pins?.length ? previous : undefined)
    const had = news()[channelId] ?? []
    api.pins(channelId).then(({ messages }) => {
      if (!live || store.data.accessVersion !== access) return
      const pins = messages.flatMap(follow)
      lists.set(channelId, pins, channelId)
      setView({ channelId, access, pins })
      // Also one unpinned while this page heard nothing: the list no longer has it.
      if (acknowledge) clearPinNews(channelId, [...had, ...messages.map(m => m.id)])
    }, (e: unknown) => {
      if (!live) return
      if (refused(e)) lists.drop(channelId)
      setView({ channelId, access, error: couldNotRead('Couldn’t load the pinned messages.', e) })
    })
    return () => { live = false; off() }
  }, [channelId, access, key, acknowledge, attempt])
  const current = view?.channelId === channelId && view.access === access ? view : undefined
  const remove = (ids: readonly string[]) => {
    lists.revise((pins, id) => id === channelId ? pins.filter(m => !ids.includes(m.id)) : pins)
    setView(prev => prev?.pins && prev.channelId === channelId && prev.access === access
      ? { ...prev, pins: prev.pins.filter(m => !ids.includes(m.id)) } : prev)
  }
  useWhenBack(Boolean(current?.error), () => setAttempt(n => n + 1))
  const pins = current?.pins ?? lists.get(channelId)
  return { pins, error: saysFailed(pins) ? current?.error : undefined, remove, retry: () => setAttempt(n => n + 1) }
}
