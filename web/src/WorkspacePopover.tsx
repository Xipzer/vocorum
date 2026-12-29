// The Workspace: one of the thread's files at a time, in a popover over the chat. It never
// takes a column: the chat and the channel list stay where they are under it.
// Desktop sizes: Panel (anchored to the chat's right edge, clear of the message box, its left
// edge dragged to resize, the width kept per kind on this device), Cover (over the chat)
// and Full screen (the window; Escape steps back down). A phone has a bottom sheet at
// 40%, 90% or the full height. It opens only from his click: the header's Workspace button or
// "Open in Workspace" on a file. The address holds the item (`?w=<item>@<v>`), or, while the file
// is a spoiler he has not asked to see, only its attachment (`?w=a:<id>`), which does not name it.
// What it lists: the pages and documents the thread's agent published (workspace-items.ts),
// then the files posted in the thread. A page is shown live in a frame (WorkspacePage.tsx).

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Attachment, Channel, Message } from './api.ts'
import { boardForLocation, setWorkspaceItem, workspaceDepth, workspaceItem } from './board-route.ts'
import { drawerPull } from './gesture.ts'
import { placeInFoot } from './foot-grows.ts'
import { Failsafe } from './Failsafe.tsx'
import { Empty, LitIcon } from './Empty.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { PageWaits } from './LoadingRows.tsx'
import { onBoxRides } from './keyboard.ts'
import { Icon, type IconName } from './icons.tsx'
import { SheetDismiss } from './SheetDismiss.tsx'
import { backNow, focusBack, focusNow, openerNow, pressWaits, useLayer } from './layers.ts'
import { parkOnList } from './live-rows.ts'
import type { MarkdownContext } from './markdown.tsx'
import { bytes, previewUrl, SpoilerCover } from './Media.tsx'
import { appCan, native } from './native.ts'
import { can, P } from './perms.ts'
import { isSpoiler } from './spoiler-file.ts'
import { drawn, listen } from './perf.ts'
import { byKey } from './last-input.ts'
import { elsewhereRow } from './elsewhere.tsx'
import { hubNow } from './hub-clock.ts'
import { below, Sheet, type SheetSpec } from './Sheet.tsx'
import { useStable } from './stable.ts'
import { byId, machineOf, shownAuthor, store, useGrant, useMachineName, useStore } from './store.ts'
import { popSheetMotion } from './motion.ts'
import { arrives, heightGlides, sizeGlides, sizeOf, standing } from './size-glide.ts'
import { leave, shortAgo } from './text.ts'
import { PHONE, useMediaQuery } from './viewport.ts'
import { askAhead } from './arrival.ts'
import { itemKey, placeIn, standsAt, stoodAt, type ItemPlace } from './item-places.ts'
import { itemId, kindOf, useLook, useOutputs, Versions, type Kind, type Output } from './Workspace.tsx'
import { WorkspaceList, type ListForm, type ListKind, type ListRow } from './WorkspaceList.tsx'
import { pageFile, pickedHere, usePage } from './WorkspacePage.tsx'
import { MailFrame, mailRow } from './WorkspaceMail.tsx'
import { siteState, useSite } from './WorkspaceSite.tsx'
import { dismissForm, firstWaiting, pageSrc, seen, setShowing, unseen, useWorkspaceItems, useWorkspaceRead, type WorkspaceItem } from './workspace-items.ts'
import { WaitLine } from './WaitRing.tsx'

type Mode = 'panel' | 'cover' | 'full'
// A file from the thread has its `output`; an agent's document too, read from the hub (`hub`);
// an agent's page or live site has `hub` alone.
type Item = { id: string; title: string; output?: Output; hub?: WorkspaceItem }
type Shown = Kind | 'page' | 'site' | 'email'

const INSET = 8
const MIN = 420
// Under this width a Panel's header has no room for the size and age beside the tools.
const NARROW = 640
// What a message's bar needs beside a Panel, with Shift's nine buttons and the space around it.
const BAR_ROOM = 300
const ICONS: Record<Shown, IconName> = { image: 'image', video: 'play', audio: 'speaker', markdown: 'file', table: 'menu', code: 'code', pdf: 'file', file: 'file', page: 'apps', site: 'link', email: 'mail' }

const LISTED: Record<Shown, ListKind> = { image: 'picture', video: 'video', audio: 'sound', markdown: 'document', table: 'table', code: 'code', pdf: 'document', file: 'document', page: 'page', site: 'site', email: 'email' }
// What he never opened is not new for ever: after a week it stands under its day.
const NEW_FOR = 7 * 86_400_000
// A larger text or PDF is not read for the sake of its small copy.
const LOOK_TEXT = 256 * 1024, LOOK_PDF = 24 * 1024 * 1024

// How a form stands for him. One that owes nothing asks only what an earlier send of it answered.
function formOf(thread: string, item: WorkspaceItem): ListForm | undefined {
  const f = item.form
  if (!f) return
  const sent = item.answers?.filter((a) => a.briefing === f.briefing).at(-1)
  const count = (state: string) => sent?.answers.filter((a) => a.state === state).length || undefined
  const last = { asks: f.asks, owed: f.owed, picked: 0, at: sent?.at, skipped: count('skipped'), left: count('open') }
  if (f.state === 'sent' || !f.owed) return { ...last, state: 'sent' }
  if (f.state === 'closed') return { ...last, state: 'closed', why: f.why }
  const act = (dismissed: boolean) => () => void dismissForm(thread, { id: item.id, v: f.v }, dismissed).catch(store.failed)
  const open = { asks: f.asks, owed: f.owed, picked: pickedHere(thread, item, f.briefing) }
  if (f.dismissed) return { ...open, state: 'dismissed', onRestore: act(false) }
  return f.state === 'open' ? { ...open, state: 'waiting', onDismiss: act(true) } : { ...open, state: 'quiet' }
}

