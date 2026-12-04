// Phones: the chats gone through one from another (a thread from its channel, a session from
// Overview or Mentions, a notification, a link), so Back returns to the one before, as Discord's
// app does. Opening a chat from the list starts again; going back to a chat already on the stack
// drops what was above it (A, B, A is just A); the stack keeps the last few; it lives for the
// tab, so a reload keeps it. When it is empty, Back shows the list.

const KEY = 'chat-stack'
const CAP = 8

let stack: string[] = (() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(saved) ? saved.filter((r): r is string => typeof r === 'string').slice(-CAP) : []
  } catch {
    return []
  }
})()
const save = () => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stack))
  } catch {
    // Private mode: the stack lives in memory only.
  }
}

export const chatStack = {
  size: () => stack.length,
  top: () => stack.at(-1) ?? null,
  // `from` was left for `to` without the list in between.
  moved(from: string, to: string) {
    const at = stack.indexOf(to)
    if (at >= 0) stack = stack.slice(0, at)
    else stack = [...stack.filter((r) => r !== from), from].slice(-CAP)
    for (const r of [...snapshots.keys()]) if (!stack.includes(r)) snapshots.delete(r)
    save()
  },
  pop(): string | null {
    const to = stack.pop() ?? null
    if (to) snapshots.delete(to)
    save()
    return to
  },
  clear() {
    stack = []
    snapshots.clear()
    save()
  },
}

// A still copy of a chat to move while the real one is gone or not there yet: in its own closed
// shadow root, so no selector, script or test (Playwright pierces open ones) finds its rows or
// its header, under the app's styles. Inert and hidden from assistive tech.
let sheet: { count: number; sheet: CSSStyleSheet } | null = null
function styles(): CSSStyleSheet {
  const all = [...document.styleSheets]
  if (sheet?.count === all.length) return sheet.sheet
  const text = all.map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n') } catch { return '' } }).join('\n')
  const next = new CSSStyleSheet()
  next.replaceSync(text)
  sheet = { count: all.length, sheet: next }
  return next
}

const roots = new WeakMap<HTMLElement, ShadowRoot>()

export function ghost(chat: HTMLElement | null): HTMLElement {
  const host = document.createElement('div')
  host.className = 'chat-ghost'
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  const root = host.attachShadow({ mode: 'closed' })
  roots.set(host, root)
  root.adoptedStyleSheets = [styles()]
  const app = document.createElement('div')
  app.className = 'app'
  app.style.height = '100%'
  // With no chat to copy (after a reload), a plain chat backdrop.
  const copy = chat ? (chat.cloneNode(true) as HTMLElement) : Object.assign(document.createElement('section'), { className: 'chat' })
  for (const el of [copy, ...copy.querySelectorAll('[id]')]) el.removeAttribute('id')
  app.append(copy)
  root.append(app)
  host.dataset['scroll'] = String(chat?.querySelector('.messages')?.scrollTop ?? 0)
  return host
}

// Put a ghost on the page at a layer: under the chat (30, where the list sits) or over it (40).
export function show(host: HTMLElement, z: number) {
  host.style.cssText = `position: fixed; inset: 0; z-index: ${z}; pointer-events: none; contain: strict`
  if (!host.isConnected) document.body.append(host)
  const list = roots.get(host)?.querySelector('.messages')
  if (list) list.scrollTop = Number(host.dataset['scroll'] ?? 0)
}

// The copy of each chat taken as it was left, for a swipe back to show beneath.
export const snapshots = new Map<string, HTMLElement>()
