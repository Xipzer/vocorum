// "Lock Vocorum" (web/src/AppLock.tsx): the row shows what the app keeps and with what this device asks, gives
// the choice to the app, and shows what the app answers: a refused check leaves the choice as it was. The
// lock itself is the app's (lock.rs, Lock.swift); a browser and an older app have no row.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

const shell = (by: string | null) => `(() => {
  globalThis.__name = (f) => f
  const callbacks = new Map(); let next = 1, minutes = null
  window.asked = []
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      const by = ${JSON.stringify(by)}
      if (cmd === 'lock_state') return { minutes, by }
      if (cmd === 'lock_set') { window.asked.push(args.minutes); if (window.refuse) throw 'Not confirmed.'; minutes = args.minutes; return { minutes, by } }
      if (cmd === 'lock_look') (window.looks ??= []).push(args.ground + ' ' + args.ink)
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
      }
      return null
    },
  }
})()`

async function open(features: string[], by: string | null = 'Touch ID or your password', shape: Parameters<Browser['newContext']>[0] = { viewport: { width: 1200, height: 800 } }): Promise<Page> {
  const context = await browser.newContext({ colorScheme: 'dark', ...shape, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(shell(by))
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.96', platform: 'macos', paired: true, signedOut: false, origin: owner.origin, device: 'laptop', pendingLink: null, features } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${general}`)
  if (shape?.isMobile) {
    await page.getByRole('button', { name: 'Channels' }).first().click()
    await page.locator('.user-panel').click({ position: { x: 24, y: 24 } })
    await page.getByRole('button', { name: 'Settings' }).filter({ visible: true }).last().click()
  } else {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'User Settings' }).click()
  }
  await page.getByRole('button', { name: 'Privacy', exact: true }).click()
  await page.getByText('Show my status', { exact: true }).waitFor()
  return page
}

test.skipIf(!ready)('the time goes to the app, and a refused check leaves the choice as it was', async () => {
  const page = await open(['app-lock'])
  const time = page.getByRole('combobox', { name: 'Lock Vocorum' })
  await page.getByText('Asks for Touch ID or your password when you come back', { exact: false }).waitFor()
  expect(await time.inputValue()).toBe('')
  await time.selectOption({ label: 'After 5 minutes' })
  await expect.poll(() => time.inputValue()).toBe('5')
  await page.evaluate(() => { (window as unknown as { refuse: boolean }).refuse = true })
  await time.selectOption({ label: 'Off' })
  await page.getByText('Not confirmed.').waitFor()
  expect(await time.inputValue()).toBe('5')
  expect(await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([5, null])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a device with nothing to ask for is told so, and an app that cannot lock has no row', async () => {
  const none = await open(['app-lock'], null)
  await none.getByText('Set up a passcode or Windows Hello on this device first.').waitFor()
  expect(await none.getByRole('combobox', { name: 'Lock Vocorum' }).isDisabled()).toBe(true)
  await none.context().close()
  const old = await open([])
  expect(await old.getByText('Lock Vocorum').count()).toBe(0)
  await old.context().close()
}, 60_000)

test.skipIf(!ready)('the cover gets the look on screen, and a playing video stops when it goes up', async () => {
  const page = await open(['app-lock'])
  const looks = () => page.evaluate(() => (window as unknown as { looks: string[] }).looks)
  expect(await looks()).toEqual([expect.stringMatching(/^#[0-9a-f]{6} #[0-9a-f]{6}$/)])
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light' })
  await expect.poll(async () => (await looks()).length).toBe(2)
  expect((await looks())[1]).not.toBe((await looks())[0])
  // A call's sound comes from a stream (voice.ts): it goes on.
  const paused = await page.evaluate(() => {
    const made = [document.createElement('video'), document.createElement('audio')]
    made[1]!.srcObject = new MediaStream()
    const paused = made.map((el) => { const seen = { paused: false }; el.pause = () => { seen.paused = true }; document.body.append(el); return seen })
    window.dispatchEvent(new Event('vocorum:locked'))
    return paused.map((p) => p.paused)
  })
  expect(paused).toEqual([true, false])
  await page.context().close()
}, 60_000)
