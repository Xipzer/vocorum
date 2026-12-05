// The Workspace site check for the app runs (run.ts): an agent's dev server, published as a site,
// framed in the app through its proxy on this device (sites.rs). The page in the frame reports its
// origin and whether its socket (a dev server's live reload) echoes, to the window that framed it.

import http from 'node:http'
import net from 'node:net'
import { WebSocketServer } from 'ws'
import type { SiteRelay } from '../../src/workspace-sites.ts'
import type { ThrowawayHub } from './hub.ts'

const sitePage = `<!doctype html><title>Dev app</title><script>
  const ws = new WebSocket('ws://' + location.host + '/hmr')
  const report = (echo) => parent.postMessage({ siteProbe: { origin, path: location.pathname, echo } }, '*')
  ws.onopen = () => ws.send('ping')
  ws.onmessage = (e) => report(String(e.data))
  ws.onerror = () => report('socket error')
</script>`

// Stands in for the machine's bot: straight to 127.0.0.1 on this computer (as tests/workspace-sites.test.ts).
const relay: SiteRelay = {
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

/** Starts a dev server, publishes it as the demo bot's site and returns the item's url. */
export async function publishSite(hub: ThrowawayHub): Promise<{ url: string; stop: () => void }> {
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(sitePage))
  new WebSocketServer({ server }).on('connection', (ws) => ws.on('message', (data) => ws.send(`echo ${data}`)))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  hub.hub.workspace.sites.relay = relay
  hub.hub.workspace.sites.admit = async () => true
  const put = await fetch(`${hub.hub.localUrl}/hub/workspace/${hub.demo.thread.id}/items/site-probe`, {
    method: 'PUT',
    headers: { authorization: `Bot ${hub.demo.credential}`, 'x-ws-kind': 'site', 'content-type': 'application/json' },
    body: JSON.stringify({ port, path: '/app/', title: 'Dev app' }),
  })
  if (!put.ok) throw new Error(`the hub refused the site: ${put.status} ${(await put.text()).slice(0, 160)}`)
  return { url: ((await put.json()) as { url: string }).url, stop: () => server.close() }
}

export type SiteSeen = { src?: string; got?: { origin?: string; path?: string; echo?: string; timeout?: boolean } }

/** An expression for the app's page: asks the app for the site's frame address, frames it, resolves to a SiteSeen. */
export const frameSite = (url: string) => `(async () => {
  const src = await window.__TAURI_INTERNALS__.invoke('site_frame', { url: ${JSON.stringify(url)} })
  const f = document.createElement('iframe')
  f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms')
  f.style.cssText = 'position:fixed;width:300px;height:200px;left:0;top:0;opacity:0.01'
  const got = await new Promise((resolve) => {
    addEventListener('message', (e) => { if (e.data && e.data.siteProbe) resolve(e.data.siteProbe) })
    f.src = src
    document.body.append(f)
    setTimeout(() => resolve({ timeout: true }), 20000)
  })
  f.remove()
  return { src, got }
})()`

/** Why the site check failed, or a line for the report. */
export function judgeSite(seen: SiteSeen): string {
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/app\/$/.exec(seen.src ?? '')
  if (!m) throw new Error(`the app gave the frame ${JSON.stringify(seen.src)}`)
  if (seen.got?.timeout) throw new Error('the site did not load in the frame')
  if (seen.got?.origin !== `http://127.0.0.1:${m[1]}`) throw new Error(`the site ran with origin ${seen.got?.origin}`)
  if (seen.got?.echo !== 'echo ping') throw new Error(`its socket answered ${JSON.stringify(seen.got?.echo)}`)
  return `framed at ${seen.src}, its own origin, socket passes`
}
