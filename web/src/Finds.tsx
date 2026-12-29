// What a channel holds besides its words, as Discord's Media, Links and Files tabs: one list for
// each, used by a channel's own page (ChannelPage) and by Search's tabs of the same names, so the
// two show them the same way. The hub finds them (search.ts, has:media, has:link, has:file); each
// row opens its message in the chat.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBackEntry, useModal } from './layers.ts'
import { fromHub } from './preview-info.tsx'
import { linksOf, type FoundLink } from './text.ts'
import { api, type Attachment, type Channel, type SearchOrder, type SearchResult, type SearchWithin } from './api.ts'
import { AuthorAvatar } from './Avatar.tsx'
import { Icon } from './icons.tsx'
import { bytes, FileGlyph, InlineVideo, isSpoiler, kindOf, Lightbox, Thumbnail, type Viewable } from './Media.tsx'
import { SPOILER_WORD } from '../../src/spoiler-text.ts'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { Empty } from './Empty.tsx'
import { authorName, grantGuard, machineOf, store, useGrant, useStore } from './store.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { couldNotRead } from './failure.ts'
import { Outlines, type OutlineOf } from './Outlines.tsx'
import { ReadsOn } from './ReadsOn.tsx'
import { keepFrom, usePlaceBack } from './list-place.ts'
import { scrollerOf } from './scroller.ts'
import { known, refused, saysFailed, useWhenBack } from './known.ts'
import { when } from './time-format.ts'
import { isMobile } from './viewport.ts'

export type FindKind = 'media' | 'links' | 'files'
/** A channel's tabs, in one order on its page and in Search within it: Members, then what is in it. */
export const CHANNEL_TABS = ['members', 'media', 'pins', 'threads', 'links', 'files'] as const
export type ChannelTab = (typeof CHANNEL_TABS)[number]
export const CHANNEL_TAB_LABEL: Record<ChannelTab, string> = { members: 'Members', media: 'Media', pins: 'Pins', threads: 'Threads', links: 'Links', files: 'Files' }

// A hub with search-media knows videos and keeps Files to the other files, as Discord's tabs.
export function hasOf(kind: FindKind, media: boolean) {
  return kind === 'media' ? (media ? 'has:media' : 'has:image') : kind === 'links' ? 'has:link' : 'has:file'
}
export const useMediaSearch = () => useStore((d) => d.state?.features?.includes('search-media') === true)

// Pictures and videos, one tile each, in the order of their messages.
export const tilesOf = (results: SearchResult[]) => results.flatMap((r) => listedFiles(r.message).filter((a) => kindOf(a) === 'image' || kindOf(a) === 'video').map((a) => ({ a, r })))

// The files that are neither picture nor video.
const filesOf = (results: SearchResult[]) => results.flatMap((r) => listedFiles(r.message).filter((a) => kindOf(a) !== 'image' && kindOf(a) !== 'video').map((a) => ({ a, r })))

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// Who sent a result, by the name the chat gives them (a bot by its machine's).
export function useResultAuthor() {
  const state = useStore((d) => d.state)
  return (r: SearchResult) => authorName(state?.machine_bots, r.message.author, machineOf(state, store.channel(r.channel.id) ?? ({ ...r.channel, name: r.channel.name ?? undefined } as Channel)))
}

type Page = Awaited<ReturnType<typeof api.search>>
const PAGE_SIZE = 25

// Search and a channel's Media, Links and Files share one paging rule. Even
// during the typing delay only rows for the current query and order are usable.
const kept = known<Page>()
store.onEvent((type, data) => {
  // An edited message too: its old words are not shown again, and it may not match any more.
  const gone: string[] = type === 'MESSAGE_DELETE' || type === 'MESSAGE_UPDATE' ? [data.id] : type === 'MESSAGE_DELETE_BULK' ? data.ids : []
  if (gone.length) kept.revise(page => page.results.some(r => gone.includes(r.message.id)) ? undefined : page)
})

// What was found is of the chats its messages are in.
const chatsOf = (page: Page) => [...new Set(page.results.map((r) => r.channel.id))]

// Several files come one after the other.
const FRESH_MS = 400

/** `keep`: the chat this is a list of, or `true` for a search over several; opened again it starts from what it held
 *  last, while it is read anew. `changes`: told as what stands is about to give way to what was read in its place. */
