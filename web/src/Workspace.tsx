// A thread's Workspace, as the popover (WorkspacePopover.tsx) and the Workspace page draw it: its
// outputs and their versions, one output at full size, and whether something there waits on him.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { mediaType, SOUND } from '../../src/media-type.ts'
import type { Attachment, Message } from './api.ts'
import { AudioPlayer } from './AudioPlayer.tsx'
import { Icon } from './icons.tsx'
import { CodeText } from './CodeText.tsx'
import { DocumentFind } from './FindBar.tsx'
import { headingNamed } from './found-words.ts'
import { FileWords, Markdown, type MarkdownContext } from './markdown.tsx'
import { Lightbox, PlainVideo, posterOf, unavailableFile } from './Media.tsx'
import { MessagePlace } from './video-copy.ts'
import { useArrival } from './arrival.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { Coming, PageWaits } from './LoadingRows.tsx'
import { frameOf } from './sent-files.ts'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { PdfPages } from './PdfPages.tsx'
import { pressable } from './pressable.ts'
import { readyPictures } from './ready-pictures.ts'
import { isText, languageOf, NO_WORDS, wordsOf } from './text-files.ts'
import { pageKnown, snowflakeGt, store, useStore } from './store.ts'
import { readRows } from './table-text.ts'
import { useMediaPlace, usePicturePlace } from './media-place.ts'
import type { ItemPlace } from './item-places.ts'
import { motion } from './text.ts'
import { useWordsPlace } from './words-place.ts'
import { VersionStep, WorkspaceLink } from './WorkspaceAction.tsx'
import { Table } from './WorkspaceTable.tsx'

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

// So much of a text is drawn, and read of a table: more takes a phone seconds, and its memory.
const DRAWN = 400_000, READ = 20_000_000
const drawnOf = (text: string) => (text.length > DRAWN ? text.slice(0, DRAWN) : text)
const Cut = ({ text }: { text: string }) => text.length > DRAWN && <p className="look-cut" role="note">This is the first part. Download the file to read all of it.</p>

/** A text as it was written, in its language's colours. */
export const SourceText = ({ lang, text }: { lang: string; text: string }) => (
  <>
    <pre className="look-code"><code><FileWords lang={lang} text={drawnOf(text)} /></code></pre>
    <Cut text={text} />
  </>
)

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

function jsonRows(text: string): string[][] | null {
  const value = (() => { try { return JSON.parse(text) as unknown } catch { return null } })()
  if (!Array.isArray(value) || !value.length || value.length > 20_000 || !value.every(row => row && typeof row === 'object' && !Array.isArray(row))) return null
  const keys = new Set<string>()
  for (const row of value) for (const key of Object.keys(row)) { keys.add(key); if (keys.size > 64) return null }
  if (!keys.size || keys.size * value.length > 200_000) return null
  const head = [...keys]
  return [head, ...value.map(row => head.map(key => { const v = Object.hasOwn(row, key) ? row[key] : null; return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v) }))]
}