// What the small copy of an item is made of: its newest version, never a covered one.
function lookOf(i: Item, covered: (a: Attachment) => boolean): ListRow['look'] {
  if (i.hub?.site) return
  if (!i.output) {
    const src = !native || appCan('workspace') ? pageSrc(i.hub!.versions.at(-1)!) : null
    return src ? { kind: 'page', url: src } : undefined
  }
  const a = i.output.versions.at(-1)!.attachment
  if (covered(a)) return
  switch (i.output.kind) {
    case 'image': return { kind: 'picture', url: previewUrl(a.url, a.width, 80) }
    case 'video': return { kind: 'picture', url: `${a.url}${a.url.includes('?') ? '&' : '?'}poster=1` }
    // An older hub would answer with the sound itself.
    case 'audio': return store.data.state?.features?.includes('sound-waves') ? { kind: 'waves', url: `${a.url}${a.url.includes('?') ? '&' : '?'}waves=1` } : undefined
    case 'pdf': return a.size <= LOOK_PDF ? { kind: 'pdf', url: a.url } : undefined
    case 'markdown': case 'table': case 'code': return a.size <= LOOK_TEXT ? { kind: 'words', url: a.url } : undefined
  }
}

const shown = (o: Output) => o.kind !== 'file'

const widthKey = (kind: Shown) => `ws-width:${kind}`
const savedWidth = (kind: Shown) => Number(localStorage.getItem(widthKey(kind))) || null

