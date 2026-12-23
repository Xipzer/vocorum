import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const proof = process.env['WHEEL_PAIRS']
const caption = 'Keep the caption and selection'
for (const theme of ['vocorum', 'dark']) for (const width of [390, 1280, 2000]) {
  const small = width === 390
  test.skipIf(!behaviour)(`wheel across selected attachments, ${width} ${theme}`, async () => {
    const p = await f.page({ width, height: 844 }, { theme }, { touch: small, ios: small })
    const errors: string[] = [], uploads: string[] = []
    p.on('pageerror', e => errors.push(e.message))
    await p.route('**/client/uploads', async r => {
      // Named by its header: Playwright's WebKit gives no post data for a Blob body (the browser
      // sends it; the Mac app sends the bytes, api.ts upload), so the bytes cannot name it there.
      const data = r.request().postDataBuffer() ?? Buffer.alloc(0)
      const name = decodeURIComponent(r.request().headers()['x-filename'] ?? '') || 'unknown'
      if (data.length && !ready.find(f => f.name === name)?.buffer.equals(data)) errors.push(`bytes of ${name} changed`)
      uploads.push(name)
      return r.fulfill({ json: { id: String(500 + uploads.length), filename: name, size: data.length, url: '/fixture/' + name } })
    })
    await p.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.fallback()
      errors.push('unexpected send'); return r.fulfill({ status: 409 })
    })
    const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const ready = await Promise.all(Array.from({ length: 10 }, async (_, i) => ({ name: `draft-${i}.png`, mimeType: 'image/png',
      buffer: await sharp({ create: { width: 140, height: 100, channels: 3, background: { r: 15 + i * 18, g: 134, b: 201 - i * 12 } } }).png().toBuffer() })))
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const field = p.locator('.composer textarea').first(), input = p.locator('.composer input[type=file]').first()
      const strip = p.locator(small ? '.upload-row' : '.upload-tiles')
      const left = () => strip.evaluate(el => el.scrollLeft)
      const to = async (x: number) => { await strip.evaluate((el, pos) => el.scrollLeft = pos, x); await frames() }
      const probe = (init: Pick<WheelEventInit, 'deltaX' | 'deltaY' | 'deltaZ' | 'deltaMode' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'cancelable'>) => strip.locator('button').first().evaluate((button, info) => {
        const el = button.closest('ul')!, before = el.scrollLeft
        const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...info })
        button.dispatchEvent(e)
        return { used: e.defaultPrevented, moved: el.scrollLeft - before }
      }, init)
      await field.fill(caption); await input.setInputFiles(ready.slice(0, 1))
      await strip.waitFor()
      expect(await probe({ deltaY: 120 })).toEqual({ used: false, moved: 0 })
      await input.setInputFiles(ready.slice(1))
      await expect.poll(() => uploads.length, { timeout: 2500 }).toBe(10)
      await expect.poll(() => strip.locator('.busy,.upload-progress').count(), { timeout: 2500 }).toBe(0)
      const identity = () => strip.evaluate(ul => [...ul.children].map(el => [el.getAttribute('aria-label'), el.querySelector('img')?.src]))
      const before = await identity()
      expect(before.map(row => row[0])).toEqual(ready.map(f => f.name))
      await field.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(5, 12) })
      await to(0)
      const max = await strip.evaluate(el => el.scrollWidth - el.clientWidth)
      expect(max).toBeGreaterThan(120)
      const pos = (await strip.boundingBox())!
      // A phone has no wheel, and Playwright's mobile WebKit sends none: there the strip's own
      // wheel events (probe) stand for it, and Chromium's finger drag below for the phone.
      const wheel = !(small && engine === 'webkit')
      let forward = 1, reverse = 0
      if (wheel) {
        await p.mouse.move(pos.x + 42, pos.y + pos.height / 2)
        await p.mouse.wheel(0, 96); await frames(); await frames()
        forward = await left()
        await to(120); await p.mouse.wheel(0, -80); await frames(); await frames()
        reverse = await left()
      }
      const save = async (stage: string, values: object) => {
        if (!proof) return
        const key = path.join(proof, `${stage}-${theme}-${width}`)
        await strip.screenshot({ path: `${key}.png` })
        fs.writeFileSync(`${key}.json`, JSON.stringify(values))
      }
      await save('wheel', { max, forward, reverse })
      expect.soft(forward).toBeGreaterThan(0); expect.soft(reverse).toBeLessThan(120)
      expect(await field.evaluate((el: HTMLTextAreaElement) => [el === document.activeElement, el.selectionStart, el.selectionEnd])).toEqual([true, 5, 12])
      await to(0)
      expect(await probe({ deltaY: -70 })).toEqual({ used: false, moved: 0 })
      const line = await probe({ deltaY: 2, deltaMode: 1 })
      expect.soft(line.used && line.moved > 2).toBe(true)
      const page = await probe({ deltaY: 1, deltaMode: 2 })
      expect.soft(page.used && page.moved > 80).toBe(true)
      await to(max - 8)
      expect.soft(await probe({ deltaY: 60 })).toEqual({ used: true, moved: 8 })
      await to(max)
      expect(await probe({ deltaY: 10 })).toEqual({ used: false, moved: 0 })
      await to(0)
      for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { deltaZ: 1 }, { deltaX: 48 }, { cancelable: false }]) {
        expect(await probe({ deltaY: 32, ...extra })).toEqual({ used: false, moved: 0 })
      }
      if (wheel) {
        await p.mouse.wheel(94, 0)
        await expect.poll(left).toBeGreaterThan(0)
      }
      if (small && engine === 'chromium') {
        await to(0)
        const c = await p.context().newCDPSession(p), y = pos.y + pos.height / 2
        await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pos.x + 265, y }] })
        for (let i = 1; i <= 8; i++) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pos.x + 265 - 22 * i, y }] })
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await expect.poll(left).toBeGreaterThan(70)
      }
      await to(0)
      const last = strip.locator('button').last()
      await last.focus(); await frames()
      await expect.poll(left).toBeGreaterThan(0)
      await p.keyboard.press('Shift+Tab')
      expect(await strip.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await save('keyboard', { left: await left(), uploads })
      expect(await identity()).toEqual(before)
      expect(await field.inputValue()).toBe(caption)
      expect(uploads.sort()).toEqual(ready.map(f => f.name))
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  }, 25_000)
}
