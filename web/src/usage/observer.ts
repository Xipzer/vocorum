// The app's side of usage counting: a watcher beside the app, never inside it. It reads the
// address (#/inbox, #/c/<id>, #/x/<id>), listens at the document, and notices
// known elements arriving and leaving (side panels, the Workspace, settings). It wraps and
// patches nothing, sets no React state and so redraws nothing. What it adds up is a count
// per surface, action and width bucket from the allow-list; ids are compared in memory to
// tell one open from the next and are never kept or sent.
//
// Cost: one 30 second timer while the window is visible (none while hidden), no scroll
// listener, no measuring, and one small post a minute at most, plus one when the page hides.
//
// It starts as soon as the app knows this device is the hub owner's, holding what it counts
// until the hub has said whether counting is on: then those counts are posted, or dropped.

import { call } from '../api.ts'
import { extensions } from '../extensions.tsx'
import { store, THREAD_TYPES } from '../store.ts'
import { PHONE } from '../viewport.ts'
import { allowed, DEVICES, PANELS, type Device, type PanelKind, type Posted, type SettingsSection, type Viewport } from '../../../src/usage/allow.ts'

const SAMPLE = 30_000
const POST_EVERY = 60_000
// A Workspace that opens this soon after a press on its button was opened by hand.
const BY_HAND = 1500
// How long a pressed Send waits for the hub's copy of the message.
const SEND_WAIT = 15_000
const VOICE_WAIT = 120_000
const VOICE_FLAG = 1 << 13

// --- what has been counted since the last post

const counts = new Map<string, number>()
let lastPost = 0
// True until the hub has said counting is on: nothing is posted, the counts wait in memory.
let held = false

// What the built-in extensions count of their own, beside the app's.
export const addedSurfaces = () => extensions.flatMap((e) => (e.counts ? [e.counts.surfaces] : []))

function bump(surface: string, action: string, n = 1) {
  if (!allowed(surface, action, addedSurfaces())) return
  const key = `${viewport()}\n${surface}\n${action}`
  counts.set(key, (counts.get(key) ?? 0) + n)
}

function take(): Posted | null {
  if (!counts.size) return null
  const rows = [...counts].map(([key, n]) => {
    const [v, s, a] = key.split('\n') as [string, string, string]
    return { s, a, v, n }
  })
  counts.clear()
  return { device: device(), rows }
}

// keepalive: the post made as the page hides still leaves.
function post(onRefused: () => void): Promise<void> {
  if (held) return Promise.resolve()
  const body = take()
  lastPost = Date.now()
  if (!body) return Promise.resolve()
  return call<unknown>('/client/x/usage/counts', { method: 'POST', json: body, keepalive: true }).then(
    () => {},
    (e: { status?: number }) => {
      // Turned off on the hub, or no longer the owner: stop. Out of reach: these counts go with the next post.
      if (e.status === 403 || e.status === 404) return onRefused()
      if (e.status === 0) for (const r of body.rows) counts.set(`${r.v}\n${r.s}\n${r.a}`, (counts.get(`${r.v}\n${r.s}\n${r.a}`) ?? 0) + r.n)
    },
  )
}

// --- the window: its width bucket (from media queries, never a measurement) and the kind of device

const widths: Array<[Viewport, MediaQueryList]> = [
  ['phone', matchMedia(PHONE)],
  ['<1100', matchMedia('(max-width: 1099px)')],
  ['1100-1600', matchMedia('(max-width: 1599px)')],
  ['1600-2400', matchMedia('(max-width: 2399px)')],
  ['2400-3200', matchMedia('(max-width: 3199px)')],
]
const viewport = (): Viewport => widths.find(([, query]) => query.matches)?.[0] ?? '3200+'

let kind: Device | null = null
function device(): Device {
  if (kind) return kind
  const touch = matchMedia('(pointer: coarse)').matches
  kind = !touch ? DEVICES[2] : Math.min(screen.width, screen.height) < 600 ? DEVICES[0] : DEVICES[1]
  return kind
}

// --- pages, from the address

// surface: one of PAGES, or an extension's own.
type Route = { key: string; surface: string | null }

function readRoute(): Route {
  const hash = location.hash
  const page = /^#\/x\/([\w-]+)$/.exec(hash)?.[1]
  if (page) return { key: `x:${page}`, surface: extensions.find((e) => e.id === page)?.counts?.page ?? null }
  const id = /^#\/c\/(\d+)/.exec(hash)?.[1]
  if (!id) return { key: '', surface: null }
  // The id only says which kind of place this is; it goes no further than this comparison.
  const channel = store.channel(id)
  return { key: `c:${id}`, surface: !channel ? null : channel.type === 2 ? 'voice-room' : THREAD_TYPES.has(channel.type) ? 'thread' : 'channel' }
}

