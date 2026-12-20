import { writeEntry } from './layers.ts'
import { isPhone } from './viewport.ts'

const key = (account: string, thread: string) => `board-open:${account}:${thread}`

// Boards an agent opened in this page. One it opened is open until the page goes: a reload
// does not bring it back, since the person never asked to keep it open.
const auto = new Set<string>()

// Only navigation state is retained, never board content. An explicit Board
// link works on a phone; a bare thread link never reopens its panel there.
const route = () => {
  const m = /^#\/c\/(\d+)(?:\?([^#]*))?$/.exec(location.hash)
  return m ? { id: m[1]!, q: new URLSearchParams(m[2] ?? '') } : null
}

export function boardForLocation(account: string) {
  const r = route()
  if (!r) return null
  const id = r.id
  if (r.q.get('p') === 'board' || r.q.has('w')) return id
  if (isPhone()) return null
  const nav = history.state?.vocorumBoard
  if (nav?.thread === id && nav.account === account && !(nav.auto && !auto.has(id))) return nav.open ? id : null
  return localStorage.getItem(key(account, id)) === 'open' ? id : null
}

// The Workspace's item in the address: `?w=<item>@<v>` (v from 1), `?w=` for its newest item, or
// `?w=a:<attachment>` for one file by its attachment ("Open in Workspace", and a covered spoiler).
// An old board link (`?p=board`) shows the board's document.
export function workspaceItem(): string | null {
  const r = route()
  if (!r) return null
  return r.q.get('p') === 'board' ? 'board' : r.q.get('w') || null
}

// The entry he is on is this thread's Workspace's: its chat, and not one that says its Workspace is shut
// (the entry before he opened it, which Back lands on). Decided when a write runs, not when it was asked:
// a Workspace still drawn as his Back or a link to another chat lands names nothing over his move.
const ownEntry = (thread: string) => {
  const board = history.state?.vocorumBoard
  return route()?.id === thread && !(board?.thread === thread && board.open === false)
}

/** Show another item: a step Back returns to the one before (`push`), or in its place. */
export function setWorkspaceItem(thread: string, item: string, push: boolean) {
  const url = `#/c/${thread}?w=${item}`
  writeEntry(() => {
    if (location.hash === url || !ownEntry(thread)) return null
    const depth = (history.state?.vocorumWs ?? 0) + (push ? 1 : 0)
    return { push, url, state: { ...history.state, vocorumBoard: { account: history.state?.vocorumBoard?.account, thread, open: true }, vocorumWs: depth } }
  }, () => window.dispatchEvent(new Event('hashchange')))
}
/** How many items were shown before this one in this visit, so the item menu's Back has one to go to. */
export const workspaceDepth = (): number => history.state?.vocorumWs ?? 0

// "Open in Workspace" on an attachment in the chat: App opens the Workspace on its thread at it.
export const WORKSPACE_OPEN = 'vocorum:workspace-open'
export const openInWorkspace = (attachment: string) => window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { attachment } }))
// "Open" on the card of something an agent published: the Workspace of its thread, at the version the card names.
/** A site an agent launched, from a list outside its thread (Services): its thread, its Workspace open at it. */
export const openSiteInWorkspace = (thread: string, item: string) => window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { thread, item } }))
export const openItemInWorkspace = (thread: string, item: string, v: number) => window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { thread, item: `${item}@${v}` } }))
/** The files the Workspace shows: Markdown, PDF, pictures, tables (csv, tsv, json), audio and video. */
export const showsInWorkspace = (filename: string, type?: string | null) =>
  /\.(md|markdown|pdf|png|jpe?g|gif|webp|avif|csv|tsv|json|mp4|webm|mov|mp3|ogg|wav|m4a|opus)$/i.test(filename) || /^(image|video|audio)\//.test(type ?? '') || type === 'application/pdf'

export function setBoardLocation(account: string, thread: string, open: boolean, push = true, item = '') {
  auto.delete(thread)
  if (!isPhone()) {
    if (open) localStorage.setItem(key(account, thread), 'open')
    else localStorage.removeItem(key(account, thread))
  }
  const base = `#/c/${thread}`, url = open ? `${base}?w=${item}` : base
  writeEntry(() => {
    // Returning Back to the entry preceding Open must really close the board,
    // even though opening it just set the desktop preference for this thread.
    if (!push || location.hash === url) return { push: false, url, state: { ...history.state, vocorumBoard: { account, thread, open } } }
    if (location.hash === base) history.replaceState({ ...history.state, vocorumBoard: { account, thread, open: false } }, '')
    return { push: true, url, state: { vocorumBoard: { account, thread, open } } }
  }, () => window.dispatchEvent(new Event('hashchange')))
}

// Agent auto-open: a version published with `open: true` opens the Workspace on a desktop, once
// per version, when the person is in that thread. It is the agent's doing, not the person's
// choice: the address and their keep-open preference stay as they were. Closing it holds it
// shut in that thread until the person's next message there (their next turn), also across a
// reload. Never on a phone.
export const BOARD_AUTO_OPEN = 'vocorum:board-auto-open'
const opened = new Map<string, number>()
const heldKey = (thread: string) => `board-held:${thread}`
export function holdBoardShut(thread: string) { sessionStorage.setItem(heldKey(thread), '1') }
export function nextTurn(thread: string) { sessionStorage.removeItem(heldKey(thread)) }
export function shouldAutoOpen(thread: string, v: number, current: string | null) {
  if (isPhone() || current !== thread || document.visibilityState !== 'visible' || sessionStorage.getItem(heldKey(thread)) || (opened.get(thread) ?? 0) >= v) return false
  opened.set(thread, v)
  return true
}
export function autoOpenBoard(thread: string) {
  auto.add(thread)
  history.replaceState({ ...history.state, vocorumBoard: { thread, open: true, auto: true } }, '')
  window.dispatchEvent(new Event('hashchange'))
}
