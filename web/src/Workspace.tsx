// A thread's Workspace, as the popover (WorkspacePopover.tsx) and the Workspace page draw it: its
// outputs and their versions, one output at full size, and whether something there waits on him.

import { narrowed } from '../../src/finder.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { mediaType, SOUND } from '../../src/media-type.ts'
import type { Attachment, Message } from './api.ts'
import { AudioPlayer } from './AudioPlayer.tsx'
import { Icon } from './icons.tsx'
import { CodeText } from './CodeText.tsx'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { Lightbox, PlainVideo, posterOf, unavailableFile } from './Media.tsx'
import { MessagePlace } from './video-copy.ts'
import { useArrival } from './arrival.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { Coming, PageWaits } from './LoadingRows.tsx'
import { frameOf } from './sent-files.ts'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { PdfPages } from './PdfPages.tsx'
import { listen } from './perf.ts'
import { pressable } from './pressable.ts'
import { readyPictures } from './ready-pictures.ts'
import { isText, languageOf, NO_WORDS, wordsOf } from './text-files.ts'
import { pageKnown, snowflakeGt, store, useStore } from './store.ts'
import { VersionStep, WorkspaceLink } from './WorkspaceAction.tsx'

export type Jump = (channelId: string, messageId: string) => void

export type Kind = 'image' | 'video' | 'audio' | 'markdown' | 'table' | 'code' | 'pdf' | 'file'
// A file in the thread has the message it came in; an item an agent published (workspace-items.ts) has only its time.
type Version = { attachment: Attachment; message?: Message; at: number; v?: number }
export type Output = { key: string; name: string; /** What a list or a title calls it: a spoilered file's name stays hidden (spoiler-file.ts). */ label: string; kind: Kind; versions: Version[] }

const MAX_PAGES = 12

export function kindOf(a: Attachment): Kind {
  const name = a.filename.toLowerCase()
  const media = mediaType(a)
  if (media) return media
  if (/\.(png|jpe?g|gif|webp|avif)$/.test(name)) return 'image'
  if (/\.(mp4|webm|mov)$/.test(name)) return 'video'
  if (/\.ogg$/.test(name) || SOUND.test(name)) return 'audio'
  if (/\.(md|markdown)$/.test(name)) return 'markdown'
  if (/\.(csv|tsv)$/.test(name)) return 'table'
  if (/\.pdf$/.test(name)) return 'pdf'
  if (isText(a)) return 'code'
  return 'file'
}

// hero.png, hero-2.png, hero (1).png and hero-v3.png are versions of one output.
export const stem = (name: string) =>
  name
    .toLowerCase()
    .replace(/^spoiler_/, '')
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/(?:[-_ ](?:v?\d{1,3}|copy|final|new)|\s\(\d+\))+$/, '')
/** An output's name in an address, the same for all its versions, in letters of every script. */
export const itemId = (name: string) => `${stem(name).replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'file'}.${name.split('.').pop()?.toLowerCase() ?? ''}`

const time = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n)

export function useOutputs(channelId: string) {
  const entry = useStore((d) => d.messages[channelId])
  // Scan older outputs in bounded batches on request: opening the Workspace
  // should not page hundreds of unrelated messages into the active chat.
  const [pages, setPages] = useState(0)
  useEffect(() => {
    if (!entry || entry.loading || !entry.hasMore || pages <= 0) return
    const id = window.setTimeout(() => {
      setPages((n) => n - 1)
      void store.loadMessages(channelId, { older: true }).catch(() => {})
    }, 120)
    return () => window.clearTimeout(id)
  }, [channelId, entry, pages])
  const list = useMemo(() => entry?.list ?? [], [entry])
  const outputs = useMemo(() => {
    const groups = new Map<string, Output>()
    for (const message of list) {
      for (const attachment of listedFiles(message)) {
        // A board is an item the hub publishes; the file its message carries is the hub's own.
        if (message.board_carrier && attachment.filename === 'board.panel.md') continue
        if (attachment.waveform || unavailableFile(attachment)) continue
        const kind = kindOf(attachment)
        const key = `${kind}:${stem(attachment.filename)}`
        // Its name (what it is: its kind, its address) and what it is called, the newest version's.
        const name = attachment.filename.replace(/^SPOILER_/, '')
        const group = groups.get(key) ?? { key, name, label: shownFileName(attachment), kind, versions: [] }
        group.versions.push({ attachment, message, at: time(message.id) })
        group.name = name
        group.label = shownFileName(attachment)
        groups.set(key, group)
      }
    }
    return [...groups.values()].sort((a, b) => (snowflakeGt(a.versions.at(-1)!.message!.id, b.versions.at(-1)!.message!.id) ? -1 : 1))
  }, [list])
  return { list, outputs, read: Boolean(entry && (pageKnown(entry) || !entry.loading)), loading: Boolean(entry?.hasMore && pages > 0), more: Boolean(entry?.hasMore), loadEarlier: () => setPages(MAX_PAGES) }
}

