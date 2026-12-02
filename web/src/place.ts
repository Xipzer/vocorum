// Where a floating box goes, written once: 8px clear of its anchor and 8px inside the
// window. Menus, the selector lists, the emoji picker and the header popouts all place
// themselves with these.

const GAP = 8
type Span = { left: number; right: number }
type Rect = Span & { top: number; bottom: number }

/** `left` moved so `width` stays inside the window (or `inside`); too wide, it keeps its left edge in. */
export const fitX = (left: number, width: number, inside: Span = { left: 0, right: window.innerWidth }) => Math.max(inside.left + GAP, Math.min(left, inside.right - width - GAP))
/** The status bar and home indicator a phone keeps clear (0 elsewhere). */
function safe(): { top: number; bottom: number } {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const out = { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0 }
  probe.remove()
  return out
}

/** `top` moved so `height` stays inside the window, clear of a phone's status bar and home
 *  indicator; too tall, it keeps its bottom edge in. */
export const fitY = (top: number, height: number) => {
  const { top: above, bottom: below } = safe()
  return Math.min(Math.max(GAP + above, top), window.innerHeight - height - GAP - below)
}

/** Under the anchor, or over it when there is no room below; an edge lined up with the
 *  anchor's. `pane` keeps it over one column while the window has the room for that. */
export function dropped(anchor: Rect, width: number, height: number, align: 'start' | 'end', pane?: Span | null) {
  const left = align === 'end' ? anchor.right - width : anchor.left
  const { top: above, bottom: below } = safe()
  const top = anchor.bottom + GAP + height <= window.innerHeight - GAP - below ? anchor.bottom + GAP : Math.max(GAP + above, anchor.top - GAP - height)
  return { left: fitX(pane ? fitX(left, width, pane) : left, width), top }
}

/** Beside the anchor, its top level with the anchor's. */
export const beside = (anchor: Rect, width: number, height: number, side: 'left' | 'right') => ({ left: fitX(side === 'left' ? anchor.left - GAP - width : anchor.right + GAP, width), top: fitY(anchor.top, height) })
