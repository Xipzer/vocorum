// The Workspace: one of the thread's files at a time, in a popover over the chat. It never
// takes a column: the chat, the channel list and Activity stay where they are under it.
// Desktop sizes: Panel (anchored to the chat's right edge, clear of the message box, its left
// edge dragged to resize, the width kept per kind on this device), Cover (over the chat and
// Activity) and Full screen (the window; Escape steps back down). A phone has a bottom sheet at
// 40%, 90% or the full height. It opens only from his click: the header's Workspace button or
// "Open in Workspace" on a file. The address holds the item (`?w=<item>@<v>`).
// What it lists: the pages and documents the thread's agent published (workspace-items.ts),
// then the files posted in the thread. A page is shown live in a frame (WorkspacePage.tsx).

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Attachment, Message } from './api.ts'
import { setWorkspaceItem, workspaceDepth, workspaceItem } from './board-route.ts'
import { Icon, type IconName } from './icons.tsx'
import { useLayer } from './layers.ts'
import type { MarkdownContext } from './markdown.tsx'
import { bytes } from './Media.tsx'
import { drawn } from './perf.ts'
import { below, Sheet, type SheetSpec } from './Sheet.tsx'
import { useStable } from './stable.ts'
import { byId, machineOf, useStore } from './store.ts'
import { displayName } from './text.ts'
import { PHONE, useMediaQuery } from './viewport.ts'
import { agoAt, kindOf, stem, useLook, useOutputs, type Kind, type Output } from './Workspace.tsx'
import { usePage } from './WorkspacePage.tsx'
import { siteState, useSite } from './WorkspaceSite.tsx'
import { seen, setShowing, unseen, useWorkspaceItems, type WorkspaceItem } from './workspace-items.ts'

type Mode = 'panel' | 'cover' | 'full'
// A file from the thread has its `output`; an agent's document too, read from the hub (`hub`);
// an agent's page or live site has `hub` alone.
type Item = { id: string; title: string; output?: Output; hub?: WorkspaceItem }
type Shown = Kind | 'page' | 'site'

const BOARD = 'board.panel.md'
const INSET = 8
const MIN = 420
// Under this width a Panel's header has no room for the size and age beside the tools.
const NARROW = 640
const ICONS: Record<Shown, IconName> = { image: 'image', video: 'play', audio: 'speaker', markdown: 'file', table: 'menu', code: 'code', pdf: 'file', file: 'file', page: 'bolt', site: 'link' }

const ext = (name: string) => name.split('.').pop()?.toLowerCase() ?? ''
const slug = (s: string) => s.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'file'
// An item is named by its file without the version marks (hero-2.png is hero.png); the old board is `board`.
const itemId = (o: Output) => (o.name === BOARD ? 'board' : `${slug(stem(o.name))}.${ext(o.name)}`)
const shown = (o: Output) => o.kind !== 'file' && o.kind !== 'code' ? true : ext(o.name) === 'json'

const widthKey = (kind: Shown) => `ws-width:${kind}`
const savedWidth = (kind: Shown) => Number(localStorage.getItem(widthKey(kind))) || null

// An agent's document as the viewers take a thread's file: each version its own download.
function hubOutput(item: WorkspaceItem): Output {
  const versions = item.versions.map((x) => ({ attachment: { id: `${item.id}@${x.v}`, filename: x.filename, url: x.url, size: x.size, content_type: x.content_type } as Attachment, at: Date.parse(x.at) }))
  return { key: `hub:${item.id}`, name: item.title, kind: kindOf(versions.at(-1)!.attachment), versions }
}
const kindOfItem = (i: Item): Shown => i.output?.kind ?? (i.hub?.kind === 'site' ? 'site' : 'page')
// A site is one thing however often it was pointed again: it has no versions to step through.
const versionsOf = (i: Item) => i.output?.versions.length ?? (i.hub!.site ? 1 : i.hub!.versions.length)

function parse(value: string | null) {
  if (!value) return null
  const at = value.lastIndexOf('@')
  if (at < 0) return { id: value, v: null }
  const v = Number(value.slice(at + 1))
  return { id: value.slice(0, at), v: Number.isInteger(v) && v > 0 ? v : null }
}

function useAddress() {
  const [value, setValue] = useState(workspaceItem)
  useEffect(() => {
    const read = () => setValue(workspaceItem())
    window.addEventListener('hashchange', read)
    window.addEventListener('popstate', read)
    return () => {
      window.removeEventListener('hashchange', read)
      window.removeEventListener('popstate', read)
    }
  }, [])
  return value
}

