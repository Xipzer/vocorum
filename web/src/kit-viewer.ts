// The Workspace kit's picture viewer: a picture in a page opens over it and zooms INTO the picture,
// to its own pixels, so a dense screenshot can be read. Two fingers or the wheel zoom about the
// point under them, a double tap or double click goes to full size and back, a finger or the mouse
// moves it about, a swipe steps to the next or (downwards) closes, and Escape closes. The gestures
// are the app's own viewer's (pinch.ts), so the two behave alike.
//
// The kit (v2 on) serves this file with its types taken out as /kit/v2/viewer.js beside pinch.js
// (scripts/kit-shared.mjs; tests/kit-shared.test.ts fails while they differ). Keep it free of
// imports other than ./pinch.ts. It needs no stylesheet: it brings its own. A page has no motion
// log, so its listeners are added plainly (pinch.ts plainListen).

import { installPinch, plainListen as listen } from './pinch.ts'

export type ViewerPicture = { src: string; caption?: string }

const STYLE = `
.vk-viewer { position: fixed; inset: 0; z-index: 2147483000; display: flex; flex-direction: column; background: rgb(0 0 0 / 0.92); color: #fff; touch-action: none; overscroll-behavior: contain; font: 13px/18px var(--vk-font, system-ui, sans-serif); -webkit-user-select: none; user-select: none; }
.vk-viewer-stage { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 48px 16px 8px; overflow: hidden; }
.vk-viewer-stage img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; cursor: zoom-in; -webkit-user-drag: none; }
.vk-viewer[data-pinched] .vk-viewer-stage img { cursor: grab; }
.vk-viewer[data-dragging] .vk-viewer-stage img { cursor: grabbing; }
.vk-viewer-foot { flex: none; padding: 6px 16px calc(10px + env(safe-area-inset-bottom)); text-align: center; }
.vk-viewer-caption:empty { display: none; }
.vk-viewer-hint { color: rgb(255 255 255 / 0.6); font-size: 12px; }
.vk-viewer[data-pinched] .vk-viewer-hint { visibility: hidden; }
.vk-viewer-btn { position: absolute; display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 999px; background: rgb(255 255 255 / 0.14); color: #fff; font: 600 20px/1 system-ui, sans-serif; cursor: pointer; }
.vk-viewer-btn:hover { background: rgb(255 255 255 / 0.24); }
.vk-viewer-btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.vk-viewer-close { top: calc(8px + env(safe-area-inset-top)); right: 8px; }
.vk-viewer-prev, .vk-viewer-next { top: 50%; margin-top: -20px; }
.vk-viewer-prev { left: 8px; }
.vk-viewer-next { right: 8px; }
.vk-viewer-btn[hidden] { display: none; }
img.vk-zoomable { cursor: zoom-in; }
`

