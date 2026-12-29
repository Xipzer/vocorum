// A live site in the Workspace: an agent's dev server on its own machine, shown through the hub on
// a private address of its own (never the app's origin), so he never needs a tunnel link. It runs
// as the app it is (cookies, storage, its own scripts), which is why it may only ever be framed
// from an origin that is not the app's. The bar under the header has the path, Reload, the width
// it is drawn at and Open in the browser; a site that stopped says so and offers to ask the agent.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { LitIcon } from './Empty.tsx'
import { Frame } from './Frame.tsx'
import { Icon } from './icons.tsx'
import { byName } from './by-name.ts'
import { typeIntoBox } from './message-box.ts'
import { appCan, appReady, native, siteFrame } from './native.ts'
import { isPhone } from './viewport.ts'
import type { WorkspaceItem } from './workspace-items.ts'
import { WorkspaceLink } from './WorkspaceAction.tsx'
import { PanelTabs } from './PanelTabs.tsx'
import { PageWaits } from './LoadingRows.tsx'
import { awayLine, useComputer } from './computer-away.ts'
import { store, useStore } from './store.ts'
import { noMessageBox } from './takes-message.ts'
import { placeOf } from './site-places.ts'
import { AS_TYPED } from './keyboard-asks.ts'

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
// A site that has stopped is asked again this often while he looks at it.
const ASK_EVERY_MS = 3_000
// Each page of it asks at its start ({type}) and is told to keep his place under a key ({type, key, back}); `back` on the first
// one after he was away: that page goes to it, and says when it is there. A relay from before this never asks.
const READY = 'vocorum/site-ready'
const KEEP = 'vocorum/site-keep'
const BACK = 'vocorum/site-back'
// A page of it goes: what comes after it says so itself, or is not the site's.
const LEFT = 'vocorum/site-left'

// Framed only from somewhere that is not the app: a site on the app's own origin could reach it.
const frameable = (url: URL | null) => Boolean(url && /^https?:$/.test(url.protocol) && url.origin !== location.origin)