/** A file's text. `problem`: why there is none to show, until `retry`, or until the hub or he is back. `away`: the line does not answer. */
export type FileText = { text: string | null; problem: string | null; away: boolean; share: number; retry: () => void }
export function useText(url: string | null): FileText {
  const file = useArrival(url)
  const whole = file?.done ? file : null
  const text = useMemo(() => {
    if (!whole) return null
    return wordsOf(whole.parts)
  }, [whole])
  return { text, problem: whole && text === null ? NO_WORDS : file?.problem ?? null, away: file?.away ?? false, share: file?.share ?? 0, retry: () => file?.again() }
}

/** In place of a text that is not there: that it is on its way, or why it is not and the way to ask again. */
export function TextWait({ problem, retry, away = false, share = 0 }: Pick<FileText, 'problem' | 'retry'> & { away?: boolean; share?: number }) {
  if (!problem) return (
    <>
      <PageWaits label="Opening the document" />
      {(away || share > 0) && <Coming share={share} away={away} />}
    </>
  )
  return <NotLoaded retry={problem === NO_WORDS ? undefined : retry} meanwhile={<PageWaits label="Opening the document" />}>{problem}</NotLoaded>
}

/** One picture, in its room from the start. */
function Picture({ a, url, name, onOpen }: { a: Attachment; url: string; name: string; onOpen: () => void }) {
  // The line broke in the middle of it: from here on it comes in parts, and those stay.
  const [broke, setBroke] = useState(false)
  const parts = useArrival(broke ? url : null)
  const made = useMemo(() => (parts?.done ? URL.createObjectURL(new Blob(parts.parts, { type: parts.type })) : null), [parts?.done && parts])
  useEffect(() => (made ? () => URL.revokeObjectURL(made) : undefined), [made])
  const [state, setState] = useState<'waiting' | 'here' | 'failed'>('waiting')
  const there = useCallback((img: HTMLImageElement | null) => { if (img?.complete && img.naturalWidth) setState('here') }, [])
  const problem = parts?.problem ?? (state === 'failed' ? "Couldn't load this picture." : null)
  if (problem) return <TextWait problem={problem} retry={() => (setState('waiting'), parts?.again())} />
  const waits = state === 'waiting', label = 'Loading the picture'
  return (
    <>
      {waits && <span className="visually-hidden" role="status">{label}</span>}
      <img ref={there} className="look-image" decoding="sync" src={made ?? (broke ? undefined : url)} alt={waits ? '' : name} data-arriving={waits ? '' : undefined}
        style={waits ? { width: a.width ?? '100%', aspectRatio: a.width && a.height ? `${a.width} / ${a.height}` : '3 / 2' } : undefined}
        onLoad={() => setState('here')} onError={() => (made ? setState('failed') : setBroke(true))} {...(waits ? undefined : pressable(onOpen))} />
      {waits && parts && <Coming what="picture" share={parts.share} away={parts.away} />}
    </>
  )
}

function parseCsv(text: string, sep: string) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === sep) row.push(cell), (cell = '')
    else if (c === '\n') row.push(cell), rows.push(row), (row = []), (cell = '')
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) row.push(cell), rows.push(row)
  return rows
}

function jsonRows(text: string): string[][] | null {
  const value = (() => { try { return JSON.parse(text) as unknown } catch { return null } })()
  if (!Array.isArray(value) || !value.length || value.length > 20_000 || !value.every(row => row && typeof row === 'object' && !Array.isArray(row))) return null
  const keys = new Set<string>()
  for (const row of value) for (const key of Object.keys(row)) { keys.add(key); if (keys.size > 64) return null }
  if (!keys.size || keys.size * value.length > 200_000) return null
  const head = [...keys]
  return [head, ...value.map(row => head.map(key => { const v = Object.hasOwn(row, key) ? row[key] : null; return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v) }))]
}

