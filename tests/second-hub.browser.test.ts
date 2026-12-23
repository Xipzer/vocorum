// Signed in to his own hub in a browser that also has another person's hub open: what a page of the other hub tries
// against his own is refused. It gets no answer to read, changes nothing, opens no socket and cannot frame it.

import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test } from 'vitest'
import { chromium } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { executablePath, ready } from './fold-kit.ts'
import { LOGIN, startTestHub } from './helpers.ts'

test.skipIf(!ready)('a page of another hub reads, changes, listens to and frames nothing of his own hub', async () => {
  const t = await startTestHub()
  await t.hub.stop()
  const hub = (t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.resolve('web/dist') }))
  await hub.start()
  // From this computer too, at another address: a page from the internet is kept off it by the browser, and nothing of
  // the hub's would be asked.
  const friend = http.createServer((_, res) => res.setHeader('content-type', 'text/html').end('<p>another hub</p>'))
  await once(friend.listen(0, '127.0.0.1'), 'listening')
  const browser = await chromium.launch({ executablePath })
  try {
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const own = await context.newPage()
    const cdp = await context.newCDPSession(own)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    const mine = `http://localhost:${hub.port}`
    await own.goto(mine)
    await own.getByLabel('Pairing code').fill(await hub.store.createPairing('Laptop'))
    await own.getByText('Pair this device').click()
    await own.locator('.sidebar').first().waitFor()
    const channel = (await own.evaluate(async () => (await (await fetch('/client/state')).json()).channels.find((c: any) => c.type === 0).id)) as string

    const other = await context.newPage()
    await other.goto(`http://127.0.0.1:${(friend.address() as AddressInfo).port}/`)
    const asked: string[] = []
    const note = (what: string) => (req: http.IncomingMessage) => { asked.push(`${what} ${req.method} ${new URL(req.url!, mine).pathname}${req.headers.cookie ? ' signed in' : ''}`) }
    (hub.twin as unknown as { server: { httpServer: http.Server } }).server.httpServer.on('request', note('page')).on('upgrade', note('socket'))
    const got = await other.evaluate(async ({ mine, channel }) => {
      const said = async (p: Promise<Response>) => p.then(async (r) => `${r.type} ${r.status} ${(await r.text()).length}`, () => 'refused')
      const body = JSON.stringify({ content: 'from the other hub' })
      const post = `${mine}/client/channels/${channel}/messages`
      return {
        read: await said(fetch(`${mine}/client/state`, { credentials: 'include' })),
        blind: await said(fetch(`${mine}/client/state`, { credentials: 'include', mode: 'no-cors' })),
        write: await said(fetch(post, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body })),
        blindWrite: await said(fetch(post, { method: 'POST', credentials: 'include', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body })),
        socket: await new Promise((r) => { const s = new WebSocket(`${mine.replace('http', 'ws')}/client/events`); s.onopen = () => r('open'); s.onerror = () => r('refused') }),
        frame: await new Promise((r) => { const f = document.createElement('iframe'); f.src = mine; f.onload = () => { try { r(f.contentWindow!.length === 0 && f.contentDocument === null ? 'nothing to see' : 'seen') } catch { r('nothing to see') } }; document.body.append(f) }),
      }
    }, { mine, channel })
    // Asked blind, a page learns that something answered: no status, no word of it.
    expect(got).toEqual({ read: 'refused', blind: 'opaque 0 0', write: 'refused', blindWrite: 'opaque 0 0', socket: 'refused', frame: 'nothing to see' })
    // It was the hub that refused: each of them came to it, and none as him.
    for (const one of ['page GET /client/state', `page POST /client/channels/${channel}/messages`, 'socket GET /client/events', 'page GET /']) expect(asked).toContain(one)
    expect(asked.filter((one) => one.endsWith('signed in'))).toEqual([])
    // The frame holds the browser's own refusal, never his chats.
    expect(other.frames().map((f) => f.url())).not.toContain(`${mine}/`)
    const messages = await own.evaluate(async (id) => (await (await fetch(`/client/channels/${id}/messages`)).json()).messages.map((m: any) => m.content), channel)
    expect(messages).not.toContain('from the other hub')
  } finally {
    await browser.close()
    friend.close()
    await t.cleanup()
  }
}, 60_000)
