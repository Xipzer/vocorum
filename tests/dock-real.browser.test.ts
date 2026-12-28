// The screens of docked chats over the app's own code, between two throwaway hubs: one way through from an empty list to
// an undocked chat, every press on the page. What the stand-in of dock-screens.browser.test.ts says of the app is made up;
// here it is the app that says it. FOLD_SHOTS=after takes pictures on the way. Runs when VOCORUM_DOCK_APP is set.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { App, built } from './dock-app-kit.ts'
import { engine, executablePath, ready, shots, signedContext, stage, webDir, webkitRun } from './fold-kit.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

type TestHub = Awaited<ReturnType<typeof startTestHub>>
const on = ready && Boolean(built)
let browser: Browser
const hubs: TestHub[] = [], apps: App[] = []

beforeAll(async () => {
  if (!on) return
  process.env['VOCORUM_DOCK'] = '1'
  for (let i = 0; i < 2; i++) {
    const t = await startTestHub({ extensions: [] })
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
    await t.hub.start()
    hubs.push(t)
  }
  browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser
}, 90_000)
afterAll(async () => {
  delete process.env['VOCORUM_DOCK']
  if (!on) return
  await browser?.close()
  for (const x of apps) {
    x.close()
    fs.rmSync(x.dir, { recursive: true, force: true })
  }
  for (const t of hubs) await t.cleanup()
})

