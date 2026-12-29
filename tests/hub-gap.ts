// The hub going away for a few seconds and coming back, as a page meets it: every request to the
// hub fails at once and the event socket is cut and held closed; then both come back and the socket
// says hello again. In a browser the page's own socket is cut and held closed, and the page
// reconnects by itself. In the app the shell holds the socket: it tells the page CLOSED, and HELLO
// when it has connected again (events.rs), which is what stands in for it here.

import type { Page, Request, Route } from 'playwright-core'
import WebSocket from 'ws'
import type { Fold } from './fold-kit.ts'
import { LOGIN, waitFor, withNetwork } from './helpers.ts'

/**
 * Set up on `p` before it opens the hub (`ios`: as the app, as `f.page` takes it); `hellos` counts the socket's hellos so far.
 * `refuse`: in a browser each try while the hub is away is closed at once, as a hub that is not
 * listening does, and `tries` keeps when each came; otherwise the one try waits for the hub.
 * `door`: it is restarted with its ports held open (open-door.ts): what is asked meanwhile waits, and the next hub answers.
 * `answer`: what is asked of the hub meanwhile goes there, not cut off: the app answers in the hub's place, a computer that sleeps
 * says nothing. The page's own files still come, so it can be opened anew.
 * `near` lets requests through again while its events stay away: a line that is back before anyone knows.
 * `away(notice)` is a planned restart: the hub says HUB_RESTARTING with `notice` before it closes.
 * `watch(selector)` notes from then on what all that `selector` finds says (how far it is, its name, else its words), frame by
 * frame, once for each time that is another: null for none. What it gives ends that and tells it.
 * `restart(selector)` is a whole planned one, from a page that has read what follows its greeting until a second after it has
 * read that anew, and gives what was said in it. `shut`: a hub that leaves takes nothing new a moment before it says so and its
 * line goes; this is done then. `known`: the page has read what the hub knows since its last greeting.
 * `says`: by the name of an event, what the hub tells instead of its own: a page over a state that a test makes up hears nothing else.
 */
export async function hubGap(f: Fold, p: Page, ios?: boolean | string[], { refuse = false, door = false, says = {}, answer }: { refuse?: boolean; door?: boolean; says?: Record<string, unknown>; answer?: (r: Route) => unknown } = {}) {
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, rejoin = () => {}, hellos = 0, line = '', covered: Record<string, number> = {}
  let tell = (_frame: string) => {}, down = false
  const tries: number[] = []
  const told = (raw: string | Buffer) => {
    const event = JSON.parse(String(raw)) as { t: string; d: { line?: string } }
    if (event.t === 'HELLO') {
      hellos++
      line = event.d.line ?? ''
    }
    return event.t in says ? JSON.stringify({ ...event, d: says[event.t] }) : String(raw)
  }
  if (ios) {
    await withNetwork(p)
    const cookie = (await p.context().cookies(f.origin.replace('http:', 'https:'))).map((c) => `${c.name}=${c.value}`).join('; ')
    await p.routeWebSocket('**/client/events', (client) => {
      let hub: WebSocket | null = null
      const join = () => {
        const ws = (hub = new WebSocket(`${f.origin.replace('http:', 'ws:')}/client/events`, { headers: { cookie, origin: f.origin, 'tailscale-user-login': LOGIN } }))
        ws.on('message', (raw) => client.send(told(raw as Buffer)))
      }
      client.onMessage((m) => { if (hub?.readyState === WebSocket.OPEN) hub.send(m) })
      if (!down) join()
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
      server.onMessage((raw) => client.send(told(raw)))
    })
    rejoin = () => resume()
  }
  // An app brings the page's own files with it.
  const hub = (url: URL) => url.origin === f.origin && (!(answer || ios) || url.pathname.startsWith('/client/'))
  let opened = Promise.resolve(), open: (() => void) | undefined
  const asks = (r: Route) => (answer ? answer(r) : door ? opened.then(() => r.continue()).catch(() => {}) : r.abort())
  const close = async () => {
    if (!open) opened = new Promise<void>((r) => (open = r))
    await p.route(hub, asks)
  }
  const near = async () => {
    await p.unroute(hub)
    open?.()
    open = undefined
  }
  // The greeting after which the page has read what the hub knows. At a start the state asked before it can cover it: it names
  // the line then (src/held-line.ts), and nothing is asked again.
  let read = 0
  const asked = new Map<Request, number>()
  p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') asked.set(r, hellos) })
  p.on('requestfinished', async (r) => {
    read = Math.max(read, asked.get(r) ?? 0)
    if (asked.get(r) !== 0) return
    // As long as those of several windows are, they come as a piece of the state (src/state-checkpoints.ts).
    type Told = { lines?: Record<string, number>; checkpoint?: { pieces?: { lines?: Array<[print: string, piece: Record<string, number>]> } } }
    const state = await r.response().then((answer) => answer?.json() as Promise<Told>).catch((): Told => ({}))
    covered = state.lines ?? state.checkpoint?.pieces?.lines?.[0]?.[1] ?? covered
  })
  const away = async (notice?: { update: boolean }) => {
    gate = new Promise<void>((r) => (resume = r))
    down = true
    await close()
    if (notice) tell(JSON.stringify({ t: 'HUB_RESTARTING', d: notice }))
    await cut()
  }
  const back = async () => {
    const before = hellos
    down = false
    await near()
    rejoin()
    await waitFor(() => hellos > before)
  }
  const watch = async (selector: string): Promise<() => Promise<Array<string | null>>> => {
    await p.evaluate(`(() => {
      const said = window.said = [], look = () => {
        if (window.said !== said) return
        const all = [...document.querySelectorAll(${JSON.stringify(selector)})]
        const now = all.length ? all.map((el) => el.getAttribute('aria-valuenow') ?? el.getAttribute('aria-label') ?? el.innerText).join(', ') : null
        if (said.at(-1) !== now) said.push(now)
        requestAnimationFrame(look)
      }
      look()
    })()`)
    return () => p.evaluate('[window.said, window.said = null][0]')
  }
  const known = () => hellos > 0 && (read === hellos || (hellos === 1 && line in covered))
  const restart = async (selector: string, shut?: () => unknown): Promise<Array<string | null>> => {
    await waitFor(known, { timeout: 20_000 })
    await p.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))')
    const said = await watch(selector)
    if (shut) {
      await close()
      await shut()
      await p.waitForTimeout(700)
    }
    await away({ update: true })
    await p.waitForTimeout(1000)
    await back()
    await waitFor(known, { timeout: 20_000 })
    await p.waitForTimeout(1000)
    return said()
  }
  // In the app: a try of the shell's that came to nothing.
  const failed = () => tell(JSON.stringify({ t: 'CLOSED' }))
  return { away, near, back, known, watch, restart, failed, hellos: () => hellos, tries: () => [...tries] }
}