// Where the chat, the message box and Activity are, followed as the window and they change.
type Room = { chat: DOMRect; top: number; box: number; cover: { left: number; right: number; top: number; bottom: number } }
function useRoom(on: boolean) {
  const [room, setRoom] = useState<Room | null>(null)
  useLayoutEffect(() => {
    if (!on) return
    const read = () => {
      const chat = document.querySelector<HTMLElement>('.app > .chat')
      if (!chat) return setRoom(null)
      const r = chat.getBoundingClientRect()
      // Under the chat's header, whose buttons (Workspace among them) stay in reach.
      const top = chat.querySelector('.chat-header')?.getBoundingClientRect().bottom ?? r.top
      // The message box and the line above it: the Panel stops above both.
      const parts = [...chat.querySelectorAll<HTMLElement>(':scope .footer, :scope .footer > .status-line')].map((el) => el.getBoundingClientRect()).filter((b) => b.height > 0)
      const box = parts.length ? Math.min(...parts.map((b) => b.top)) : r.bottom
      const activity = document.querySelector<HTMLElement>('.app > .activity-pane')?.getBoundingClientRect()
      const next = { chat: r, top, box, cover: { left: r.left, top, bottom: r.bottom, right: Math.max(r.right, activity?.right ?? 0) } }
      // Drawn again only when something moved.
      setRoom((was) => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next))
    }
    read()
    const watch = new ResizeObserver(read)
    const chat = document.querySelector('.app > .chat')
    if (chat) {
      watch.observe(chat)
      const footer = chat.querySelector('.footer')
      if (footer) watch.observe(footer)
    }
    // A new chat, a footer that comes or goes, Activity opening: read again.
    const shape = new MutationObserver(read)
    const app = document.querySelector('.app')
    if (app) shape.observe(app, { childList: true })
    window.addEventListener('resize', read)
    const frame = window.setInterval(read, 1000)
    return () => {
      watch.disconnect()
      shape.disconnect()
      window.removeEventListener('resize', read)
      window.clearInterval(frame)
    }
  }, [on])
  return room
}

type Props = { channelId: string; ctx: MarkdownContext; onClose: () => void; onJump: (channelId: string, messageId: string) => void }

// Drawn for what it shows, not each time the app around it is: its handlers reach it under one identity.
export function WorkspacePopover({ channelId, ctx, ...handlers }: Props) {
  return <Popover channelId={channelId} ctx={ctx} {...useStable(handlers)} />
}

