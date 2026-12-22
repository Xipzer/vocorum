// What the thread's Workspace holds, as a list: first the forms that still wait for his answers, then what is new
// since he looked, then the rest by day. It stands in the shared Sheet: a card hung from the Workspace's title on a
// computer and an iPad, a sheet on a phone. (He missed two forms for a day in the plain menu this was: 22 Dec.)

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'
import { openPdf } from './pdf.ts'
import { DrawerClose, type SheetAction } from './Sheet.tsx'
import { clock, headDay } from './text.ts'
import { BAR, barCount, barHeight, PITCH, waveBars } from './waveform.ts'

export type ListKind = 'form' | 'email' | 'page' | 'site' | 'document' | 'picture' | 'video' | 'sound' | 'table' | 'code'
/** How a form stands: `picked` of `asks` are answered here and not sent. */
export type ListForm = { asks: number; owed: number; state: 'waiting' | 'dismissed' | 'sent' | 'closed' | 'quiet'; picked: number; at?: string; skipped?: number; left?: number; why?: string; /** Its own words, where it is no form (an email). */ words?: string; onDismiss?: () => void; onRestore?: () => void }
export type ListRow = {
  itemKey: string; title: string; kind: ListKind; icon: IconName; who: string; at: number; age: string; v: number; fresh: boolean; checked: boolean
  /** A live site's state, instead of its age. */
  live?: string
  /** What its small copy is made of: a picture (or a video's first frame), a page, a PDF, a text or a sound's shape. */
  look?: { kind: 'picture' | 'page' | 'pdf' | 'words' | 'waves'; url: string }
  form?: ListForm
  run: () => void
}

const KINDS: Record<ListKind, [one: string, many: string]> = {
  form: ['Form', 'Forms'], email: ['Email', 'Emails'], page: ['Page', 'Pages'], site: ['Site', 'Sites'], document: ['Document', 'Documents'], picture: ['Picture', 'Pictures'],
  video: ['Video', 'Videos'], sound: ['Sound', 'Sounds'], table: ['Table', 'Tables'], code: ['Code', 'Code'],
}
// From here on a list is long enough to search in.
const LONG = 9
const questions = (n: number) => `${n} ${n === 1 ? 'question' : 'questions'}`

function formWords(f: ListForm): string {
  if (f.words) return f.words
  if (f.state === 'dismissed') return 'Dismissed'
  if (f.state === 'waiting' || f.state === 'quiet') {
    if (f.picked) return `${f.picked} of ${f.asks} picked, not sent`
    const words = f.owed < f.asks ? `${f.owed} new ${f.owed === 1 ? 'question' : 'questions'}` : questions(f.asks)
    return f.state === 'waiting' ? words : `${words}, not sent`
  }
  if (f.state === 'closed') return f.why === 'replaced' ? 'Replaced' : 'No longer needed'
  const when = f.at ? new Date(f.at) : null
  return [`Sent${when ? ` ${when.toDateString() === new Date().toDateString() ? clock(when) : headDay(f.at!).trim()}` : ''}`, f.skipped && `${f.skipped} skipped`, f.left && `${f.left} left open`].filter(Boolean).join(' · ')
}

// The first words of a text file, its marks left out; kept while the app is open, for a list opened again.
const read = new Map<string, Promise<string>>()
const wordsOf = (url: string) => {
  const file = url.split('?')[0]!
  let words = read.get(file)
  if (!words) {
    words = fetch(url, { credentials: 'same-origin' }).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status))
      return (await r.text()).slice(0, 2000).replace(/^---\n[\s\S]*?\n---\n/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[ \t]*(?:#+|>|[-*+]|\d+\.)[ \t]+/gm, '').replace(/[*_`]+/g, '').replace(/[|\s]*\n[|\s]*/g, '\n').replace(/[| \t]{2,}/g, ' ').trim().slice(0, 220)
    })
    words.catch(() => read.delete(file))
    read.set(file, words)
  }
  return words
}
// The first page of a PDF, drawn small.
const drawnPages = new Map<string, Promise<string>>()
const firstPage = (url: string) => {
  const file = url.split('?')[0]!
  let page = drawnPages.get(file)
  if (!page) {
    page = openPdf(url).then((doc) => doc.draw(1, LOOK * devicePixelRatio, new AbortController().signal).finally(doc.close))
    page.catch(() => drawnPages.delete(file))
    drawnPages.set(file, page)
  }
  return page
}

