const small = () => window.matchMedia('(max-width: 767px)').matches
const key = (account: string, thread: string) => `board-open:${account}:${thread}`

// Only navigation state is retained, never board content. An explicit Board
// link works on a phone; a bare thread link never reopens its panel there.
export function boardForLocation(account: string) {
  const m = /^#\/c\/(\d+)(?:\?([^#]*))?$/.exec(location.hash)
  if (!m) return null
  const id = m[1]!
  if (new URLSearchParams(m[2] ?? '').get('p') === 'board') return id
  if (small()) return null
  const nav = history.state?.vocorumBoard
  if (nav?.thread === id) return nav.open ? id : null
  return localStorage.getItem(key(account, id)) === 'open' ? id : null
}

export function setBoardLocation(account: string, thread: string, open: boolean, push = true) {
  if (!small()) {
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
// per version, when the person is in that thread. Closing it holds it shut in that thread until
// the person's next message there (their next turn). Never on a phone.
export const BOARD_AUTO_OPEN = 'vocorum:board-auto-open'
const opened = new Map<string, number>(), held = new Set<string>()
export function holdBoardShut(thread: string) { held.add(thread) }
export function nextTurn(thread: string) { held.delete(thread) }
export function shouldAutoOpen(thread: string, v: number, current: string | null) {
  if (small() || current !== thread || document.visibilityState !== 'visible' || held.has(thread) || (opened.get(thread) ?? 0) >= v) return false
  opened.set(thread, v)
  return true
}
