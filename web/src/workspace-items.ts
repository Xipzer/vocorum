// What agents put beside a thread for its reader (the hub's workspace items): pages they wrote
// and documents, each with every version it has had. Read once per thread when its Workspace is
// first needed, and again when the hub says an item changed. A hub without them answers nothing.

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { call, type Message } from './api.ts'
import type { Answer, Picks } from '../../src/briefing.ts'
import { markAsked } from './board-asks.ts'
import { appReady, setWorkspaceOrigin, shareOrigin, workspaceUrl } from './native.ts'
import { store } from './store.ts'

export type ItemVersion = { v: number; at: string; size: number; content_type: string; filename: string; url: string; page_url?: string }
export type WorkspaceItem = {
  id: string
  kind: 'html' | 'doc' | 'site'
  title: string
  v: number
  machine: string
  updated_at: string
  versions: ItemVersion[]
  seen_v: number | null
  /** A live site: the agent's dev server on its machine, at a private address of its own that stays the same. */
  site?: { status: 'running' | 'stopped' | 'unknown'; port: number; path: string; url: string; checked_at?: string }
  /** What was sent from Briefings on this page (docs/briefing.md), oldest first: one per version and Briefing. */
  answers?: Array<{ v: number; briefing: string; picks: Picks; answers: Answer[]; text: string; user_id: string; at: string }>
}

