import { isPhone } from './viewport.ts'

const key = (account: string, thread: string) => `board-open:${account}:${thread}`

// Boards an agent opened in this page. One it opened is open until the page goes: a reload
// does not bring it back, since the person never asked to keep it open.
const auto = new Set<string>()

// Only navigation state is retained, never board content. An explicit Board
// link works on a phone; a bare thread link never reopens its panel there.
export function boardForLocation(account: string) {
  const m = /^#\/c\/(\d+)(?:\?([^#]*))?$/.exec(location.hash)
  if (!m) return null
  const id = m[1]!
  if (new URLSearchParams(m[2] ?? '').get('p') === 'board') return id
  if (isPhone()) return null
  const nav = history.state?.vocorumBoard
  if (nav?.thread === id && !(nav.auto && !auto.has(id))) return nav.open ? id : null
  return localStorage.getItem(key(account, id)) === 'open' ? id : null
}

export function setBoardLocation(account: string, thread: string, open: boolean, push = true) {
  auto.delete(thread)
  if (!isPhone()) {
    if (open) localStorage.setItem(key(account, thread), 'open')
    else localStorage.removeItem(key(account, thread))
  }
  const base = `#/c/${thread}`, url = open ? `${base}?p=board` : base
  // Returning Back to the entry preceding Open must really close the board,
  // even though opening it just set the desktop preference for this thread.
  if (push && location.hash !== url) {
    if (location.hash === base) history.replaceState({ ...history.state, vocorumBoard: { thread, open: false } }, '')
    history.pushState({ vocorumBoard: { thread, open } }, '', url)
  } else history.replaceState({ ...history.state, vocorumBoard: { thread, open } }, '', url)
  window.dispatchEvent(new Event('hashchange'))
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
