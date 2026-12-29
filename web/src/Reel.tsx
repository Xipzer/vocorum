// The pictures and films of a chat one after another in the viewer: from the one he opened he goes on to those of the messages
// before and after it, as in a phone's own album. What the page has of the chat is there at once; what lies further is asked of
// the hub's search as he comes near it, and nothing behind the viewer moves for it.

import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api, type Message } from './api.ts'
import { hasOf, useMediaSearch } from './Finds.tsx'
import { kindOf, Lightbox, unavailableFile, type Posted, type Viewable } from './Media.tsx'
import { isSpoiler, listedFiles } from './spoiler-file.ts'
import { snowflakeGt, store, useStore, type ChannelMessages } from './store.ts'
import { snowflakeTime } from './thread-list.ts'

/** The chat whose pictures follow one another. `posted`: who sent one of its messages. */
export type ChatReel = { channel: string; posted: (m: Message) => Posted; jump: (id: string) => void }
export const ReelOf = createContext<ChatReel | null>(null)

type End = -1 | 1
/** What is on the page around a message without a hole, and whether the chat begins and ends there. */
export function stretchAround(page: ChannelMessages | undefined, id: string | undefined): { list: Message[]; ends: End[] } {
  const at = page?.list.findIndex((m) => m.id === id) ?? -1
  if (!page || at < 0) return { list: [], ends: [] }
  const { list, gaps = [] } = page
  let from = at, to = at
  while (from > 0 && !gaps.some((g) => g.before === list[from]!.id || g.after === list[from - 1]!.id)) from--
  while (to < list.length - 1 && !gaps.some((g) => g.after === list[to]!.id || g.before === list[to + 1]!.id)) to++
  return { list: list.slice(from, to + 1), ends: [...(from === 0 && !page.hasMore ? [-1 as const] : []), ...(to === list.length - 1 && !page.staleFrom ? [1 as const] : [])] }
}

const picturesOf = (m: Message, chat: ChatReel, close: () => void): Viewable[] => m.local || m.private_reply ? [] : listedFiles(m)
  .filter((a) => /image|video/.test(kindOf(a)) && !isSpoiler(a) && !unavailableFile(a))
  .map((a) => ({ url: a.url, name: a.filename, tint: a.tint, alt: a.description, size: a.size, width: a.width, height: a.height, video: kindOf(a) === 'video', fileId: a.id,
    reel: { id: `${m.id}/${a.id}`, message: m.id, posted: () => chat.posted(m), jump: () => { close(); chat.jump(m.id) } } }))

// Whole days, two on: whatever the hub's zone is, the message itself is among what is found.
const DAY = 86_400_000
const day = (id: string, by: number) => new Date(snowflakeTime(id) + by * DAY).toISOString().slice(0, 10)
// So many pages at most are read for one step on: a day with thousands of pictures is not read through at a swipe.
const PAGES = 8

const ownId = (i: number) => `own/${i}`
/** `message`: whose pictures `own` are; without one there are only those. */
function useReel(own: Viewable[], message: string | undefined, chat: ChatReel, onClose: () => void) {
  const closes = useRef(onClose)
  closes.current = onClose
  const [close] = useState(() => () => closes.current())
  const page = useStore((d) => d.messages[chat.channel]), has = hasOf('media', useMediaSearch())
  const near = useMemo(() => stretchAround(page, message), [page, message])
  const [far, setFar] = useState<{ found: Message[]; ends: End[] }>({ found: [], ends: [] })
  const asks = useRef(new Map<End, { q: string; offset: number; busy: boolean }>())
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    const off = store.onEvent((type, d) => {
      const gone: string[] = type === 'MESSAGE_DELETE' ? [d.id] : type === 'MESSAGE_DELETE_BULK' ? d.ids : []
      if (gone.length) setFar((was) => (was.found.some((m) => gone.includes(m.id)) ? { ...was, found: was.found.filter((m) => !gone.includes(m.id)) } : was))
    })
    return () => { live.current = false; off() }
  }, [])
  const items = useMemo(() => {
    const mine = own.map((it, i): Viewable => ({ ...it, reel: { id: ownId(i), message: message ?? '' } }))
    if (!message) return mine
    const all = new Map([...far.found, ...near.list].map((m) => [m.id, m]))
    all.delete(message)
    const sorted = [...all.values()].sort((a, b) => (snowflakeGt(a.id, b.id) ? 1 : -1)), after = sorted.findIndex((m) => snowflakeGt(m.id, message))
    const cut = after < 0 ? sorted.length : after
    return [...sorted.slice(0, cut).flatMap((m) => picturesOf(m, chat, close)), ...mine, ...sorted.slice(cut).flatMap((m) => picturesOf(m, chat, close))]
  }, [own, message, near, far, chat, close])
  const known = useRef({ near, far })
  known.current = { near, far }
  const want = (end: End) => {
    const { near, far } = known.current, ask = asks.current.get(end)
    if (!message || ask?.busy || near.ends.includes(end) || far.ends.includes(end)) return
    const edge = (end < 0 ? near.list[0] : near.list.at(-1))?.id ?? message
    const mine = ask ?? { q: `${has} ${end < 0 ? `before:${day(edge, 2)}` : `after:${day(edge, -2)}`}`, offset: 0, busy: false }
    mine.busy = true
    asks.current.set(end, mine)
    void (async () => {
      try {
        for (let n = 0; n < PAGES && live.current; n++) {
          const { results, total } = await api.search(mine.q, mine.offset, end < 0 ? 'newest' : 'oldest', { channel_id: chat.channel })
          if (!live.current) return
          mine.offset += results.length
          const over = !results.length || mine.offset >= total
          // A channel's search also finds what stands in its threads.
          const news = results.map((r) => r.message).filter((m) => m.channel_id === chat.channel && (end < 0 ? snowflakeGt(edge, m.id) : snowflakeGt(m.id, edge)))
          if (news.length || over) setFar((was) => ({ found: [...was.found, ...news], ends: over ? [...was.ends, end] : was.ends }))
          if (over || news.some((m) => picturesOf(m, chat, close).length)) break
        }
      } catch { /* It ends here for now: the next step on asks again. */ } finally { mine.busy = false }
    })()
  }
  return { items, want }
}

type Props = { items: Viewable[]; start: number; onClose: () => void; posted?: Posted; tiles?: HTMLElement | null }
/** The viewer over a message's pictures, and in a chat over those of the whole chat. */
export function ReelLightbox(props: Props) {
  const chat = useContext(ReelOf)
  return chat ? <InReel {...props} chat={chat} /> : <Lightbox {...props} />
}
// One and the same while a message of his goes from this device to the hub, where it gets its address: what plays goes on.
function InReel({ items: own, start, chat, ...rest }: Props & { chat: ChatReel }) {
  const { items, want } = useReel(own, own.some((it) => it.upload) ? undefined : rest.posted?.message, chat, rest.onClose)
  const [first] = useState(() => items.findIndex((it) => it.reel!.id === ownId(start)))
  return <Lightbox {...rest} items={items} start={first} onNear={want} />
}