const Popover = memo(function Popover({ channelId, ctx, onClose, onJump }: Props) {
  drawn('workspace')
  const phone = useMediaQuery(PHONE)
  const { outputs, loading, more, loadEarlier } = useOutputs(channelId)
  const channel = useStore((d) => (d.state ? (byId(d.state.threads, channelId) ?? byId(d.state.channels, channelId)) : undefined))
  const machine = useStore((d) => machineOf(d.state, channel))
  const bots = useStore((d) => d.state?.machine_bots)
  const published = useWorkspaceItems(channelId)
  const items = useMemo<Item[]>(
    () => [
      ...published.filter((i) => i.versions.length || i.site).map((i) => ({ id: i.id, title: i.title, hub: i, ...(i.kind === 'doc' && { output: hubOutput(i) }) })),
      ...outputs.filter(shown).map((o) => ({ id: itemId(o), title: o.name === BOARD ? 'Board' : o.name, output: o })),
    ],
    [outputs, published],
  )
  const address = useAddress()
  const want = parse(address)
  // The asked-for item, else the newest. An attachment ("Open in Workspace") names its file.
  const byAttachment = want?.id.startsWith('a:') ? items.find((i) => !i.hub && i.output!.versions.some((x) => x.attachment.id === want.id.slice(2))) : undefined
  const item = byAttachment ?? (want ? items.find((i) => i.id === want.id) ?? items.find((i) => i.id.replace(/\.[a-z0-9]+$/, '') === want.id.replace(/\.[a-z0-9]+$/, '')) : items[0])
  const v = item ? (byAttachment ? item.output!.versions.findIndex((x) => x.attachment.id === want!.id.slice(2)) : want?.v && want.v <= versionsOf(item) ? want.v - 1 : versionsOf(item) - 1) : 0
  const missing = Boolean(want && !item)
  // An item not among the loaded messages: read older ones for it.
  useEffect(() => {
    if (missing && more && !loading) loadEarlier()
  }, [missing, more, loading, loadEarlier])
  // The address names what is shown, so a reload or a shared link comes back to it.
  useEffect(() => {
    if (!item) return
    const value = `${item.id}@${v + 1}`
    if (address !== value) setWorkspaceItem(channelId, value, false)
  }, [item, v, address, channelId])
  const show = (next: Item, nv = versionsOf(next) - 1, push = true) => setWorkspaceItem(channelId, `${next.id}@${nv + 1}`, push && next.id !== item?.id)
  // On the newest version when a newer one arrives: that one is shown. On an older one he chose, he stays.
  const count = item ? versionsOf(item) : 0
  const was = useRef<{ id: string; count: number } | null>(null)
  useEffect(() => {
    const before = was.current
    was.current = item ? { id: item.id, count } : null
    if (item && before?.id === item.id && count > before.count && v === before.count - 1) setWorkspaceItem(channelId, `${item.id}@${count}`, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, count])
  // The hub keeps the newest version of an agent's item he has looked at, and an agent asking
  // him to look at the one on screen marks nothing.
  const hubItem = item?.hub
  const hubV = hubItem?.site ? hubItem.v : hubItem?.versions[v]?.v
  useEffect(() => {
    if (!hubItem || !hubV) return
    seen(channelId, hubItem, hubV)
    setShowing({ thread: channelId, item: hubItem.id })
    return () => setShowing(null)
  }, [channelId, hubItem, hubV])

  const [mode, setMode] = useState<Mode>('panel')
  const lastDown = useRef<Mode>('panel')
  const grow = (next: Mode) => {
    if (next === 'full') lastDown.current = mode === 'full' ? lastDown.current : mode
    setMode(next)
  }
  // Escape steps down: Full screen to the size before it, Cover to Panel, Panel closes.
  useLayer(true, () => (mode === 'full' ? setMode(lastDown.current) : mode === 'cover' ? setMode('panel') : onClose()), { late: true })

  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const openMenu = (el: Element) => {
    const depth = workspaceDepth()
    const meta = (i: Item) => {
      const n = versionsOf(i)
      const last = i.output?.versions.at(-1)
      const m = last?.message
      const who = i.hub ? (bots?.[i.hub.machine]?.name ?? i.hub.machine) : m && (m.author.bot && machine ? (bots?.[machine]?.name ?? machine) : displayName(m.author))
      if (i.hub?.site) return `${who} · ${siteState(i.hub.site)}`
      return `${who} · ${agoAt(i.hub ? Date.parse(i.hub.updated_at) : last!.at)}${n > 1 ? ` · v${n}` : ''}${i.hub && unseen(i.hub) ? ' · new' : ''}`
    }
    const row = (i: Item) => ({ label: i.title, sub: meta(i), icon: ICONS[kindOfItem(i)], radio: true, checked: i.id === item?.id, run: () => show(i) })
    const mine = items.filter((i) => i.hub)
    const files = items.filter((i) => !i.hub)
    setMenu({
      title: 'Workspace',
      at: below(el, 'start'),
      groups: [
        ...(depth > 0 ? [[{ label: 'Back', icon: 'back' as const, run: () => history.back() }]] : []),
        ...(mine.length ? [mine.map(row)] : []),
        ...(files.length ? [files.map(row)] : []),
        ...(more ? [[{ label: loading ? 'Reading older messages…' : 'Find earlier files', icon: 'search' as const, run: loadEarlier }]] : []),
      ],
    })
  }

  const room = useRoom(!phone)
  const kind: Shown = item ? kindOfItem(item) : 'markdown'
  const [width, setWidth] = useState<number | null>(() => savedWidth(kind))
  useEffect(() => setWidth(savedWidth(kind)), [kind])
  const box = useRef<HTMLElement>(null)
  const resizing = useRef<{ right: number; max: number } | null>(null)
  const [held, setHeld] = useState(false)
  const maxWidth = room ? room.chat.width - 2 * INSET : 960
  const panelWidth = room ? Math.max(Math.min(MIN, maxWidth), Math.min(maxWidth, width ?? Math.min(960, Math.max(MIN, room.chat.width * 0.45)))) : MIN
  const resize = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !room) return
      e.preventDefault()
      resizing.current = { right: room.chat.right - INSET, max: maxWidth }
      setHeld(true)
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => {
      const r = resizing.current
      if (r) setWidth(Math.round(Math.max(MIN, Math.min(r.max, r.right - e.clientX))))
    },
    onPointerUp: () => {
      resizing.current = null
      setHeld(false)
      if (width) localStorage.setItem(widthKey(kind), String(width))
    },
  }

  // Phone: a bottom sheet at 40%, 90% or the full height, following the finger.
  const heights = () => [0.4, 0.9, 1].map((f) => Math.round(window.innerHeight * f))
  const [sheetH, setSheetH] = useState(() => heights()[0]!)
  const drag = useRef<{ y: number; h: number; on: boolean; last: { y: number; t: number }; v: number } | null>(null)
  useEffect(() => {
    if (!phone) return
    const el = box.current
    if (!el) return
    const start = (e: TouchEvent) => {
      const f = e.touches[0]
      if (e.touches.length !== 1 || !f || !(e.target as Element).closest('.wsp-grab-area')) return void (drag.current = null)
      drag.current = { y: f.clientY, h: box.current!.getBoundingClientRect().height, on: false, last: { y: f.clientY, t: e.timeStamp }, v: 0 }
    }
    const move = (e: TouchEvent) => {
      const d = drag.current, f = e.touches[0]
      if (!d || !f) return
      if (!d.on) {
        if (Math.abs(f.clientY - d.y) <= 6) return
        d.on = true
        d.y = f.clientY
        setHeld(true)
      }
      e.preventDefault()
      // Speed from the events' own times, so a busy page still reads a flick as one.
      if (e.timeStamp > d.last.t) d.v = (f.clientY - d.last.y) / (e.timeStamp - d.last.t)
      d.last = { y: f.clientY, t: e.timeStamp }
      setSheetH(Math.max(0, Math.min(window.innerHeight, d.h - (f.clientY - d.y))))
    }
    const end = (e: TouchEvent) => {
      const d = drag.current
      drag.current = null
      setHeld(false)
      if (!d?.on) return
      const now = Math.max(0, Math.min(window.innerHeight, d.h - (d.last.y - d.y)))
      const hs = heights()
      const fresh = e.timeStamp - d.last.t < 100 ? d.v : 0
      let to: number | 'close'
      if (fresh > 0.5) to = hs.filter((h) => h < now - 2).at(-1) ?? 'close'
      else if (fresh < -0.5) to = hs.find((h) => h > now + 2) ?? hs.at(-1)!
      else to = now < hs[0]! - 70 ? 'close' : hs.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))
      if (to === 'close') onClose()
      else setSheetH(to)
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', end)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone])
  const sheetAt = (() => {
    const hs = heights()
    const near = hs.reduce((a, b) => (Math.abs(b - sheetH) < Math.abs(a - sheetH) ? b : a))
    return held ? 'moving' : (['peek', 'tall', 'full'] as const)[hs.indexOf(near)]
  })()

  const geometry: CSSProperties = phone
    ? { height: sheetH }
    : mode === 'full' || !room
      ? {}
      : mode === 'cover'
        ? { left: room.cover.left + INSET, top: room.cover.top + INSET, width: room.cover.right - room.cover.left - 2 * INSET, height: room.cover.bottom - room.cover.top - 2 * INSET }
        : { left: room.chat.right - INSET - panelWidth, top: room.top + INSET, width: panelWidth, height: Math.max(160, room.box - INSET - (room.top + INSET)) }

  const head = (tools: ReactNode) => (
    <div className="wsp-grab-area">
      {phone && <div className="wsp-grab" aria-hidden="true" />}
      <header className="panel-head wsp-head" onDoubleClick={(e) => { if (phone || (e.target as Element).closest('button, a')) return; grow(mode === 'panel' ? 'cover' : 'panel') }}>
        <button className="wsp-title" onClick={(e) => openMenu(e.currentTarget)} aria-haspopup="menu" aria-label={`${item?.title ?? 'Workspace'}: the thread's files`} disabled={!items.length && !more}>
          <span className="look-name">{item?.title ?? 'Workspace'}</span>
          <Icon name="down" size={16} />
          {item && !item.hub?.site && <span className="ws-meta num wsp-meta">{bytes(item.output ? item.output.versions[v]!.attachment.size : item.hub!.versions[v]!.size)} · {agoAt(item.output ? item.output.versions[v]!.at : Date.parse(item.hub!.versions[v]!.at))}</span>}
        </button>
        <span className="wsp-tools">{tools}</span>
        {phone ? (
          <button className="icon-button" onClick={() => setSheetH(sheetAt === 'full' ? heights()[0]! : window.innerHeight)} aria-label={sheetAt === 'full' ? 'Smaller' : 'Full screen'} title={sheetAt === 'full' ? 'Smaller' : 'Full screen'}>
            <Icon name={sheetAt === 'full' ? 'shrink' : 'expand'} size={20} />
          </button>
        ) : (
          <>
            <button className="icon-button" aria-pressed={mode === 'cover'} onClick={() => grow(mode === 'cover' ? 'panel' : 'cover')} aria-label={mode === 'cover' ? 'Panel size' : 'Cover the chat'} title={mode === 'cover' ? 'Panel size' : 'Cover the chat'}>
              <Icon name="sidebar" size={20} />
            </button>
            <button className="icon-button" aria-pressed={mode === 'full'} onClick={() => (mode === 'full' ? setMode(lastDown.current) : grow('full'))} aria-label={mode === 'full' ? 'Exit full screen' : 'Full screen'} title={mode === 'full' ? 'Exit full screen (Esc)' : 'Full screen'}>
              <Icon name={mode === 'full' ? 'shrink' : 'expand'} size={20} />
            </button>
          </>
        )}
        <button className="icon-button panel-close" onClick={onClose} aria-label="Close" title="Close">
          <Icon name="close" size={18} />
        </button>
      </header>
    </div>
  )

  return (
    <aside ref={box} className={`workspace-pop ${phone ? `wsp-sheet at-${sheetAt}` : mode}${held ? ' held' : ''}${!phone && mode === 'panel' && panelWidth < NARROW ? ' narrow' : ''}`} style={geometry} role="complementary" aria-label="Workspace" data-mode={phone ? sheetAt : mode}>
      {!phone && mode === 'panel' && <div className="wsp-resize" role="separator" aria-orientation="vertical" aria-label="Resize the Workspace" {...resize} />}
      {item ? (
        item.output ? (
          <Frame key={item.id} output={item.output} v={v} ctx={ctx} onV={(nv) => show(item, nv, false)} onJump={(m) => onJump(channelId, m.id)} head={head} />
        ) : item.hub!.site ? (
          <SiteFrame key={item.id} item={item.hub!} onCompose={() => (phone ? setSheetH(heights()[0]!) : setMode('panel'))} head={head} />
        ) : (
          <PageFrame key={item.id} thread={channelId} item={item.hub!} v={v} display={phone ? (sheetAt === 'full' ? 'fullscreen' : 'inline') : mode === 'panel' ? 'inline' : 'fullscreen'} onV={(nv) => show(item, nv, false)} onCompose={() => (phone ? setSheetH(heights()[0]!) : setMode('panel'))} head={head} />
        )
      ) : (
        <>
          {head(null)}
          <div className="wsp-empty">
            <Icon name="file" size={28} />
            <p>{missing ? (more || loading ? 'Looking for that file in older messages…' : 'That file is no longer in this thread.') : 'Nothing to show yet.'}</p>
            <p className="ws-meta">Pages, documents and live sites the agent publishes open here, and so do Markdown, PDF, pictures and tables posted in this thread: use “Open in Workspace” on a file.</p>
          </div>
        </>
      )}
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
    </aside>
  )
})

