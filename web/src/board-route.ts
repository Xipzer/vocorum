import { writeEntry } from './layers.ts'
import { isText } from './text-files.ts'
import { isPhone } from './viewport.ts'

const key = (account: string, thread: string) => `board-open:${account}:${thread}`

// Only navigation state is retained, never board content. An explicit Board
// link works on a phone; a bare thread link never reopens its panel there.
const route = () => {
  const m = /^#\/c\/(\d+)(?:\?([^#]*))?$/.exec(location.hash)
  return m ? { id: m[1]!, q: new URLSearchParams(m[2] ?? '') } : null
}

// What the entry he is on says of `thread`'s Workspace for `account`: open, shut, or nothing (then the
// address and his kept-open preference decide). One reading, for what draws it and what writes it: an
// entry another account left says nothing here. An entry an agent's open: true once marked (auto, from
// before the Workspace opened only from his click) says shut: nothing opens by itself.
function entrySays(account: string, thread: string): 'open' | 'shut' | null {
  const nav = history.state?.vocorumBoard
  if (nav?.thread !== thread) return null
  if (nav.auto) return 'shut'
  if (nav.account !== account) return null
  return nav.open ? 'open' : 'shut'
}

export function boardForLocation(account: string) {
  const r = route()
  if (!r) return null
  const id = r.id
  if (r.q.get('p') === 'board' || r.q.has('w')) return id
  if (isPhone()) return null
  const says = entrySays(account, id)
  if (says) return says === 'open' ? id : null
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
const ownEntry = (account: string, thread: string) => route()?.id === thread && entrySays(account, thread) !== 'shut'

/** Show another item: a step Back returns to the one before (`push`), or in its place. */
export function setWorkspaceItem(account: string, thread: string, item: string, push: boolean) {
  const url = `#/c/${thread}?w=${encodeURI(item)}`
  writeEntry(() => {
    if (location.hash === url || !ownEntry(account, thread)) return null
    const depth = (history.state?.vocorumWs ?? 0) + (push ? 1 : 0)
    return { push, url, state: { ...history.state, vocorumBoard: { account, thread, open: true }, vocorumWs: depth } }
  }, () => window.dispatchEvent(new Event('hashchange')))
}
/** How many items were shown before this one in this visit, so the item menu's Back has one to go to. */
export const workspaceDepth = (): number => history.state?.vocorumWs ?? 0

// "Open in Workspace" on an attachment in the chat: App opens the Workspace on its thread at it.
export const WORKSPACE_OPEN = 'vocorum:workspace-open'
/** `line`: the line of it he is to see (CodeText.tsx takes it). */
export const openInWorkspace = (attachment: string, line?: number) => {
  asked = line === undefined ? null : { attachment, line }
  window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { attachment } }))
  if (asked) window.dispatchEvent(new Event(LINE_ASKED))
}
/** Told too where the file is open already. */
export const LINE_ASKED = 'vocorum:line-asked'
let asked: { attachment: string; line: number } | null = null
/** The line asked for in this file, once. */
export function takeLine(attachment: string): number | undefined {
  if (asked?.attachment !== attachment) return undefined
  const { line } = asked
  asked = null
  return line
}
// "Open" on the card of something an agent published: the Workspace of its thread, at the version the card names.
/** A site an agent launched, from a list outside its thread (Services): its thread, its Workspace open at it. */
export const openSiteInWorkspace = (thread: string, item: string) => window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { thread, item } }))
export const openItemInWorkspace = (thread: string, item: string, v: number) => window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { thread, item: `${item}@${v}` } }))
/** The Workspace of a thread, as its own button opens it. */
export const openWorkspace = (thread: string) => window.dispatchEvent(new CustomEvent(WORKSPACE_OPEN, { detail: { thread, item: '' } }))
/** The files the Workspace shows: text and code, Markdown, PDF, pictures, tables, audio and video. */
export const showsInWorkspace = (a: { filename: string; content_type?: string | null; size?: number }) =>
  isText(a) || /\.(pdf|png|jpe?g|gif|webp|avif|mp4|webm|mov|mp3|ogg|wav|m4a|opus)$/i.test(a.filename) || /^(image|video|audio)\//.test(a.content_type ?? '') || a.content_type === 'application/pdf'

export function setBoardLocation(account: string, thread: string, open: boolean, push = true, item = '') {
  if (!isPhone()) {
    if (open) localStorage.setItem(key(account, thread), 'open')
    else localStorage.removeItem(key(account, thread))
  }
  const base = `#/c/${thread}`, url = open ? `${base}?w=${encodeURI(item)}` : base
  writeEntry(() => {
    // Returning Back to the entry preceding Open must really close the board,
    // even though opening it just set the desktop preference for this thread.
    if (!push || location.hash === url) return { push: false, url, state: { ...history.state, vocorumBoard: { account, thread, open } } }
    if (location.hash === base) history.replaceState({ ...history.state, vocorumBoard: { account, thread, open: false } }, '')
    return { push: true, url, state: { vocorumBoard: { account, thread, open } } }
  }, () => window.dispatchEvent(new Event('hashchange')))
}
