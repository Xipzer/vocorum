// Phones: the chats gone through one from another (a thread from its channel, a session from
// Agents or the Inbox, a notification, a link), so Back returns to the one before, as Discord's
// app does. Opening a chat from the list starts again; going back to a chat already on the stack
// drops what was above it (A, B, A is just A); the stack keeps the last few; it lives for the
// tab, so a reload keeps it. When it is empty, Back shows the list.

import { known } from './known.ts'
import { letGo } from './let-go.ts'

let key = ''
const CAP = 8

let stack: string[] = []
// The chat Back went to last, until another is opened.
let returned: string | null = null
function restore(): string[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(saved) ? saved.filter((r): r is string => typeof r === 'string').slice(-CAP) : []
  } catch {
    return []
  }
}
const save = () => {
  try {
    if (key) sessionStorage.setItem(key, JSON.stringify(stack))
  } catch {
    // Private mode: the stack lives in memory only.
  }
}

export const chatStack = {
  bind(viewer: string) {
    const next = `chat-stack:${viewer}`
    if (key === next) return
    key = next
    snapshots.clear()
    stack = restore()
  },
  retain(allowed: (route: string) => boolean) {
    const kept = stack.filter(allowed)
    if (kept.length === stack.length) return
    stack = kept
    for (const id of snapshots.keys()) if (!stack.includes(id)) snapshots.drop(id)
    save()
  },
  size: () => stack.length,
  top: () => stack.at(-1) ?? null,
  returned: () => returned,
  /** Back went there through the browser's history. */
  cameBack(to: string) { returned = to },
  /** So, from a chat straight to another: what he went through after it is behind him. */
  backTo(to: string) {
    stack = stack.slice(0, Math.max(0, stack.lastIndexOf(to)))
    for (const r of snapshots.keys()) if (!stack.includes(r)) snapshots.drop(r)
    save()
  },
  // `from` was left for `to` without the list in between.
  moved(from: string, to: string) {
    returned = null
    const at = stack.indexOf(to)
    if (at >= 0) stack = stack.slice(0, at)
    else stack = [...stack.filter((r) => r !== from), from].slice(-CAP)
    for (const r of snapshots.keys()) if (!stack.includes(r)) snapshots.drop(r)
    save()
  },
  pop(): string | null {
    const to = returned = stack.pop() ?? null
    if (to) snapshots.drop(to)
    save()
    return to
  },
  clear() {
    stack = []
    returned = null
    snapshots.clear()
    save()
  },
}

// A still copy of a chat to move while the real one is gone or not there yet: in its own closed
// shadow root, so no selector, script or test (Playwright pierces open ones) finds its rows or
// its header, under the app's styles. Inert and hidden from assistive tech.
// Rules that hang on the page's root (`:root[data-gradient='on'] .chat`, `html[data-kb-overlay]
// .chat > .chat-foot`, the compact messages) find no root inside a shadow root: there they hang on the
// copy's host instead, which carries the root's data attributes (ghost below). Without that the
// copy lost the chat's backdrop and its rows' spacing, and the chat beneath a push changed in its
// first frame.
const ROOT = /(^|,\s*)(?:html|:root)((?:\[[^\]]*\]|:not\((?:[^()]|\([^()]*\))*\)|\.[\w-]+)*)(?![\w-])/g
const hosted = (selector: string) => selector.replace(ROOT, (_, lead: string, rest: string) => `${lead}${rest ? `:host(${rest})` : ':host'}`)
// A rule in another (`html:not([data-desktop]) { & .pin {} }`) is written out on its own: the root its selector hangs on
// is the outer one's.
const within = (inner: string, outer: string) => (inner.includes('&') ? inner.replaceAll('&', outer) : `${outer} ${inner}`)
const ruleText = (rule: CSSRule, outer?: string): string => {
  if (rule instanceof CSSKeyframesRule) return rule.cssText
  // What is in a copy has come already.
  if (rule.cssText.startsWith('@starting-style')) return ''
  const inner = (rule as CSSGroupingRule).cssRules
  if (rule instanceof CSSStyleRule) {
    const selector = outer ? within(rule.selectorText, outer) : rule.selectorText
    const own = rule.style.length ? `${hosted(selector)} { ${rule.style.cssText} }` : ''
    return inner?.length ? [own, ...[...inner].map((r) => ruleText(r, /,/.test(selector) ? `:is(${selector})` : selector))].join('\n') : own
  }
  // Words of the outer rule that stand after a rule in it, or in a condition there.
  if (outer && 'style' in rule) return `${hosted(outer)} { ${(rule as CSSStyleRule).style.cssText} }`
  // @media, @supports, @container, @layer: as it is, around its rules.
  return inner ? `${rule.cssText.slice(0, rule.cssText.indexOf('{'))} { ${[...inner].map((r) => ruleText(r, outer)).join('\n')} }` : rule.cssText
}
let sheet: { count: number; sheet: CSSStyleSheet } | null = null
function styles(): CSSStyleSheet {
  const all = [...document.styleSheets]
  if (sheet?.count === all.length) return sheet.sheet
  const text = all.map((s) => { try { return [...s.cssRules].map((r) => ruleText(r)).join('\n') } catch { return '' } }).join('\n')
  const next = new CSSStyleSheet()
  next.replaceSync(text)
  sheet = { count: all.length, sheet: next }
  return next
}

