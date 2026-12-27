// A film that waits shows the hub's still of it, and nothing of the film is fetched before he plays it. The page takes the still
// off as the film goes out of sight, as a picture or a page lies over it and as the app is left, so that it holds no memory, and
// puts it back after. What stands there is read from the screen: a player does not say whether it has its still.
import { AttachmentBuilder } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const flat = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer()
/** What is drawn on the film: its red still, or not. */
async function seen(p: Page, film: Locator) {
  const at = (await film.boundingBox())!
  const [r, g] = await sharp(await p.screenshot({ clip: { x: at.x + at.width / 4, y: at.y + at.height / 4, width: 4, height: 4 } })).removeAlpha().raw().toBuffer()
  return r! > 180 && g! < 80 ? 'still' : 'nothing'
}

/** A chat whose first message is a film, its still red; `lost`: as long as it says so, the still does not come. `fetched`: how often the film itself came. */
async function film(touch: boolean, lost = (): boolean => false) {
  const p = touch ? await f.page('phone', {}, { ios: true }) : await f.page('desktop', {}, { windows: true }), hub = await hubGap(f, p, true)
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour film' })
  const sent = await thread.send({ content: 'The harbour', files: [new AttachmentBuilder(Buffer.from('video'), { name: 'harbour.webm' })] })
  await thread.send({ content: 'The pier', files: [new AttachmentBuilder(await flat(320, 180, '#3366cc'), { name: 'pier.jpg' })] })
  for (let i = 0; i < 6; i++) await thread.send(`Tide ${i}\n`.repeat(14))
  const red = await flat(320, 180, '#ff0000')
  await p.route('**/harbour.webm?*poster=1', (r) => (lost() ? r.abort() : r.fulfill({ contentType: 'image/jpeg', headers: { 'cache-control': 'private, max-age=31536000, immutable' }, body: red })))
  let fetched = 0
  // By the hub's answers: as a player gets its address WebKit says a request and an answer without a status, and sends nothing.
  p.on('response', (r) => { if (r.status() && r.url().includes('/harbour.webm') && !r.url().includes('poster=1')) fetched++ })
  await f.go(p, `#/c/${thread.id}`)
  const player = p.locator(`#m-${sent.id} video`)
  await player.waitFor()
  await player.scrollIntoViewIfNeeded()
  return { p, hub, player, fetched: () => fetched }
}

const LEAVES = {
  'the hub restarts': (_: Page, hub: Awaited<ReturnType<typeof hubGap>>) => hub.restart('.nothing-said'),
  'it goes out of sight and comes back': async (p: Page) => {
    const list = p.locator('.messages').first()
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(400)
    await list.evaluate((el) => { el.scrollTop = 0 })
  },
  'the app is left and taken up again': async (p: Page) => {
    for (const state of ['hidden', 'visible']) {
      await p.evaluate((now) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => now })
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => now === 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
      }, state)
      await p.waitForTimeout(400)
    }
  },
  'a picture is opened over it': async (p: Page) => {
    await p.locator('.media-cell img').first().click()
    await p.locator('.lightbox').waitFor()
    await p.waitForTimeout(400)
    await p.keyboard.press('Escape')
    await p.locator('.lightbox').waitFor({ state: 'detached' })
  },
}

for (const touch of [false, true]) {
  const size = touch ? 'phone' : 'computer'
  for (const [what, leave] of Object.entries(LEAVES)) test.skipIf(!behaviour)(`${size}: a film's still stands as ${what}`, async () => {
    const { p, hub, player, fetched } = await film(touch)
    try {
      await waitFor(async () => (await seen(p, player)) === 'still')
      await leave(p, hub)
      await player.scrollIntoViewIfNeeded()
      await p.waitForTimeout(600)
      expect({ seen: await seen(p, player), fetched: fetched() }).toEqual({ seen: 'still', fetched: 0 })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a film's still that did not come as the hub left comes once it is back`, async () => {
    let lost = true
    const { p, hub, player } = await film(touch, () => lost)
    try {
      await p.waitForTimeout(600)
      expect(await seen(p, player)).toBe('nothing')
      lost = false
      await hub.restart('.nothing-said')
      await waitFor(async () => (await seen(p, player)) === 'still')
    } finally { await p.context().close() }
  }, 60_000)
}
