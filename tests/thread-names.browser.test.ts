// Thread names that last, in the app: the role line under a thread's name in the channel list, the
// first title as a muted "was:" line in thread info and on hover, and the lifecycle (a routine's
// mark in the list; Live, Routine or Done on the Threads cards and in thread info).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, listedThread, pairedDevice, startTestHub, type TestDevice, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
let browser: Browser

async function open(hash: string, phone = false): Promise<Page> {
  const c = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1584, height: 991 }, ...(phone && { hasTouch: true, isMobile: true, deviceScaleFactor: 3 }), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  p.setDefaultTimeout(8000)
  await p.goto(`${owner.origin}/${hash}`)
  await p.locator('.sidebar .channel', { hasText: 'kimaki' }).first().waitFor()
  return p
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

const shots = process.env['SHOTS']
const meta = (thread: string, body: object) => fetch(`${t.hub.localUrl}/hub/threads/${thread}/meta`, { method: 'PUT', headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => { if (!r.ok) throw new Error(`meta ${r.status}`) })

test.skipIf(!ready)('a thread shows its role under its name, what it was called first, and where it is in its life', async () => {
  // One renamed thread with a role, one routine, one left as it started.
  const fixer = demo.thread
  await fixer.setName('Footer Fixer')
  await meta(fixer.id, { role_line: 'Keeps the footer on every turn, short ones too' })
  const watcher = await demo.kimaki.threads.create({ name: 'check the deploys every morning and tell me what broke' })
  await watcher.setName('Deploy Checker')
  await watcher.setName('Deploy Watcher')
  await meta(watcher.id, { role_line: 'Checks the deploys each morning', routine: true })
  const plain = await demo.kimaki.threads.create({ name: 'Quick question about fonts' })

  const p = await open(`#/c/${fixer.id}`)
  const row = (id: string) => p.locator(`.sidebar [data-nav="${id}"]`)
  // The other two are read and idle, so they are behind #kimaki's "N older" (as Discord lists only active or unread threads).
  await listedThread(p, 'Quick question about fonts', { channel: 'kimaki' })
  // The list: the role under the name on one line, the first title on hover, a routine's mark.
  expect(await row(fixer.id).locator('.channel-role').innerText()).toBe('Keeps the footer on every turn, short ones too')
  // The first title in the row's hover card.
  await row(fixer.id).hover()
  await expect.poll(() => p.locator('.thread-peek-was').textContent()).toBe('Was: Fix footer on short turns')
  await p.mouse.move(800, 600)
  await p.locator('.thread-peek').waitFor({ state: 'detached' })
  expect(await row(watcher.id).getByRole('img', { name: 'Routine' }).count()).toBe(1)
  expect(await row(fixer.id).getByRole('img', { name: 'Routine' }).count()).toBe(0)
  // A thread never renamed and with no role is the row it always was.
  expect(await row(plain.id).locator('.channel-role').count()).toBe(0)
  await row(plain.id).hover()
  await p.locator('.thread-peek').waitFor()
  expect(await p.locator('.thread-peek-was').count()).toBe(0)
  await p.mouse.move(800, 600)
  const [tall, short] = [(await row(fixer.id).boundingBox())!, (await row(plain.id).boundingBox())!]
  expect(Math.round(short.height)).toBe(32)
  expect(Math.round(tall.height)).toBe(46)
  // The name and the role start in one column, and neither runs past the row.
  const cols = await row(fixer.id).evaluate((el) => [el.querySelector('.channel-name')!, el.querySelector('.channel-role')!].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] }))
  expect(cols[0]![0]).toBe(cols[1]![0])
  expect(cols[1]![1]).toBeLessThanOrEqual(Math.round(tall.x + tall.width))
  // The header: the role where a channel has its topic, the first title on hover.
  expect(await p.locator('.chat-header .sub-role').innerText()).toBe('Keeps the footer on every turn, short ones too')
  // It follows the title as a channel's topic does (24px on), whole while there is room, and stops before the icons.
  const [titleBox, roleBox, tools] = [(await p.locator('.chat-header .chat-title').boundingBox())!, (await p.locator('.chat-header .chat-sub').boundingBox())!, (await p.locator('.chat-header .chat-actions').boundingBox())!]
  expect(Math.round(roleBox.x - (titleBox.x + titleBox.width))).toBe(24)
  expect(await p.locator('.chat-header .chat-sub').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(roleBox.x + roleBox.width).toBeLessThanOrEqual(tools.x)
  expect(await p.locator('.chat-header .chat-title').getAttribute('title')).toBe('was: Fix footer on short turns')
  if (shots) await p.screenshot({ path: `${shots}/names-desktop-list.png` })

  // The Threads cards carry the role and the lifecycle.
  await p.goto(`${owner.origin}/#/c/${demo.kimaki.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'Threads' }).click()
  const card = (id: string) => p.locator(`.panel-thread[data-thread="${id}"]`)
  await card(watcher.id).waitFor()
  expect(await card(watcher.id).locator('.life').innerText()).toMatch(/^routine$/i)
  expect(await card(watcher.id).locator('.thread-role').innerText()).toBe('Checks the deploys each morning')
  expect(await card(plain.id).locator('.life').count()).toBe(0)
  if (shots) await p.screenshot({ path: `${shots}/names-desktop-threads.png` })
  await p.keyboard.press('Escape')

  // Thread info: the first title under the name, the names in between, and the role, which its starter can change.
  await row(watcher.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Edit thread' }).click()
  const info = p.getByRole('dialog', { name: 'Channel settings' })
  // Renamed twice: the list of earlier names says what it was, so no "was:" line repeats its first row.
  expect(await info.locator('.settings-was').count()).toBe(0)
  expect((await info.locator('.settings-names li span').allInnerTexts())).toEqual(['check the deploys every morning and tell me what broke', 'Deploy Checker'])
  // Dates in the app's short form: a day and a month, no year.
  expect((await info.locator('.settings-names li time').first().innerText())).toMatch(/^(\d{1,2} [A-Z][a-z]{2}|[A-Z][a-z]{2} \d{1,2})$/)
  expect(await info.locator('.settings-facts').innerText()).toContain('Routine')
  if (shots) await p.screenshot({ path: `${shots}/names-desktop-info.png` })
  const role = info.getByRole('textbox', { name: 'Role' })
  expect(await role.inputValue()).toBe('Checks the deploys each morning')
  await role.fill('Watches the deploys and says what broke')
  await info.getByRole('button', { name: 'Save' }).click()
  await p.keyboard.press('Escape')
  await expect.poll(() => row(watcher.id).locator('.channel-role').innerText()).toBe('Watches the deploys and says what broke')
  // Renamed once: the first title is the only earlier name, so it stays as the "was:" line and there is no list.
  await row(fixer.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Edit thread' }).click()
  expect(await info.locator('.settings-was').innerText()).toBe('was: Fix footer on short turns')
  expect(await info.locator('.settings-names').count()).toBe(0)
  await p.keyboard.press('Escape')
  await p.context().close()

  // A phone: the same line under the name.
  const phone = await open(`#/c/${demo.kimaki.id}`, true)
  await phone.getByRole('button', { name: 'Channels' }).first().tap()
  await phone.locator(`.sidebar [data-nav="${fixer.id}"] .channel-role`).waitFor()
  if (shots) await phone.screenshot({ path: `${shots}/names-phone-list.png` })
  await phone.context().close()
}, 90_000)