let route: Route = { key: '', surface: null }
let workspaceClickAt = -Infinity

// Called on every address change and before any element is judged, so a panel that arrives
// with a new page is never mistaken for one opened on the old page.
function syncRoute() {
  // A legacy Mentions link is consumed by the Inbox, leaving the chat in place.
  if (location.hash === '#/inbox') return
  const next = readRoute()
  if (next.key === route.key && next.surface === route.surface) return
  // The same place, now that the app knows what it is (a thread made a moment ago).
  const same = next.key === route.key
  route = next
  if (next.surface) bump(next.surface, 'open')
}

// --- side panels and the Workspace: direct children of .app

const TITLES: Record<string, PanelKind> = { Search: 'search', 'Mentions here': 'mentions', Scheduled: 'scheduled', 'Linked sessions': 'links', Services: 'services' }

function panelKind(node: Node): PanelKind | 'workspace' | null {
  // The Workspace is a popover over the chat, not a side panel; a file opens inside it.
  if (node instanceof HTMLElement && node.classList.contains('workspace-pop')) return 'workspace'
  if (!(node instanceof HTMLElement) || !node.classList.contains('side-panel')) return null
  const c = node.classList
  if (c.contains('look')) return 'look'
  if (c.contains('workspace')) return 'workspace'
  if (c.contains('split-panel')) return 'split'
  const named = PANELS.find((k) => c.contains(`${k}-panel`))
  if (named) return named
  const title = node.querySelector(':scope > .panel-head .panel-title')
  if (title?.querySelector('.service-title')) return 'services'
  // Only a title that is one of the app's own fixed words names a panel; any other text is ignored.
  const text = title?.firstChild?.nodeType === Node.TEXT_NODE ? (title.firstChild.textContent ?? '') : ''
  return Object.hasOwn(TITLES, text) ? TITLES[text]! : null
}

let workspaceRoute: string | null = null

// These former pages and panels now open as tabs. Watch only the outer strip:
// loading rows, changing the service scope or viewing a detail is not another open.
let activeTab: 'inbox' | 'panel-scheduled' | 'panel-services' | null = null
let strip: Element | null = null
function syncTab() {
  // Its name alone: a count can stand behind it.
  const label = strip?.querySelector('[role=tab][aria-selected=true]')?.textContent?.match(/^\p{L}+/u)?.[0]
  const next = label === 'Mentions' ? 'inbox' : label === 'Scheduled' ? 'panel-scheduled' : label === 'Services' ? 'panel-services' : null
  if (next && next !== activeTab) bump(next, 'open')
  activeTab = next
}
const panelTabs = new MutationObserver(syncTab)
function watchTabs() {
  panelTabs.disconnect()
  strip = app?.querySelector(':scope > .side-panel :is(.inbox-tabs, .dashboard-tabs)') ?? null
  if (strip) panelTabs.observe(strip, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] })
  syncTab() // A channel shortcut can open Agents already on Scheduled.
}

function panelsChanged(records: MutationRecord[]) {
  syncRoute()
  const added: Array<PanelKind | 'workspace'> = []
  const removed: Array<PanelKind | 'workspace'> = []
  for (const record of records) {
    for (const node of record.addedNodes) { const k = panelKind(node); if (k) added.push(k) }
    for (const node of record.removedNodes) { const k = panelKind(node); if (k) removed.push(k) }
  }
  countPanels(added, removed)
}

function countPanels(added: Array<PanelKind | 'workspace'>, removed: Array<PanelKind | 'workspace'>) {
  if ([...added, ...removed].some(k => k === 'inbox' || k === 'agents' || k === 'machines')) watchTabs()
  const plane = (list: string[]) => list.includes('workspace') || list.includes('look')
  for (const k of new Set(added)) {
    // The same panel drawn again (another channel, a list and its detail) is not opened again.
    if (removed.includes(k)) continue
    if (k !== 'workspace') bump(`panel-${k}`, 'open')
    // Back from a preview to the Workspace it was opened from.
    else if (!removed.includes('look')) {
      bump('workspace', performance.now() - workspaceClickAt < BY_HAND ? 'open' : 'open-auto')
      workspaceClickAt = -Infinity
    }
  }
  if (plane(added)) workspaceRoute = route.key
  else if (plane(removed)) {
    // Gone while the same conversation stayed open: closed, not left behind.
    if (workspaceRoute === route.key) bump('workspace', 'close')
    workspaceRoute = null
  }
}