// One item: its viewer's tools in the header, its body below. Keyed by item, so its source and
// compare switches start afresh with each.
function Frame({ output, v, ctx, onV, onJump, head }: { output: Output; v: number; ctx: MarkdownContext; onV: (v: number) => void; onJump: (m: Message) => void; head: (tools: ReactNode) => ReactNode }) {
  const look = useLook({ output, v, ctx, onV, onJump })
  return (
    <>
      {head(look.tools)}
      <div className={`wsp-body look-${output.kind}`}>{look.body}</div>
    </>
  )
}

// A page an agent wrote, live: its frame fills the body, its tools the header.
function PageFrame({ thread, item, v, display, onV, onCompose, head }: { thread: string; item: WorkspaceItem; v: number; display: 'inline' | 'fullscreen'; onV: (v: number) => void; onCompose: () => void; head: (tools: ReactNode) => ReactNode }) {
  const page = usePage({ thread, item, v, display, onV, onCompose })
  return (
    <>
      {head(page.tools)}
      <div className="wsp-body look-page">{page.body}</div>
    </>
  )
}

// An agent's live site: the path bar under the header, the site below it.
function SiteFrame({ item, onCompose, head }: { item: WorkspaceItem; onCompose: () => void; head: (tools: ReactNode) => ReactNode }) {
  const site = useSite({ item, onCompose })
  return (
    <>
      {head(site.tools)}
      {item.site!.status !== 'stopped' && site.bar}
      <div className="wsp-body look-site">{site.body}</div>
    </>
  )
}
