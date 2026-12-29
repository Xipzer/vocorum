// An open page takes away the alert of a chat that is deleted or taken from him, and leaves that of one he was only just let
// into, which its lists do not have yet. A real hub and page; the app's side, which holds the alerts, is a stand-in.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { AccessNews } from '../src/access-news.ts'
import { Hub } from '../src/hub.ts'
import { memberDevice, startTestHub, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

const shell = `(() => {
  globalThis.__name = (f) => f
  const callbacks = new Map(); let next = 1
  window.there = []; window.looks = 0
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'alerts_there') { window.looks++; return window.there.slice() }
      if (cmd === 'alerts_over') window.there = window.there.filter((alert) => !args.ids.includes(alert.id))
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
      }
      return null
    },
  }
})()`

test.skipIf(!ready)('the alert of a deleted chat goes, then that of one taken from him; one he was let into a moment ago keeps its own', async () => {
  const { twin, access, events } = t.hub, { userId, device } = await memberDevice(t.hub, 'sam')
  const general = (await device.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id as string
  const [deleted, taken, given] = ['9001', '9002', '9003']
  for (const id of [deleted, taken, given]) await twin.prisma.channel.create({ data: { id, guildId: t.config.guildId, type: id === deleted ? 11 : 12, name: `chat ${id}`, parentId: general } })
  await twin.prisma.threadMember.create({ data: { channelId: taken, userId } })
  access.invalidate()
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': device.tailscaleLogin }, serviceWorkers: 'block' })
  const k = device.cookie!.indexOf('='); await context.addCookies([{ name: device.cookie!.slice(0, k), value: device.cookie!.slice(k + 1), url: device.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(shell)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.112', platform: 'macos', paired: true, signedOut: false, origin: device.origin, device: 'laptop', pendingLink: null, features: ['alerts', 'alerts-over'] } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  const asked: string[] = []
  page.on('response', (r) => { const id = /\/client\/channels\/(900\d)$/.exec(r.url())?.[1]; if (id) asked.push(`${id} ${r.status()}`) })
  await visit(page, `${device.origin}/#/c/${general}`)
  await page.locator('.composer').first().waitFor()
  const alert = (id: string) => ({ id: `alert-${id}`, tag: id, channel_id: id, message_id: '9100', kind: 'mention' })
  const comes = (ids: string[]) => page.evaluate((more) => { const w = window as unknown as { there: object[] }; w.there.push(...more); dispatchEvent(new Event('vocorum:alert')) }, ids.map(alert))
  const there = () => page.evaluate(() => (window as unknown as { there: Array<{ tag: string }> }).there.map((one) => one.tag))

  await comes([deleted, taken])
  // The page looks at them once it has read all its lists, which it does again as its line comes up. Let into the chat before
  // that, he would have it in those lists.
  await expect.poll(() => page.evaluate(() => (window as unknown as { looks: number }).looks)).toBeGreaterThan(0)
  // Let into this one, with the alert there before the page hears of it.
  const late = vi.spyOn((events as unknown as { accessNews: AccessNews }).accessNews, 'changed').mockImplementation(() => {})
  await twin.prisma.threadMember.create({ data: { channelId: given, userId } })
  access.invalidate()
  await comes([given])
  await expect.poll(() => asked).toEqual([`${given} 200`])
  late.mockRestore()

  await twin.simulateChannelDelete({ channelId: deleted })
  await expect.poll(there).toEqual([taken, given])
  await twin.prisma.threadMember.delete({ where: { channelId_userId: { channelId: taken, userId } } })
  access.invalidate()
  await expect.poll(there).toEqual([given])

  // One that names no message, of a chat with nothing in it to read: over as he goes there.
  await page.evaluate((id) => { const w = window as unknown as { there: object[] }; w.there.unshift({ id: 'met', tag: 'met', channel_id: id, message_id: null, kind: 'mention' }); dispatchEvent(new Event('vocorum:alert')) }, given)
  const looks = () => page.evaluate(() => (window as unknown as { looks: number }).looks), before = await looks()
  await expect.poll(looks).toBeGreaterThan(before)
  expect(await there()).toEqual(['met', given])
  await page.evaluate((id) => { location.hash = `#/c/${id}` }, given)
  await expect.poll(there).toEqual([given])
  await context.close()
}, 60_000)