let app: Element | null = null
const panels = new MutationObserver(panelsChanged)

// .app is drawn once the hub has answered, and again after a sign-in.
function findApp() {
  if (app?.isConnected) return
  panels.disconnect()
  app = document.querySelector('.app')
  if (!app) return
  panels.observe(app, { childList: true })
  syncRoute()
  countPanels([...app.children].flatMap((el) => panelKind(el) ?? []), [])
}

// --- settings: a layer on the body

const USER_SETTINGS: Record<string, SettingsSection> = {
  'My account': 'account', 'My Account': 'account', Devices: 'devices', Notifications: 'notifications', Appearance: 'appearance', Accessibility: 'accessibility', Updates: 'updates', Privacy: 'privacy',
  Overview: 'server-overview', Channels: 'server-channels', 'Notification Settings': 'server-notifications', 'Privacy Settings': 'server-privacy', Roles: 'server-roles', Members: 'server-members', Permissions: 'server-permissions',
}
const CHANNEL_SETTINGS: Record<string, SettingsSection> = {
  Overview: 'channel-overview', Notifications: 'channel-notifications', 'Output view': 'channel-output', Permissions: 'channel-permissions', Archive: 'channel-archive',
  'Delete Thread': 'channel-delete', 'Delete Channel': 'channel-delete', 'Delete Category': 'channel-delete',
}

let settingsLayer: Element | null = null
let settingsSection: SettingsSection | null = null

// The section is read from the app's own fixed labels; a label that is not one of them is nothing.
function readSection() {
  const layer = settingsLayer
  if (!layer) return
  const label = (layer.querySelector('.settings-nav-item[aria-current="page"] span') ?? layer.querySelector('.settings-phone-head h1'))?.textContent ?? ''
  const names = layer.getAttribute('aria-label') === 'Channel settings' ? CHANNEL_SETTINGS : USER_SETTINGS
  const section = Object.hasOwn(names, label) ? names[label]! : null
  if (section && section !== settingsSection) bump(`settings-${section}`, 'open')
  settingsSection = section
}
const sections = new MutationObserver(readSection)

const settingsIn = (node: Node) => (node instanceof HTMLElement ? (node.classList.contains('settings-layer') ? node : node.classList.contains('settings-scrim') ? node.querySelector('.settings-layer') : null) : null)

const layers = new MutationObserver((records) => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      const layer = settingsIn(node)
      if (!layer || layer === settingsLayer) continue
      sections.disconnect()
      settingsLayer = layer
      settingsSection = null
      bump('settings', 'open')
      sections.observe(layer, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-current'] })
      readSection()
    }
    for (const node of record.removedNodes) {
      if (!settingsLayer || settingsLayer.isConnected || !(node instanceof HTMLElement)) continue
      sections.disconnect()
      settingsLayer = null
    }
  }
})

// --- presses and keys, heard at the document before the app handles them

// Sends pressed here and not yet seen back from the hub (times only).
const sends: number[] = []
let voiceAt = -Infinity
// A message sent from this box: one of the app's, to be seen back from the hub, or what an extension's own counts as.
function sentFrom(box: Element, now: number, own = true) {
  for (const { counts } of extensions) {
    const surface = counts?.sent?.(box)
    if (surface) return bump(surface, 'act')
    if (surface === null) return
  }
  if (own) sends.push(now)
}
const recording = () => document.querySelector('.composer .recording-label') !== null
const filled = (box: HTMLTextAreaElement) => box.value.trim().length > 0 || box.closest('.footer')?.querySelector('.upload-tiles') != null

function onPointerUp(e: PointerEvent) {
  // Letting go of the held microphone sends the note.
  if (e.target instanceof Element && e.target.closest('.composer .mic') && recording()) voiceAt = performance.now()
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.repeat) return
  const now = performance.now()
  if (recording()) return void (voiceAt = now)
  const box = e.target
  // With a list of commands or names open, Enter picks from it.
  if (!(box instanceof HTMLTextAreaElement) || !box.closest('.composer') || !filled(box) || box.closest('.footer')?.querySelector('.palette')) return
  sentFrom(box, now, !matchMedia('(pointer: coarse)').matches)
}