// One output at full size: the tools for its header and its body, as the Workspace popover
// (WorkspacePopover.tsx) draws it.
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
export function useLook({ output, place, v, ctx, onV, onJump, onCompose, covered, onBusy }: { output: Output; place: ItemPlace; /** He is in the middle of a film or a sound: it is not to be taken from him. */ onBusy: (busy: boolean) => void; v: number; ctx: MarkdownContext; onV: (v: number) => void; onJump: (m: Message) => void; /** Words went into the message box. */ onCompose?: () => void; covered?: (a: Attachment) => boolean }) {
  const version = output.versions[Math.min(v, output.versions.length - 1)]!
  const { attachment, message } = version
  const url = attachment.url
  // The hub signs a link anew each day. A film or a sound that plays goes on from the one it has.
  const plays = useMemo(() => url, [attachment.id]) // eslint-disable-line react-hooks/exhaustive-deps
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
  const [seconds] = useState(() => new Map<string, number>())
  const stillOf = ({ id, url }: Attachment) => ((seconds.size ? seconds.get(id) : place.read('time')) ? left.get(id) : posterOf(url))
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
  const table = useMemo(() => {
    if (text === null) return null
    if (output.kind === 'table') return readRows(text, ext === 'tsv' ? '\t' : ',', READ)
    const rows = ext === 'json' ? jsonRows(text) : null
    return rows && { rows, more: false }
  }, [text, ext, output.kind])
  const find = useMemo(() => ({ open: finds, close: () => setFinds(false) }), [finds])
  // Of a file read line by line it is the line: each version's own while this is open, and for one he has not read that of the
  // other, or the end where he had read to it.
  const [lines] = useState(() => new Map<string, number>())
  const line = useMemo(() => ({
    get: () => lines.get(attachment.id) ?? place.read<number>('line'),
    set: (at: number) => { lines.set(attachment.id, at); place.write('line', at) },
  }), [attachment.id, lines, place])
  const prev = v > 0 && kindOf(output.versions[v - 1]!.attachment) === 'image' && !covered?.(output.versions[v - 1]!.attachment) ? output.versions[v - 1]! : null
  const scroller = useRef<HTMLDivElement>(null)
  const asTable = table && (output.kind === 'table' || !source) ? table : null
  const lined = text !== null && !asTable && (output.kind === 'code' || source)
  useWordsPlace(scroller, place, text === null || asTable || lined ? null : attachment.id)
  usePicturePlace(scroller, place, output.kind === 'image' && !compare ? attachment.id : null)
  const inDocument = useMemo(() => ({ ...ctx, toHeading: (name: string) => scroller.current && headingNamed(scroller.current, name)?.scrollIntoView({ block: 'start', behavior: motion() }) }), [ctx])
  const media = useRef<HTMLMediaElement>(null)
  const rate = useMediaPlace(media, place, attachment.id, seconds, (id, frame) => {
    if (!scroller.current) return
    URL.revokeObjectURL(left.get(id) ?? '')
    const at = URL.createObjectURL(frame)
    left.set(id, at)
    void ready.ask(at)
  }, onBusy)
  const tools = (
    <>
      <Versions output={output} v={v} onV={onV} />
      {(lined || output.kind === 'pdf' || (output.kind === 'markdown' && text !== null)) && (
        <button className="icon-button" aria-pressed={finds} onClick={() => setFinds(!finds)} aria-label="Find in this file" title="Find in this file">
          <Icon name="search" />
        </button>
      )}
      {output.kind === 'image' && prev && (
        <button className="icon-button" aria-pressed={compare} onClick={() => setCompare(!compare)} aria-label="Compare with the previous version" title="Compare with the previous version">
          <Icon name="compare" />
        </button>
      )}
      {(output.kind === 'markdown' || (ext === 'json' && table)) && (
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
      <div className="look-body" ref={scroller} data-keeps-place={lined ? undefined : ''} tabIndex={0} role="region" aria-label={output.name}>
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
        {output.kind === 'video' && <MessagePlace.Provider value={message ? { channelId: message.channel_id, messageId: message.id } : null}><PlainVideo key={attachment.id} a={attachment} url={plays} player={media as React.RefObject<HTMLVideoElement>} stand={ready.here(stillOf(attachment) ?? '')?.src} /></MessagePlace.Provider>}
        {output.kind === 'audio' && <div className="look-audio"><AudioPlayer key={attachment.id} url={plays} name={attachment.filename} media={media} rate={rate} alone /></div>}
        {/* Drawn by the app itself (PdfPages, pdf.js), in the browser and the apps alike. */}
        {output.kind === 'pdf' && <PdfPages file={attachment.id} url={url} name={output.name} download={attachment.filename} place={place} find={find} />}
        {output.kind === 'file' && (
          <WorkspaceLink file={attachment.id} className="look-file" href={url} download={attachment.filename}>
            <Icon name="file" size={28} />
            <span dir="auto">{output.name}</span>
          </WorkspaceLink>
        )}
        {text === null && textKinds.includes(output.kind) && <TextWait {...reading} />}
        {text !== null && output.kind === 'markdown' && !source && (
          <>
            {finds && <DocumentFind body={scroller} text={text} find={find} />}
            <div className="look-doc">
              <Markdown text={drawnOf(text)} ctx={inDocument} document />
              <Cut text={text} />
            </div>
          </>
        )}
        {asTable && <Table {...asTable} place={place} />}
        {lined && <CodeText key={attachment.id} file={attachment.id} name={attachment.filename} lang={languageOf(attachment.filename)} text={text!} find={find} place={line} onAsk={message && onCompose} />}
      </div>
      {viewer && pictures && <Lightbox items={pictures} start={viewer.start} onClose={() => setViewer(null)} />}
    </>
  )
  return { version, tools, body }
}
