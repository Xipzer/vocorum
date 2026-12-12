// What a channel holds besides its words, as Discord's Media, Links and Files tabs: one list for
// each, used by a channel's own page (ChannelPage) and by Search's tabs of the same names, so the
// two show them the same way. The hub finds them (search.ts, has:media, has:link, has:file); each
// row opens its message in the chat.

import { useEffect, useRef, useState } from 'react'
import { fromHub } from './preview-info.tsx'
import { linksOf, type FoundLink } from './text.ts'
import { api, type Attachment, type Channel, type SearchResult } from './api.ts'
import { Icon } from './icons.tsx'
import { bytes, FileGlyph, InlineVideo, kindOf, Thumbnail } from './Media.tsx'
import { Empty, when } from './Panels.tsx'
import { authorName, machineOf, store, useStore } from './store.ts'

export type FindKind = 'media' | 'links' | 'files'

// A hub with search-media knows videos and keeps Files to the other files, as Discord's tabs.
export function hasOf(kind: FindKind, media: boolean) {
  return kind === 'media' ? (media ? 'has:media' : 'has:image') : kind === 'links' ? 'has:link' : 'has:file'
}
export const useMediaSearch = () => useStore((d) => d.state?.features?.includes('search-media') === true)

// Pictures and videos, one tile each, in the order of their messages.
export const tilesOf = (results: SearchResult[]) => results.flatMap((r) => (r.message.attachments ?? []).filter((a) => kindOf(a) === 'image' || kindOf(a) === 'video').map((a) => ({ a, r })))

// The files that are neither picture nor video.
const filesOf = (results: SearchResult[]) => results.flatMap((r) => (r.message.attachments ?? []).filter((a) => kindOf(a) !== 'image' && kindOf(a) !== 'video').map((a) => ({ a, r })))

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

// One kind's results from the hub, newest first, a page at a time.
export function useFinds(query: string, order: 'newest' | 'oldest' = 'newest') {
  const [results, setResults] = useState<SearchResult[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retries, setRetries] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    const id = ++seq.current
    setResults([])
    setTotal(null)
    if (!query) return
    setBusy(true)
    api.search(query, 0, order).then(
      (page) => {
        if (id !== seq.current) return
        setResults(page.results)
        setTotal(page.total)
        setError(null)
        setBusy(false)
      },
      (e: unknown) => {
        if (id !== seq.current) return
        setError(e instanceof Error ? e.message : String(e))
        setBusy(false)
      },
    )
  }, [query, order, retries])
  const more = async () => {
    const id = seq.current
    setBusy(true)
    const page = await api.search(query, results.length, order).catch(() => null)
    if (id !== seq.current) return
    setBusy(false)
    if (page) setResults((had) => [...had, ...page.results])
  }
  return { results, total, busy, error, more, retry: () => setRetries((n) => n + 1) }
}

type Open = (r: SearchResult) => void

export function MediaGrid({ items, onOpen, author }: { items: ReturnType<typeof tilesOf>; onOpen: Open; author: (r: SearchResult) => string }) {
  return (
    <div className="search-media">
      {items.map(({ a, r }) => (
        <button key={a.id} className="search-media-tile" onClick={() => onOpen(r)} aria-label={`${a.filename}, from ${author(r)}`}>
          {kindOf(a) === 'video' ? <InlineVideo src={a.url} muted preload="metadata" /> : <Thumbnail url={a.proxy_url ?? a.url} width={a.width} alt={a.description ?? a.filename} />}
        </button>
      ))}
    </div>
  )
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
    <div className="find-rows">
      {results.flatMap((r) =>
        linksOf(r.message).map((link) => (
          <button key={`${r.message.id} ${link.url}`} className="find-row" onClick={() => onOpen(r)}>
            <LinkMark link={link} />
            <span className="find-text">
              <b>{link.title ?? host(link.url)}</b>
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
    <div className="find-rows">
      {filesOf(results).map(({ a, r }: { a: Attachment; r: SearchResult }) => (
        <button key={a.id} className="find-row" onClick={() => onOpen(r)}>
          <span className="find-mark find-file">
            <FileGlyph kind={kindOf(a)} />
          </span>
          <span className="find-text">
            <b>{a.filename}</b>
            <span className="find-sub num">
              {bytes(a.size)} · {when(r.message.timestamp)}
            </span>
          </span>
        </button>
      ))}
    </div>
  )
}

const EMPTY: Record<FindKind, { icon: 'image' | 'link' | 'file'; title: string; line: string }> = {
  media: { icon: 'image', title: 'No media', line: 'Pictures and videos sent here show here.' },
  links: { icon: 'link', title: 'No links', line: 'Links sent here show here.' },
  files: { icon: 'file', title: 'No files', line: 'Files sent here show here.' },
}

// One kind's list for a channel: its rows, Load more while the hub has more, and its empty state.
export function Finds({ kind, channelId, onOpen }: { kind: FindKind; channelId: string; onOpen: Open }) {
  const author = useResultAuthor()
  const media = useMediaSearch()
  const found = useFinds(`${hasOf(kind, media)} in:${channelId}`)
  const { results, total, busy, error } = found
  const empty = EMPTY[kind]
  // Nothing to list once every result is in: also when what the hub counted holds none (an
  // address written as code counts as a link there, and is no row here).
  const shown = kind === 'media' ? tilesOf(results).length : kind === 'links' ? results.reduce((n, r) => n + linksOf(r.message).length, 0) : filesOf(results).length
  const none = total !== null && results.length >= total && shown === 0
  return (
    <div className="panel-body finds">
      {error && (
        <div className="error panel-pad search-error">
          <span>{error}</span>
          <button className="button" onClick={found.retry}>
            Retry
          </button>
        </div>
      )}
      {kind === 'media' ? <MediaGrid items={tilesOf(results)} onOpen={onOpen} author={author} /> : kind === 'links' ? <LinkRows results={results} onOpen={onOpen} /> : <FileRows results={results} onOpen={onOpen} />}
      {total !== null && results.length < total && (
        <button className="button more" disabled={busy} onClick={() => void found.more()}>
          Load more
        </button>
      )}
      {none && !busy && !error && (
        <Empty icon={empty.icon} title={empty.title}>
          {empty.line}
        </Empty>
      )}
    </div>
  )
}
