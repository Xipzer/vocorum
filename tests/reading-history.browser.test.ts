import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { behaviour, engine, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold, channel: string
const rows: string[] = []
const draft = 'Do not send this\n  keep the spacing'
const rename = 'release_2026_02_final_with_all_the_original_underscores_in_place'
const graphic = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><circle cx="80" cy="80" r="73" fill="#489f86"/></svg>'
const sticker = 'OriginalSticker'
const lost = 'RetiredButStillReadableByName'
const capture = process.env['READING_PAIRS']
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Reading history' })
  channel = t.id
  for (let i = 0; i < 5; i++) rows.push((await t.send(`Message ${i}`)).id)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const sizes: Size[] = capture ? ['desktop', 'phone', { width: 834, height: 1194 }] : ['phone']
for (const theme of capture ? ['vocorum', 'dark'] : ['vocorum']) for (const size of sizes) {
  test.skipIf(!behaviour)(`mixed system rows, named media and selection survive edits: ${theme} ${typeof size === 'string' ? size : 'tablet'}`, async () => {
    const p = await f.page(size, { theme }, { ios: size !== 'desktop', touch: size !== 'desktop' })
    const errors: string[] = []
    p.on('pageerror', error => errors.push(error.name))
    let original!: object, frame: ((d: object) => void) | undefined
    const changes = [
      { type: 7, content: '', timestamp: '2026-10-08T12:00:00.000Z' },
      { type: 4, content: rename },
      { type: 6, content: '', message_reference: { message_id: rows[1], channel_id: channel } },
      { content: '> **Reading _inside_ a quote** <:leaf:101> <:gone:102>\n> `>5` stays literal', sticker_items: [
        { id: '7001', format_type: 1, name: sticker }, { id: '7002', format_type: 4, name: lost }, { id: '7003', format_type: 3, name: 'Motion' },
      ] },
      { content: '>5\n>>\n>\tplain\n> first quote\n>\n> second quote\n>x\n>>> last paragraph' },
    ]
    if (engine === 'webkit') await p.routeWebSocket('**/client/events', ws => {
      // Nothing is heard on a line before its greeting.
      setTimeout(() => ws.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} })), 50)
      frame = d => ws.send(JSON.stringify({ t: 'MESSAGE_UPDATE', d }))
    })
    await p.route(`**/client/channels/${channel}/messages?*`, async r => {
      const json = await (await r.fetch()).json()
      for (const m of json.messages) {
        const i = rows.indexOf(m.id)
        if (i >= 0) Object.assign(m, changes[i])
        if (i === 3) original = m
      }
      await r.fulfill({ json })
    })
    await p.route('**/client/emojis/*', r => r.request().url().endsWith('101') ? r.fulfill({ contentType: 'image/svg+xml', body: graphic }) : r.fulfill({ status: 404 }))
    await p.route('**/stickers/**', r => r.request().url().includes('/7001.') ? r.fulfill({ contentType: 'image/svg+xml', body: graphic }) : r.fulfill({ status: 404 }))
    await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => { document.documentElement.dataset.copied = s } } }))
    const shot = async (name: string, values: object = {}) => {
      if (!capture) return
      const at = path.join(capture, `${name}-${theme}-${p.viewportSize()!.width}-${engine}`)
      await p.screenshot({ path: `${at}.png` })
      fs.writeFileSync(`${at}.json`, JSON.stringify(values))
    }
    try {
      await f.go(p, `#/c/${channel}`)
      const box = p.locator('.composer textarea').first()
      await box.fill(draft); await box.blur()
      const msg = (i: number) => p.locator(`#m-${rows[i]}`)
      const events = p.locator('.chat-history .message.system')
      await events.nth(2).waitFor()
      await events.first().scrollIntoViewIfNeeded()
      const info = await events.evaluateAll(els => els.map(el => {
        const line = el.querySelector('span.clip, .system-rename') ?? el
        return { id: el.id, text: line.textContent, clipped: line.scrollWidth > line.clientWidth + 1 }
      }))
      await shot('events', info)
      expect.soft(info.map(x => x.id)).toEqual(rows.slice(0, 3).map(id => `m-${id}`))
      expect.soft(info[1]?.text).toContain(rename)
      expect.soft(info.some(x => x.clipped)).toBe(false)
      expect(await events.first().innerText()).toContain('Workstation')
      expect(await events.last().getByRole('button', { name: 'a message' }).count()).toBe(1)
      const row = msg(3), stickers = row.locator('.stickers')
      await stickers.scrollIntoViewIfNeeded()
      await expect.poll(() => stickers.locator('img').evaluateAll(xs => xs.filter(x => (x as HTMLImageElement).naturalWidth > 0).length)).toBe(1)
      await expect.poll(() => stickers.locator('.missing').count()).toBe(2)
      await expect.poll(() => row.innerText()).toContain(':gone:')
      expect(await row.locator('blockquote strong').innerText()).toContain('Reading')
      expect(await row.locator('blockquote code').innerText()).toBe('>5')
      const bounds = await stickers.evaluate(el => [...el.children].map(c => {
        const r = c.getBoundingClientRect(), b = el.getBoundingClientRect()
        return { x: r.x, w: r.width, inRow: r.left >= b.left - 1 && r.right <= b.right + 1 && c.scrollWidth <= c.clientWidth + 1 }
      }))
      await shot('stickers', bounds)
      expect.soft(bounds.every(b => b.inRow)).toBe(true)
      for (const name of [sticker, lost, 'Motion']) expect.soft(await stickers.getByRole('img', { name, exact: true }).count()).toBe(1)
      const selection = await row.evaluate(el => {
        const s = getSelection()!, r = document.createRange()
        r.setStartBefore(el.querySelector('blockquote')!); r.setEndAfter(el.querySelector('.stickers')!)
        s.removeAllRanges(); s.addRange(r)
        const data = new DataTransfer()
        document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true }))
        return { text: data.getData('text/plain'), hasStickerURL: data.getData('text/html').includes('/stickers/') }
      })
      expect.soft(selection.text).toContain('Reading inside a quote :leaf: :gone:')
      expect.soft(selection.text).toContain(`${sticker} ${lost} Motion`)
      expect.soft(selection.hasStickerURL).toBe(false)
      if (size === 'desktop') {
        await row.locator('blockquote strong').click({ button: 'right' })
        await p.getByRole('menuitem', { name: 'Copy Selection' }).click()
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset.copied)).toBe(selection.text)
      }
      await p.evaluate(() => getSelection()?.removeAllRanges())
      if (size !== 'desktop' && engine === 'chromium') {
        const cdp = await p.context().newCDPSession(p)
        for (const item of [stickers.locator('img'), row.locator('img[alt=":leaf:"]')]) {
          await item.scrollIntoViewIfNeeded()
          const r = (await item.boundingBox())!
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
          await p.locator('.sheet-item').filter({ hasText: 'Reply' }).first().waitFor()
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await p.keyboard.press('Escape'); await p.locator('.sheet-layer').waitFor({ state: 'detached' })
        }
        await cdp.detach()
      }
      // The changes below stand on the line alone: they come once it is up, and all that is asked for after its greeting is in.
      await expect.poll(() => p.evaluate(() => performance.getEntriesByType('resource').filter((r) => performance.now() - r.startTime < 1500).length), { timeout: 20_000 }).toBe(0)
      const edited = { ...original, content: 'Updated <:leaf:101>', sticker_items: [{ id: '7001', name: 'Updated', format_type: 1 }] }
      if (frame) frame(edited)
      else { f.hub.events.send('MESSAGE_UPDATE', edited, { channelId: channel }); await f.hub.events.flush() }
      await stickers.getByRole('img', { name: 'Updated' }).waitFor()
      expect(await stickers.locator('.missing').count()).toBe(0)
      expect(await msg(4).locator('blockquote').allTextContents()).toEqual(['first quote\n\nsecond quote', 'last paragraph'])
      const words = 'Measured value >5, compare again. '.repeat(520)
      const long = { ...original, content: `>>> **First** ${words}\n\nLast \`>>\``, sticker_items: [] }
      if (frame) frame(long)
      else { f.hub.events.send('MESSAGE_UPDATE', long, { channelId: channel }); await f.hub.events.flush() }
      await row.locator('blockquote strong').filter({ hasText: 'First' }).waitFor({ state: 'attached' })
      expect(await row.locator('blockquote').textContent()).toBe(`First ${words}\n\nLast >>`)
      expect(await p.evaluate(() => new Promise<boolean>(resolve => requestAnimationFrame(() => resolve(true))))).toBe(true)
      expect(await box.inputValue()).toBe(draft)
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  }, 35_000)
}
