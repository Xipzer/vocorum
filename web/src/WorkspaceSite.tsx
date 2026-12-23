// A live site in the Workspace: an agent's dev server on its own machine, shown through the hub on
// a private address of its own (never the app's origin), so he never needs a tunnel link. It runs
// as the app it is (cookies, storage, its own scripts), which is why it may only ever be framed
// from an origin that is not the app's. The bar under the header has the path, Reload, the width
// it is drawn at and Open in the browser; a site that stopped says so and offers to ask the agent.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { LitIcon } from './Empty.tsx'
import { Icon } from './icons.tsx'
import { typeIntoBox } from './message-box.ts'
import { appCan, appReady, native, siteFrame } from './native.ts'
import { isPhone } from './viewport.ts'
import type { WorkspaceItem } from './workspace-items.ts'
import { WorkspaceLink } from './WorkspaceAction.tsx'
import { haptic } from './haptics.ts'
import { Outlines } from './LoadingRows.tsx'
import { store, useStore } from './store.ts'
import { noMessageBox } from './takes-message.ts'

// It runs as itself on its own origin: same-origin there is its own, not the app's.
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-same-origin'
const WIDTHS = [
  { id: 'fit', label: 'Fit', px: null },
  { id: 'desktop', label: '1440', px: 1440 },
  { id: 'phone', label: '390', px: 390 },
] as const
type Width = (typeof WIDTHS)[number]['id']

export type Site = NonNullable<WorkspaceItem['site']>

/** "Running · port 5173", for the header and the items menu. */
export const siteState = (site: Site) => `${site.status === 'running' ? 'Running' : site.status === 'stopped' ? 'Stopped' : 'Not checked'} · port ${site.port}`

// The relay adds a small script to a site's pages that says where it is ({type, href}) and goes
// back or forward when asked ({type, go}). A site whose own policy forbids it says nothing: then
// the path bar shows what he typed, and Back and Forward are not offered.
const LOCATION = 'vocorum/site-location'
const HISTORY = 'vocorum/site-history'

// Framed only from somewhere that is not the app: a site on the app's own origin could reach it.
const frameable = (url: URL | null) => Boolean(url && /^https?:$/.test(url.protocol) && url.origin !== location.origin)

