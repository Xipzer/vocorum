// The hub going away for a few seconds and coming back, as a page meets it: every request to the
// hub fails at once and the event socket is cut and held closed; then both come back and the socket
// says hello again. In a browser the page's own socket is cut and held closed, and the page
// reconnects by itself. In the app the shell holds the socket: it tells the page CLOSED, and HELLO
// when it has connected again (events.rs), which is what stands in for it here.

import type { Page } from 'playwright-core'
import WebSocket from 'ws'
import type { Fold } from './fold-kit.ts'
import { LOGIN, waitFor } from './helpers.ts'

/** Set up on `p` before it opens the hub (`ios`: as the app, as `f.page` takes it); `hellos` counts the socket's hellos so far. */
export async function hubGap(f: Fold, p: Page, ios?: boolean | string[]) {
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, rejoin = () => {}, hellos = 0
  const hello = (raw: string | Buffer) => void ((JSON.parse(String(raw)) as { t: string }).t === 'HELLO' && hellos++)
  if (ios) {
    const cookie = (await p.context().cookies(f.origin.replace('http:', 'https:'))).map((c) => `${c.name}=${c.value}`).join('; ')
    await p.routeWebSocket('**/client/events', (client) => {
      let hub: WebSocket | null = null
      const join = () => {
        const ws = (hub = new WebSocket(`${f.origin.replace('http:', 'ws:')}/client/events`, { headers: { cookie, origin: f.origin, 'tailscale-user-login': LOGIN } }))
        ws.on('message', (raw) => { hello(raw as Buffer); client.send(String(raw)) })
      }
      client.onMessage((m) => { if (hub?.readyState === WebSocket.OPEN) hub.send(m) })
      join()
      cut = async () => { hub?.close(); hub = null; client.send(JSON.stringify({ t: 'CLOSED' })) }
      rejoin = join
    })
  } else {
    await p.routeWebSocket('**/client/events', async (client) => {
      await gate
      const server = client.connectToServer()
      cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
      server.onMessage((raw) => { hello(raw); client.send(raw) })
    })
    rejoin = () => resume()
  }
  const hub = (url: URL) => url.origin === f.origin
  const away = async () => {
    gate = new Promise<void>((r) => (resume = r))
    await p.route(hub, (r) => r.abort())
    await cut()
  }
  const back = async () => {
    const before = hellos
    await p.unroute(hub)
    rejoin()
    await waitFor(() => hellos > before)
  }
  return { away, back, hellos: () => hellos }
}