export function useFinds(query: string, order: SearchOrder = 'newest', delay = 0, within?: SearchWithin, context = false, keep?: string | true, hold?: string, changes?: () => void) {
  const key = JSON.stringify([query, order, within, context])
  const grant = useGrant(keep === true ? undefined : keep), access = useStore(d => d.accessVersion)
  const [view, setView] = useState<{ grant: string; query: string; order: SearchOrder; within?: SearchWithin; page?: Page; offset: number; busy: boolean; error?: string; before?: boolean }>()
  const seq = useRef(0), asked = useRef<number | undefined>(undefined), told = useRef(changes)
  told.current = changes
  // `again`: what stands, read anew as far as it goes. He is not shown that.
  const load = useCallback(async (previous?: Page, offset = 0, again?: Page) => {
    const id = ++seq.current
    asked.current = store.data.accessVersion
    const last = again ?? (keep && !previous && !offset ? kept.get(key) : undefined)
    setView({ grant, query, order, within, offset, page: previous ?? last, before: Boolean(last), busy: !again })
    try {
      const next = await api.search(query, offset + (previous?.results.length ?? 0), order, within, context)
      if (id !== seq.current) return
      // A page with nothing on it is the end, whatever was counted.
      let page = previous ? { ...next, total: next.results.length ? next.total : offset + previous.results.length, results: [...previous.results, ...next.results] } : next
      // Opened again as far down as he had it: read anew that far, or the rows he left would go from under him.
      while (last && !offset && page.results.length < last.results.length && page.results.length < page.total) {
        const more = await api.search(query, page.results.length, order, within, context)
        if (id !== seq.current) return
        if (!more.results.length) break
        page = { ...more, results: [...page.results, ...more.results] }
      }
      if (again) told.current?.()
      setView({ grant, query, order, within, offset, page, busy: false })
      if (keep && !offset) kept.set(key, page, keep === true ? chatsOf(page) : keep)
    } catch (e) {
      const denied = refused(e)
      if (denied) kept.drop(key)
      if (id === seq.current) setView({ grant, query, order, within, offset: denied ? 0 : offset, page: denied ? undefined : previous ?? last, before: Boolean(last), busy: false, error: couldNotRead("Couldn't load the results.", e) })
    }
  }, [key, within, grant, keep])
  // `delay` is for words being typed: those it opens with are looked up at once.
  const open = useRef(false)
  useEffect(() => {
    const wait = open.current ? delay : 0
    open.current = true
    setView(undefined)
    if (!query) return
    const timer = window.setTimeout(() => void load(), wait)
    return () => {
      window.clearTimeout(timer)
      seq.current++
    }
  }, [query, delay, load])
  const current = view?.query === query && view.grant === grant && view.order === order && view.within === within ? view : undefined
  const page = current ? current.page : keep ? kept.get(key) : undefined
  // `hold`: while other words are looked up, what the last ones found stays until the answer is there, in a list of the
  // same kind (`hold`) and under the same access: each letter typed took the results away for grey lines.
  const last = useRef<{ page: Page; query: string; grant: string; hold: string } | null>(null)
  useLayoutEffect(() => {
    if (!query || current?.error) last.current = null
    else if (hold && current?.page) last.current = { page: current.page, query, grant, hold }
  })
  const before = last.current
  const held = hold && query && !page && !current?.error && before && before.query !== query && before.hold === hold && before.grant === grant && before.page.results.length ? before.page : undefined
  // What was asked before a line was lost, or before a chat went, no longer counts, and what failed meanwhile never came.
  // The same is asked anew, the page he turned to as well; what stands on his rights stays until the answer is there.
  const again = () => { if (current) void load(undefined, current.offset, current.page) }
  useEffect(() => { if (store.data.online && asked.current !== access) again() }, [access])
  useWhenBack(Boolean(keep && current?.error), again)
  // The list of one chat goes with what is posted and deleted there while it is open.
  const news = useRef(again), has = useRef<Page | undefined>(page)
  useLayoutEffect(() => { news.current = again; has.current = page })
  useEffect(() => {
    if (typeof keep !== 'string') return
    let timer = 0
    const off = store.onEvent((type, d) => {
      if (d?.channel_id !== keep) return
      const listed = has.current?.results.some((r) => r.message.id === d.id)
      const carries = d.attachments?.length || d.embeds?.length || /https?:\/\//.test(d.content ?? '')
      if (type === 'MESSAGE_DELETE' ? !listed : !(type === 'MESSAGE_CREATE' || type === 'MESSAGE_UPDATE') || listed || !carries) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => news.current(), FRESH_MS)
    })
    return () => { window.clearTimeout(timer); off() }
  }, [keep])
  return {
    results: (page ?? held)?.results ?? [],
    total: (page ?? held)?.total ?? null,
    capped: Boolean((page ?? held)?.total_capped),
    /** The results are the last words' still. */
    held: Boolean(held),
    offset: current?.offset ?? 0,
    numbered: Boolean(current?.page && current.page.total > PAGE_SIZE && (current.offset || current.page.results.length === PAGE_SIZE)),
    page: Math.floor((current?.offset ?? 0) / PAGE_SIZE),
    pages: Math.ceil((current?.page?.total ?? 0) / PAGE_SIZE),
    go: (page: number) => load(undefined, page * PAGE_SIZE),
    busy: Boolean(query) && (!current || current.busy),
    error: keep && current?.before && !saysFailed(page) ? undefined : current?.error,
    // While it is read anew there is nothing to add to: the pager asks again as that is there.
    more: async () => { if (!current?.before || current.error) await load(current?.before ? undefined : current?.page, current?.offset) },
  }
}