/** The tools in the header, the bar and the body for a live site. `onCompose`: words went into the message box. */
export function useSite({ thread, item, onCompose }: { thread: string; item: WorkspaceItem; onCompose: () => void }) {
  const site = item.site!, address = byName(site.url)
  // Where the frame loads it from: the hub's address in a browser; in the app, its proxy on this
  // device (the app's web view does not trust the hub's CA), asked of the app for this site.
  const [via, setVia] = useState<string | null>(native ? null : address)
  const [frames, setFrames] = useState(() => !native || appCan('workspace-sites'))
  useEffect(() => {
    if (!native) return setVia(address)
    let live = true
    void appReady.then(() => {
      if (!live) return
      // An app from before it could frame sites offers the browser instead.
      if (!appCan('workspace-sites')) return setFrames(false)
      setFrames(true)
      siteFrame(address).then((url) => live && setVia(url), () => live && setFrames(false))
    })
    return () => {
      live = false
    }
  }, [address])
  const start = via ? URL.parse(via) : null
  const [place] = useState(() => placeOf(thread, item.id, site.path || '/'))
  const [path, setPath] = useState(place.trail[place.at] ?? place.start)
  const [typed, setTyped] = useState(path)
  const [loads, setLoads] = useState(0)
  const [width, setWidth] = useState<Width>('fit')
  const stage = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  // Where the site says it is, and how far back and forward it can go from there.
  const [told, setTold] = useState<{ at: number; top: number } | null>(null)
  // Coming back: until its first page has asked, and then until that one stands where he left it.
  const returns = useRef(place.at >= 0)
  const [going, setGoing] = useState(false)
  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data as { type?: unknown; href?: unknown } | null
      if (m?.type === READY && start && e.origin === start.origin) {
        left.current = false
        begins.current = shown.current
        place.tells = true
        frame.current.contentWindow!.postMessage({ type: KEEP, key: place.key, back: returns.current }, start.origin)
        setGoing(returns.current)
        returns.current = false
        return
      }
      if (m?.type === BACK) return setGoing(false)
      if (m?.type === LEFT) return void (left.current = true)
      if (!m || m.type !== LOCATION || typeof m.href !== 'string') return
      const url = URL.parse(m.href)
      if (!url || url.origin !== start?.origin) return
      heard.current = performance.now()
      left.current = false
      setStands(true)
      setCame(shown.current)
      const here = url.pathname + url.search + url.hash
      setTyped(here)
      const { trail, at } = place
      // Where it was a step back or forward: the trail stays; anywhere else cuts what was ahead.
      if (trail[at] === here) { /* where it was */ }
      else if (trail[at - 1] === here) place.at = at - 1
      else if (trail[at + 1] === here) place.at = at + 1
      else {
        place.trail = [...trail.slice(0, at + 1), here]
        place.at = place.top = at + 1
      }
      setTold({ at: place.at, top: place.top })
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [start?.origin, place])
  // Shown as soon as it says where it is, or has loaded. One that does neither in eight seconds is shown as it is; but where its
  // pages say when they begin, and this one has not, there is nothing to show.
  const key = `${path}:${loads}`
  const [came, setCame] = useState<string | null>(null)
  const shown = useRef(key)
  shown.current = key
  const begins = useRef<string | null>(null)
  /** What is there is the site itself, not a page that says why it is not. */
  const [stands, setStands] = useState(false)
  // While the hub is away its place holds nothing, or the browser's own page of an error, and neither ever asks again. Such a
  // page has said nothing. It is not shown, and it is asked for anew when the hub is back: a few times, for the hub's own line
  // stands a moment before the sites' do. When it was asked for, when it loaded (WebKit says nothing of one that was refused)
  // and when it said where it is:
  const began = useRef(-Infinity), loaded = useRef(-Infinity), heard = useRef(-Infinity), wentAway = useRef(Infinity)
  const left = useRef(false)
  useLayoutEffect(() => {
    began.current = performance.now()
    loaded.current = heard.current = -Infinity
    left.current = false
    setStands(false)
  }, [key])
  // Not at the page's start, before its line first stood: the hub had just told of this site.
  const hubThere = () => store.data.online || !store.onlineAt
  const online = useStore(hubThere)
  /** Asked for anew by itself: where he was in it. */
  const comeBack = () => {
    const was = place.trail[place.at]
    if (was) setPath(was)
    returns.current = Boolean(was)
    setLoads((n) => n + 1)
  }
  const nothing = () => {
    const last = Math.max(began.current, loaded.current)
    return last - heard.current > 1_000 && last > wentAway.current - 30_000
  }
  const arrived = () => {
    loaded.current = performance.now()
    if (left.current || loaded.current - heard.current > 1_000) setStands(false)
    setCame(hubThere() || !nothing() ? shown.current : null)
  }
  useEffect(() => {
    if (!online) {
      wentAway.current = performance.now()
      return void (nothing() && setCame(null))
    }
    const ask = () => nothing() && comeBack()
    ask()
    // Not one that is still on its way.
    const again = [3_000, 6_000].map((ms) => window.setTimeout(() => loaded.current > 0 && ask(), ms))
    return () => again.forEach((timer) => window.clearTimeout(timer))
  }, [online])
  useEffect(() => {
    if (!via) return
    const timer = window.setTimeout(() => { if (hubThere() && (begins.current === key || !place.tells)) { setCame(key); setGoing(false) } }, 8_000)
    return () => window.clearTimeout(timer)
  }, [key, via, online])
  // Its computer went to sleep under an open page. One that is back in a moment is not said, as in a chat (useAwayMachine).
  const away = useComputer(item.machine)?.online === false, [gone, setGone] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setGone(away), away ? 15_000 : 0)
    return () => window.clearTimeout(timer)
  }, [away])
  // The hub learns that a stopped site runs again only when somebody asks for it: this does, out of sight and without its scripts.
  const [asks, setAsks] = useState(0)
  const stopped = site.status === 'stopped'
  useEffect(() => {
    if (!stopped) return
    const timer = window.setInterval(() => { if (!document.hidden) setAsks((n) => n + 1) }, ASK_EVERY_MS)
    return () => {
      window.clearInterval(timer)
      comeBack()
    }
  }, [stopped])
  // Where something else stands in its place (a page that says why, or the browser's own word of one it may not show), nothing
  // hears a step: back is then to where he was in it.
  const astray = Boolean(told) && came === key && !stands
  const step = (go: -1 | 1) => (astray ? comeBack() : frame.current?.contentWindow?.postMessage({ type: HISTORY, go }, start?.origin ?? '*'))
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
  const src = start && (path === place.start ? start.href : new URL(path, start.origin).href)
  const go = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    const next = typed.trim() || '/'
    const asPath = next.startsWith('/') ? next : `/${next}`
    setTyped(asPath)
    setPath(asPath)
    setLoads((n) => n + 1)
    place.trail = []
    place.at = place.top = -1
    returns.current = false
    setTold(null)
  }
  const closed = useStore(() => { const chat = store.channel(thread); return chat && noMessageBox(chat)?.words })
  const ask = () => {
    if (typeIntoBox(`[${item.title}] The site has stopped (port ${site.port}). Please start it again.`)) onCompose()
  }
  const px = WIDTHS.find((w) => w.id === width)!.px
  const scale = px && room ? Math.min(1, room.w / px) : 1
  const phone = isPhone()
  const there = came === key && !going

  // A site can keep its public address when the agent changes its origin.
  const endpoint = JSON.stringify([item.id, item.machine, item.v, item.updated_at, site.port, site.path, address, site.status])
  const tools = (
    <WorkspaceLink file={endpoint} className="icon-button" href={address} target="_blank" rel="noopener noreferrer" aria-label="Open in the browser" title="Open in the browser">
      <Icon name="external" />
    </WorkspaceLink>
  )
  const bar = (<>
    <div className="wss-bar">
      {told && (
        <>
          <button className="icon-button" onClick={() => step(-1)} disabled={told.at <= 0 && !astray} aria-label="Back" title="Back">
            <Icon name="back" />
          </button>
          <button className="icon-button" onClick={() => step(1)} disabled={told.at >= told.top} aria-label="Forward" title="Forward">
            <Icon name="back" className="flip" />
          </button>
        </>
      )}
      <label className="wss-path">
        {/* Where it runs on the agent's machine, as he would know it; the hub's own address is in Open in the browser. */}
        <span className="wss-origin num">localhost:{site.port}</span>
        <input dir="auto" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={go} {...AS_TYPED} enterKeyHint="go" aria-label="Path" />
      </label>
      <button className="icon-button" onClick={() => (place.at >= 0 ? comeBack() : setLoads((n) => n + 1))} aria-label="Reload the site" title="Reload" disabled={stopped}>
        <Icon name="retry" />
      </button>
      {!phone && (
        <PanelTabs radio label="Width" value={width} onChange={setWidth} tabs={WIDTHS} />
      )}
    </div>
    {away && gone && stands && <p className="wss-away ws-meta" role="status">{awayLine(item.machine)}. This page goes on when it is back.</p>}
  </>)
  const body =
    stopped ? (
      <div className="wsp-empty">
        {frames && src && frameable(start) && <Frame key={asks} src={src} sandbox="" referrerPolicy="no-referrer" title={item.title} hidden />}
        <LitIcon icon="stop" />
        <p>The site has stopped.</p>
        <p className="ws-meta">Nothing answers on port {site.port} on the agent's machine. {closed ? `${closed}.` : 'Ask the agent to start it again: you send the message.'}</p>
        {!closed && <button className="button wsp-download" onClick={ask}>
          Ask to restart
        </button>}
      </div>
    ) : !frames ? (
      <div className="wsp-empty">
        <LitIcon icon="external" />
        <p>This version of the app cannot show live sites.</p>
        <p className="ws-meta">Update the app to see it here, or open it in the browser.</p>
        <WorkspaceLink file={endpoint} className="button success wsp-download" href={address} target="_blank" rel="noopener noreferrer">
          Open in the browser
        </WorkspaceLink>
      </div>
    ) : !via ? (
      // The app is opening its way to the site.
      <PageWaits label="Opening the site" />
    ) : !frameable(start) ? (
      <div className="wsp-empty">
        <LitIcon icon="warn" />
        <p>This site cannot be shown here.</p>
        <p className="ws-meta">The hub gave it no address of its own.</p>
      </div>
    ) : (
      <div ref={stage} className={`wss-stage wsp-arriving${px ? ' sized' : ''}`} data-waiting={there ? undefined : ''}>
        <Frame
          key={key}
          onLoad={arrived}
          ref={frame}
          className="wsp-frame wss-frame"
          src={src!}
          sandbox={SANDBOX}
          allow="clipboard-write; sync-xhr 'none'"
          referrerPolicy="no-referrer"
          title={item.title}
          style={px && room ? { width: px, height: room.h / scale, transform: `scale(${scale})` } : undefined}
        />
        {!there && <PageWaits label="Opening the site" />}
      </div>
    )
  return { tools, bar, body }
}