/** The app's window: the page, with the app's own code behind its dock commands. */
async function appWindow(t: TestHub, name: string) {
  const device = await pairedDevice(t.hub, name)
  const app = new App(device, fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-real-')), name)
  apps.push(app)
  const context = await browser.newContext({ colorScheme: 'dark', reducedMotion: 'reduce', viewport: { width: 1200, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  await signedContext(context, device.cookie!, device.origin)
  let open = false, looking = false
  const refused: unknown[] = []
  await context.exposeFunction('dockApp', async (cmd: string, args: any) => {
    const told = async (what: string, given: Record<string, unknown> = {}) => {
      try {
        return { ok: (await app.do(what, given)) ?? null }
      } catch (e) {
        refused.push([what, (e as Error).message])
        return { no: (e as { told: unknown }).told }
      }
    }
    if (cmd === 'dock_state') return { ok: { open, store: fs.readdirSync(app.dir).length > 0 } }
    if (cmd === 'dock_unlock') {
      const answer = await told('unlock')
      open = answer.ok === 'open'
      return answer
    }
    if (cmd === 'dock_shut') {
      open = false
      const answer = await told('shut')
      app.onNews({ kind: 'shut' })
      return answer
    }
    return told(args.what, args.with)
  })
  await context.addInitScript(`(() => {
    const callbacks = new Map(); let next = 1, news = null, n = 0
    window.dockTell = (m) => news !== null && callbacks.get(news)?.({ index: n++, message: m })
    window.__TAURI_INTERNALS__ = {
      transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
      unregisterCallback: (id) => callbacks.delete(id),
      invoke: async (cmd, args) => {
        if (cmd === 'dock_watch') { news = args.channel.id; return null }
        if (cmd.startsWith('dock_')) { const r = await window.dockApp(cmd, args ?? {}); if ('no' in r) throw r.no; return r.ok }
        if (cmd === 'events_subscribe') {
          const id = args.channel.id; let i = 0
          const ws = new WebSocket('ws://' + location.host + '/client/events')
          ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        }
        if (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update') return false
        return null
      },
    }
  })()`)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.97', platform: 'linux', paired: true, signedOut: false, origin: device.origin, device: name, pendingLink: null, features: ['dock'] } }))
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  app.onNews = (m) => void page.evaluate((m) => (globalThis as any).dockTell?.(m), m).catch(() => {})
  // The app looks by itself while the chats are open (dock.rs, attend).
  const timer = setInterval(() => {
    if (!open || looking) return
    looking = true
    void app.do('sync').catch(() => {}).finally(() => { looking = false })
  }, 300)
  page.on('close', () => clearInterval(timer))
  await visit(page, `${device.origin}/#/channels`)
  await page.getByRole('button', { name: 'Direct messages' }).click()
  await page.evaluate(() => { location.hash = '#/x/docked' })
  const press = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).last().click()
  const menu = async (name: string) => {
    await page.getByRole('button', { name: 'Docked chats menu' }).click()
    await page.getByRole('menuitem', { name }).or(page.getByRole('button', { name, exact: true })).first().click()
  }
  const says = (text: string | RegExp) => page.getByText(text).first().waitFor()
  return { app, page, press, menu, says, refused, device }
}
let n = 0
const shot = async (page: Page, name: string) => {
  if (!stage) return
  fs.mkdirSync(shots, { recursive: true })
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(shots, `real-${String(++n).padStart(2, '0')}-${name}.png`) })
}
const codes = (page: Page) => page.locator('.dock-code b').allInnerTexts()

test.skipIf(!on)('from set-up to undocked, all of it on the page', async () => {
  const [a, b] = [await appWindow(hubs[0]!, 'Home laptop'), await appWindow(hubs[1]!, 'Friend laptop')]
  for (const x of [a, b]) {
    await x.press('Set up')
    await x.says('No docked chat open')
  }
  // The link, taken from the page as he would copy it.
  await a.page.locator('.dock-step').getByRole('button', { name: 'Invite someone' }).click()
  await a.press('Make a link')
  const link = await a.page.locator('.dock-link-field code').innerText()
  await b.page.locator('.dock-step').getByRole('button', { name: 'Open a link' }).click()
  await b.page.getByLabel('The link you were sent').fill(link)
  await shot(b.page, 'accept')
  await b.press('Dock')
  // Only the side that invited may start.
  await b.says(/They press Start/)
  expect(await b.page.getByRole('button', { name: 'Start', exact: true }).count()).toBe(0)
  await a.says('Now compare a code')
  await a.press('Start')
  for (const x of [a, b]) await x.says('Does the other device show the same?')
  expect(await codes(a.page)).toHaveLength(7)
  expect(await codes(a.page)).toEqual(await codes(b.page))
  await shot(a.page, 'code')
  await b.press('They match')
  await b.says('Waiting for the other person')
  await a.press('They match')
  for (const [x, name] of [[a, 'Sam'], [b, 'Alex']] as const) {
    await x.says(/can read this on (Home|Friend) laptop \(Linux\)/)
    await x.page.getByLabel('Their name, for you').fill(name)
    await x.press('Start writing')
    await x.page.getByPlaceholder(`Message ${name}`).waitFor()
  }
  await shot(a.page, 'told')
  const write = async (x: typeof a, name: string, text: string) => {
    await x.page.getByPlaceholder(`Message ${name}`).fill(text)
    await x.page.keyboard.press('Enter')
  }
  await write(a, 'Sam', 'Did the keys arrive?')
  await b.says('Did the keys arrive?')
  await write(b, 'Alex', 'Yes, this morning')
  await a.says('Yes, this morning')
  await expect.poll(() => a.page.getByText('Not delivered yet').count(), { timeout: 20_000 }).toBe(0)
  await shot(a.page, 'chat')
  // Locked, not a word is left; unlocked, all of it is there again.
  await a.menu('Lock Now')
  await a.says('Docked chats are locked')
  expect(await a.page.locator('body').innerText()).not.toMatch(/keys arrive|Sam/)
  await a.press('Unlock')
  await a.says('Did the keys arrive?')

  // A second device of his.
  const c = await appWindow(hubs[0]!, 'Home desktop')
  await a.menu('Your Devices')
  await a.says('set up docked chats on it first')
  expect(await a.page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
  await c.press('Set up')
  await c.says('No docked chat open')
  // Left half-way, on the one that had already said yes: both are free again.
  await a.press('Approve')
  await a.says('Does your other device show the same?')
  await c.menu('Your Devices')
  await c.press('They match')
  await c.says('Now press “They match” there, too')
  await c.press('Cancel')
  await c.says('Not in them')
  await a.press('OK')
  await a.press('Approve')
  await a.says('Does your other device show the same?')
  await c.says('Does your other device show the same?')
  expect(await codes(a.page)).toEqual(await codes(c.page))
  await shot(c.page, 'own-code')
  await c.press('They match')
  await a.press('They match')
  await a.says('Add Home desktop to your docked chats?')
  await a.page.locator('.dock-device, li', { hasText: 'this device' }).filter({ hasText: 'Home laptop' }).first().waitFor()
  await shot(a.page, 'own-add')
  await a.press('Confirm')
  await c.page.locator('.dock-row', { hasText: 'Sam' }).click()
  await c.says('Did the keys arrive?')
  await c.says('You added a device: Home desktop')
  await shot(c.page, 'own-copied')
  await b.says('Alex added a device: Home desktop')
  await expect.poll(() => a.page.getByText('Add Home desktop').count(), { timeout: 20_000 }).toBe(0)
  await shot(a.page, 'own-done')
  // And out again.
  // The press names the device: there is no second question on the page.
  await a.press('Remove')
  await b.says('Alex removed a device: Home desktop')
  await c.says(/This device was taken out by/)
  await shot(c.page, 'taken-out')
  // Its copy is his to delete there.
  await c.press('Delete chat')
  await c.page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect.poll(() => c.page.locator('.dock-row', { hasText: 'Sam' }).count(), { timeout: 20_000 }).toBe(0)

  // Made anew, then undocked by the friend.
  await a.page.locator('.dock-row', { hasText: 'Sam' }).click()
  await a.press('More')
  await a.page.getByText('Make the chat anew').click()
  await a.press('Make anew')
  await a.says('You made the chat anew')
  await shot(a.page, 'anew')
  await write(a, 'Sam', 'after it')
  await b.says('after it')
  // Deleted there, it stays away while the chat goes on.
  expect(await c.page.locator('.dock-row', { hasText: 'Sam' }).count()).toBe(0)
  await b.press('More')
  await b.page.getByText('Undock', { exact: true }).click()
  await b.press('Undock')
  await a.says(/^Undocked\./)
  await a.says(/undocked$/)
  await a.says('after it')
  await shot(a.page, 'undocked')
  await a.press('Delete chat')
  await a.press('Delete')
  await a.says('No docked chat open')
  // A page may ask once more while the chats shut.
  expect([...a.refused, ...b.refused, ...c.refused].filter((r) => String(r) !== 'messages,shut')).toEqual([])
}, 240_000)
