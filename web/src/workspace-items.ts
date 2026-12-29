// What agents put beside a thread for its reader (the hub's workspace items): pages they wrote
// and documents, each with every version it has had. Read once per thread when its Workspace is
// first needed, and again when the hub says an item changed. A hub without them answers nothing.

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { ApiError, call, type Message } from './api.ts'
import type { Answer, Picks } from '../../src/briefing.ts'
import type { ItemForm, ItemMail, OpenForm } from '../../src/form-types.ts'
import { appReady, setWorkspaceOrigin, shareOrigin, workspaceUrl } from './native.ts'
import { useAsked } from './board-asks.ts'
import { openForms, useOpenForms } from './open-forms.ts'
import { pagesOrigin } from './page-address.ts'
import { onlyItems } from './item-places.ts'
import { forgetPlaces } from './site-places.ts'
import { store } from './store.ts'
import { orNotDone, repeated } from './writes.ts'

export type ItemVersion = { v: number; at: string; size: number; content_type: string; filename: string; url: string; page_url?: string }
export type WorkspaceItem = {
  id: string
  kind: 'html' | 'doc' | 'site' | 'email'
  title: string
  v: number
  machine: string
  updated_at: string
  versions: ItemVersion[]
  seen_v: number | null
  /** A live site: the agent's dev server on its machine, at a private address of its own that stays the same. */
  site?: { status: 'running' | 'stopped' | 'unknown'; port: number; path: string; url: string; checked_at?: string }
  /** What was sent from Briefings on this page (docs/briefing.md), oldest first: one per version and Briefing. */
  /** The questions its newest version asks (src/workspace-forms.ts); none on a page without a form and on an older hub. */
  form?: ItemForm
  /** An email to check, and how it stands (src/workspace-mail.ts). */
  mail?: ItemMail
  answers?: Array<{ v: number; briefing: string; picks: Picks; answers: Answer[]; text: string; user_id: string; at: string }>
}