// The shape of a sound: bars as a voice note's (waveform.ts), as many as fit, a little taller.
const WAVES = 60, TALLER = 1.5
const drawnWaves = new Map<string, Promise<string>>()
const wavesOf = (url: string) => {
  const file = url.split('?')[0]!
  let bars = drawnWaves.get(file)
  if (!bars) {
    bars = fetch(url, { credentials: 'same-origin' }).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status))
      return waveBars(new Uint8Array(await r.arrayBuffer()), barCount(WAVES)).map((v) => Math.round(barHeight(v) * TALLER)).join(' ')
    })
    bars.catch(() => drawnWaves.delete(file))
    drawnWaves.set(file, bars)
  }
  return bars
}

const LOOK = 80
// A page is laid out this wide and shown small.
const PAGE = 560

/** What is made here, from what the hub hands out. */
const MADE: Partial<Record<NonNullable<ListRow['look']>['kind'], (url: string) => Promise<string>>> = { pdf: firstPage, words: wordsOf, waves: wavesOf }

/** A small copy of what a row opens, made only while the row is in view: a long list costs what is seen of it. */
function Look({ row }: { row: ListRow }) {
  const box = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const [made, setMade] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const { look } = row
  // A link is signed afresh on every read of the list; the same file is not read again for that.
  const file = look?.url.split('?')[0]
  const url = useMemo(() => look?.url ?? '', [file]) // eslint-disable-line react-hooks/exhaustive-deps
  const kind = look?.kind
  useEffect(() => {
    const el = box.current
    if (!el || !kind || kind === 'picture') return
    let wait = 0
    const seen = new IntersectionObserver(([e]) => {
      window.clearTimeout(wait)
      if (!e!.isIntersecting) return setNear(false)
      // Not for a row that only passes by, and not in the frames the list opens in.
      wait = window.setTimeout(() => setNear(true), 200)
    }, { root: el.closest('.wsl-scroll') })
    seen.observe(el)
    return () => (window.clearTimeout(wait), seen.disconnect())
  }, [kind])
  useEffect(() => {
    if (!near || made !== null || !kind || !MADE[kind]) return
    let live = true
    void MADE[kind]!(url).then((what) => live && setMade(what), () => live && setFailed(true))
    return () => { live = false }
  }, [near, made, kind, url])
  const picture = kind === 'picture' ? url : kind === 'pdf' ? made : null
  return (
    <span ref={box} className={`wsl-look${kind && !failed ? ` ${kind}` : ''}`} aria-hidden="true">
      {!failed && picture ? <img src={picture} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
        : !failed && kind === 'words' && made ? <span>{made}</span>
        : !failed && kind === 'waves' && made ? <span style={{ gap: PITCH - BAR }}>{made.split(' ').map((height, i) => <i key={i} style={{ width: BAR, height: `${height}px` }} />)}</span>
        : <Icon name={row.icon} size={20} />}
      {/* The page itself, as its viewer frames it, out of reach of a finger, the keyboard and the reader. */}
      {near && kind === 'page' && <iframe src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" title="" tabIndex={-1} inert style={{ width: PAGE, transform: `scale(${LOOK / PAGE})` }} />}
      {row.kind === 'video' && picture && !failed && <i><Icon name="play" size={16} /></i>}
    </span>
  )
}

function Row({ row, finish }: { row: ListRow; finish: (run: () => void) => void }) {
  const f = row.form
  const aside = f?.state === 'waiting' ? f.onDismiss : f?.onRestore
  const asideName = f?.state === 'waiting' ? 'Dismiss' : 'Undo dismiss'
  return (
    <div className={`wsl-row${f?.state === 'waiting' ? ' waiting' : ''}`}>
      <button className="sheet-item two-line wsl-item" role="menuitemradio" aria-checked={row.checked} onClick={() => finish(row.run)}>
        <Look row={row} />
        <span className="sheet-item-text">
          {row.title}
          <span className="sheet-sub-label">
            {f && <span className={`wsl-form is-${f.state}`}>{f.state === 'sent' && <Icon name="check" size={14} />}{formWords(f)}</span>}
            <span>{[KINDS[row.kind][0], row.who, row.live ?? row.age, row.v > 1 && `v${row.v}`].filter(Boolean).join(' · ')}</span>
          </span>
        </span>
        {row.fresh && <i className="wsl-new" role="img" aria-label="New" />}
      </button>
      {aside && <button className="icon-button wsl-aside" onClick={aside} aria-label={`${asideName}: ${row.title}`} title={asideName}>
        <Icon name={f!.state === 'waiting' ? 'close' : 'undo'} size={16} />
      </button>}
    </div>
  )
}

// The arrows go through the rows, and from the search field into them.
function onArrow(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
  if (!step || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.wsl-item, .wsl-more')]
  const at = rows.indexOf((document.activeElement as Element | null)?.closest<HTMLElement>('.wsl-item, .wsl-more') as HTMLElement)
  const next = at < 0 ? (step > 0 ? rows[0] : undefined) : rows[at + step] ?? (step < 0 ? e.currentTarget.querySelector<HTMLElement>('.search input') : undefined)
  if (!next) return
  e.preventDefault()
  next.focus()
}

export function WorkspaceList({ rows, before, after, finish }: { rows: ListRow[]; /** Rows of the list that are no file: Back, Find earlier files. */ before: SheetAction[]; after: SheetAction[]; finish: (run: () => void) => void }) {
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState<ListKind | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const kinds = useMemo(() => [...new Set(rows.map((r) => r.kind))].sort((a, b) => Object.keys(KINDS).indexOf(a) - Object.keys(KINDS).indexOf(b)), [rows])
  const long = rows.length >= LONG
  const kind = only && kinds.includes(only) ? only : null
  const words = long ? query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean) : []
  const found = rows.filter((r) => (!kind || r.kind === kind) && words.every((w) => `${r.title} ${r.who} ${KINDS[r.kind][0]}`.toLocaleLowerCase().includes(w)))
  const groups: Array<{ title: string; rows: ListRow[]; waiting?: true }> = []
  // One he dismisses stays where it was until the list is opened again, with the way back beside it.
  const stay = useRef(new Set<string>())
  for (const r of rows) if (r.form?.state === 'waiting') stay.current.add(r.itemKey)
  const waiting = found.filter((r) => r.form?.state === 'waiting' || (r.form?.state === 'dismissed' && stay.current.has(r.itemKey)))
  if (waiting.length) groups.push({ title: 'Waiting for your answer', rows: waiting, waiting: true })
  const fresh = found.filter((r) => r.fresh && !waiting.includes(r))
  if (fresh.length) groups.push({ title: 'New', rows: fresh })
  for (const row of found.filter((r) => !waiting.includes(r) && !fresh.includes(r)).sort((a, b) => b.at - a.at)) {
    const title = day(row.at)
    const last = groups.at(-1)
    if (last && last.title === title) last.rows.push(row)
    else groups.push({ title, rows: [row] })
  }
  const other = (a: SheetAction): ReactNode => (
    <button key={a.itemKey ?? a.label} className="sheet-item wsl-more" role="menuitem" onClick={() => finish(a.run)}>
      {a.icon && <Icon name={a.icon} size={18} />}<span className="sheet-item-text">{a.label}</span>
    </button>
  )
  return (
    <div className="wsl" onKeyDown={onArrow}>
      <DrawerClose onClick={() => finish(() => {})} />
      {long && <div className="wsl-tools">
        <label className="search">
          <Icon name="search" size={18} />
          <input ref={field} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search the Workspace" />
          {query && <button className="icon-button" style={{ width: 24, height: 24 }} onClick={() => { setQuery(''); field.current?.focus({ preventScroll: true }) }} aria-label="Clear search"><Icon name="close" size={16} /></button>}
        </label>
        {kinds.length > 1 && <div className="wsl-kinds" role="group" aria-label="Kind">
          {kinds.map((k) => <button key={k} className="wsl-kind" aria-pressed={kind === k} onClick={() => setOnly(kind === k ? null : k)}>{KINDS[k][1]}</button>)}
        </div>}
      </div>}
      <div className="wsl-scroll" role="menu" aria-label="Workspace" tabIndex={-1} data-autofocus data-rows>
        {before.map(other)}
        {groups.map((g) => (
          <section key={g.title} className={g.waiting && 'wsl-waiting'} aria-label={g.title}>
            <h3>{g.title}</h3>
            {g.rows.map((row) => <Row key={row.itemKey} row={row} finish={finish} />)}
          </section>
        ))}
        {!found.length && rows.length > 0 && <p className="wsl-none" role="status">Nothing found</p>}
        {after.map(other)}
      </div>
    </div>
  )
}

function day(at: number) {
  const that = new Date(at).toDateString()
  if (that === new Date().toDateString()) return 'Today'
  if (that === new Date(Date.now() - 86_400_000).toDateString()) return 'Yesterday'
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(new Date(at).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}
