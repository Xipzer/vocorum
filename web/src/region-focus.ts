import { bringIntoView } from './follow.ts'
import { layerOpen } from './layers.ts'
import { isPhone } from './viewport.ts'
import { isMac } from './shortcut-keys.ts'

// Follow the rendered lists. Folding, filtering and live updates decide
// which rows exist; focus movement never opens a server or a conversation.
const servers = 'button.rail-item, a.rail-item[href]'
const channels = 'button.category-name, button.channel'

function available(el: HTMLElement) {
  return el.tabIndex >= 0 && !el.matches(':disabled') &&
    !el.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], [data-leaving]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
}

function regionTarget(from: Element, backwards: boolean) {
  const stops: { region: Element; target: HTMLElement }[] = []
  const add = (selector: string, items: string) => {
    const region = document.querySelector(selector)
    if (!region) return
    const rows = [...region.querySelectorAll<HTMLElement>(items)]
    const target = rows.find(el => el.classList.contains('active') && available(el)) ?? rows.find(available)
    if (target) stops.push({ region, target })
  }
  add('.app > .sidebar .rail', servers)
  add('.app > .sidebar .channel-list', channels)
  add('.app .sidebar .user-panel', 'button')
  add('.app > .chat', '.messages.chat-history')
  add('.app > .split-panel', '.messages.chat-history')
  add('.app > .members-panel', 'button.member')
  // Until something is found the search has its field.
  const found = document.querySelector('.app > .search-panel button.result')
  add('.app > .search-panel', found ? 'button.result' : '.search-page-field input')
  for (const open of ['.app > .side-panel:not(.members-panel, .search-panel)', '.app > .workspace-pop']) add(open, 'button, a[href]')
  if (stops.length < 2) return
  const at = stops.findIndex(s => s.region.contains(from))
  const next = at < 0 ? (backwards ? stops.length - 1 : 0) : (at + (backwards ? -1 : 1) + stops.length) % stops.length
  return stops[next]!.target
}

function adjacent(from: HTMLElement, up: boolean) {
  const list = from.closest('.sidebar .rail, .sidebar .channel-list')
  if (!list) return
  const items = list.matches('.rail') ? servers : channels
  if (!from.matches(items)) return
  const rows = [...list.querySelectorAll<HTMLElement>(items)]
  const step = up ? -1 : 1
  for (let i = rows.indexOf(from) + step; i >= 0 && i < rows.length; i += step) {
    if (available(rows[i]!)) return rows[i]
  }
  return from
}

// Shift and F10 (or the menu key) opens the menu of what has the focus: the browser's own on Windows and Linux. A Mac and an iPad
// know no such key, and with it neither a row's menu without a pointer.
function menuKey(e: KeyboardEvent) {
  if (!isMac || e.defaultPrevented || e.repeat || !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) || e.ctrlKey || e.metaKey || e.altKey) return
  const at = document.activeElement
  if (!at || at === document.body) return
  e.preventDefault()
  const r = at.getBoundingClientRect()
  at.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + Math.min(24, r.width / 2), clientY: r.top + Math.min(24, r.height / 2), button: 2 }))
}

export function installRegionFocus() {
  window.addEventListener('keydown', menuKey)
  window.addEventListener('keydown', e => {
    if (e.key !== 'F6' && (e.shiftKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp'))) return
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.keyCode === 229 ||
        isPhone() || layerOpen() || !(e.target instanceof HTMLElement)) return
    const target = e.key === 'F6' ? regionTarget(e.target, e.shiftKey) : adjacent(e.target, e.key === 'ArrowUp')
    if (!target) return
    e.preventDefault()
    target.focus({ preventScroll: true })
    bringIntoView(target)
  })
}
