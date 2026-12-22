// A thread's Workspace, as the popover (WorkspacePopover.tsx) and the Workspace page draw it: its
// outputs and their versions, one output at full size, and whether something there waits on him.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { speaksTo } from '../../src/own-words.ts'
import { mediaType, SOUND } from '../../src/media-type.ts'
import type { Attachment, Component, Message } from './api.ts'
import { highlight } from './highlight.tsx'
import { onBack } from './hub-away.ts'
import { AudioPlayer } from './AudioPlayer.tsx'
import { Icon } from './icons.tsx'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { Lightbox, PlainVideo, unavailableFile } from './Media.tsx'
import { MessagePlace } from './video-copy.ts'
import { originalProblem } from './media-export.tsx'
import { PanelError } from './ErrorNote.tsx'
import { Outlines } from './LoadingRows.tsx'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { PdfPages } from './PdfPages.tsx'
import { perMessage } from './per-message.ts'
import { listen } from './perf.ts'
import { snowflakeGt, store, useStore } from './store.ts'
import { useAsked } from './board-asks.ts'
import { useFormWaits } from './open-forms.ts'
import { useUnseenAsk } from './workspace-items.ts'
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
  if (/\.(txt|log|json|ya?ml|toml|ts|tsx|js|py|sh|sql|html|css|diff|patch|rs|go)$/.test(name)) return 'code'
  return 'file'
}

// hero.png, hero-2.png, hero (1).png and hero-v3.png are versions of one output.
export const stem = (name: string) =>
  name
    .toLowerCase()
    .replace(/^spoiler_/, '')
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/(?:[-_ ](?:v?\d{1,3}|copy|final|new)|\s\(\d+\))+$/, '')

function hasOpen(components: Component[] | undefined): boolean {
  return (components ?? []).some((c) => ((c.type === 2 && c['style'] !== 5) || (c.type >= 3 && c.type <= 8 && c.type !== 4) ? !c['disabled'] : hasOpen(c['components'])))
}