// A numbered search jumps straight to the requested page. Lists and touch
// layouts keep their existing append behaviour, including retry in place.
export function ResultPages({ found }: { found: ReturnType<typeof useFinds> }) {
  const { page, pages, go } = found
  const start = Math.max(0, Math.min(page - 2, pages - 5))
  return <nav className="search-pages" aria-label="Result pages">
    <button disabled={!page} onClick={() => void go(page - 1)}>Previous</button>
    {Array.from({ length: Math.min(pages, 5) }, (_, i) => start + i).map(n => (
      <button key={n} aria-current={page === n ? 'page' : undefined} onClick={() => { if (page !== n) void go(n) }}>{n + 1}</button>
    ))}
    <button disabled={page + 1 >= pages} onClick={() => void go(page + 1)}>Next</button>
  </nav>
}

export function SearchPaging({ found, of }: { found: ReturnType<typeof useFinds>; of: OutlineOf }) {
  const { results, total, busy, error, more, offset } = found, rows = of === 'tile' ? 6 : 3
  if (error) return <NotLoaded line={results.length > 0} className="search-error" retry={more} meanwhile={results.length ? <Outlines of={of} rows={rows} label="Loading more" /> : <Outlines of={of} label="Searching" />}>{error}</NotLoaded>
  return total !== null && offset + results.length < total ? <ReadsOn go={more} busy={busy} page={results} of={of} rows={rows} /> : null
}

type Open = (r: SearchResult) => void

type Tile = ReturnType<typeof tilesOf>[number]
const tileKey = ({ r, a }: Tile) => `${r.channel.id}:${r.message.id}:${a.id}`

// Keep Back on the viewer even if the selected message disappeared. Unmount
// the media itself, including its title, download and any running player.
function MissingMedia({ close, opener }: { close: () => void; opener?: HTMLElement | null }) {
  const layer = useRef<HTMLDivElement>(null)
  // Both the original tile and the previous viewer's Close button are gone.
  // Return to the active tab rather than the next tile in the vacated slot.
  useModal(layer, close, { opener })
  useLayoutEffect(() => layer.current?.querySelector('button')?.focus(), [])
  return createPortal(<div className="lightbox" role="dialog" aria-modal="true" aria-label="Media unavailable" ref={layer}>
    <div className="lightbox-bar">
      <span className="lightbox-name">Media unavailable</span>
      <button className="icon-button" aria-label="Close" onClick={close}><Icon name="close" /></button>
    </div>
  </div>, document.body)
}

