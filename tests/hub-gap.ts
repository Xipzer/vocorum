// The hub going away for a few seconds and coming back, as a page meets it: every request to the
// hub fails at once and the event socket is cut and held closed; then both come back and the socket
// says hello again. In a browser the page's own socket is cut and held closed, and the page
// reconnects by itself. In the app the shell holds the socket: it tells the page CLOSED, and HELLO
// when it has connected again (events.rs), which is what stands in for it here.

import type { Page } from 'playwright-core'
import WebSocket from 'ws'
import type { Fold } from './fold-kit.ts'
import { LOGIN, waitFor } from './helpers.ts'

/**
 * Set up on `p` before it opens the hub (`ios`: as the app, as `f.page` takes it); `hellos` counts the socket's hellos so far.
 * `refuse`: in a browser each try while the hub is away is closed at once, as a hub that is not
 * listening does, and `tries` keeps when each came; otherwise the one try waits for the hub.
 * `near` lets requests through again while its events stay away: a line that is back before anyone knows.
 * `away(notice)` is a planned restart: the hub says HUB_RESTARTING with `notice` before it closes.
 * `restart(selector)` is a whole one, until a second after what follows the new greeting was read. It gives what all that
 * `selector` finds said in it (its name, else its words), frame by frame, once for each time that was another: null for none.
 */
export async function hubGap(f: Fold, p: Page, ios?: boolean | string[], { refuse = false } = {}) {
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, rejoin = () => {}, hellos = 0
  let tell = (_frame: string) => {}, down = false
  const tries: number[] = []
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
      tell = (frame) => client.send(frame)
      cut = async () => { hub?.close(); hub = null; client.send(JSON.stringify({ t: 'CLOSED' })) }
      rejoin = join
    })
  } else {
    await p.routeWebSocket('**/client/events', async (client) => {
      if (refuse && down) {
        tries.push(Date.now())
        return void client.close()
      }
      await gate
      const server = client.connectToServer()
      tell = (frame) => client.send(frame)
      cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
      server.onMessage((raw) => { hello(raw); client.send(raw) })
    })
    rejoin = () => resume()
  }
  const hub = (url: URL) => url.origin === f.origin
  const away = async (notice?: { update: boolean }) => {
    gate = new Promise<void>((r) => (resume = r))
    down = true
    await p.route(hub, (r) => r.abort())
    if (notice) tell(JSON.stringify({ t: 'HUB_RESTARTING', d: notice }))
    await cut()
  }
  const back = async () => {
    const before = hellos
    down = false
    await p.unroute(hub)
    rejoin()
    await waitFor(() => hellos > before)
  }
  const near = () => p.unroute(hub)
  const restart = async (selector: string): Promise<Array<string | null>> => {
    await p.evaluate(`(() => {
      const said = window.said = [], look = () => {
        if (window.said !== said) return
        const all = [...document.querySelectorAll(${JSON.stringify(selector)})]
        const now = all.length ? all.map((el) => el.getAttribute('aria-label') ?? el.innerText).join(', ') : null
        if (said.at(-1) !== now) said.push(now)
        requestAnimationFrame(look)
      }
      look()
    })()`)
    await away({ update: true })
    await p.waitForTimeout(1000)
    const read = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
    await back()
    await read
    await p.waitForTimeout(1000)
    return p.evaluate('[window.said, window.said = null][0]')
  }
  // In the app: a try of the shell's that came to nothing.
  const failed = () => tell(JSON.stringify({ t: 'CLOSED' }))
  return { away, near, back, restart, failed, hellos: () => hellos, tries: () => [...tries] }
}