// What scrolls in what is copied: a chat's messages, or a page's list (Search over the chat).
const SCROLLER = '.messages, .panel-body'
const roots = new WeakMap<HTMLElement, ShadowRoot>()

// The copy is still, so it needs only what is on the screen. Of the list's rows (up to about 150)
// only those in view are copied; the rows above them are one empty block of their height, so the
// list's own scroll puts the copied rows where they were, and the rows below are left out. A whole
// copy was styled and laid out again in the push's first frame (the worst
// frame of most pushes on an iPhone held this).
function stillCopy(chat: HTMLElement): HTMLElement {
  const list = chat.querySelector<HTMLElement>('.messages')
  const rows = list?.firstElementChild instanceof HTMLElement ? list.firstElementChild : null
  if (!list || !rows || rows.childElementCount < 2) return chat.cloneNode(true) as HTMLElement
  const view = list.getBoundingClientRect()
  const all = [...rows.children]
  const first = all.findIndex((r) => r.getBoundingClientRect().bottom > view.top)
  if (first < 0) return chat.cloneNode(true) as HTMLElement
  let last = first
  while (last + 1 < all.length && all[last + 1]!.getBoundingClientRect().top < view.bottom) last++
  const box = getComputedStyle(rows)
  const above = first > 0 ? all[first]!.getBoundingClientRect().top - rows.getBoundingClientRect().top - (parseFloat(box.paddingTop) || 0) - (parseFloat(box.borderTopWidth) || 0) - (parseFloat(getComputedStyle(all[first]!).marginTop) || 0) : 0
  const copy = (node: Node): Node => {
    if (node !== rows) {
      const c = node.cloneNode(false)
      for (const child of node.childNodes) c.appendChild(copy(child))
      return c
    }
    const c = rows.cloneNode(false) as HTMLElement
    if (above > 0) c.appendChild(Object.assign(document.createElement('div'), { style: `height: ${above}px` }))
    for (const r of all.slice(first, last + 1)) c.appendChild(r.cloneNode(true))
    return c
  }
  return copy(chat) as HTMLElement
}

export function ghost(chat: HTMLElement | null): HTMLElement {
  const host = document.createElement('div')
  host.className = 'chat-ghost'
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  // The root's state, for the rules that hang on it (styles above).
  for (const at of document.documentElement.attributes) if (at.name.startsWith('data-')) host.setAttribute(at.name, at.value)
  const root = host.attachShadow({ mode: 'closed' })
  roots.set(host, root)
  const app = document.createElement('div')
  app.className = 'app'
  app.style.height = '100%'
  // With no chat to copy (after a reload), a plain chat backdrop.
  const copy = chat ? stillCopy(chat) : Object.assign(document.createElement('section'), { className: 'chat' })
  // A transition snapshot is inert, but a cloned autoplay video can still run in its
  // shadow tree. Keep its dimensions and poster, never a second stream or decoder.
  for (const player of copy.querySelectorAll<HTMLMediaElement>('video, audio')) {
    player.removeAttribute('autoplay')
    letGo(player)
  }
  for (const el of [copy, ...copy.querySelectorAll('[id]')]) el.removeAttribute('id')
  app.append(copy)
  root.append(app)
  host.dataset['scroll'] = String(chat?.querySelector(SCROLLER)?.scrollTop ?? 0)
  if (chat && !chat.matches('.chat')) host.dataset['page'] = ''
  return host
}

// What the app sets on the root itself (the accent he chose, his text size and spacing, the wallpaper): the
// sheet's own `:root` values stand on the copy's host (styles above) and would hide it. Not the window's height
// and the keyboard's, which are the page's as it is now.
function wear(host: HTMLElement) {
  const root = document.documentElement.style
  for (const name of root) if (name.startsWith('--') && !/^--(kb|app)-/.test(name)) host.style.setProperty(name, root.getPropertyValue(name))
}

// Put a ghost on the page at a layer: under the chat (30, where the list sits) or over it (40).
export function show(host: HTMLElement, z: number) {
  host.style.cssText = `position: fixed; inset: 0; z-index: ${z}; pointer-events: none; contain: strict`
  wear(host)
  const root = roots.get(host)
  if (!host.isConnected) {
    document.body.append(host)
    // Only now: WebKit draws a sheet given before it stood on the page from a later frame on, and bare words until then.
    if (root) root.adoptedStyleSheets = [styles()]
  }
  const list = root?.querySelector(SCROLLER)
  if (list) list.scrollTop = Number(host.dataset['scroll'] ?? 0)
}

// The copy of each chat taken as it was left, for a swipe back to show beneath: of the last three, and as long as the chat
// itself would be shown there. A line that was lost and came back changes nothing of that.
export const snapshots = known<HTMLElement>(3)
/** So the page the chat was opened from, of all the chats it had words of. */
export const pageCopy = known<HTMLElement>(1)
/** `data-chat-of`: a row or a picture of that chat where a press does not open it. `own`: the chat the page itself is about. */
export const chatsIn = (page: Element, own?: string) =>
  [...new Set([own, ...[...page.querySelectorAll<HTMLElement>('[data-opens], [data-chat-of]')].flatMap((row) => [row.dataset['opens'], row.dataset['chatOf']])])].filter((id): id is string => Boolean(id))