export function MediaGrid({ items, onOpen, author, complete, more }: { items: Tile[]; onOpen: Open; author: (r: SearchResult) => string; complete?: boolean; /** Asks for what follows, where that is not all. */ more?: () => unknown }) {
  const grid = useRef<HTMLDivElement>(null)
  const grant = useGrant(), granted = grantGuard()
  const [view, setView] = useState<{ key: string; grant: string } | null>(null)
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set())
  const anchors = useRef<{ key: string; top: number }[]>([])
  const close = () => setView(null)
  useBackEntry(!!view, close)
  useLayoutEffect(() => {
    const off = store.onEvent((type, data) => {
      const ids: string[] = type === 'MESSAGE_DELETE_BULK' ? data.ids : type === 'MESSAGE_DELETE' ? [data.id] : []
      if (ids.length) setRemoved(prev => new Set([...prev, ...ids]))
    })
    return () => void off()
  }, [])
  const live = useMemo(() => items.filter(t => !removed.has(t.r.message.id)), [items, removed]), names = useRef(author)
  names.current = author
  const selected = view?.grant === grant ? live.find(t => tileKey(t) === view.key && !isSpoiler(t.a)) : undefined
  // All of them one after another, as they lie in the grid; a spoiler is opened in its chat alone.
  const reel = useMemo(() => live.filter((t) => !isSpoiler(t.a)).map((t): Viewable => ({ url: t.a.url, name: t.a.filename, alt: t.a.description, tint: t.a.tint, width: t.a.width, height: t.a.height, size: t.a.size, video: kindOf(t.a) === 'video',
    reel: { id: tileKey(t), message: t.r.message.id, posted: () => ({ name: names.current(t.r), avatar: <AuthorAvatar author={t.r.message.author} channel={store.channel(t.r.channel.id)} size="inline" />, at: t.r.message.timestamp }), jump: () => {
      if (!granted()) return
      close()
      onOpen(t.r)
    } } })), [live, grant])
  // Which tiles he sees, and where: kept while a picture lies over them.
  const hold = () => {
    const root = grid.current!
    const box = scrollerOf(root.closest<HTMLElement>('.panel-body')!).getBoundingClientRect()
    anchors.current = Array.from(root.querySelectorAll<HTMLElement>('[data-media-key]')).flatMap(el => {
      const b = el.getBoundingClientRect()
      return b.bottom > Math.max(0, box.top) && b.top < Math.min(innerHeight, box.bottom) ? [{ key: el.dataset.mediaKey!, top: b.top }] : []
    })
  }
  const read = (tile: Tile) => {
    if (!granted()) return
    if (isSpoiler(tile.a)) return onOpen(tile.r)
    // Keep only identities and geometry. A refreshed grant can remove whole
    // rows above the reader, or remove the first visible tile itself.
    hold()
    setView({ key: tileKey(tile), grant })
  }
  useLayoutEffect(() => {
    const root = grid.current
    if (!root || !live.length || !anchors.current.length) return
    for (const anchor of anchors.current) {
      const el = root.querySelector<HTMLElement>(`[data-media-key="${CSS.escape(anchor.key)}"]`)
      if (!el) continue
      const scroller = scrollerOf(root.closest<HTMLElement>('.panel-body')!)
      scroller.scrollTop += el.getBoundingClientRect().top - anchor.top
      break
    }
    if (!view) anchors.current = []
  }, [live, view])
  return <>
    <div className="search-media" ref={grid}>
      {live.map(tile => {
        const { a, r } = tile, hidden = isSpoiler(a)
        return <button key={tileKey(tile)} data-place={r.message.id} data-media-key={tileKey(tile)} data-chat-of={r.channel.id} className="search-media-tile" onClick={() => read(tile)} aria-label={hidden ? 'Spoiler: jump to message' : `${a.filename}, from ${author(r)}`}>
          {hidden ? SPOILER_WORD : kindOf(a) === 'video' ? <><InlineVideo src={a.url} muted preload="metadata" /><span className="media-play"><Icon name="play" size={20} /></span></> : <Thumbnail url={a.proxy_url ?? a.url} width={a.width} alt={a.description ?? a.filename} />}
        </button>
      })}
    </div>
    {complete && items.length > 0 && !live.length && <Empty icon={EMPTY.media.icon} title={EMPTY.media.title}>{EMPTY.media.line}</Empty>}
    {view && (selected ? <Lightbox start={reel.findIndex((it) => it.reel!.id === view.key)} items={reel} onClose={close} onNear={(end) => { if (end > 0) void more?.() }}
      onAt={(it) => {
        if (view.key === it.reel!.id) return
        setView((was) => was && { ...was, key: it.reel!.id })
        // The list comes along under the viewer, so that he finds himself at the picture he closes.
        grid.current?.querySelector(`[data-media-key="${CSS.escape(it.reel!.id)}"]`)?.scrollIntoView({ block: 'nearest' })
        hold()
      }}
      tileOf={(it) => isMobile() ? grid.current?.querySelector<HTMLImageElement>(`[data-media-key="${CSS.escape(it.reel!.id)}"] img`) : null} /> : <MissingMedia close={close} opener={grid.current?.closest('.side-panel')?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')} />)}
  </>
}

// A link's mark: its preview's picture when the hub holds it, else the link glyph. A picture kept
// elsewhere is not loaded here: a list would tell every such site at once that it was opened (the
// chat shows those one by one, each with its note). A picture that fails gives way to the glyph.
function LinkMark({ link }: { link: FoundLink }) {
  const [failed, setFailed] = useState(false)
  const own = link.picture && fromHub(link.picture) && !failed
  return <span className="find-mark">{own ? <img src={link.picture} alt="" loading="lazy" onError={() => setFailed(true)} /> : <Icon name="link" size={20} />}</span>
}

// A link: its mark, its title (its preview's, or the words it was given, or its site), and the address under it.
export function LinkRows({ results, onOpen }: { results: SearchResult[]; onOpen: Open }) {
  return (
    <div className="find-rows db-card">
      {results.flatMap((r) =>
        linksOf(r.message).map((link) => (
          <button key={`${r.message.id} ${link.url}`} data-place={r.message.id} data-opens={r.channel.id} className="find-row" onClick={() => onOpen(r)}>
            <LinkMark link={link} />
            <span className="find-text">
              <b dir="auto">{link.title ?? host(link.url)}</b>
              <span className="find-sub">{link.url}</span>
            </span>
          </button>
        )),
      )}
    </div>
  )
}

// A file: its glyph, its name, and its size and day.
export function FileRows({ results, onOpen }: { results: SearchResult[]; onOpen: Open }) {
  return (
    <div className="find-rows db-card">
      {filesOf(results).map(({ a, r }: { a: Attachment; r: SearchResult }) => (
        <button key={a.id} data-place={r.message.id} data-opens={r.channel.id} className="find-row" onClick={() => onOpen(r)}>
          <span className="find-mark find-file">
            <FileGlyph kind={kindOf(a)} />
          </span>
          <span className="find-text">
            {/* A spoilered file's name is what its spoiler hides: the row says so, and still opens the message. */}
            <b dir="auto">{shownFileName(a)}</b>
            <span className="find-sub num">
              {bytes(a.size)} · {when(r.message.timestamp)}
            </span>
          </span>
        </button>
      ))}
    </div>
  )
}

export const EMPTY: Record<FindKind, { icon: 'image' | 'link' | 'file'; title: string; line: string }> = {
  media: { icon: 'image', title: 'No media', line: 'Pictures and videos sent here show here.' },
  links: { icon: 'link', title: 'No links', line: 'Links sent here show here.' },
  files: { icon: 'file', title: 'No files', line: 'Files sent here show here.' },
}

// One kind's list for a channel: its rows, more of them as he nears their end, and its empty state.
export function Finds({ kind, channelId, onOpen }: { kind: FindKind; channelId: string; onOpen: Open }) {
  const author = useResultAuthor()
  const media = useMediaSearch()
  const found = useFinds(`${hasOf(kind, media)} in:${channelId}`, 'newest', 0, undefined, false, channelId)
  const { total, busy, error } = found
  // A message sent since the first page moves the last row of that page onto the next: it is one row here.
  const results = useMemo(() => [...new Map(found.results.map((r) => [r.message.id, r])).values()], [found.results])
  const all = total !== null && found.results.length >= total
  const empty = EMPTY[kind]
  // Nothing to list once every result is in: also when what the hub counted holds none (an
  // address written as code counts as a link there, and is no row here).
  const shown = kind === 'media' ? tilesOf(results).length : kind === 'links' ? results.reduce((n, r) => n + linksOf(r.message).length, 0) : filesOf(results).length
  const none = all && shown === 0
  const body = useRef<HTMLDivElement>(null), list = `${kind}:${channelId}`
  usePlaceBack(list, body, shown > 0)
  const open: Open = (r) => {
    const row = body.current!.querySelector<HTMLElement>(`[data-place="${CSS.escape(r.message.id)}"]`)
    if (row) keepFrom(list, row, r.message.id)
    onOpen(r)
  }
  return (
    <div ref={body} className="panel-body finds">
      {busy && total === null && <Outlines of={kind === 'media' ? 'tile' : 'find'} label={`Loading ${EMPTY[kind].title.slice(3)}`} />}
      {kind === 'media' ? <MediaGrid items={tilesOf(results)} onOpen={open} author={author} complete={all && !busy && !error} more={all || busy ? undefined : found.more} /> : kind === 'links' ? <LinkRows results={results} onOpen={open} /> : <FileRows results={results} onOpen={open} />}
      <SearchPaging found={found} of={kind === 'media' ? 'tile' : 'find'} />
      {none && !error && (
        <Empty icon={empty.icon} title={empty.title}>
          {empty.line}
        </Empty>
      )}
    </div>
  )
}
