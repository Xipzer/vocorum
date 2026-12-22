// A flick is a flick on everything a finger throws on the phone. His median one is 101 px in 79 ms,
// short of the distance that puts a sheet away by itself, so its speed decides; and a finger rolls as
// it leaves the glass, so its last move goes nowhere. Each surface read that last move alone: a
// flicked sheet, drawer or picture stayed where it was, and only some flicks counted. (The pages'
// own swipes were cured of it for item 40b.) As the app on a phone, in both engines.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { FLICK, settle, stroke } from './touch-kit.ts'

let f: Fold
let pictures = ''
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
const PHOTOS = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const all = Array.from({ length: 40 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1765500000000 - i * 600000, name: 'IMG_' + i + '.jpg' }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => cmd === 'photos_status' ? 'granted' : cmd === 'photos_recent' ? all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit) : base(cmd, args)
})()`
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const ch = await f.demo.kimaki.guild.channels.create({ name: 'flicks', parent: f.demo.kimaki.parentId })
  await ch.send('A note to hold.')
  await ch.send({ content: 'Two pictures', files: [{ attachment: icon, name: 'one.png' }, { attachment: icon, name: 'two.png' }] })
  pictures = ch.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const centre = async (p: Page, selector: string) => {
  const b = (await p.locator(selector).locator('visible=true').first().boundingBox())!
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
}
// Its grabber, or the head it is drawn by.
const handle = async (p: Page, sheet: string) => {
  const b = (await p.locator(sheet).locator('visible=true').first().boundingBox())!
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + 12) }
}
const list = async (p: Page) => {
  await p.locator('.chat-header .menu').tap()
  await p.locator('.sidebar.open').waitFor()
  await settle(p)
}
const hold = async (p: Page) => {
  const at = await centre(p, '.message:has-text("A note to hold") .markdown')
  await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })), at)
  await p.locator('.sheet-layer.phone .sheet').waitFor()
}

type Case = { name: string; open: (p: Page) => Promise<unknown>; from: (p: Page) => Promise<{ x: number; y: number }>; way: 'up' | 'down' | 'left' | 'right'; moves?: typeof FLICK; done: (p: Page) => Promise<boolean> }
const gone = (selector: string) => async (p: Page) => !(await p.locator(selector).locator('visible=true').count())
const messageSheet = { open: hold, from: (p: Page) => handle(p, '.sheet-layer .sheet'), way: 'down' as const, done: gone('.sheet-layer') }
const CASES: Case[] = [
  { name: "a message's sheet", ...messageSheet },
  { name: "a message's sheet, by two moves in the same ms", ...messageSheet, moves: [...FLICK.slice(0, 9), [101, 71]] },
  { name: "a message's sheet, by a finger that rested on it first", ...messageSheet, moves: FLICK.map(([d, t]) => [d, t + 400] as const) },
  { name: 'his profile', open: async (p) => { await list(p); await p.locator('.sidebar .user-panel-me').tap(); await p.locator('.sheet.self-sheet').waitFor() }, from: (p) => handle(p, '.sheet.self-sheet'), way: 'down', done: gone('.sheet-layer') },
  { name: 'the Inbox', open: async (p) => { await list(p); await p.locator('.sidebar .user-panel .inbox-button').tap(); await p.locator('.side-panel').waitFor() }, from: (p) => handle(p, '.side-panel'), way: 'down', done: gone('.side-panel') },
  { name: 'Settings', open: async (p) => { await list(p); await p.evaluate(() => (document.querySelector('.sidebar .user-panel-me') as HTMLElement).click()); await p.locator('.sheet.self-sheet').getByRole('button', { name: /^Settings/ }).first().tap(); await p.locator('.settings-layer').waitFor() }, from: async () => ({ x: 195, y: 90 }), way: 'down', done: gone('.settings-layer') },
  { name: "a Settings section, back to the list", open: async (p) => { await list(p); await p.evaluate(() => (document.querySelector('.sidebar .user-panel-me') as HTMLElement).click()); await p.locator('.sheet.self-sheet').getByRole('button', { name: /^Settings/ }).first().tap(); await p.locator('.settings-phone-list button').nth(1).tap(); await p.locator('.settings-push.page').waitFor() }, from: async () => ({ x: 8, y: 420 }), way: 'right', done: gone('.settings-push.page') },
  { name: 'the + drawer, up to full height', open: async (p) => { await p.locator('.composer .icon-button.attach').tap(); await p.locator('.attach-tile img').first().waitFor() }, from: (p) => centre(p, '.attach-grab'), way: 'up', done: async (p) => (await p.locator('.attach-sheet').getAttribute('data-height')) === 'full' },
  { name: 'a picture, away', open: async (p) => { await p.locator('.message:has-text("Two pictures") img').first().tap(); await p.locator('.lightbox').waitFor() }, from: async () => ({ x: 195, y: 420 }), way: 'up', done: gone('.lightbox') },
  { name: 'a picture, on to the next', open: async (p) => { await p.locator('.message:has-text("Two pictures") img').first().tap(); await p.locator('.lightbox').waitFor() }, from: async () => ({ x: 195, y: 420 }), way: 'left', moves: FLICK.map(([d, t]) => [Math.round(d * 0.6), t] as const), done: async (p) => /two\.png/.test(await p.locator('.lightbox').evaluate((el) => el.outerHTML.replace(/<img[^>]*viewer-neighbour[^>]*>/g, '').match(/one\.png|two\.png/)?.[0] ?? '')) },
]

for (const c of CASES)
  test.skipIf(!behaviour)(`as the app on a phone, a flick takes ${c.name}`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick'] })
    try {
      await p.addInitScript(PHOTOS)
      await p.context().route('**/app/photos/thumb/**', (r) => r.fulfill({ contentType: 'image/png', body: icon }))
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${pictures}`)
      await p.locator('.message:has-text("Two pictures") img').first().waitFor()
      await c.open(p)
      await settle(p)
      expect(await c.done(p), 'not there yet').toBe(false)
      await stroke(p, await c.from(p), c.way, c.moves ?? FLICK)
      await p.waitForTimeout(700)
      await settle(p)
      expect(await c.done(p), 'the flick was taken').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('as the app on a phone, a slow short pull that stops leaves the sheet, busy page or not', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${pictures}`)
    await p.locator('.message:has-text("A note to hold") .markdown').waitFor()
    await hold(p)
    await settle(p)
    const from = await handle(p, '.sheet-layer .sheet')
    for (const moves of [
      Array.from({ length: 20 }, (_, i) => [4 * (i + 1), 16 * (i + 1)] as const),
      // The same pull handed to the page as one late move, and one more on its heels.
      [[76, 304], [80, 307]] as const,
    ]) {
      await stroke(p, from, 'down', moves)
      await p.waitForTimeout(500)
      await settle(p)
      expect(await p.locator('.sheet-layer .sheet').count(), JSON.stringify(moves.at(-1))).toBe(1)
      expect((await handle(p, '.sheet-layer .sheet')).y).toBe(from.y)
    }
  } finally { await p.context().close() }
}, 60_000)