const FEATURE = 'workspace-items'
const NONE: WorkspaceItem[] = []
const lists = new Map<string, WorkspaceItem[]>()
const asked = new Set<string>()
const listeners = new Set<() => void>()
const tell = () => {
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

const has = () => store.data.state?.features?.includes(FEATURE) === true

function read(thread: string) {
  if (!has()) return
  asked.add(thread)
  void call<{ items: WorkspaceItem[] }>(`/client/threads/${thread}/workspace`).then(
    ({ items }) => {
      lists.set(thread, items)
      tell()
    },
    // Out of reach: what was read stays, and the reconnect reads again.
    () => {},
  )
}

if (typeof window !== 'undefined')
  store.onEvent((type, data) => {
    if (type === 'RESYNC') for (const thread of asked) read(thread)
    if (type !== 'WORKSPACE_ITEM' && type !== 'WORKSPACE_ITEM_CLOSED') return
    const d = data as { thread_id: string; id: string; show?: boolean }
    // The agent asks him to look: the thread's Workspace button is marked, and nothing opens.
    if (type === 'WORKSPACE_ITEM' && d.show && !shownNow(d.thread_id, d.id)) markAsked(d.thread_id)
    if (asked.has(d.thread_id)) read(d.thread_id)
  })

// The item on screen now, so an agent asking to show the very thing he is looking at marks nothing.
let showing: { thread: string; item: string } | null = null
const shownNow = (thread: string, item: string) => showing?.thread === thread && showing.item === item && document.visibilityState === 'visible'
export function setShowing(next: { thread: string; item: string } | null) {
  showing = next
}

/** A thread's items, newest change first; empty until read and on a hub without them. */
export function useWorkspaceItems(thread: string): WorkspaceItem[] {
  const feature = useSyncExternalStore(store.subscribe, has)
  useEffect(() => {
    if (feature && !asked.has(thread)) read(thread)
  }, [thread, feature])
  return useSyncExternalStore(subscribe, () => lists.get(thread) ?? NONE)
}

/** A thread's items, read only when `wanted` (a chat with none of the agent's cards never asks). */
function useItemsWhen(thread: string, wanted: boolean): WorkspaceItem[] {
  const feature = useSyncExternalStore(store.subscribe, has)
  useEffect(() => {
    if (wanted && feature && !asked.has(thread)) read(thread)
  }, [thread, feature, wanted])
  return useSyncExternalStore(subscribe, () => lists.get(thread) ?? NONE)
}

/** Whether the agent asked him to look at a version he has not looked at since: one of its cards
 *  in the chat names a version newer than the hub has him seeing. It marks the Workspace button
 *  after a reload and on his other devices too, until he opens that item. */
export function useUnseenAsk(thread: string, messages: Message[] | undefined): boolean {
  const cards = useMemo(() => (messages ?? []).flatMap((m) => (m.workspace ? [m.workspace] : [])), [messages])
  const items = useItemsWhen(thread, cards.length > 0)
  return useMemo(() => cards.some((card) => {
    const item = items.find((i) => i.id === card.item)
    return Boolean(item) && card.v <= item!.v && (item!.seen_v ?? 0) < card.v
  }), [cards, items])
}

/** The newest version of an item he has looked at, kept by the hub for all his devices. */
export function seen(thread: string, item: WorkspaceItem, v: number) {
  if ((item.seen_v ?? 0) >= v) return
  const list = lists.get(thread)
  if (list) {
    lists.set(thread, list.map((i) => (i.id === item.id ? { ...i, seen_v: v } : i)))
    tell()
  }
  void call(`/client/threads/${thread}/workspace/${item.id}/seen`, { method: 'POST', json: { v } }).catch(() => {})
}

/** Where a page is shown from: the hub's content origin before the version's path; inside the app, the app's own way to it. */
export const pageSrc = (version: ItemVersion) => (version.page_url ? workspaceUrl(store.data.state?.workspace_origin ?? '', version.page_url) : null)

/** The page's address on the hub, for a browser outside the app. */
export const pageLink = (version: ItemVersion) => (version.page_url ? `${store.data.state?.workspace_origin || shareOrigin()}${version.page_url}` : null)

// The app fetches pages from the hub itself (its web view does not trust the hub's CA), so it is
// told where the hub serves them: once it has said what it can do, and whenever that place changes.
if (typeof window !== 'undefined') {
  let told: string | null = null
  const tell = () => {
    const origin = store.data.state?.workspace_origin
    if (origin === undefined || origin === told) return
    told = origin
    void setWorkspaceOrigin(origin).catch(() => { told = null })
  }
  void appReady.then((app) => {
    if (!app) return
    store.subscribe(tell)
    tell()
  })
}

export const unseen = (item: WorkspaceItem) => (item.seen_v ?? 0) < item.v

/** A site an agent launched, in any thread he can read (GET /client/workspace). */
export type LaunchedSite = { thread: string; thread_name?: string; machine?: string; id: string; title: string; updated_at: string; site: NonNullable<WorkspaceItem['site']> }

const SITES = 'workspace-sites'
let launched: LaunchedSite[] | null = null
const sitesHeard = new Set<() => void>()
const hasSites = () => store.data.state?.features?.includes(SITES) === true
function readSites() {
  if (!hasSites()) return
  void call<{ items: Array<Omit<LaunchedSite, 'site'> & { site?: LaunchedSite['site'] }> }>('/client/workspace').then(
    ({ items }) => {
      launched = items.flatMap((i) => (i.site ? [{ ...i, site: i.site }] : []))
      for (const fn of sitesHeard) fn()
    },
    () => {},
  )
}
if (typeof window !== 'undefined')
  store.onEvent((type, data) => {
    if (!launched) return
    if (type === 'RESYNC' || type === 'WORKSPACE_ITEM_CLOSED' || (type === 'WORKSPACE_ITEM' && (data as { site?: unknown }).site)) readSites()
  })

/** Every site an agent launched that he can read, newest first; read when first wanted, kept fresh by the hub's events. Null until read or on a hub without sites. */
export function useLaunchedSites(): LaunchedSite[] | null {
  const feature = useSyncExternalStore(store.subscribe, hasSites)
  useEffect(() => {
    if (feature) readSites()
  }, [feature])
  return useSyncExternalStore((fn) => (sitesHeard.add(fn), () => void sitesHeard.delete(fn)), () => launched)
}