function Table({ rows }: { rows: string[][] }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [query, setQuery] = useState('')
  const head = rows[0] ?? [], body = useMemo(() => rows.slice(1), [rows])
  const numeric = useMemo(() => head.map((_, j) => body.every(r => !r[j] || Number.isFinite(Number(r[j]!.replace(/[,%$£]/g, ''))))), [head, body])
  const visible = useMemo(() => query.trim() ? narrowed(body, query, row => ({ names: row, also: row.join(' ') })) : body, [body, query])
  const sorted = useMemo(() => sort ? [...visible].sort((a, b) => {
    const x = a[sort.col] ?? ''
    const y = b[sort.col] ?? ''
    if (!x || !y) return Number(!x) - Number(!y)
    return (numeric[sort.col] ? Number(x.replace(/[,%$£]/g, '')) - Number(y.replace(/[,%$£]/g, '')) : x.localeCompare(y)) * sort.dir
  }) : visible, [visible, sort, numeric])
  return (
    <>
    <div className="look-filter"><label><Icon name="search" size={16}/><input dir="auto" type="search" aria-label="Filter table rows" placeholder="Filter rows" value={query} onChange={e => setQuery(e.target.value)}/></label><span className="ws-meta num" role="status">{sorted.length > 500 ? `First 500 of ${sorted.length} rows` : `${sorted.length} of ${body.length} rows`}</span></div>
    <div className="ws-table-wrap">
      <table className="ws-table">
        <thead>
          <tr>
            {(head ?? []).map((h, j) => (
               <th key={j} className={numeric[j] ? 'n' : undefined} aria-sort={sort?.col === j ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                <button onClick={() => setSort(sort?.col === j ? { col: j, dir: sort.dir === 1 ? -1 : 1 } : { col: j, dir: 1 })}>
                  {h}
                  {sort?.col === j ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!sorted.length && <tr><td colSpan={head.length || 1}>No matching rows.</td></tr>}
          {sorted.slice(0, 500).map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={numeric[j] ? 'n num' : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  )
}

// One output at full size: the tools for its header and its body, as the Workspace popover
// (WorkspacePopover.tsx) draws it.
// His place in each file of a thread's Workspace, per viewer and thread, the newest 20. A PDF's page
// and a video's time outlive the Workspace closing; a document's scroll is for trips between files
// while it is open (forgetScrolls): opened again it starts at the top, where a pull moves the sheet.
const places = new Map<string, Map<string, number>>()
store.onViewerChange(() => places.clear())
export function workspacePlaces(viewer: string | undefined, channelId: string) {
  const key = `${viewer ?? ''}:${channelId}`
  const kept = places.get(key) ?? new Map<string, number>()
  places.delete(key)
  places.set(key, kept)
  if (places.size > 20) places.delete(places.keys().next().value!)
  return kept
}
export function forgetScrolls(kept: Map<string, number>) {
  for (const key of [...kept.keys()]) if (key.startsWith('scroll:')) kept.delete(key)
}

// A file's versions, stepped through: also over a version still covered, which has no other tool.
export function Versions({ output, v, onV }: { output: Output; v: number; onV: (v: number) => void }) {
  const n = output.versions.length
  if (n < 2) return null
  const file = (at: number) => output.versions[at]?.attachment.id
  const from = file(v)!
  return (
    <span className="look-versions" role="group" aria-label="Versions" data-key-repeat="">
      <VersionStep from={from} to={file(v - 1)} className="icon-button" disabled={v === 0} onClick={() => onV(v - 1)} aria-label="Older version" title="Older version">
        <Icon name="chevron" className="flip" />
      </VersionStep>
      <span className="num">
        v{output.versions[Math.min(v, n - 1)]!.v ?? v + 1}/{output.versions.at(-1)?.v ?? n}
      </span>
      <VersionStep from={from} to={file(v + 1)} className="icon-button" disabled={v === n - 1} onClick={() => onV(v + 1)} aria-label="Newer version" title="Newer version">
        <Icon name="chevron" />
      </VersionStep>
    </span>
  )
}

// `covered`: a version he has not asked to see (a spoiler still covered). It is never drawn beside or
// behind the one shown: not compared with, not in the enlarged pictures.
export function useLook({ output, positions, v, ctx, onV, onJump, onCompose, covered }: { output: Output; positions: Map<string, number>; v: number; ctx: MarkdownContext; onV: (v: number) => void; onJump: (m: Message) => void; /** Words went into the message box. */ onCompose?: () => void; covered?: (a: Attachment) => boolean }) {
  const version = output.versions[Math.min(v, output.versions.length - 1)]!
  const { attachment, message } = version
  const url = attachment.url
  const [compare, setCompare] = useState(false)
  const [source, setSource] = useState(false)
  const [finds, setFinds] = useState(false)
  const [viewer, setViewer] = useState<{ ids: string[]; start: number } | null>(null)
  // A PDF between two pictures is not a gallery entry. Keep the original
  // order while enlarged, updating links without retargeting an index.
  const enlarge = (file: Attachment) => {
    const ids = output.versions.filter(x => kindOf(x.attachment) === 'image' && !covered?.(x.attachment)).map(x => x.attachment.id)
    setViewer({ ids, start: ids.indexOf(file.id) })
  }
  const pictures = useMemo(() => {
    if (!viewer) return null
    const files = new Map(output.versions.map(x => [x.attachment.id, x.attachment]))
    const items = viewer.ids.map(id => files.get(id)).filter((a): a is Attachment => !!a)
    return items.length === viewer.ids.length ? items.map(a => ({ url: a.url, name: a.filename, size: a.size, width: a.width, height: a.height })) : null
  }, [viewer, output.versions])
  // The versions beside a picture are ready before he steps to one, or compares. Of a film that is its still, or what it
  // showed as he left it, where he has a place in it (`left`).
  const [ready] = useState(readyPictures), [left] = useState(() => new Map<string, string>())
  const stillOf = ({ id, url }: Attachment) => (positions.get(`time:${id}`) ? left.get(id) : posterOf(url))
  const near = output.versions.filter((x, i) => Math.abs(i - v) < 2 && !covered?.(x.attachment)).flatMap(({ attachment: a }) => {
    const kind = kindOf(a)
    return (kind === 'image' ? a.url : kind === 'video' ? stillOf(a) : undefined) ?? []
  })
  useEffect(() => {
    ready.keep(near)
    for (const src of near) if (src !== url) void ready.ask(src, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near.join(' ')])
  useEffect(() => () => { ready.keep([]); for (const frame of left.values()) URL.revokeObjectURL(frame) }, [ready, left])
  // A picture that goes ends the view. Its return is not a request to show it again.
  useLayoutEffect(() => { if (viewer && !pictures) setViewer(null) }, [viewer, pictures])
  const textKinds: Kind[] = ['markdown', 'table', 'code']
  const reading = useText(textKinds.includes(output.kind) ? url : null)
  const { text } = reading
  const ext = attachment.filename.split('.').pop()?.toLowerCase() ?? ''
  const rows = useMemo(() => text == null ? null : output.kind === 'table' ? parseCsv(text, ext === 'tsv' ? '\t' : ',') : ext === 'json' ? jsonRows(text) : null, [text, ext, output.kind])
  const find = useMemo(() => ({ open: finds, close: () => setFinds(false) }), [finds])
  // Of a file read line by line it is the line, and it outlives the Workspace closing; another version opens at the same one, and
  // a log he read to its end at its new end.
  const place = useMemo(() => {
    const own = `line:${attachment.id}`, last = `line:${output.key}`
    return { get: () => positions.get(own) ?? positions.get(last), set: (line: number) => { positions.set(own, line); positions.set(last, line) } }
  }, [attachment.id, output.key, positions])
  const lined = text !== null && (output.kind === 'code' ? !rows || source : output.kind === 'markdown' && source)
  const prev = v > 0 && kindOf(output.versions[v - 1]!.attachment) === 'image' && !covered?.(output.versions[v - 1]!.attachment) ? output.versions[v - 1]! : null
  // A document's scroll and a video's time come back when he returns to the file (positions).
  const scroller = useRef<HTMLDivElement>(null)
  const scrollKey = `scroll:${attachment.id}:${source ? 'source' : 'shown'}`
  // Put back once, as the file is shown: never again under him while he reads or pulls the sheet.
  const restored = useRef<string | null>(null)
  const drawnKey = useRef(scrollKey)
  if (drawnKey.current !== scrollKey) {
    // The body still holds the version that goes: its place is taken before the next one empties it.
    const el = scroller.current?.querySelector<HTMLElement>('.ws-table-wrap') ?? scroller.current
    if (el && restored.current === drawnKey.current) positions.set(drawnKey.current, el.scrollTop)
    drawnKey.current = scrollKey
  }
  useLayoutEffect(() => {
    const body = scroller.current
    if (!body || text === null || lined) return
    const el = body.querySelector<HTMLElement>('.ws-table-wrap') ?? body
    if (restored.current !== scrollKey) {
      // Another version of the file opens where he was reading, unless he has a place of his own in it.
      const before = restored.current?.endsWith(source ? ':source' : ':shown') ? positions.get(restored.current) : undefined
      restored.current = scrollKey
      const top = positions.get(scrollKey) ?? before
      if (top) el.scrollTop = top
    }
    const keep = () => positions.set(scrollKey, el.scrollTop)
    const off = listen(el, 'scroll', keep, { passive: true })
    // A scroll event comes a frame late: what is kept is where the body is as it goes.
    return () => { off(); if (drawnKey.current === scrollKey) keep() }
  }, [text, rows, scrollKey, positions, lined])
  const media = useRef<HTMLMediaElement>(null)
  useLayoutEffect(() => {
    const el = media.current
    if (!el) return
    const key = `time:${attachment.id}`
    const at = positions.get(key)
    if (at) el.currentTime = at
    return () => {
      if (el.ended) positions.delete(key)
      else if (el.readyState) positions.set(key, el.currentTime)
      if (!positions.get(key) || !(el instanceof HTMLVideoElement) || el.readyState < 2) return
      void frameOf(el).then((frame) => {
        if (!frame || !scroller.current) return
        URL.revokeObjectURL(left.get(attachment.id) ?? '')
        const at = URL.createObjectURL(frame)
        left.set(attachment.id, at)
        void ready.ask(at)
      })
    }
  }, [url, attachment.id, output.kind, positions, left, ready])
  const tools = (
    <>
      <Versions output={output} v={v} onV={onV} />
      {lined && (
        <button className="icon-button" aria-pressed={finds} onClick={() => setFinds(!finds)} aria-label="Find in this file" title="Find in this file">
          <Icon name="search" />
        </button>
      )}
      {output.kind === 'image' && prev && (
        <button className="icon-button" aria-pressed={compare} onClick={() => setCompare(!compare)} aria-label="Compare with the previous version" title="Compare with the previous version">
          <Icon name="compare" />
        </button>
      )}
      {(output.kind === 'markdown' || (ext === 'json' && rows)) && (
        <button className="icon-button" aria-pressed={source} onClick={() => setSource(!source)} aria-label={output.kind === 'markdown' ? 'Show the markdown source' : 'Show the JSON source'} title="Show source">
          <Icon name="file" />
        </button>
      )}
      {message && (
        <button className="icon-button" onClick={() => onJump(message)} aria-label="Show in the thread" title="Show in the thread">
          <Icon name="chat" />
        </button>
      )}
      <WorkspaceLink file={attachment.id} className="icon-button" href={url} download={attachment.filename} aria-label="Download" title="Download">
        <Icon name="download" />
      </WorkspaceLink>
    </>
  )
  const body = (
    <>
      <div className="look-body" ref={scroller}>
        {output.kind === 'image' &&
          (compare && prev ? (
            <div className="look-compare">
              {[prev, version].map((x, i) => (
                <figure key={x.attachment.id}>
                  <img decoding="sync" src={x.attachment.url} alt={`${output.name}, v${x.v ?? v + i}`} {...pressable(() => enlarge(x.attachment))} />
                  <figcaption className="num">v{x.v ?? v + i}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <Picture key={url} a={attachment} url={url} name={output.name} onOpen={() => enlarge(attachment)} />
          ))}
        {output.kind === 'video' && <MessagePlace.Provider value={message ? { channelId: message.channel_id, messageId: message.id } : null}><PlainVideo key={attachment.id} a={attachment} url={url} player={media as React.RefObject<HTMLVideoElement>} stand={ready.here(stillOf(attachment) ?? '')?.src} /></MessagePlace.Provider>}
        {output.kind === 'audio' && <div className="look-audio"><AudioPlayer key={url} url={url} name={attachment.filename} media={media} alone /></div>}
        {/* Drawn by the app itself (PdfPages, pdf.js), in the browser and the apps alike. */}
        {output.kind === 'pdf' && <PdfPages key={attachment.id} file={attachment.id} url={url} name={output.name} download={attachment.filename} positions={positions} />}
        {output.kind === 'file' && (
          <WorkspaceLink file={attachment.id} className="look-file" href={url} download={attachment.filename}>
            <Icon name="file" size={28} />
            <span dir="auto">{output.name}</span>
          </WorkspaceLink>
        )}
        {text === null && textKinds.includes(output.kind) && <TextWait {...reading} />}
        {text !== null && output.kind === 'markdown' && !source && (
          <div className="look-doc">
            <Markdown text={text.length > 400_000 ? `${text.slice(0, 400_000)}\n…` : text} ctx={ctx} document />
          </div>
        )}
        {rows && (output.kind === 'table' || !source) && <Table key={attachment.id} rows={rows}/>}
        {lined && <CodeText key={attachment.id} file={attachment.id} name={attachment.filename} lang={languageOf(attachment.filename)} text={text!} find={find} place={place} onAsk={message && onCompose} />}
      </div>
      {viewer && pictures && <Lightbox items={pictures} start={viewer.start} onClose={() => setViewer(null)} />}
    </>
  )
  return { version, tools, body }
}