// An agent's document as the viewers take a thread's file: each version its own download.
function hubOutput(item: WorkspaceItem): Output {
  const versions = item.versions.map((x) => ({ v: x.v, attachment: { id: /\/attachments\/(\d+)\//.exec(x.url)?.[1] ?? x.url, filename: x.filename, url: x.url, size: x.size, content_type: x.content_type } as Attachment, at: Date.parse(x.at) }))
  return { key: `hub:${item.id}`, name: item.title, label: item.title, kind: kindOf(versions.at(-1)!.attachment), versions }
}
const kindOfItem = (i: Item): Shown => i.output?.kind ?? (i.hub?.kind === 'site' || i.hub?.kind === 'email' ? i.hub.kind : 'page')
// A site is one thing however often it was pointed again: it has no versions to step through.
const versionsOf = (i: Item) => i.output?.versions.length ?? (i.hub!.site ? 1 : i.hub!.versions.length)
// Published versions keep their numbers even when an earlier file is gone.
const versionAt = (i: Item, index: number) => i.hub?.versions[index]?.v ?? index + 1
const newest = (i: Item) => versionAt(i, versionsOf(i) - 1)

// A version is fetched before it takes the place of the one he looks at. A film is not: it is long, and nothing plays.
function ahead(i: Item, at: number, signal: AbortSignal, covered: (a: Attachment) => boolean): Promise<unknown> {
  const a = i.output?.versions[at]?.attachment, page = i.output || i.hub?.site ? undefined : i.hub?.versions[at]
  if (page) return askAhead(...pageFile(page), signal)
  // Nothing of one still covered is asked for.
  if (!a || covered(a)) return Promise.resolve()
  switch (kindOf(a)) {
    case 'markdown': case 'table': case 'code': return askAhead(a.url.split('?')[0]!, a.url, signal)
    case 'image': return new Promise((here) => { const img = new Image(); img.onload = img.onerror = here; img.src = a.url })
    default: return Promise.resolve()
  }
}

// The menu opens the latest file. A renewed download link for the same
// attachment is still that file. A site keeps its address across publishes.
function choiceKey(i: Item) {
  const hub = i.hub
  const file = (index: number) => hub?.versions[index]?.url.split('?')[0] ??
    i.output?.versions[index]?.attachment.id
  return JSON.stringify([i.id, kindOfItem(i), hub?.machine, hub?.v, newest(i),
    file(0), file(versionsOf(i) - 1), hub?.site?.port, hub?.site?.path, hub?.site?.status])
}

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

// Where the chat and the message box are, followed as the window and they change.
type Room = { left: number; right: number; top: number; bottom: number; box: number }
function useRoom(on: boolean) {
  const [room, setRoom] = useState<Room | null>(null)
  useLayoutEffect(() => {
    const app = document.querySelector('.app')
    if (!on || !app) return
    let chat: Element | null, head: Element | null, foot: Element | null
    let lines: Element[] = []
    const read = () => {
      if (!chat) return setRoom(null)
      const { left, right, bottom, top: start } = chat.getBoundingClientRect()
      const top = head?.getBoundingClientRect().bottom ?? start
      let box = bottom
      for (const part of [foot, ...lines]) {
        const r = part && placeInFoot(part)
        if (r?.height) box = Math.min(box, r.top)
      }
      setRoom(was => was && was.left === left && was.right === right && was.top === top && was.bottom === bottom && was.box === box
        ? was : { left, right, top, bottom, box })
    }
    // Follow replacements at the boundaries only. Scrolling a document or
    // streaming rows into the history does not move these edges.
    const sizes = new ResizeObserver(read)
    const bind = () => {
      chat = app.querySelector(':scope > .chat')
      head = chat?.querySelector('.chat-header') ?? null
      foot = chat?.querySelector('.footer') ?? null
      lines = foot ? [...foot.querySelectorAll(':scope > .status-line')] : []
      sizes.disconnect()
      shape.disconnect()
      for (const el of [chat, head, foot, ...lines]) if (el) sizes.observe(el)
      for (const el of [app, chat, foot]) if (el) shape.observe(el, { childList: true })
      read()
    }
    const shape = new MutationObserver(bind)
    bind()
    const off = listen(window, 'scroll', read, { passive: true }), stays = onBoxRides(read)
    window.addEventListener('resize', read)
    return () => {
      sizes.disconnect()
      shape.disconnect()
      off()
      stays()
      window.removeEventListener('resize', read)
    }
  }, [on])
  return room
}

type Props = { channelId: string; ctx: MarkdownContext; /** Its address was left, and it is still drawn: `onGone` once it is off the screen. */ leaves?: boolean; onGone: () => void; onClose: () => void; onJump: (channelId: string, messageId: string) => void }

// Drawn for what it shows, not each time the app around it is: its handlers reach it under one identity.
export function WorkspacePopover({ channelId, ctx, leaves, ...handlers }: Props) {
  return <Popover channelId={channelId} ctx={ctx} leaves={leaves} {...useStable(handlers)} />
}

const Popover = memo(function Popover({ channelId, ctx, leaves = false, onGone, onClose, onJump }: Props) {
  drawn('workspace')
  const phone = useMediaQuery(PHONE)
  const { outputs, read, loading, more, loadEarlier } = useOutputs(channelId)
  const channel = useStore((d) => (d.state ? (byId(d.state.threads, channelId) ?? byId(d.state.channels, channelId)) : undefined))
  const machine = useStore((d) => machineOf(d.state, channel))
  const machineName = useMachineName()
  const published = useWorkspaceItems(channelId, true)
  const itemsRead = useWorkspaceRead(channelId)
  const viewer = useStore(d => d.state?.me.id)
  const items = useMemo<Item[]>(
    () => [
      ...published.filter((i) => i.versions.length || i.site).map((i) => ({ id: i.id, title: i.title, hub: i, ...(i.kind === 'doc' && { output: hubOutput(i) }) })),
      ...outputs.filter(shown).map((o) => ({ id: itemId(o.name), title: o.label, output: o })),
    ],
    [outputs, published],
  )
  // The spoilered files he has asked to see, while this Workspace is open. One not asked for is
  // covered and not named: an item is called by its newest version; while that is covered, by the
  // version shown if he may see that one; else it is Spoiler. Asking for one version names no other.
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set())
  const covered = (a: Attachment) => isSpoiler(a) && !asked.has(a.id)
  const called = (i: Item, at?: number) => {
    const o = i.hub ? undefined : i.output
    if (!o) return i.title
    if (!covered(o.versions.at(-1)!.attachment)) return o.name
    const here = at === undefined ? undefined : o.versions[at]?.attachment
    return here && !covered(here) ? here.filename.replace(/^SPOILER_/, '') : i.title
  }
  // The address of an item's version. An item is named there by its newest version's file (itemId),
  // so while that one is covered the address does not name it: it is the shown file's own, by its
  // attachment (`a:<id>`, as "Open in Workspace" writes it), in the address bar and in every step of
  // the history. A link from such an address opens covered for whoever has it.
  const addressOf = (i: Item, at: number) => {
    const o = i.hub ? undefined : i.output
    const here = o?.versions[at]?.attachment
    return o && here && covered(o.versions.at(-1)!.attachment) ? `a:${here.id}` : `${i.id}@${versionAt(i, at)}`
  }
  // Once its address is left it keeps showing what it showed, for as long as it is on its way out.
  const now = useAddress(), kept = useRef(now), left = leaves || (now === null && boardForLocation(viewer ?? '') !== channelId)
  if (!left) kept.current = now
  const address = left ? kept.current : now
  const want = parse(address)
  // Chosen once: looked at, it waits no more.
  const opensAt = useRef<string | null>(null)
  if (!want && itemsRead.known && opensAt.current === null) opensAt.current = firstWaiting(channelId, published) ?? ''
  // The asked-for item, else the newest. An attachment ("Open in Workspace") names its file.
  const byAttachment = want?.id.startsWith('a:') ? items.find((i) => !i.hub && i.output!.versions.some((x) => x.attachment.id === want.id.slice(2))) : undefined
  // An older, extensionless file link can name a chat attachment. Never
  // turn an absent file or an explicit version into a different page.
  const target = byAttachment ?? (want ? items.find(i => i.id === want.id) ??
    (!want.v && !want.id.includes('.') ? items.find(i => !i.hub && i.id.replace(/\.[a-z0-9]+$/, '') === want.id) : undefined) :
    // Opened without one, it waits for the agent's own: they stand first, and it would stay on a picture from the chat.
    itemsRead.known || itemsRead.retry ? items.find((i) => i.hub && i.id === opensAt.current) ?? items[0] : undefined)
  const v = !target ? 0 : byAttachment ? byAttachment.output!.versions.findIndex((x) => x.attachment.id === want!.id.slice(2))
    : want?.v && target.hub && !target.hub.site ? target.hub.versions.findIndex((x) => x.v === want.v)
    : want?.v && want.v <= versionsOf(target) ? want.v - 1 : versionsOf(target) - 1
  // The menu describes the newest file. Older versions of a document can
  // have a different format and need their own tools and renderer.
  const item = v < 0 ? undefined : target?.hub && target.output
    ? { ...target, output: { ...target.output, kind: kindOf(target.output.versions[v]!.attachment) } } : target
  const missing = Boolean(want && !target)
  // An explicit page or site version cannot match a chat file. Keep
  // searching for attachment addresses and old extensionless links.
  const searchHistory = missing && (!want?.v || want.id.startsWith('a:') || want.id.includes('.'))
  useEffect(() => {
    if (searchHistory && more && !loading) loadEarlier()
  }, [searchHistory, more, loading, loadEarlier])
  // The address names what is shown, so a reload or a shared link comes back to it. An address that
  // stops naming an item was left by Back, Forward or a link: that entry is the chat's, and the
  // route decides whether the Workspace stays. Writing the item into it would undo the move.
  const named = useRef({ last: address, away: false })
  useEffect(() => {
    const was = named.current
    named.current = { last: address, away: address === null && (was.away || was.last !== null) }
    if (!item || left || named.current.away) return
    const value = addressOf(item, v)
    if (address !== value) setWorkspaceItem(viewer ?? '', channelId, value, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, v, address, channelId, asked])
  const show = (next: Item, nv = versionsOf(next) - 1, push = true) => setWorkspaceItem(viewer ?? '', channelId, addressOf(next, nv), push && next.id !== item?.id)
  const [menuAt, setMenuAt] = useState<SheetSpec['at'] | null>(null)
  const [other, setOther] = useState<SheetSpec | null>(null)
  // What he left in the thing itself, and how large it stood around it (item-places.ts).
  const itemAt = item ? itemKey(item.id, Boolean(item.hub)) : null
  const place = useMemo(() => placeIn(channelId, itemAt ?? ''), [channelId, itemAt, viewer]) // eslint-disable-line react-hooks/exhaustive-deps
  // On the newest version when a newer one arrives: that one is shown, once it is here to be shown, and not while he types in
  // this one or is in the middle of a film. On an older one he chose, he stays.
  const [busy, setBusy] = useState(false)
  const latest = item ? newest(item) : 0
  const was = useRef<{ id: string; latest: number } | null>(null)
  useEffect(() => {
    // Keep the list live, but advance the reader on its own history entry.
    // Replacing the menu's entry would undo the advance on Escape or Back.
    if (menuAt || left || busy) return
    const before = was.current
    was.current = item ? { id: item.id, latest } : null
    if (!item || before?.id !== item.id || latest <= before.latest || versionAt(item, v) !== before.latest) return
    const gone = new AbortController(), at = versionsOf(item) - 1
    // Until then this one still is the newest he has: whatever ends the wait begins it anew.
    was.current = before
    void ahead(item, at, gone.signal, covered).then(() => {
      if (gone.signal.aborted) return
      was.current = { id: item.id, latest }
      setWorkspaceItem(viewer ?? '', channelId, addressOf(item, at), false)
    })
    return () => gone.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, latest, menuAt, busy, v])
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

  const [mode, pickMode] = useState<Mode>('panel')
  const box = useRef<HTMLElement>(null)
  const sized = useRef<ReturnType<typeof sizeOf> | null>(null)
  const setMode = (next: Mode) => {
    sized.current = box.current && sizeOf(box.current)
    pickMode(next)
  }
  useLayoutEffect(() => {
    const el = box.current, from = sized.current
    sized.current = null
    if (el && from) sizeGlides(el, from, el.querySelector<HTMLElement>(':scope > .wsp-body'))
  }, [mode])
  const [opener] = useState(focusNow), [by] = useState(() => backNow().pressed)
  // What had focus last, and what that stands in where it lies over the sheet: a picture opened from it keeps its own.
  const focused = useRef<HTMLElement | null>(null), over = useRef<Element | null>(null)
  // Enter on the opener should reach the popover even when that button
  // goes away. A Workspace restored by navigation must not take the draft.
  useLayoutEffect(() => {
    if (byKey() && opener?.matches('button:is(.chat-header .fold, [data-opens-workspace])')) {
      box.current?.focus({ preventScroll: true })
    }
  }, [opener])
  // A breakpoint or a new version can remove the focused toolbar. Keep
  // focus in the region, not on a different file's action or the page body.
  useLayoutEffect(() => {
    const previous = focused.current
    if (previous && !over.current?.isConnected && (document.activeElement === document.body || document.activeElement === previous) && !previous.getClientRects().length) {
      const menu = box.current?.querySelector<HTMLElement>('.sheet-layer:not([data-leaving]) [role=menu]')
      if (menu) return parkOnList(menu)
      box.current?.focus({ preventScroll: true })
    }
  }, [phone, mode, item?.id, item?.output?.kind, menuAt, items])
  const gone = useRef(false)
  const giveBack = () => {
    // Once: a phone's sheet still slides away as he goes on in the chat.
    if (gone.current) return
    gone.current = true
    const now = opener && openerNow(opener)
    // Opened by its address (a reload, a link, Back), nothing had focus: the page body is no opener.
    const back = now && now !== document.body && now.getClientRects().length && !now.matches(':disabled')
      ? now : document.querySelector<HTMLElement>('.app > .chat .chat-history')
    focusBack(back, box.current)
  }
  // Its own way out leaves the address once it is off the screen, and an address left first (Back, Forward, a link) takes
  // the same way.
  const off = useRef(false), addressLeft = useRef(leaves)
  addressLeft.current = leaves
  const close = () => {
    giveBack()
    const out = () => {
      off.current = true
      if (addressLeft.current) onGone()
      else onClose()
    }
    if (phone) leave(box.current, out, popSheetMotion().out, true, () => { off.current = gone.current = false; arrives(box.current!); rests() }, () => pressWaits(by ?? opener))
    else out()
  }
  useLayoutEffect(() => {
    if (!leaves) return
    if (off.current) onGone()
    else close()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaves])
  // Another chat in its place takes it out of the page without close: the keyboard still goes back.
  const leaving = useRef(giveBack)
  leaving.current = giveBack
  useLayoutEffect(() => () => leaving.current(), [])
  const lastDown = useRef<Mode>('panel')
  const grow = (next: Mode) => {
    if (next === 'full') lastDown.current = mode === 'full' ? lastDown.current : mode
    setMode(next)
  }
  // Escape steps down: Full screen to the size before it, Cover to Panel, Panel closes.
  useLayer(true, () => {
    if (phone || mode === 'panel') close()
    else setMode(mode === 'full' ? lastDown.current : 'panel')
  }, { late: true })

  // The file menu is drawn from the list as it is now: what the agent publishes while it is open
  // shows in it (a new file, a new version) instead of closing it under him.
  const grant = useGrant(channelId)
  // A choice runs after the menu's Back lands. Keep its identity through
  // that close, retiring it on a new opening, a changed destination or
  // lost access. Removing and returning the same file is a new choice.
  const choices = useRef(new Map<string, object>())
  const openMenu = (el: Element) => {
    choices.current.clear()
    // It stays inside the Workspace, so clear of the message box.
    setMenuAt({ ...below(el, 'start'), floor: () => box.current })
  }
  const depth = workspaceDepth()
  useLayoutEffect(() => {
    if (!choices.current.size) return
    const current = new Set(items.map(choiceKey))
    if (depth > 0) current.add(`back:${depth}`)
    if (more && !loading) current.add('earlier')
    current.add('elsewhere')
    for (const key of choices.current.keys()) {
      if (!current.has(key)) choices.current.delete(key)
    }
  }, [items, depth, more, loading])
  const fileMenu = (at: NonNullable<SheetSpec['at']>) => {
    const ids = new Map<string, object>()
    const choice = (itemKey: string, run: () => void) => {
      const token = choices.current.get(itemKey) ?? {}
      ids.set(itemKey, token)
      return { itemKey, run: () => {
        if (choices.current.get(itemKey) !== token) return
        choices.current.clear()
        run()
      } }
    }
    const who = (i: Item) => {
      const m = i.output?.versions.at(-1)?.message
      return (i.hub ? machineName(i.hub.machine) : m && shownAuthor(store.data.state, channelId, m.author)) ?? ''
    }
    const row = (i: Item): ListRow => {
      const hub = i.hub, at = hub ? Date.parse(hub.updated_at) : i.output!.versions.at(-1)!.at
      const form = hub && (mailRow(hub) ?? formOf(channelId, hub)), asks = form && !hub.mail
      return {
        ...choice(choiceKey(i), () => show(i)), title: called(i, i.id === item?.id ? v : undefined), kind: asks ? 'form' : LISTED[kindOfItem(i)], icon: asks ? 'poll' : ICONS[kindOfItem(i)],
        who: who(i), at, age: shortAgo(at), v: hub?.site ? 1 : newest(i), fresh: Boolean(hub && unseen(hub) && (!form || form.state === 'quiet') && hubNow() - at < NEW_FOR), checked: i.id === item?.id,
        ...(hub?.site && { live: siteState(hub.site) }), look: lookOf(i, covered), ...(form && { form }),
      }
    }
    // One of his files goes by its attachment; what an agent published by its name and version.
    const place = item && (item.hub ? addressOf(item, v) : `a:${item.output!.versions[v]!.attachment.id}`)
    const rows = items.map(row)
    const before = depth > 0 ? [{ label: 'Back', icon: 'back' as const, ...choice(`back:${depth}`, () => history.back()) }] : []
    const after = [
      ...(place ? elsewhereRow(`#/c/${channelId}?w=${place}`, setOther, at).map((row) => ({ ...row, ...choice('elsewhere', row.run) })) : []),
      ...(more ? [{ label: loading ? 'Reading older messages' : 'Find earlier files', loading, icon: 'search' as const, ...choice('earlier', loadEarlier) }] : []),
    ]
    return { at, rows, before, after, ids }
  }
  const drawnMenu = menuAt && fileMenu(menuAt)
  // A redraw of the same choices must not cancel a finger still down.
  const signature = drawnMenu && JSON.stringify([drawnMenu.rows, drawnMenu.before, drawnMenu.after])
  const menu = useMemo(() => drawnMenu, [menuAt, signature]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (menu) choices.current = menu.ids
  }, [menu])
  useLayoutEffect(() => {
    choices.current.clear()
    setMenuAt(null)
    setOther(null)
    return () => choices.current.clear()
  }, [grant, channelId])
  if (menuAt && !menu?.rows.length && !menu?.before.length && !menu?.after.length) setMenuAt(null)

  const room = useRoom(!phone && mode !== 'full')
  const kind: Shown = item ? kindOfItem(item) : 'markdown'
  const [width, setWidth] = useState<number | null>(() => savedWidth(kind))
  useLayoutEffect(() => setWidth(savedWidth(kind)), [kind])
  const resizing = useRef<{ id: number; handle: HTMLElement; preview?: number } | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const [held, setHeld] = useState(false)
  const available = room ? room.right - room.left : MIN + 2 * INSET
  const maxWidth = Math.max(0, available - 2 * INSET)
  const clamp = (px: number) => Math.min(maxWidth, Math.max(MIN, px))
  const committed = clamp(width ?? Math.min(960, available * 0.45))
  const panelWidth = preview === null ? committed : clamp(preview)
  // What of the chat lies under the Panel, from its right edge: a message's own bar stands left of that, and where
  // too little of the chat is left for the bar, it is not there (25-metrics-hover-toolbar.css). A right click has all of it.
  const under = !phone && mode === 'panel' && room ? committed + INSET : 0
  const barless = under > 0 && available - under < BAR_ROOM
  useLayoutEffect(() => {
    const app = document.querySelector<HTMLElement>('.app')
    if (!app || !under) return
    app.style.setProperty('--chat-under', `${under}px`)
    if (barless) app.style.setProperty('--message-bar', 'hidden')
    return () => {
      app.style.removeProperty('--chat-under')
      app.style.removeProperty('--message-bar')
    }
  }, [under, barless])
  // Only pointerup commits a drag. If its handle or coordinate system goes
  // away, discard the preview and release capture before the next gesture.
  const release = () => {
    const drag = resizing.current
    resizing.current = null
    if (drag?.handle.hasPointerCapture(drag.id)) drag.handle.releasePointerCapture(drag.id)
    setPreview(null)
    setHeld(false)
  }
  useLayoutEffect(() => {
    if (!held || phone) return
    window.addEventListener('resize', release)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('resize', release)
      window.removeEventListener('blur', release)
    }
  }, [held, phone])
  const cancelResize = (e: React.PointerEvent) => {
    if (resizing.current?.id === e.pointerId) release()
  }
  const commitWidth = (px: number) => {
    setWidth(px)
    localStorage.setItem(widthKey(kind), String(px))
  }
  const resize = {
    tabIndex: maxWidth > MIN ? 0 : -1,
    'aria-valuemin': Math.min(MIN, maxWidth),
    'aria-valuemax': maxWidth,
    'aria-valuenow': panelWidth,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return
      const next = e.key === 'ArrowLeft' ? committed + 16 : e.key === 'ArrowRight' ? committed - 16
        : e.key === 'Home' ? MIN : e.key === 'End' ? maxWidth : null
      if (next === null) return
      e.preventDefault()
      e.stopPropagation()
      release()
      commitWidth(clamp(next))
    },
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !room || resizing.current !== null) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      resizing.current = { id: e.pointerId, handle: e.currentTarget }
      setHeld(true)
    },
    onPointerMove: (e: React.PointerEvent) => {
      const drag = resizing.current
      if (!room || drag?.id !== e.pointerId) return
      drag.preview = clamp(Math.round(room.right - INSET - e.clientX))
      setPreview(drag.preview)
    },
    onPointerUp: (e: React.PointerEvent) => {
      const drag = resizing.current
      if (drag?.id !== e.pointerId) return
      release()
      if (drag.preview !== undefined) commitWidth(drag.preview)
    },
    onPointerCancel: cancelResize,
    onLostPointerCapture: cancelResize,
  }

  // Phone: a bottom sheet at 40%, 90% or the full height, following the finger.
  const heights = () => {
    const h = window.innerHeight
    const floor = parseFloat(box.current?.style.getPropertyValue('--wsp-peek-min') || '0')
    return [Math.min(h * 0.9, Math.max(h * 0.4, floor)), h * 0.9, h].map(Math.round)
  }
  // Only a live pull is measured in pixels. A settled stop scales with
  // the viewport, including when the open sheet rotates or changes layout.
  // An email opens high enough to be read: at the peek its Send stood there without its words.
  const [stop, setStop] = useState(kind === 'email' ? 1 : 0)
  // What he comes back to stands as large as he left it.
  useLayoutEffect(() => {
    const left = itemAt && stoodAt(channelId, itemAt)
    if (!left) return
    setStop(left.stop)
    pickMode(left.mode)
  }, [channelId, itemAt])
  useEffect(() => { if (itemAt) standsAt(channelId, itemAt, { stop, mode }) }, [channelId, itemAt, stop, mode])
  const [pull, setPull] = useState<number | null>(null)
  const stood = useRef<ReturnType<typeof standing> | null>(null)
  /** Out of the finger, to one of its heights: to its own as it is by then, unless another is given. */
  const rests = (at?: number) => {
    stood.current = box.current && standing(box.current)
    setPull(null)
    if (at !== undefined) setStop(at)
  }
  useLayoutEffect(() => {
    release()
    const at = kind === 'email' ? Math.max(stop, 1) : stop
    if (pull !== null || at !== stop) rests(at)
  }, [phone, mode, kind, item?.id, v])
  useLayoutEffect(() => {
    const el = box.current, from = stood.current
    stood.current = null
    if (el && from && phone && pull === null) heightGlides(el, from)
  }, [stop, pull])
  const pulling = pull !== null
  useEffect(() => {
    if (!phone) return
    const el = box.current
    if (!el) return
    return drawerPull(el, target => {
      if (target.closest('video, .audio-rail, [contenteditable]')) return null
      const header = target.closest('.wsp-grab-area')
      // On its way to a height, back to its own or on to another.
      const { height: seen, going } = standing(el)
      const h = going ? heights()[stop]! : seen
      let caught = 0
      return {
        ...(going && { stops: () => {
          arrives(el)
          return (caught = h - seen)
        } }),
        resizeHandle: !!header,
        rise: header ? window.innerHeight - h : 0,
        move(dy, _event, first) {
          if (first) setHeld(true)
          setPull(Math.max(0, h - dy))
        },
        end(dy, speed, cancelled) {
          setHeld(false)
          if (cancelled || (!header && dy <= 0)) return rests()
          const now = h - dy, hs = heights()
          let to: number | 'close'
          if (speed > 0.5) to = hs.filter(height => height < now - 2).at(-1) ?? 'close'
          else if (speed < -0.5) to = hs.find(height => height > now + 2) ?? hs.at(-1)!
          else {
            const near = now < hs[0]! - 70 ? 0 : hs.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))
            // Caught on its way, it goes on to where it was going, unless the finger itself has drawn it past that.
            to = (dy < caught ? Math.max(near, hs[stop]!) : dy > caught ? Math.min(near, hs[stop]!) : hs[stop]!) || 'close'
          }
          // It goes from where the finger left it.
          if (to === 'close') return close()
          rests(header ? hs.indexOf(to) : Math.min(stop, hs.indexOf(to)))
        },
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, kind, item?.id, v, stop])
  const sheetAt = held ? 'moving' : ['peek', 'tall', 'full'][stop]

  const geometry: CSSProperties = phone
    ? pull === null ? { height: ['clamp(40%, var(--wsp-peek-min, 0px), 90%)', '90%', '100%'][stop] } : { height: pull, '--from-top': `${window.innerHeight - pull}px` } as CSSProperties
    : mode === 'full' || !room
      ? {}
      : mode === 'cover'
        ? { left: room.left + INSET, top: room.top + INSET, width: maxWidth, height: Math.max(0, room.bottom - room.top - 2 * INSET) }
        : { '--wsl-room': `${panelWidth - 2 * INSET - 2}px`, left: room.right - INSET - panelWidth, top: room.top + INSET, width: panelWidth, height: Math.max(0, room.box - room.top - 2 * INSET) } as CSSProperties

  const head = (tools: ReactNode) => (
    <div className="wsp-grab-area">
      {phone && <div className="wsp-grab" aria-hidden="true" />}
      <header className="panel-head wsp-head" onDoubleClick={(e) => { if (phone || (e.target as Element).closest('button, a')) return; grow(mode === 'panel' ? 'cover' : 'panel') }}>
        <button className="wsp-title" onClick={(e) => openMenu(e.currentTarget)} aria-haspopup="dialog" aria-label={`${item ? called(item, v) : 'Workspace'}: the thread's files`} disabled={!items.length && !more}>
          <span className="look-name" dir="auto">{item ? called(item, v) : 'Workspace'}</span>
          <Icon name="down" size={16} />
          {item && !item.hub?.site && !item.hub?.mail && <span className="ws-meta num wsp-meta">{bytes(item.output ? item.output.versions[v]!.attachment.size : item.hub!.versions[v]!.size)} · {shortAgo(item.output ? item.output.versions[v]!.at : Date.parse(item.hub!.versions[v]!.at))}</span>}
        </button>
        <span className="wsp-tools">{tools}</span>
        {phone ? (
          <button className="icon-button" onClick={() => rests(sheetAt === 'full' ? 0 : 2)} aria-label={sheetAt === 'full' ? 'Smaller' : 'Full screen'} title={sheetAt === 'full' ? 'Smaller' : 'Full screen'}>
            <Icon name={sheetAt === 'full' ? 'shrink' : 'expand'} />
          </button>
        ) : (
          <>
            <button className="icon-button" aria-pressed={mode === 'cover'} onClick={() => grow(mode === 'cover' ? 'panel' : 'cover')} aria-label={mode === 'cover' ? 'Panel size' : 'Cover the chat'} title={mode === 'cover' ? 'Panel size' : 'Cover the chat'}>
              <Icon name="sidebar" />
            </button>
            <button className="icon-button" aria-pressed={mode === 'full'} onClick={() => (mode === 'full' ? setMode(lastDown.current) : grow('full'))} aria-label={mode === 'full' ? 'Exit full screen' : 'Full screen'} title={mode === 'full' ? 'Exit full screen (Esc)' : 'Full screen'}>
              <Icon name={mode === 'full' ? 'shrink' : 'expand'} />
            </button>
          </>
        )}
        {/* A phone's bottom sheet goes by a pull; elsewhere it is a panel, and keeps its X. */}
        <SheetDismiss mode="modal" className="panel-close" onClick={close} label="Close" docked={!phone} />
      </header>
    </div>
  )

  return (
    <aside ref={box} tabIndex={-1} onFocusCapture={e => { focused.current = e.target; over.current = e.currentTarget.contains(e.target) ? null : e.target.closest('[role=dialog]') }} onBlurCapture={e => { if (e.relatedTarget) focused.current = null }}
      className={`workspace-pop ${phone ? `wsp-sheet at-${sheetAt}` : mode}${!phone && mode === 'panel' && panelWidth < NARROW ? ' narrow' : ''}`} style={geometry} role="complementary" aria-label="Workspace" data-mode={phone ? sheetAt : mode} data-dragging={held || pulling ? '' : undefined}>
      {!phone && mode === 'panel' && <div className="wsp-resize" role="separator" aria-orientation="vertical" aria-label="Resize the Workspace" {...resize} />}
      {item ? (
        <Failsafe of={`${item.id}@${v}`} instead={() => <>{head(null)}<div className="wsp-body"><NotLoaded>This could not be shown.</NotLoaded></div></>}>
        {item.output ? (
          <FileFrame key={`${item.id}:${item.output.kind}`} output={item.output} place={place} onBusy={setBusy} v={v} ctx={ctx} onV={(nv) => show(item, nv, false)} onJump={(m) => onJump(channelId, m.id)} onCompose={() => (phone ? close() : setMode('panel'))} head={head} covered={covered} onAsk={(a) => { if (box.current?.contains(document.activeElement)) box.current.focus({ preventScroll: true }); setAsked(new Set(asked).add(a.id)) }} />
        ) : item.hub!.site ? (
          <SiteFrame key={item.id} thread={channelId} item={item.hub!} onCompose={() => (phone ? rests(0) : setMode('panel'))} head={head} />
        ) : item.hub!.kind === 'email' ? (
          <MailFrame key={item.id} thread={channelId} item={item.hub!} place={place} v={v} onV={(nv) => show(item, nv, false)} head={head} />
        ) : (
          <PageFrame key={item.id} thread={channelId} item={item.hub!} place={place} onBusy={setBusy} v={v} display={phone ? (sheetAt === 'full' ? 'fullscreen' : 'inline') : mode === 'panel' ? 'inline' : 'fullscreen'} onV={(nv) => show(item, nv, false)} onCompose={() => (phone ? rests(0) : setMode('panel'))} head={head} />
        )}
        </Failsafe>
      ) : (
        <>
          {head(null)}
          {itemsRead.retry ? <NotLoaded reads={itemsRead.retry} meanwhile={<PageWaits label="Loading the Workspace" />}>Couldn't load the Workspace.</NotLoaded> : !itemsRead.known || !read ? <PageWaits label="Loading the Workspace" /> : missing && searchHistory && (more || loading) ? <PageWaits label="Looking for that file in older messages" /> : <div className="wsp-empty">
            {v < 0 || missing ? <>
              <LitIcon icon="file" />
              <p>{v < 0 ? 'That version is no longer available.' : 'That file is no longer in this thread.'}</p>
              <p className="ws-meta">Pages and files from this chat open here.</p>
            </> : <Empty icon="file" title="Nothing to show yet">Pages and files from this chat open here.</Empty>}
          </div>}
        </>
      )}
      {menu && menuAt && <Sheet opening={menuAt} onClose={() => setMenuAt(null)} spec={{ title: 'Workspace', at: menuAt, tablet: false, groups: [], cardClass: 'wsl-sheet', rows: menu, card: (finish) => <WorkspaceList rows={menu.rows} before={menu.before} after={menu.after} finish={finish} /> }} />}
      {other && <Sheet spec={other} onClose={() => setOther(null)} />}
    </aside>
  )
})

