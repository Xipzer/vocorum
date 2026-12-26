// Where a floating box goes, written once: 8px clear of its anchor and 8px inside the
// window. Menus, the selector lists, the emoji picker and the header popouts all place
// themselves with these.

const GAP = 8
// A list with less room than this beside its control goes over it instead.
const LEAST = 240
type Span = { left: number; right: number }
type Rect = Span & { top: number; bottom: number }

/** `left` moved so `width` stays inside the window (or `inside`); too wide, it keeps its left edge in. */
export const fitX = (left: number, width: number, inside: Span = { left: 0, right: window.innerWidth }) => Math.max(inside.left + GAP, Math.min(left, inside.right - width - GAP))
/** What a box keeps clear: the desktop app's title bar, a phone's status bar and home indicator (0 elsewhere). */
export function safe(): { top: number; bottom: number } {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:max(var(--window-top, 0px), var(--screen-top));padding-bottom:env(safe-area-inset-bottom)'
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const out = { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0 }
  probe.remove()
  return out
}

/** `top` moved so `height` stays inside the window, clear of a title bar, a phone's status bar
 *  and its home indicator; too tall, it keeps its bottom edge in. */
export const fitY = (top: number, height: number) => {
  const { top: above, bottom: below } = safe()
  return Math.min(Math.max(GAP + above, top), window.innerHeight - height - GAP - below)
}

/** Under the anchor, or over it when there is no room below; an edge lined up with the
 *  anchor's. `pane` keeps it over one column while the window has the room for that. `floor`:
 *  what it does not cover while there is room over the anchor (a chat's message box). Over the
 *  anchor it stands on its bottom edge, so one that grows does so away from the anchor, and once
 *  there (`up`) it stays while it fits. `scrolls`: a list, given at its whole height; with no room for
 *  that on either side it takes the larger one and scrolls there (`maxHeight`), off its control and the floor. */
export function dropped(anchor: Rect, width: number, height: number, align: 'start' | 'end', pane?: Span | null, { floor = Infinity, up = false, scrolls = false } = {}): { left: number; top: number; maxHeight?: number } | { left: number; bottom: number; maxHeight?: number } {
  const wanted = align === 'end' ? anchor.right - width : anchor.left
  const left = fitX(pane ? fitX(wanted, width, pane) : wanted, width)
  const { top: above, bottom: below } = safe()
  const end = anchor.bottom + GAP + height
  const under = end <= window.innerHeight - GAP - below
  const over = anchor.top - GAP - height >= GAP + above
  if (scrolls && !over && (!under || end > floor)) {
    const down = Math.min(window.innerHeight - GAP - below, floor) - anchor.bottom - GAP
    const high = anchor.top - 2 * GAP - above
    const maxHeight = Math.max(down, high)
    if (maxHeight >= LEAST) return high > down ? { left, bottom: window.innerHeight - anchor.top + GAP, maxHeight } : { left, top: anchor.bottom + GAP, maxHeight }
  }
  if (under && !(over && (up || end > floor))) return { left, top: anchor.bottom + GAP }
  return over ? { left, bottom: Math.max(GAP + below, window.innerHeight - anchor.top + GAP) } : { left, top: GAP + above }
}

/** Beside the anchor, its top level with the anchor's. */
export const beside = (anchor: Rect, width: number, height: number, side: 'left' | 'right') => ({ left: fitX(side === 'left' ? anchor.left - GAP - width : anchor.right + GAP, width), top: fitY(anchor.top, height) })

/** Centre a label on its control. Flip on the main axis, shift on the other, and keep
 *  the arrow on the control even when the label itself has to move. */
export function placeTip(anchor: Rect, width: number, height: number, room: Rect, preferRight: boolean) {
  const x = (anchor.left + anchor.right) / 2
  const y = (anchor.top + anchor.bottom) / 2
  const fitTop = (top: number) => Math.max(room.top + GAP, Math.min(top, room.bottom - GAP - height))
  const arrow = (delta: number, size: number) => Math.max(GAP - size / 2, Math.min(delta, size / 2 - GAP))
  const above = anchor.top - room.top
  const below = room.bottom - anchor.bottom
  // The rail and list prefer the right. In a short window a tall label can also go beside its control.
  if (preferRight || Math.max(above, below) < height + 2 * GAP) {
    const right = anchor.right + 12
    const left = anchor.left - 12 - width
    const fitsRight = right + width <= room.right - GAP
    if (fitsRight || left >= room.left + GAP) {
      const top = fitTop(y - height / 2)
      return { side: fitsRight ? 'right' : 'left', left: fitsRight ? right : left, top, arrow: arrow(y - top - height / 2, height) }
    }
  }
  const up = above >= height + 2 * GAP || above > below
  const left = fitX(x - width / 2, width, room)
  const top = fitTop(up ? anchor.top - GAP - height : anchor.bottom + GAP)
  return { side: up ? 'above' : 'below', left, top, arrow: arrow(x - left - width / 2, width) }
}