test.skipIf(!ready)('a thread whose bot says it only reports opens as a feed; his own choice wins over it, and is let go when it says the same', async () => {
  const log = await demo.kimaki.threads.create({ name: 'Treasury' })
  for (const n of [0.8, 1.1, 0.7, 0.9]) await log.send(`Burnt ${n} SOL of tokens`)
  const p = await open(`#/c/${log.id}`)
  const box = p.locator('.footer textarea'), allow = p.getByRole('button', { name: 'Allow replies' })
  await box.waitFor()
  await box.fill('Half a sentence')
  await meta(log.id, { output: true })
  await allow.waitFor()
  expect(await box.count()).toBe(0)
  await p.locator('.run-fold', { hasText: '3 more like this' }).waitFor()
  if (shots) await p.screenshot({ path: `${shots}/feed-desktop.png` })
  const chosen = async () => ((await owner.json('/client/state')) as { output: Record<string, boolean> }).output[log.id]
  await allow.click()
  await box.waitFor()
  // What he was writing as the thread became a feed is still his.
  expect(await box.inputValue()).toBe('Half a sentence')
  await expect.poll(chosen).toBe(false)
  await p.reload()
  await box.waitFor()
  await p.locator(`.sidebar [data-nav="${log.id}"]`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Show as output feed' }).click()
  await allow.waitFor()
  await expect.poll(chosen).toBeUndefined()
  // Its bot takes it back: a chat again.
  await meta(log.id, { output: false })
  await box.waitFor()
  await p.context().close()
  if (shots) {
    await meta(log.id, { output: true })
    const phone = await open('#/channels', true)
    await phone.goto(`${owner.origin}/#/c/${log.id}`)
    await phone.getByRole('button', { name: 'Allow replies' }).waitFor()
    await phone.screenshot({ path: `${shots}/feed-phone.png` })
    await phone.context().close()
  }
}, 60_000)