function onClick(e: MouseEvent) {
  const target = e.target
  if (!(target instanceof Element)) return
  const now = performance.now()
  // The Workspace button in a thread's header (marked or not), or its row in the thread's menu on a narrow window.
  if (target.closest('button[aria-label^="Workspace"]') || /^Workspace\b/.test(target.closest('button.sheet-item')?.textContent ?? '')) workspaceClickAt = now
  // A file shown in the Workspace by choice: "Open in Workspace" on it in the chat, or picked
  // from the Workspace's own list. It opens the Workspace too when it was shut, by hand.
  if (target.closest('button.open-in-workspace')) {
    workspaceClickAt = now
    bump('panel-look', 'open')
  } else if (target.closest('.workspace-pop') && target.closest('button.sheet-item[role="menuitemradio"]')) bump('panel-look', 'open')
  const send = target.closest('.composer .send')
  if (send) {
    if (send.classList.contains('mic') || recording()) voiceAt = now
    else sentFrom(send, now)
    return
  }
  // Something to press on an extension's own page.
  if (!target.closest('button, a, input, textarea, select, summary, [role="button"]')) return
  for (const { counts: own } of extensions) {
    const surface = own?.pressed?.(target)
    if (surface) return bump(surface, 'act')
  }
}

// The hub's copy of a message the owner just sent from this device: only who wrote it and whether it
// is a voice note are looked at.
function onHubEvent(type: string, data: { author?: { id?: string }; flags?: number; voice_note?: unknown } | null) {
  if (type !== 'MESSAGE_CREATE' || !data || data.author?.id !== store.data.state?.me.id) return
  const now = performance.now()
  if (data.voice_note || (data.flags ?? 0) & VOICE_FLAG) {
    if (now - voiceAt < VOICE_WAIT) bump('voice-note', 'send')
    voiceAt = -Infinity
    return
  }
  while (sends.length && now - sends[0]! > SEND_WAIT) sends.shift()
  if (sends.shift() !== undefined) bump('composer', 'send')
}

// --- time on a page, and the posts

let timer: number | null = null
let stopHub: (() => void) | null = null
let refused: () => void = () => {}

function sample() {
  findApp()
  syncRoute()
  // In front (the window has the keys) or only watched (visible beside the window being worked in): one or the other.
  const surface = activeTab === 'inbox' ? 'inbox' : route.surface
  if (surface && document.visibilityState === 'visible') bump(surface, document.hasFocus() ? 'dwell' : 'watch', SAMPLE / 1000)
  if (Date.now() - lastPost >= POST_EVERY) void post(refused)
}

function onVisibility() {
  if (document.visibilityState === 'hidden') {
    if (timer !== null) window.clearInterval(timer)
    timer = null
    void post(refused)
  } else if (timer === null) timer = window.setInterval(sample, SAMPLE)
}

const onPageHide = () => void post(refused)
const onHash = () => (findApp(), syncRoute())
const passive = { capture: true, passive: true } as const

let running = false

export const observing = () => running

// Posts what is in memory now, without waiting for the minute: the Usage page shows it at once.
export function flushNow(): Promise<void> {
  return running ? post(refused) : Promise.resolve()
}

// hold: the hub has not answered yet. A later start without it lets the held counts go.
export function start(onRefused: () => void, hold = false) {
  refused = onRefused
  if (running) {
    if (hold || !held) return
    held = false
    // The page hid while the answer was on its way: its post is due now.
    if (document.visibilityState === 'hidden') void post(refused)
    return
  }
  running = true
  held = hold
  lastPost = Date.now()
  route = { key: '', surface: null }
  window.addEventListener('hashchange', onHash)
  document.addEventListener('pointerup', onPointerUp, passive)
  document.addEventListener('keydown', onKeyDown, passive)
  document.addEventListener('click', onClick, passive)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onPageHide)
  layers.observe(document.body, { childList: true })
  stopHub = store.onEvent(onHubEvent)
  findApp()
  syncRoute()
  onVisibility()
}

// Off: nothing is listened to, and what was counted and not yet posted is dropped.
export function stop() {
  if (!running) return
  running = false
  held = false
  window.removeEventListener('hashchange', onHash)
  document.removeEventListener('pointerup', onPointerUp, passive)
  document.removeEventListener('keydown', onKeyDown, passive)
  document.removeEventListener('click', onClick, passive)
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('pagehide', onPageHide)
  panels.disconnect()
  panelTabs.disconnect()
  strip = null
  activeTab = null
  layers.disconnect()
  sections.disconnect()
  stopHub?.()
  stopHub = null
  if (timer !== null) window.clearInterval(timer)
  timer = null
  app = null
  settingsLayer = null
  counts.clear()
  sends.length = 0
}
