import type { Page, WebSocketRoute } from 'playwright-core'
import WebSocket from 'ws'
import type { Fold } from './fold-kit.ts'
import { LOGIN } from './helpers.ts'

// WebKit doesn't attach the test device's Secure cookie to plain localhost
// sockets. fold-kit bridges HTTP; this opt-in route does the same for events.
// Give the cookie only to this test hub and let it perform the real upgrade.
// The result counts the hub's HELLOs. Its send puts a frame of the test's own on the socket that is
// open now, once the hub has said HELLO on it, so a HELLO cannot overtake it; with no socket open,
// or one that closes first, it throws rather than lose the frame.
export async function pairedEvents(f: Fold, page: Page) {
  const cookies = await page.context().cookies(f.origin.replace('http:', 'https:'))
  const cookie = cookies.map(c => `${c.name}=${c.value}`).join('; ')
  const url = `${f.origin.replace('http:', 'ws:')}/client/events`
  let hellos = 0
  let open: { client: WebSocketRoute; hello: Promise<boolean> } | null = null
  await page.routeWebSocket(url, client => {
    let said!: (ok: boolean) => void
    const now = { client, hello: new Promise<boolean>(resolve => { said = resolve }) }
    open = now
    const shut = () => {
      said(false)
      if (open === now) open = null
    }
    const server = new WebSocket(url, { headers: { cookie, origin: f.origin, 'tailscale-user-login': LOGIN } })
    server.on('message', data => {
      const frame = String(data)
      client.send(frame)
      if (JSON.parse(frame).t === 'HELLO') {
        hellos++
        said(true)
      }
    })
    client.onMessage(frame => { if (server.readyState === WebSocket.OPEN) server.send(frame) })
    client.onClose(() => {
      shut()
      server.close()
    })
    server.on('error', () => server.terminate())
    server.on('close', () => {
      shut()
      void client.close()
    })
  })
  const send = async (frame: string) => {
    const now = open as { client: WebSocketRoute; hello: Promise<boolean> } | null
    if (!now) throw new Error('pairedEvents: no events socket is open to send on')
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), 10_000) })
    const ready = await Promise.race([now.hello, late]).finally(() => clearTimeout(timer))
    if (ready === 'late') throw new Error('pairedEvents: the hub did not say HELLO within 10 s')
    if (!ready || open !== now) throw new Error('pairedEvents: the events socket closed before the frame could go')
    now.client.send(frame)
  }
  return Object.assign(() => hellos, { send })
}