/** The tools in the header, the bar and the body for a live site. `onCompose`: words went into the message box. */
export function useSite({ thread, item, onCompose }: { thread: string; item: WorkspaceItem; onCompose: () => void }) {
  const site = item.site!
  // Where the frame loads it from: the hub's address in a browser; in the app, its proxy on this
  // device (the app's web view does not trust the hub's CA), asked of the app for this site.
  const [via, setVia] = useState<string | null>(native ? null : site.url)
  const [frames, setFrames] = useState(() => !native || appCan('workspace-sites'))
  useEffect(() => {
    if (!native) return setVia(site.url)
    let live = true
    void appReady.then(() => {
      if (!live) return
      // An app from before it could frame sites offers the browser instead.
      if (!appCan('workspace-sites')) return setFrames(false)
      setFrames(true)
      siteFrame(site.url).then((url) => live && setVia(url), () => live && setFrames(false))
    })
    return () => {
      live = false
    }
  }, [site.url])
  const start = via ? URL.parse(via) : null
  const [path, setPath] = useState(site.path || '/')
  const [typed, setTyped] = useState(site.path || '/')
  const [loads, setLoads] = useState(0)
  const [width, setWidth] = useState<Width>('fit')
  const stage = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  // Where the site says it is, and how far back and forward it can go from there.
  const [told, setTold] = useState<{ at: number; top: number } | null>(null)
  const trail = useRef<string[]>([])
  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data as { type?: unknown; href?: unknown } | null
      if (!m || m.type !== LOCATION || typeof m.href !== 'string') return
      const url = URL.parse(m.href)
      if (!url || url.origin !== start?.origin) return
      setCame(shown.current)
      const here = url.pathname + url.search + url.hash
      setTyped(here)
      setTold((was) => {
        const list = trail.current
        const at = was?.at ?? -1
        // Where it was a step back or forward: the trail stays; anywhere else cuts what was ahead.
        if (list[at - 1] === here) return { at: at - 1, top: was!.top }
        if (list[at + 1] === here) return { at: at + 1, top: was!.top }
        if (list[at] === here) return was
        trail.current = [...list.slice(0, at + 1), here]
        return { at: at + 1, top: at + 1 }
      })
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [start?.origin])
  // Shown as soon as it says where it is, or has loaded. One that does neither in eight seconds is shown as it is.
  const key = `${path}:${loads}`
  const [came, setCame] = useState<string | null>(null)
  const shown = useRef(key)
  shown.current = key
  useEffect(() => {
    if (!via) return
    const timer = window.setTimeout(() => setCame(key), 8_000)
    return () => window.clearTimeout(timer)
  }, [key, via])
  const step = (go: -1 | 1) => frame.current?.contentWindow?.postMessage({ type: HISTORY, go }, start?.origin ?? '*')
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const read = () => setRoom({ w: el.clientWidth, h: el.clientHeight })
    read()
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [site.status])
  // The first load is the address as given (in the app it carries the proxy's key for this site);
  // later paths are on its origin.
  const src = start && (path === (site.path || '/') ? start.href : new URL(path, start.origin).href)
  const go = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    const next = typed.trim() || '/'
    const asPath = next.startsWith('/') ? next : `/${next}`
    setTyped(asPath)
    setPath(asPath)
    setLoads((n) => n + 1)
    trail.current = []
    setTold(null)
  }
  const closed = useStore(() => { const chat = store.channel(thread); return chat && noMessageBox(chat)?.words })
  const ask = () => {
    if (typeIntoBox(`[${item.title}] The site has stopped (port ${site.port}). Please start it again.`)) onCompose()
  }
  const px = WIDTHS.find((w) => w.id === width)!.px
  const scale = px && room ? Math.min(1, room.w / px) : 1
  const phone = isPhone()

  // A site can keep its public address when the agent changes its origin.
  const endpoint = JSON.stringify([item.id, item.machine, item.v, item.updated_at, site.port, site.path, site.url, site.status])
  const tools = (
    <WorkspaceLink file={endpoint} className="icon-button" href={site.url} target="_blank" rel="noopener noreferrer" aria-label="Open in the browser" title="Open in the browser">
      <Icon name="external" size={20} />
    </WorkspaceLink>
  )
  const bar = (
    <div className="wss-bar">
      {told && (
        <>
          <button className="icon-button" onClick={() => step(-1)} disabled={told.at <= 0} aria-label="Back" title="Back">
            <Icon name="back" size={18} />
          </button>
          <button className="icon-button" onClick={() => step(1)} disabled={told.at >= told.top} aria-label="Forward" title="Forward">
            <Icon name="back" size={18} className="flip" />
          </button>
        </>
      )}
      <label className="wss-path">
        {/* Where it runs on the agent's machine, as he would know it; the hub's own address is in Open in the browser. */}
        <span className="wss-origin num">localhost:{site.port}</span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={go} spellCheck={false} autoCapitalize="off" aria-label="Path" />
      </label>
      <button className="icon-button" onClick={() => setLoads((n) => n + 1)} aria-label="Reload the site" title="Reload" disabled={site.status === 'stopped'}>
        <Icon name="retry" size={18} />
      </button>
      {!phone && (
        <div className="segmented wss-width" role="radiogroup" aria-label="Width">
          {WIDTHS.map((w) => (
            <button key={w.id} type="button" role="radio" aria-checked={w.id === width} className="segment num" onClick={() => { if (w.id !== width) haptic('selection'); setWidth(w.id) }}>
              {w.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
  const body =
    site.status === 'stopped' ? (
      <div className="wsp-empty">
        <LitIcon icon="stop" />
        <p>The site has stopped.</p>
        <p className="ws-meta">Nothing answers on port {site.port} on the agent's machine. {closed ? `${closed}.` : 'Ask the agent to start it again; the words go into your message box for you to send.'}</p>
        {!closed && <button className="button medium wsp-download" onClick={ask}>
          Ask to restart
        </button>}
      </div>
    ) : !frames ? (
      <div className="wsp-empty">
        <LitIcon icon="external" />
        <p>This version of the app cannot show live sites.</p>
        <p className="ws-meta">Update the app to see it here, or open it in the browser.</p>
        <WorkspaceLink file={endpoint} className="button medium success wsp-download" href={site.url} target="_blank" rel="noopener noreferrer">
          Open in the browser
        </WorkspaceLink>
      </div>
    ) : !via ? (
      // The app is opening its way to the site.
      <Outlines of="page" label="Opening the site" />
    ) : !frameable(start) ? (
      <div className="wsp-empty">
        <LitIcon icon="warn" />
        <p>This site cannot be shown here.</p>
        <p className="ws-meta">The hub gave it no address of its own.</p>
      </div>
    ) : (
      <div ref={stage} className={`wss-stage wsp-arriving${px ? ' sized' : ''}`} data-waiting={came === key ? undefined : ''}>
        <iframe
          key={key}
          onLoad={() => setCame(key)}
          ref={frame}
          className="wsp-frame wss-frame"
          src={src!}
          sandbox={SANDBOX}
          allow="clipboard-write"
          referrerPolicy="no-referrer"
          title={item.title}
          style={px && room ? { width: px, height: room.h / scale, transform: `scale(${scale})` } : undefined}
        />
        {came !== key && <Outlines of="page" label="Opening the site" />}
      </div>
    )
  return { tools, bar, body }
}
