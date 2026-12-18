import type { Page } from 'playwright-core'
import WebSocket from 'ws'
import type { Fold } from './fold-kit.ts'
import { LOGIN } from './helpers.ts'

// WebKit doesn't attach the test device's Secure cookie to plain localhost
// sockets. fold-kit bridges HTTP; this opt-in route does the same for events.
// Give the cookie only to this test hub and let it perform the real upgrade.
// The result counts the hub's HELLOs; its send puts a frame of the test's own on the open socket.
export async function pairedEvents(f: Fold, page: Page) {
  const cookies = await page.context().cookies(f.origin.replace('http:', 'https:'))
  const cookie = cookies.map(c => `${c.name}=${c.value}`).join('; ')
  const url = `${f.origin.replace('http:', 'ws:')}/client/events`
  let hellos = 0
  let open: { send: (frame: string) => void } | null = null
  await page.routeWebSocket(url, client => {
    open = client
    const server = new WebSocket(url, { headers: { cookie, origin: f.origin, 'tailscale-user-login': LOGIN } })
    server.on('message', data => {
      const frame = String(data)
      if (JSON.parse(frame).t === 'HELLO') hellos++
      client.send(frame)
    })
    client.onMessage(frame => { if (server.readyState === WebSocket.OPEN) server.send(frame) })
    client.onClose(() => server.close())
    server.on('error', () => server.terminate())
    server.on('close', () => void client.close())
  })
  return Object.assign(() => hellos, { send: (frame: string) => open?.send(frame) })
}