const FEATURE = 'workspace-items'
const NONE: WorkspaceItem[] = []
const lists = new Map<string, WorkspaceItem[]>()
const asked = new Set<string>()
/** What agents asked him to look at while this page is open, by thread and item: the version. Until he looks, or it is closed. */
const asks = new Map<string, ReadonlyMap<string, number>>()
function ask(thread: string, id: string, v: number | null) {
  const was = asks.get(thread)
  if (v === null ? !was?.has(id) : was?.get(id) === v) return
  const now = new Map(was)
  if (v === null) now.delete(id); else now.set(id, v)
  if (now.size) asks.set(thread, now); else asks.delete(thread)
  tell()
}
/** Whose list could not be read, and was not there before. */
const unread = new Set<string>()
const listeners = new Set<() => void>()
const tell = () => {
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

const has = () => store.data.state?.features?.includes(FEATURE) === true

// A publish, close or access change supersedes a read already on the wire.
// Each thread and the Services list have independent snapshots.
const pending = new Map<string, AbortController>()
async function readList<T>(path: string, accept: (items: T[]) => void, failed?: () => void) {
  pending.get(path)?.abort()
  const request = new AbortController()
  pending.set(path, request)
  try {
    const { items } = await call<{ items: T[] }>(path, { signal: request.signal })
    if (!request.signal.aborted) accept(items)
  } catch (e) {
    // A disconnect keeps the last view. A refusal must take it away.
    if (request.signal.aborted) return
    if (e instanceof ApiError && [401, 403, 404].includes(e.status)) accept([])
    else failed?.()
  } finally {
    if (pending.get(path) === request) pending.delete(path)
  }
}

const listPath = (thread: string) => `/client/threads/${thread}/workspace`

// Reopening can display the cached page while its replacement is on the
// wire. Only the current list and the confirmed viewer can authorise a send.
export function answerTargetReady(thread: string, item: WorkspaceItem) {
  const { pendingAccess, state } = store.data
  const guild = store.channel(thread)?.guild_id ?? state?.guild.id
  if (pendingAccess && (!guild || pendingAccess.has('*') || pendingAccess.has(guild))) return false
  return !pending.has(listPath(thread)) && lists.get(thread)?.some(i => i.id === item.id && i.versions === item.versions)
}

function read(thread: string) {
  if (!has()) return
  asked.add(thread)
  if (unread.delete(thread)) tell()
  void readList<WorkspaceItem>(listPath(thread), (items) => {
    lists.set(thread, items)
    onlyItems(thread, items)
    tell()
  }, () => {
    if (lists.has(thread)) return
    unread.add(thread)
    tell()
  })
}

if (typeof window !== 'undefined') store.onViewerChange(() => {
  for (const request of pending.values()) request.abort()
  pending.clear()
  lists.clear()
  forgetPlaces()
  asked.clear()
  asks.clear()
  unread.clear()
  launched = null
  showing = null
  tell()
  for (const fn of sitesHeard) fn()
})

if (typeof window !== 'undefined')
  store.onEvent((type, data) => {
    if (type === 'RESYNC' || type === 'ACCESS_CHANGED') {
      for (const thread of asked) {
        const guild = store.channel(thread)?.guild_id
        if (type === 'RESYNC' || !guild || guild === data.guild_id) read(thread)
      }
    }
    if (type === 'THREAD_DELETE' || type === 'CHANNEL_DELETE') {
      pending.get(listPath(data.id))?.abort()
      asked.delete(data.id)
      asks.delete(data.id)
      onlyItems(data.id, null)
      if (lists.delete(data.id)) tell()
    }
    // A form was sent, closed, opened or dismissed, here or on another device: its item says so.
    if (type === 'WORKSPACE_FORM' && asked.has(data.thread_id)) read(data.thread_id)
    // He looked at it on another of his devices.
    if (type === 'WORKSPACE_SEEN') {
      if ((asks.get(data.thread_id)?.get(data.id) ?? Infinity) <= data.v) ask(data.thread_id, data.id, null)
      return sawItem(data.thread_id, data.id, data.v)
    }
    if (type !== 'WORKSPACE_ITEM' && type !== 'WORKSPACE_ITEM_CLOSED') return
    const d = data as { thread_id: string; id: string; v: number; show?: boolean }
    // The agent asks him to look: the thread's Workspace button is marked, and nothing opens.
    if (type === 'WORKSPACE_ITEM' && d.show && !shownNow(d.thread_id, d.id)) ask(d.thread_id, d.id, d.v)
    if (type === 'WORKSPACE_ITEM_CLOSED') {
      ask(d.thread_id, d.id, null)
      const list = lists.get(d.thread_id)
      if (list?.some((i) => i.id === d.id)) {
        lists.set(d.thread_id, list.filter((i) => i.id !== d.id))
        onlyItems(d.thread_id, lists.get(d.thread_id)!)
        tell()
      }
    }
    if (asked.has(d.thread_id)) read(d.thread_id)
  })

// The item on screen now, so an agent asking to show the very thing he is looking at marks nothing.
let showing: { thread: string; item: string } | null = null
const shownNow = (thread: string, item: string) => showing?.thread === thread && showing.item === item && document.visibilityState === 'visible'
export function setShowing(next: { thread: string; item: string } | null) {
  showing = next
  if (next) ask(next.thread, next.item, null)
}

/** A thread's items, newest change first; empty until read and on a hub without them. */
export function useWorkspaceItems(thread: string, opening = false): WorkspaceItem[] {
  // An explicit reopen retries a failed refresh or a refusal even if the
  // thread's cards are already subscribed and no new event arrived.
  useEffect(() => {
    if (opening && asked.has(thread) && !pending.has(listPath(thread))) read(thread)
  }, [opening, thread])
  return useItemsWhen(thread, true)
}

/** Whether a thread's items are known: a list without them says nothing of what is there. */
export function useWorkspaceRead(thread: string): { known: boolean; retry?: () => void } {
  const state = useSyncExternalStore(subscribe, () => !has() || lists.has(thread) ? 'known' : unread.has(thread) ? 'failed' : 'reading')
  return { known: state === 'known', ...(state === 'failed' && { retry: () => read(thread) }) }
}

/** A thread's items, read only when `wanted` (a chat with none of the agent's cards never asks). */
function useItemsWhen(thread: string, wanted: boolean): WorkspaceItem[] {
  const feature = useSyncExternalStore(store.subscribe, has)
  const viewer = useSyncExternalStore(store.subscribe, () => store.data.viewerVersion)
  useEffect(() => {
    if (wanted && feature && !asked.has(thread)) read(thread)
  }, [thread, feature, wanted, viewer])
  return useSyncExternalStore(subscribe, () => feature ? lists.get(thread) ?? NONE : NONE)
}

// There to be opened: its file may be gone, and then the Workspace does not list it.
const opens = (item: WorkspaceItem, v: number) => item.site ? item.v >= v : item.versions.some((x) => x.v >= v)
const cardsIn = (messages: Message[] | undefined) => (messages ?? []).flatMap((m) => (m.workspace ? [m.workspace] : []))
/** The items of a thread that wait for him: those its agent asked him to look at (just now, or by a card in the chat) and
 *  he has not since, and those with a form he has not sent. Only what the Workspace shows when he opens it. */
function waitingIn(items: WorkspaceItem[], cards: ReturnType<typeof cardsIn>, now: ReadonlyMap<string, number> | undefined, forms: OpenForm[]) {
  const asked = items.filter((item) => {
    const v = now?.get(item.id)
    return (v !== undefined && opens(item, v)) || cards.some((card) => card.item === item.id && card.v <= item.v && (item.seen_v ?? 0) < card.v && opens(item, card.v))
  })
  return { asked, forms: items.filter((item) => forms.some((form) => form.id === item.id && opens(item, form.v))) }
}
/** The dot of the Workspace, wherever the way to it is drawn (its button, the menus that take its place). An open
 *  question or a mention in the chat has its own signs and lights nothing here. */
export function useWorkspaceWaiting(thread: string, messages: Message[] | undefined): { asked: boolean; waiting: boolean } {
  const cards = useMemo(() => cardsIn(messages), [messages])
  const now = useSyncExternalStore(subscribe, () => asks.get(thread))
  const open = useOpenForms()
  const forms = useMemo(() => open.filter((f) => f.thread_id === thread), [open, thread])
  const items = useItemsWhen(thread, cards.length > 0 || now !== undefined || forms.length > 0)
  const { known } = useWorkspaceRead(thread)
  // A board an agent keeps in a file of the chat, which the Workspace lists with the others.
  const board = useAsked(thread)
  return useMemo(() => {
    const there = waitingIn(items, cards, now, forms), asked = board || there.asked.length > 0
    // The hub names its open forms before the items are read here.
    return { asked, waiting: asked || (known ? there.forms.length > 0 : forms.length > 0) }
  }, [items, cards, now, forms, known, board])
}
/** What the Workspace opens at when nothing is named: what waits for him, before the newest. */
export function firstWaiting(thread: string, items: WorkspaceItem[]): string | undefined {
  const { asked, forms } = waitingIn(items, cardsIn(store.data.messages[thread]?.list), asks.get(thread), openForms(store.data.state).filter((f) => f.thread_id === thread))
  return (asked[0] ?? forms[0])?.id
}

function sawItem(thread: string, id: string, v: number) {
  const list = lists.get(thread)
  if (!list?.some((i) => i.id === id && (i.seen_v ?? 0) < v)) return
  lists.set(thread, list.map((i) => (i.id === id ? { ...i, seen_v: v } : i)))
  tell()
}
/** The newest version of an item he has looked at, kept by the hub for all his devices. */
export function seen(thread: string, item: WorkspaceItem, v: number) {
  if ((item.seen_v ?? 0) >= v) return
  sawItem(thread, item.id, v)
  void call(`/client/threads/${thread}/workspace/${item.id}/seen`, { method: 'POST', json: { v } }).catch(() => {})
}

/** He dismisses the form he has, for himself, or takes that back: it shows at once, and is as it was if the hub refuses. */
// The rows he dismissed here, for taking it back.
const dismissedForms = new Map<string, OpenForm>()
export async function dismissForm(thread: string, item: { id: string; v: number }, dismissed: boolean) {
  const key = `${thread}:${item.id}:${item.v}`
  const mark = (on: boolean) => {
    // The counts and marks at once too, as the hub will say them.
    const row = store.data.state?.forms?.find((f) => f.thread_id === thread && f.id === item.id && f.v === item.v)
    if (on && row) {
      dismissedForms.set(key, row)
      store.receiveForm(thread, item.id, null)
    } else if (!on && dismissedForms.has(key)) store.receiveForm(thread, item.id, dismissedForms.get(key)!)
    const list = lists.get(thread)
    if (!list?.some((i) => i.id === item.id && i.form?.v === item.v)) return
    lists.set(thread, list.map((i) => {
      if (i.id !== item.id || i.form?.v !== item.v) return i
      const { dismissed: _, ...form } = i.form
      return { ...i, form: { ...form, ...(on && { dismissed: true as const }) } }
    }))
    tell()
  }
  mark(dismissed)
  try {
    await orNotDone(repeated(`/client/threads/${thread}/workspace/${item.id}/form`, { method: 'POST', json: { v: item.v, dismissed } }, { sets: 'dismissed' }), dismissed ? 'The form was not dismissed.' : 'The form is still dismissed.')
  } catch (error) {
    mark(!dismissed)
    throw error
  }
}

export type MailDecision = 'open' | 'send' | 'change' | 'refuse' | 'was-sent' | 'not-sent'
/** His decision on the email on screen, for that very draft. Whether it stands: a no, and what he found in Sent, do without its machine. */
export async function decideMail(thread: string, item: WorkspaceItem, what: MailDecision, words?: string): Promise<boolean> {
  const { v, hash, note } = item.mail!
  try {
    const { result } = await call<{ result: string }>(`/client/threads/${thread}/workspace/${item.id}/email`, { method: 'POST', json: { v, hash, do: what, ...(note && { note }), ...(words && { words }) } })
    return result === 'done' || what !== 'send' && what !== 'change'
  } finally {
    // How it stands is the hub's to say, whatever became of this call.
    if (what !== 'open') read(thread)
  }
}

/** Where a page is shown from: the pages' own address, or the hub's content origin, before the version's path; inside the app, the app's own way to it. */
export const pageSrc = (version: ItemVersion) => (version.page_url ? workspaceUrl(pagesOrigin() ?? store.data.state?.workspace_origin ?? '', version.page_url) : null)

/** The page's address on the hub, for a browser outside the app. */
export const pageLink = (version: ItemVersion) => (version.page_url ? `${pagesOrigin() || store.data.state?.workspace_origin || shareOrigin()}${version.page_url}` : null)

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
const sitesPath = '/client/workspace'
function setSites(sites: LaunchedSite[]) {
  launched = sites
  for (const fn of sitesHeard) fn()
}
function readSites() {
  if (!hasSites()) return
  void readList<Omit<LaunchedSite, 'site'> & { site?: LaunchedSite['site'] }>(sitesPath, (items) => {
    setSites(items.flatMap((i) => (i.site ? [{ ...i, site: i.site }] : [])))
  })
}
if (typeof window !== 'undefined')
  store.onEvent((type, data) => {
    if (!launched && !pending.has(sitesPath)) return
    const removed = type === 'THREAD_DELETE' || type === 'CHANNEL_DELETE'
    const closed = type === 'WORKSPACE_ITEM_CLOSED'
    if ((removed || closed) && launched) {
      const kept = launched.filter((i) => removed ? i.thread !== data.id : i.thread !== data.thread_id || i.id !== data.id)
      if (kept.length !== launched.length) setSites(kept)
    }
    if (type === 'RESYNC' || type === 'ACCESS_CHANGED' || removed || closed || (type === 'WORKSPACE_ITEM' && data.site)) readSites()
  })

/** Every site an agent launched that he can read, newest first; read when first wanted, kept fresh by the hub's events. Null until read or on a hub without sites. */
export function useLaunchedSites(): LaunchedSite[] | null {
  const feature = useSyncExternalStore(store.subscribe, hasSites)
  const viewer = useSyncExternalStore(store.subscribe, () => store.data.viewerVersion)
  useEffect(() => {
    if (feature) readSites()
  }, [feature, viewer])
  return useSyncExternalStore((fn) => (sitesHeard.add(fn), () => void sitesHeard.delete(fn)), () => feature ? launched : null)
}