// A file sent as a spoiler is covered here as it is in the chat (Media.tsx SpoilerCover), until he
// asks for it: the Workspace opens on the thread's newest file by itself, and that is no asking.
// Covered, its viewer is not there at all, so nothing of the file is drawn, linked or fetched, and the
// header keeps only the way to its other versions. Each version is asked for by itself.
type FrameProps = { output: Output; place: ItemPlace; onBusy: (busy: boolean) => void; v: number; ctx: MarkdownContext; onV: (v: number) => void; onJump: (m: Message) => void; onCompose: () => void; head: (tools: ReactNode) => ReactNode; covered: (a: Attachment) => boolean }
function FileFrame({ onAsk, ...frame }: FrameProps & { onAsk: (a: Attachment) => void }) {
  const file = frame.output.versions[Math.min(frame.v, frame.output.versions.length - 1)]!.attachment
  if (!frame.covered(file)) return <Frame {...frame} />
  return (
    <>
      {frame.head(<Versions output={frame.output} v={frame.v} onV={frame.onV} />)}
      <div className="wsp-body look-spoiler">
        <SpoilerCover key={file.id} spoiler onReveal={() => onAsk(file)}>{null}</SpoilerCover>
      </div>
    </>
  )
}


// One item: its viewer's tools in the header, its body below. Its source and compare switches start
// afresh with each item.
function Frame({ output, place, onBusy, v, ctx, onV, onJump, onCompose, head, covered }: FrameProps) {
  const look = useLook({ output, place, onBusy, v, ctx, onV, onJump, onCompose, covered })
  return (
    <>
      {head(look.tools)}
      <div className={`wsp-body look-${output.kind}`}>{look.body}</div>
    </>
  )
}

