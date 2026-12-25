// The rows of a menu read as one column: where some have an icon, the words of all of them start on
// one line, on a phone, an iPad and a computer.

import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold, type Size } from './fold-kit.ts'
import { allOfIt } from './thread-menu.ts'

let f: Fold
const pins: string[] = []

/** A grey 320 by 200 PNG. */
function picture() {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([head, body, crc])
  }
  const size = Buffer.alloc(13); size.writeUInt32BE(320, 0); size.writeUInt32BE(200, 4); size[8] = 8
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', size), chunk('IDAT', zlib.deflateSync(Buffer.alloc(321 * 200, 90).map((v, i) => (i % 321 ? v : 0)))), chunk('IEND', Buffer.alloc(0))])
}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const name of ['Pinned one', 'Pinned two', 'Pinned three']) {
    const t = await f.demo.website.threads.create({ name })
    await t.send('Initial message')
    pins.push(t.id)
  }
  await f.demo.website.send({ files: [{ attachment: picture(), name: 'wall.png' }] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

/** Each card's rows: its words, where they start, and whether an icon is drawn before them. */
const cards = (p: Page) => p.locator('.sheet-layer .sheet-group').evaluateAll((groups) => groups.map((g) => [...g.querySelectorAll('.sheet-item')].map((row) => {
  const words = row.querySelector('.sheet-item-text')!, range = document.createRange()
  range.selectNodeContents(words)
  return { label: words.firstChild!.textContent!, at: Math.round(range.getBoundingClientRect().left), icon: Boolean(row.querySelector(':scope > svg:first-child > *, :scope > img:first-child')) }
})))

const SIZES: Array<[string, Size, { touch?: boolean }]> = [
  ['a phone', 'phone', {}],
  ['an iPad', { width: 1024, height: 1366 }, { touch: true }],
  ['a computer', 'desktop', {}],
]
for (const [device, size, how] of SIZES) {
  test.skipIf(!behaviour)(`the words of a menu start on one line on ${device}`, async () => {
    const p = await f.page(size, {}, how)
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      for (const id of [...pins].reverse()) expect(await p.evaluate((at) => fetch(`/client/favourites/${at}`, { method: 'PUT' }).then((r) => r.ok), id)).toBe(true)
      const menu = async (selector: string, whole = false) => {
        const at = p.locator(selector).last()
        await at.waitFor({ state: 'attached' })
        await at.evaluate((el) => {
          const b = el.getBoundingClientRect()
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: b.left + 20, clientY: b.top + b.height / 2 }))
        })
        await p.locator('.sheet-layer .sheet-item').first().waitFor()
        if (whole) await allOfIt(p)
        await expect.poll(async () => { const a = await cards(p); await p.waitForTimeout(60); return JSON.stringify(a) === JSON.stringify(await cards(p)) }).toBe(true)
        const all = await cards(p)
        for (const card of all) if (card.some((r) => r.icon)) expect(new Set(card.map((r) => r.at)).size, JSON.stringify(card)).toBe(1)
        await p.keyboard.press('Escape')
        await p.locator('.sheet-layer').waitFor({ state: 'detached' })
        return all.flat()
      }
      expect((await menu('.message .media-cell img')).map((r) => r.label)).toEqual(expect.arrayContaining(['Copy Image', 'Copy Media Link']))
      await menu('.message .markdown')
      if (size === 'phone') await p.locator('.chat-header .menu').click()
      const row = (id: string) => `.sidebar .channel[data-nav="${id}"]`
      await expect.poll(async () => (await menu(row(pins[1]!), true)).filter((r) => r.icon).map((r) => r.label)).toEqual(expect.arrayContaining(['Remove from Favorites', 'Move pin up', 'Move pin down']))
      await menu(row(f.demo.website.id))
      // Rows without an icon too, whatever stands at their end.
      if (size === 'phone') {
        await p.locator('.sidebar .channel').filter({ hasText: 'website' }).first().click()
        await p.locator('.chat-header .chat-title').click()
        await p.getByRole('button', { name: /^(Notifications|Mute)/ }).first().click()
        await p.locator('.sheet-item', { hasText: 'Notification Settings' }).waitFor()
        await expect.poll(async () => new Set((await cards(p)).flat().map((r) => r.at)).size, { timeout: 5000 }).toBe(1)
      }
    } finally { await p.context().close() }
  }, 60_000)
}
