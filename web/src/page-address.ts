// Where agents' pages are framed from in a browser: their own address on the private network (src/page-address.ts),
// once this browser has reached it since the app started. Until then, and wherever it does not (a port that is closed
// on the way, a certificate the browser does not trust), they come from the hub's own address as before. So no page is
// ever framed from an address that has not answered, and one that is open is never loaded again for it. The app has an
// address of its own for them already (native.ts workspaceUrl).

import { native } from './native.ts'
import { store } from './store.ts'
import { noNetwork } from './why-away.ts'

const KEPT = 'pages:reached'
const REACH_MS = 10_000
const AGAIN_MS = 60_000
const kept = () => { try { return localStorage.getItem(KEPT) } catch { return null } }

let reached: string | null = null
let asking: string | null = null
let askedAt = -Infinity

function ask(origin: string) {
  if (reached === origin || asking === origin || performance.now() - askedAt < AGAIN_MS) return
  asking = origin
  askedAt = performance.now()
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.setAttribute('sandbox', 'allow-scripts')
  const end = (here: boolean) => {
    window.clearTimeout(timer)
    window.removeEventListener('message', heard)
    frame.remove()
    if (asking === origin) asking = null
    if (!here) return
    reached = origin
    try { localStorage.setItem(KEPT, origin) } catch { /* asked when the first page is opened */ }
  }
  const heard = (e: MessageEvent) => { if (e.source === frame.contentWindow && e.data === 'vocorum/pages-reached') end(true) }
  const timer = window.setTimeout(() => end(false), REACH_MS)
  window.addEventListener('message', heard)
  frame.src = `${origin}/reach`
  document.body.append(frame)
}

/** The pages' own address when this browser reaches it, else null. Asking for it is what finds out. */
export function pagesOrigin(): string | null {
  const origin = store.data.state?.pages_origin
  if (native || !origin) return null
  // Without a network nothing can answer, and what the browser kept of a page is kept under this address.
  if (noNetwork()) return kept() === origin ? origin : null
  ask(origin)
  return reached === origin ? origin : null
}

// A browser that had pages from there before asks at the start, so the first one he opens comes from there too.
if (typeof window !== 'undefined' && !native) {
  const off = store.subscribe(() => {
    const origin = store.data.state?.pages_origin
    if (!origin) return
    off()
    if (kept() === origin) ask(origin)
  })
}
