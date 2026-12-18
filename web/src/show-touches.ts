// Optional, page-local aid for screen recordings. A dot follows each finger. The small
// strip at the top lets a reader line up a film with this device's gesture timings.
// Its only payload is the press time in 4 ms ticks modulo 16.384 s, never an identifier.
function mark(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const tick = Math.floor(Date.now() / 4) & 0xfff
  const check = (tick ^ (tick >> 4) ^ (tick >> 8)) & 15
  const bits = (0xb2 << 16) | (tick << 4) | check
  for (let x = 0; x < 24; x++) {
    ctx.fillStyle = bits & (1 << (23 - x)) ? '#e4e6ee' : '#202127'
    ctx.fillRect(x, 0, 1, 1)
  }
}

export function displayTouches() {
  const layer = document.createElement('div')
  layer.className = 'touch-display'
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2147483647'
  const strip = document.createElement('canvas')
  strip.width = 24
  strip.height = 1
  // Two samples per bit at 110 px across, below the status bar.
  strip.style.cssText = 'position:absolute;left:5.455vw;top:max(2px,env(safe-area-inset-top));width:43.636vw;height:max(6px,1.3vh);image-rendering:pixelated'
  document.body.append(layer)
  const dots = new Map<string, HTMLElement>()
  let hide = 0
  const clear = () => {
    clearTimeout(hide)
    dots.clear()
    layer.replaceChildren()
  }
  const show = (id: string, point: Touch | PointerEvent, phase: 'start' | 'move' | 'end' | 'cancel') => {
    let dot = dots.get(id)
    if (phase === 'start') {
      dot?.remove()
      dot = document.createElement('div')
      dot.style.cssText = 'position:absolute;left:-11px;top:-11px;width:22px;height:22px;border-radius:50%;background:#ffffff5c;border:2px solid #fff;box-sizing:border-box;box-shadow:0 0 0 1px #0009'
      dots.set(id, dot)
      layer.append(dot)
      mark(strip)
      layer.append(strip)
      clearTimeout(hide)
      hide = window.setTimeout(() => strip.remove(), 200)
    }
    if (!dot) return
    if (phase === 'cancel' || phase === 'end') {
      dots.delete(id)
      // Leave a short tap visible long enough to be filmed, with no animation to
      // delay work that waits for the page to be still.
      if (phase === 'cancel') dot.remove()
      else window.setTimeout(() => dot.remove(), 100)
    } else dot.style.transform = `translate3d(${point.clientX}px,${point.clientY}px,0)`
  }
  const controller = new AbortController()
  const options = { capture: true, passive: true, signal: controller.signal }
  // Touch events keep coming after the browser takes a pointer for scrolling.
  const touchEvents = 'ontouchstart' in window
  for (const [pointer, touch, phase] of [
    ['pointerdown', 'touchstart', 'start'], ['pointermove', 'touchmove', 'move'],
    ['pointerup', 'touchend', 'end'], ['pointercancel', 'touchcancel', 'cancel'],
  ] as const) {
    window.addEventListener(pointer, (e) => {
      if (e.pointerType !== 'touch' || !touchEvents) show(`p${e.pointerId}`, e, phase)
    }, options)
    if (touchEvents) window.addEventListener(touch, (e) => {
      for (const t of Array.from(e.changedTouches)) show(`t${t.identifier}`, t, phase)
    }, options)
  }
  window.addEventListener('blur', clear, { signal: controller.signal })
  document.addEventListener('visibilitychange', clear, { signal: controller.signal })
  return () => {
    controller.abort()
    clear()
    layer.remove()
  }
}
