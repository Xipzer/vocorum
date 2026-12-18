// The Workspace site check for the app runs (run.ts): an agent's dev server, published as a site,
// framed in the app through its proxy on this device (sites.rs). The page in the frame reports its
// origin and whether its socket (a dev server's live reload) echoes, to the window that framed it.

import http from 'node:http'
import net from 'node:net'
import { WebSocketServer } from 'ws'
import type { SiteRelay } from '../../src/workspace-sites.ts'
import type { ThrowawayHub } from './hub.ts'

const sitePage = `<!doctype html><title>Dev app</title><script>
  // Two reports, so a stall names its hop: the page ran in the frame, then its socket answered.
  parent.postMessage({ siteProbe: { stage: 'page', origin, path: location.pathname } }, '*')
  const ws = new WebSocket('ws://' + location.host + '/hmr')
  const report = (echo) => parent.postMessage({ siteProbe: { stage: 'socket', origin, path: location.pathname, echo } }, '*')
  ws.onopen = () => ws.send('ping')
  ws.onmessage = (e) => report(String(e.data))
  ws.onerror = () => report('socket error')
</script>`

// Stands in for the machine's bot: straight to 127.0.0.1 on this computer (as tests/workspace-sites.test.ts).
const direct: SiteRelay = {
  request: (_machine, port, request, body) =>
    new Promise((resolve) => {
      const out = http.request({ host: '127.0.0.1', port, method: request.method, path: request.path, headers: request.headers }, (res) =>
        resolve({ status: res.statusCode!, headers: res.headers as Record<string, string | string[]>, body: res }))
      out.on('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ECONNREFUSED' ? 'refused' : 'offline'))
      body.pipe(out)
    }),
  upgrade: (_machine, port, request, socket, head) =>
    new Promise((resolve) => {
      const out = net.connect(port, '127.0.0.1', () => {
        out.write(`${request.method} ${request.path} HTTP/1.1\r\n${Object.entries(request.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)
        out.write(head)
        out.pipe(socket).pipe(out)
        resolve('ok')
      })
      out.on('error', () => resolve('refused'))
    }),
}

/** Starts a dev server, publishes it as the demo bot's site and returns the item's url, and what the
 *  hub's relay was asked for (requests and socket upgrades, ms since publishing) for a failure's trace. */
export async function publishSite(hub: ThrowawayHub): Promise<{ url: string; stop: () => void; relayed: string[] }> {
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(sitePage))
  new WebSocketServer({ server }).on('connection', (ws) => ws.on('message', (data) => ws.send(`echo ${data}`)))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  const relayed: string[] = []
  const t0 = Date.now()
  hub.hub.workspace.sites.relay = {
    request: (machine, p, request, body) => { relayed.push(`${Date.now() - t0}ms ${request.method} ${request.path}`); return direct.request(machine, p, request, body) },
    upgrade: (machine, p, request, socket, head) => { relayed.push(`${Date.now() - t0}ms upgrade ${request.path}`); return direct.upgrade(machine, p, request, socket, head) },
  }
  hub.hub.workspace.sites.admit = async () => true
  const put = await fetch(`${hub.hub.localUrl}/hub/workspace/${hub.demo.thread.id}/items/site-probe`, {
    method: 'PUT',
    headers: { authorization: `Bot ${hub.demo.credential}`, 'x-ws-kind': 'site', 'content-type': 'application/json' },
    body: JSON.stringify({ port, path: '/app/', title: 'Dev app' }),
  })
  if (!put.ok) throw new Error(`the hub refused the site: ${put.status} ${(await put.text()).slice(0, 160)}`)
  return { url: ((await put.json()) as { url: string }).url, stop: () => server.close(), relayed }
}

type Got = { origin?: string; path?: string; echo?: string }
export type SiteSeen = {
  src?: string
  page?: Got
  got?: Got & { timeout?: boolean }
  // The trace: the page's state, what happened when (ms from the start), the frame's resource timing,
  // and what the app's page logged meanwhile.
  log?: string[]
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  resources?: string[]
  console?: string[]
  relayed?: string[]
}

/** An expression for the app's page: asks the app for the site's frame address, frames it, resolves to a
 *  SiteSeen. It gives up after 15 s, inside the 20 s a harness waits for an answer, so a stall still reports. */
export const frameSite = (url: string) => `(async () => {
  const t = performance.now(), log = [], said = []
  const at = (what) => log.push(Math.round(performance.now() - t) + 'ms ' + what)
  const state = () => ({ visibility: document.visibilityState, focus: document.hasFocus(), online: navigator.onLine, frames: document.querySelectorAll('iframe').length })
  const kept = {}
  for (const k of ['log', 'warn', 'error']) { kept[k] = console[k]; console[k] = (...a) => { said.push(k + ' ' + a.map(String).join(' ').slice(0, 300)); kept[k].apply(console, a) } }
  const failed = (e) => said.push((e.type === 'error' ? 'error ' : 'rejection ') + String(e.message || e.reason || e.target?.src || '').slice(0, 300))
  addEventListener('error', failed, true)
  addEventListener('unhandledrejection', failed)
  const before = state()
  let src = null, page = null, got = null
  const f = document.createElement('iframe')
  try {
    src = await window.__TAURI_INTERNALS__.invoke('site_frame', { url: ${JSON.stringify(url)} })
    at('site_frame ' + src)
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms')
    f.style.cssText = 'position:fixed;width:300px;height:200px;left:0;top:0;opacity:0.01'
    f.addEventListener('load', () => at('frame load'))
    f.addEventListener('error', () => at('frame error'))
    got = await new Promise((resolve) => {
      const heard = (e) => {
        const m = e.data && e.data.siteProbe
        if (!m) return
        at(m.stage + ' reported')
        if (m.stage === 'page') page = m
        else { removeEventListener('message', heard); resolve(m) }
      }
      addEventListener('message', heard)
      f.src = src
      document.body.append(f)
      setTimeout(() => { removeEventListener('message', heard); at('gave up'); resolve({ timeout: true }) }, 15000)
    })
  } catch (e) {
    at('site_frame failed: ' + e)
  } finally {
    f.remove()
    for (const k in kept) console[k] = kept[k]
    removeEventListener('error', failed, true)
    removeEventListener('unhandledrejection', failed)
  }
  const resources = performance.getEntriesByType('resource').filter((r) => src && r.name.startsWith(src.replace(/\\/app\\/$/, ''))).map((r) => r.initiatorType + ' ' + r.name + ' ' + Math.round(r.duration) + 'ms' + (r.responseStatus ? ' ' + r.responseStatus : ''))
  return { src, page, got, log, before, after: state(), resources, console: said.slice(-20) }
})()`

/** Why the site check failed, naming the hop, or a line for the report. */
export function judgeSite(seen: SiteSeen): string {
  const trace = () => ` | trace ${JSON.stringify({ log: seen.log, relayed: seen.relayed, before: seen.before, after: seen.after, resources: seen.resources, console: seen.console })}`
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/app\/$/.exec(seen.src ?? '')
  if (!m) throw new Error(`the app gave the frame ${JSON.stringify(seen.src)}${trace()}`)
  const loaded = seen.log?.some((l) => l.endsWith(' frame load'))
  const requested = seen.relayed?.some((l) => / GET \/app\/$/.test(l))
  const upgraded = seen.relayed?.some((l) => l.includes(' upgrade '))
  if (!seen.page && seen.got?.timeout) {
    if (!requested) throw new Error(`the frame's request never reached the hub's relay (the app's proxy or its connection to the hub)${trace()}`)
    throw new Error(`the hub relayed the page, but it never ran in the frame (${loaded ? 'the frame loaded' : 'the frame never loaded'})${trace()}`)
  }
  const origin = (seen.page ?? seen.got)?.origin
  if (origin !== `http://127.0.0.1:${m[1]}`) throw new Error(`the site ran with origin ${origin}${trace()}`)
  if (seen.got?.timeout) throw new Error(`the page ran, but its socket never answered (${upgraded ? 'the relay upgraded it' : 'no upgrade reached the relay'})${trace()}`)
  if (seen.got?.echo !== 'echo ping') throw new Error(`its socket answered ${JSON.stringify(seen.got?.echo)}${trace()}`)
  const when = (stage: string) => seen.log?.find((l) => l.endsWith(stage))?.split(' ')[0] ?? '?'
  return `framed at ${seen.src}, its own origin (page ${when('page reported')}), socket passes (${when('socket reported')})`
}