// A page an agent wrote, live: its frame fills the body, its tools the header.
function PageFrame({ thread, item, place, onBusy, v, display, onV, onCompose, head }: { thread: string; item: WorkspaceItem; place: ItemPlace; onBusy: (busy: boolean) => void; v: number; display: 'inline' | 'fullscreen'; onV: (v: number) => void; onCompose: () => void; head: (tools: ReactNode) => ReactNode }) {
  const page = usePage({ thread, item, place, onBusy, v, display, onV, onCompose })
  const body = useRef<HTMLDivElement>(null)
  const phone = useMediaQuery(PHONE)
  // In a short sheet the header and version notice can take the whole
  // peek. Leave at least one touch row of the page below the notice.
  useLayoutEffect(() => {
    if (!phone || !page.earlier) return
    const content = body.current
    const sheet = content?.closest<HTMLElement>('.wsp-sheet')
    const header = sheet?.querySelector<HTMLElement>('.wsp-grab-area')
    const notice = content?.querySelector<HTMLElement>('.wsp-older')
    if (!content || !sheet || !header || !notice) return
    const measure = () => {
      const inset = parseFloat(getComputedStyle(content).paddingBottom)
      const fixed = header.getBoundingClientRect().height + notice.getBoundingClientRect().height + sheet.clientTop + inset
      sheet.style.setProperty('--wsp-peek-min', `${Math.ceil(fixed) + 44}px`)
    }
    const sizes = new ResizeObserver(measure)
    sizes.observe(header)
    sizes.observe(notice)
    measure()
    return () => {
      sizes.disconnect()
      sheet.style.removeProperty('--wsp-peek-min')
    }
  }, [phone, page.earlier, display, v])
  return (
    <>
      {head(page.tools)}
      <div ref={body} className="wsp-body look-page">{page.body}</div>
    </>
  )
}

// An agent's live site: the path bar under the header, the site below it.
function SiteFrame({ thread, item, onCompose, head }: { thread: string; item: WorkspaceItem; onCompose: () => void; head: (tools: ReactNode) => ReactNode }) {
  const site = useSite({ thread, item, onCompose })
  return (
    <>
      {head(site.tools)}
      {item.site!.status !== 'stopped' && site.bar}
      <div className="wsp-body look-site">{site.body}</div>
    </>
  )
}
