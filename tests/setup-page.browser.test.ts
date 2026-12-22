// The hub's Set up this device page: its tick shows by itself once the device trusts the hub, when he
// comes back from the system's settings, and never a broken picture before that.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { enrolPage, TICKS_CSP } from '../src/private-listener.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let server: http.Server
let origin = ''
let trusted = false
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  server = http.createServer((req, res) => {
    if (!req.url!.startsWith('/setup/ok.svg')) {
      return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src ${origin}; script-src ${TICKS_CSP}` })
        .end(enrolPage({ appUrl: origin, fingerprint: 'AB:CD', hostsLine: '10.0.0.5 studio.home.arpa', code: null }))
    }
    // Before the certificate is trusted the connection itself fails.
    if (!trusted) return void req.socket.destroy()
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="10" fill="green"/></svg>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 120_000)
afterAll(async () => { server?.close(); await f?.stop() })

test.skipIf(!behaviour)('the tick comes by itself once the device trusts the hub', async () => {
  const p = await f.page('phone')
  try {
    await p.goto(origin)
    const tick = p.locator('.ok').first()
    const shown = () => tick.evaluate((i: HTMLImageElement) => [getComputedStyle(i).visibility, i.naturalWidth > 0])
    await expect.poll(shown).toEqual(['hidden', false])
    trusted = true
    await expect.poll(shown, { timeout: 5_000 }).toEqual(['visible', true])
  } finally { await p.context().close() }
}, 30_000)