const time = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n)
export const ago = (id: string) => agoAt(time(id))
export function agoAt(at: number) {
  const m = Math.round((Date.now() - at) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.round(m / 60)}h`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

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
  return { list, outputs, read: Boolean(entry && (entry.list.length || !entry.loading)), loading: Boolean(entry?.hasMore && pages > 0), more: Boolean(entry?.hasMore), loadEarlier: () => setPages(MAX_PAGES) }
}

/** A file's text. `problem`: why there is none to show, until `retry`, or until the hub or he is back. */
export type FileText = { text: string | null; problem: string | null; retry: () => void }
export function useText(url: string | null): FileText {
  // A renewed signature does not replace the document. Removing the text
  // even for one frame collapses its scroller and loses the reading place.
  const file = url?.split('?')[0]
  const [read, setRead] = useState<{ file: string; text: string } | null>(null)
  const [failed, setFailed] = useState<{ file: string; problem: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => (setFailed(null), setAttempt((n) => n + 1)), [])
  useEffect(() => {
    if (!url || !file) return setRead(null)
    let live = true
    void fetch(url, { credentials: 'same-origin' })
      .then(async (r) => {
        const problem = originalProblem(r, undefined, true)
        const t = problem ? '' : await r.text()
        if (!live) return
        if (problem) return setFailed({ file, problem })
        setFailed(null)
        setRead({ file, text: t.length > 400_000 ? `${t.slice(0, 400_000)}\n…` : t })
      })
      .catch(() => live && setFailed({ file, problem: "Couldn't load this file." }))
    return () => {
      live = false
    }
  }, [url, file, attempt])
  // What was read stays: a later read that fails does not take the document away.
  const text = read && read.file === file ? read.text : null
  const problem = text === null && failed && failed.file === file ? failed.problem : null
  useEffect(() => (problem ? onBack(retry) : undefined), [problem, retry])
  return { text, problem, retry }
}

/** In place of a text that is not there: that it is on its way, or why it is not and the way to ask again. */
export function TextWait({ problem, retry }: Omit<FileText, 'text'>) {
  if (!problem) return <Outlines of="page" label="Opening the document" />
  return <PanelError retry={retry}>{problem}</PanelError>
}

/** Whether a page in a frame is there. A frame says no more than that it ended loading, also when that is the
 *  browser's own error page, so its file is asked for beside it: once, for a page already seen is kept by the browser. */
const pagesSeen = new Set<string>()
export function usePageArrival(key: string, url: string, retry: () => void, on = true) {
  const file = url.split('?')[0]!
  const [loaded, setLoaded] = useState(false)
  const [asked, setAsked] = useState<{ problem: string | null } | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    if (pagesSeen.has(file)) setAsked({ problem: null })
    else void fetch(url, { method: 'HEAD', credentials: 'same-origin' })
      .then((r) => (r.ok ? null : originalProblem(r) ?? null), () => "Couldn't load this page.")
      .then((problem) => live && setAsked({ problem }))
    return () => {
      live = false
      setLoaded(false)
      setAsked(null)
    }
  }, [key, on]) // eslint-disable-line react-hooks/exhaustive-deps
  const problem = asked?.problem ?? null
  const here = loaded && asked !== null && !problem
  useEffect(() => { if (here) pagesSeen.add(file) }, [here, file])
  const again = useRef(retry)
  again.current = retry
  useEffect(() => (problem ? onBack(() => again.current()) : undefined), [problem])
  return { here, problem, onLoad: () => setLoaded(true) }
}

/** One picture, in its room from the start. */
function Picture({ a, url, name, onOpen }: { a: Attachment; url: string; name: string; onOpen: () => void }) {
  const [state, setState] = useState<'waiting' | 'here' | 'failed'>('waiting')
  const retry = useCallback(() => setState('waiting'), [])
  useEffect(() => (state === 'failed' ? onBack(retry) : undefined), [state, retry])
  const there = useCallback((img: HTMLImageElement | null) => { if (img?.complete && img.naturalWidth) setState('here') }, [])
  if (state === 'failed') return <TextWait problem="Couldn't load this picture." retry={retry} />
  const waits = state === 'waiting', label = 'Loading the picture'
  return (
    <>
      {waits && <span className="visually-hidden" role="status">{label}</span>}
      <img ref={there} className="look-image" src={url} alt={waits ? '' : name} data-arriving={waits ? '' : undefined}
        style={waits ? { width: a.width ?? '100%', aspectRatio: a.width && a.height ? `${a.width} / ${a.height}` : '3 / 2' } : undefined}
        onLoad={() => setState('here')} onError={() => setState('failed')} onClick={waits ? undefined : onOpen} />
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
  const visible = useMemo(() => { const q = query.trim().toLocaleLowerCase(); return q ? body.filter(row => row.some(cell => cell.toLocaleLowerCase().includes(q))) : body }, [body, query])
  const sorted = useMemo(() => sort ? [...visible].sort((a, b) => {
    const x = a[sort.col] ?? ''
    const y = b[sort.col] ?? ''
    if (!x || !y) return Number(!x) - Number(!y)
    return (numeric[sort.col] ? Number(x.replace(/[,%$£]/g, '')) - Number(y.replace(/[,%$£]/g, '')) : x.localeCompare(y)) * sort.dir
  }) : visible, [visible, sort, numeric])
  return (
    <>
    <div className="look-filter"><label><Icon name="search" size={16}/><input type="search" aria-label="Filter table rows" placeholder="Filter rows" value={query} onChange={e => setQuery(e.target.value)}/></label><span className="ws-meta num" role="status">{sorted.length > 500 ? `First 500 of ${sorted.length} rows` : `${sorted.length} of ${body.length} rows`}</span></div>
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
        <Icon name="chevron" size={16} className="flip" />
      </VersionStep>
      <span className="num">
        v{output.versions[Math.min(v, n - 1)]!.v ?? v + 1}/{output.versions.at(-1)?.v ?? n}
      </span>
      <VersionStep from={from} to={file(v + 1)} className="icon-button" disabled={v === n - 1} onClick={() => onV(v + 1)} aria-label="Newer version" title="Newer version">
        <Icon name="chevron" size={16} />
      </VersionStep>
    </span>
  )
}

// `covered`: a version he has not asked to see (a spoiler still covered). It is never drawn beside or
// behind the one shown: not compared with, not in the enlarged pictures.
export function useLook({ output, positions, v, ctx, onV, onJump, covered }: { output: Output; positions: Map<string, number>; v: number; ctx: MarkdownContext; onV: (v: number) => void; onJump: (m: Message) => void; covered?: (a: Attachment) => boolean }) {
  const version = output.versions[Math.min(v, output.versions.length - 1)]!
  const { attachment, message } = version
  const url = attachment.url
  const [compare, setCompare] = useState(false)
  const [source, setSource] = useState(false)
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
  // A picture that goes ends the view. Its return is not a request to show it again.
  useLayoutEffect(() => { if (viewer && !pictures) setViewer(null) }, [viewer, pictures])
  const textKinds: Kind[] = ['markdown', 'table', 'code']
  const reading = useText(textKinds.includes(output.kind) ? url : null)
  const { text } = reading
  const ext = attachment.filename.split('.').pop()?.toLowerCase() ?? ''
  const rows = useMemo(() => text == null ? null : output.kind === 'table' ? parseCsv(text, ext === 'tsv' ? '\t' : ',') : ext === 'json' ? jsonRows(text) : null, [text, ext, output.kind])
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
    if (!body || text === null) return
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
  }, [text, rows, scrollKey, positions])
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
    }
  }, [url, attachment.id, output.kind, positions])
  const tools = (
    <>
      <Versions output={output} v={v} onV={onV} />
      {output.kind === 'image' && prev && (
        <button className="icon-button" aria-pressed={compare} onClick={() => setCompare(!compare)} aria-label="Compare with the previous version" title="Compare with the previous version">
          <Icon name="sidebar" size={20} />
        </button>
      )}
      {(output.kind === 'markdown' || (ext === 'json' && rows)) && (
        <button className="icon-button" aria-pressed={source} onClick={() => setSource(!source)} aria-label={output.kind === 'markdown' ? 'Show the markdown source' : 'Show the JSON source'} title="Show source">
          <Icon name="file" size={20} />
        </button>
      )}
      {message && (
        <button className="icon-button" onClick={() => onJump(message)} aria-label="Show in the thread" title="Show in the thread">
          <Icon name="chat" size={20} />
        </button>
      )}
      <WorkspaceLink file={attachment.id} className="icon-button" href={url} download={attachment.filename} aria-label="Download" title="Download">
        <Icon name="download" size={20} />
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
                  <img src={x.attachment.url} alt="" onClick={() => enlarge(x.attachment)} />
                  <figcaption className="num">v{x.v ?? v + i}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <Picture key={url} a={attachment} url={url} name={output.name} onOpen={() => enlarge(attachment)} />
          ))}
        {output.kind === 'video' && <MessagePlace.Provider value={message ? { channelId: message.channel_id, messageId: message.id } : null}><PlainVideo a={attachment} url={url} player={media as React.RefObject<HTMLVideoElement>} /></MessagePlace.Provider>}
        {output.kind === 'audio' && <div className="look-audio"><AudioPlayer key={url} url={url} name={attachment.filename} media={media} alone /></div>}
        {/* Drawn by the app itself (PdfPages, pdf.js), in the browser and the apps alike. */}
        {output.kind === 'pdf' && <PdfPages key={attachment.id} file={attachment.id} url={url} name={output.name} download={attachment.filename} positions={positions} />}
        {output.kind === 'file' && (
          <WorkspaceLink file={attachment.id} className="look-file" href={url} download={attachment.filename}>
            <Icon name="file" size={28} />
            <span>{output.name}</span>
          </WorkspaceLink>
        )}
        {text === null && textKinds.includes(output.kind) && <TextWait {...reading} />}
        {text !== null && output.kind === 'markdown' && source && (
          <pre className="look-code">
            <code>{highlight('md', text)}</code>
          </pre>
        )}
        {text !== null && output.kind === 'markdown' && !source && (
          <div className="look-doc">
            <Markdown text={text} ctx={ctx} document />
          </div>
        )}
        {rows && (output.kind === 'table' || !source) && <Table key={attachment.id} rows={rows}/>}
        {text !== null && output.kind === 'code' && (!rows || source) && (
          <pre className="look-code">
            <code>{highlight(ext === 'txt' ? '' : ext, text)}</code>
          </pre>
        )}
      </div>
      {viewer && pictures && <Lightbox items={pictures} start={viewer.start} onClose={() => setViewer(null)} />}
    </>
  )
  return { version, tools, body }
}

const asksFor = (me: string | undefined) => perMessage((m) => m.author.bot && (hasOpen(m.components) || Boolean(me && speaksTo(m.content, me))))
let asking = { me: undefined as string | undefined, of: asksFor(undefined) }

export function workspaceWaiting(list: Message[] | undefined, me: string | undefined) {
  if (asking.me !== me) asking = { me, of: asksFor(me) }
  return (list ?? []).some(asking.of)
}

/** The Workspace's dot, wherever the way to it is drawn (its button, the phone's title, the channel
 *  page's More): something there waits on him, or the agent asked to show its board, on this page
 *  just now or by a card in the chat whose version he has not opened since, or a form there is not sent. */
export function useWorkspaceWaiting(thread: string, list: Message[] | undefined, me: string | undefined) {
  const askedNow = useAsked(thread)
  const askedBefore = useUnseenAsk(thread, list)
  const asked = askedNow || askedBefore
  const form = useFormWaits(thread)
  return { asked, waiting: workspaceWaiting(list, me) || asked || form }
}