let styled = false
let open: { close: () => void } | null = null

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** Opens `pictures` over the page at `index`. Returns `{ close }`. */
export function openViewer(pictures: ViewerPicture[], index = 0) {
  open?.close()
  if (!styled) {
    styled = true
    const style = document.createElement('style')
    style.textContent = STYLE
    document.head.append(style)
  }
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  let at = Math.min(Math.max(0, index), pictures.length - 1)
  const layer = el('div', 'vk-viewer')
  layer.setAttribute('role', 'dialog')
  layer.setAttribute('aria-modal', 'true')
  layer.setAttribute('aria-label', 'Picture')
  const stage = el('div', 'vk-viewer-stage')
  const img = el('img', '')
  img.draggable = false
  stage.append(img)
  const caption = el('div', 'vk-viewer-caption')
  const tip = openViewer.tip
  const hint = tip?.due ? [el('div', 'vk-viewer-hint', window.matchMedia('(pointer: coarse)').matches ? 'Pinch to zoom, double tap for full size' : 'Scroll to zoom, double click for full size, drag to move')] : []
  const foot = el('div', 'vk-viewer-foot')
  foot.append(caption, ...hint)
  const button = (cls: string, label: string, glyph: string, act: () => void) => {
    const b = el('button', `vk-viewer-btn ${cls}`, glyph)
    b.type = 'button'
    b.setAttribute('aria-label', label)
    b.addEventListener('click', (e) => { e.stopPropagation(); act() })
    return b
  }
  const step = (by: number) => {
    const next = at + by
    if (next < 0 || next >= pictures.length) return
    at = next
    show()
  }
  const close = () => {
    if (open !== self) return
    open = null
    pinch.stop()
    layer.remove()
    document.removeEventListener('keydown', keys, true)
    opener?.focus({ preventScroll: true })
  }
  const shut = button('vk-viewer-close', 'Close', '×', close)
  const prev = button('vk-viewer-prev', 'Previous picture', '‹', () => step(-1))
  const next = button('vk-viewer-next', 'Next picture', '›', () => step(1))
  layer.append(stage, foot, shut, prev, next)
  const pinch = installPinch(layer, () => img, () => false, listen, { max: (p) => Math.max(4, (img.naturalWidth / (p.offsetWidth || 1)) * 2), wheel: true, mouse: true, doubleTap: true, still: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches })
  function show() {
    pinch.reset()
    const p = pictures[at]!
    img.src = p.src
    img.alt = p.caption ?? ''
    caption.textContent = pictures.length > 1 ? `${p.caption ?? ''} (${at + 1} of ${pictures.length})`.trim() : (p.caption ?? '')
    prev.hidden = at === 0
    next.hidden = at === pictures.length - 1
  }
  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowRight' && pinch.scale() <= 1) step(1)
    else if (e.key === 'ArrowLeft' && pinch.scale() <= 1) step(-1)
    else if (e.key === '+' || e.key === '=') pinch.zoomBy(1.5)
    else if (e.key === '-') pinch.zoomBy(1 / 1.5)
    else if (e.key === '0') pinch.reset()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  // A tap beside the picture closes it, unless it is zoomed or a drag just ended.
  layer.addEventListener('click', (e) => {
    if (e.target === img || pinch.scale() > 1 || pinch.justDragged()) return
    if (e.target === layer || e.target === stage || e.target === foot) close()
  })
  // One finger, not zoomed: across steps to the next picture, downwards closes. The way it went decides, not how long it took.
  let swipe: { x: number; y: number } | null = null
  listen(layer, 'touchstart', (e) => {
    swipe = e.touches.length === 1 && pinch.scale() <= 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null
  }, { passive: true })
  listen(layer, 'touchmove', (e) => {
    if (e.touches.length !== 1) swipe = null
    else if (swipe && pinch.scale() <= 1 && e.cancelable) e.preventDefault()
  }, { passive: false })
  listen(layer, 'touchend', (e) => {
    const t = e.changedTouches[0]
    if (!swipe || !t || e.touches.length || pinch.scale() > 1) return void (swipe = null)
    const dx = t.clientX - swipe.x, dy = t.clientY - swipe.y
    swipe = null
    if (dy > 80 && Math.abs(dy) > Math.abs(dx) * 1.5) close()
    else if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1)
  })
  const self = { close }
  open = self
  show()
  document.addEventListener('keydown', keys, true)
  document.body.append(layer)
  if (hint.length) tip!.tell(false)
  const zoomed = new MutationObserver(() => { zoomed.disconnect(); openViewer.tip?.tell(true) })
  zoomed.observe(layer, { attributeFilter: ['data-pinched'] })
  shut.focus({ preventScroll: true })
  return self
}

/** Whether how to zoom is still to be told, and who hears that it was (`false`) or that he zoomed (`true`). The kit sets
 *  it from the app's word; without it nothing is told. On the function and no export of its own: a device may hold one of
 *  the kit's files older than the other for one open, and a missing export would stop the whole page. */
openViewer.tip = undefined as { due: boolean; tell: (done: boolean) => void } | undefined

// A picture the page draws large enough to have detail worth zooming into; icons and pictures in
// links or buttons are left alone, and so is anything under data-vk-no-zoom.
const SKIP = 'a, button, [role="button"], [data-vk-no-zoom], .vk-viewer'
const worth = (img: HTMLImageElement) => Math.max(img.naturalWidth, img.naturalHeight) >= 160

let watching = false
/** Makes every picture under `root` open in the viewer on a tap (done once on load, and for pictures added later). */
export function bindPictures(root: ParentNode = document) {
  if (!watching && typeof MutationObserver !== 'undefined' && document.body) {
    watching = true
    new MutationObserver((changes) => { if (changes.some((c) => c.addedNodes.length)) bindPictures(document) }).observe(document.body, { childList: true, subtree: true })
  }
  for (const img of root.querySelectorAll<HTMLImageElement>('img:not([data-vk-zoom-bound])')) {
    if (img.closest(SKIP)) continue
    img.setAttribute('data-vk-zoom-bound', '')
    const ready = () => {
      if (!worth(img)) return
      img.classList.add('vk-zoomable')
      if (!img.hasAttribute('tabindex')) img.tabIndex = 0
    }
    if (img.complete) ready()
    else img.addEventListener('load', ready, { once: true })
  }
}

// One listener for the whole page, so pictures drawn after load open too.
function openFrom(img: HTMLImageElement) {
  const all = [...document.querySelectorAll<HTMLImageElement>('img.vk-zoomable')].filter((x) => !x.closest(SKIP))
  openViewer(all.map((x) => ({ src: x.currentSrc || x.src, caption: x.alt || undefined })), Math.max(0, all.indexOf(img)))
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const img = e.target instanceof HTMLImageElement && e.target.classList.contains('vk-zoomable') ? e.target : null
    if (img && !img.closest(SKIP)) openFrom(img)
  })
  document.addEventListener('keydown', (e) => {
    const img = e.target instanceof HTMLImageElement && e.target.classList.contains('vk-zoomable') ? e.target : null
    if (img && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openFrom(img) }
  })
}
