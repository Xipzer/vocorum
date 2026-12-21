import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const shots = process.env['UPLOAD_TARGETS']
const draft = 'Keep the caption\n  and its spaces'
const file = { name: 'Archive notes revision with unread figures and corrections.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') }
const picture = async (colour: string) => ({ name: 'same.png', mimeType: 'image/png', buffer: await sharp({ create: { width: 48, height: 48, channels: 3, background: colour } }).png().toBuffer() })
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const settle = (p: Page) => p.evaluate(async () => {
  await document.fonts.ready
  await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
})
const geometry = (thumb: Locator) => thumb.evaluate(el => {
  const measure = (selector: string) => {
    const b = el.querySelector<HTMLElement>(selector)!, r = b.getBoundingClientRect()
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2
    const hit = (x: number, y: number) => Number(b.contains(document.elementFromPoint(x, y)))
    return { x: r.x, y: r.y, w: r.width, h: r.height, inset: getComputedStyle(b, '::before').inset,
      hits: [hit(cx, cy), hit(cx - 21, cy), hit(cx + 21, cy), hit(cx, cy - 21), hit(cx, cy + 21)].join('') }
  }
  return { remove: measure('.upload-thumb-remove'), open: measure('.upload-thumb-open'),
    disc: el.querySelector('.upload-thumb-remove svg')!.getBoundingClientRect().width }
})

for (const theme of ['vocorum', 'dark']) for (const width of [320, 390]) {
  const label = `${theme} ${width}`
  async function scene() {
    const p = await f.page({ width, height: width === 320 ? 568 : 812 }, { theme, chatFont: '24' }, { ios: true, touch: true })
    if (engine === 'webkit') await pairedEvents(f, p)
    const input = p.locator('.composer > input[type=file]').first(), box = p.locator('.composer textarea').first()
    const thumbs = p.locator('.upload-thumb:not(.leaving)'), sheet = p.locator('.sheet-layer .sheet')
    const calls: Buffer[] = [], sends: string[][] = [], errors: string[] = []
    const hold = Promise.withResolvers<void>()
    p.on('pageerror', e => errors.push(e.message))
    await p.route('**/client/channels/*/messages', r => {
      if (r.request().method() !== 'POST') return r.continue()
      sends.push(r.request().postDataJSON().attachmentIds)
      return r.fulfill({ status: 409, json: { error: 'Stopped in fixture' } })
    })
    const open = async (answer: (n: number, data: Buffer) => number | Promise<number>) => {
      await p.route('**/client/uploads', async r => {
        const data = r.request().postDataBuffer()!, n = calls.push(data)
        const status = await answer(n, data)
        await r.fulfill({ status, json: status === 200 ? { id: String(800 + n), filename: decodeURIComponent(r.request().headers()['x-filename']!),
          content_type: r.request().headers()['content-type'], size: data.length, url: `/attachments/${800 + n}/fixture` } : { error: 'Stopped in fixture' } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await box.fill(draft); await box.blur()
    }
    const shot = async (stage: string, data: object) => {
      if (!shots) return
      const dest = path.join(shots, `${stage}-${theme}-${width}`)
      await p.screenshot({ path: `${dest}.png`, animations: 'disabled' })
      fs.writeFileSync(`${dest}.json`, JSON.stringify({ ...data, uploads: calls.length, sends, errors }))
    }
    const check = async () => {
      expect(await box.inputValue()).toBe(draft)
      expect(sends).toEqual([])
      expect(errors).toEqual([])
    }
    const close = async () => { hold.resolve(); await p.context().close() }
    return { p, input, thumbs, sheet, calls, sends, hold, open, check, shot, close }
  }

  for (const kind of ['file', 'image']) test.skipIf(!behaviour)(`failed ${kind} has independent retry and remove targets, ${label}`, async () => {
    const s = await scene()
    try {
      const source = kind === 'file' ? file : await picture('#338080')
      await s.open(n => n === 1 ? 409 : 200)
      await s.input.setInputFiles(source)
      await s.p.locator('.upload-thumb.failed').waitFor(); await settle(s.p)
      const bounds = await geometry(s.thumbs)
      await s.shot(kind, bounds)
      expect.soft(bounds.remove.hits).toBe('11111')
      expect.soft(bounds.open.hits).toBe('11111')
      expect(bounds.disc).toBe(20)
      expect(await s.p.locator('.upload-reasons').innerText()).toContain(source.name)
      await s.thumbs.getByRole('button', { name: `Retry uploading ${source.name}` }).tap()
      const options = s.thumbs.getByRole('button', { name: `${source.name}: attachment options` })
      await s.p.locator('.upload-thumb:not(.busy):not(.failed)').waitFor()
      expect(s.calls.map(b => b.equals(source.buffer))).toEqual([true, true])
      expect(await s.sheet.count()).toBe(0)
      await options.tap(); await s.sheet.waitFor()
      await s.shot(`${kind}-options`, { name: source.name })
      expect(await s.sheet.getByText('Remove file', { exact: true }).count()).toBe(1)
      await s.p.keyboard.press('Escape'); await s.sheet.waitFor({ state: 'detached' })
      await s.thumbs.locator('.upload-thumb-remove').tap()
      await s.thumbs.waitFor({ state: 'detached' }); await s.check()
    } finally { await s.close() }
  })

  for (const status of [200, 409]) test.skipIf(!behaviour)(`a late ${status} retry cannot take the next same-name image, ${label}`, async () => {
    const s = await scene()
    try {
      const a = await picture('#3766ac'), b = await picture('#bd6042')
      await s.open(async (n, data) => {
        if (data.equals(b.buffer)) return 200
        if (n === 1) return 409
        await s.hold.promise; return status
      })
      await s.input.setInputFiles(a); await s.p.locator('.upload-thumb.failed').waitFor()
      await s.input.setInputFiles(b); await s.p.locator('.upload-thumb:not(.failed):not(.busy)').waitFor()
      const first = s.thumbs.first(), next = s.thumbs.last()
      const key = await next.getAttribute('data-key'), url = await next.locator('img').getAttribute('src')
      expect(await first.getAttribute('data-key')).not.toBe(key)
      await first.locator('.upload-thumb-open').tap()
      await expect.poll(() => s.calls.length).toBe(3)
      // Its upload ends with it; what the hub still says to that one is nobody's.
      const ended = s.p.waitForEvent('requestfailed', r => r.url().endsWith('/client/uploads'))
      await first.locator('.upload-thumb-remove').tap(); await ended
      await expect.poll(() => s.thumbs.count()).toBe(1)
      await next.locator('.upload-thumb-open').tap(); await s.sheet.waitFor()
      s.hold.resolve(); await settle(s.p)
      expect(await s.sheet.locator('.sheet-preview img').getAttribute('src')).toBe(url)
      await s.shot(`late-${status}`, { originalRetry: s.calls[2]?.equals(a.buffer), nextUpload: s.calls[1]?.equals(b.buffer) })
      await s.p.keyboard.press('Escape'); await s.sheet.waitFor({ state: 'detached' })
      expect(await s.thumbs.getAttribute('data-key')).toBe(key)
      expect(await s.p.locator('.upload-thumb.failed, .upload-reasons').count()).toBe(0)
      expect(s.calls.map(data => data.equals(a.buffer) ? 'first' : data.equals(b.buffer) ? 'second' : 'other')).toEqual(['first', 'second', 'first'])
      await s.check()
      await s.p.locator('.composer .send').tap()
      await expect.poll(() => s.sends).toEqual([['802']])
    } finally { await s.close() }
  })

  for (const change of ['action', 'replacement', 'shift', 'completion']) test.skipIf(!behaviour || engine !== 'chromium')(`a held touch cannot retarget after ${change}, ${label}`, async () => {
    const s = await scene()
    try {
      const a = await picture('#3766ac'), b = await picture('#bd6042')
      const shift = change === 'shift'
      const preview = change === 'action' || change === 'completion'
      await s.open(async n => {
        if (preview && n === 1) await s.hold.promise
        return shift || change === 'completion' ? 200 : 409
      })
      await s.input.setInputFiles(a)
      await expect.poll(() => s.calls.length).toBe(1)
      if (change === 'replacement') {
        await s.p.locator('.upload-thumb.failed').waitFor()
        await s.input.setInputFiles(b)
        await expect.poll(() => s.p.locator('.upload-thumb.failed').count()).toBe(2)
      }
      if (shift) {
        await s.input.setInputFiles([b, await picture('#887641')])
        await expect.poll(() => s.p.locator('.upload-thumb:not(.busy)').count()).toBe(3)
      }
      const key = await s.thumbs.last().getAttribute('data-key')
      const button = s.thumbs.nth(shift ? 1 : 0).locator(preview ? '.upload-thumb-open' : '.upload-thumb-remove')
      const c = await s.p.context().newCDPSession(s.p)
      await button.tap({ trial: true })
      const r = (await button.boundingBox())!
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
      if (preview) s.hold.resolve()
      else await s.thumbs.first().locator('.upload-thumb-remove').evaluate((el: HTMLElement) => el.click())
      if (change === 'completion') await s.p.locator('.upload-thumb:not(.busy)').waitFor()
      else if (shift) await expect.poll(() => s.thumbs.count()).toBe(2)
      else await expect.poll(() => s.p.locator('.upload-thumb.failed').count()).toBe(1)
      await settle(s.p)
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await settle(s.p)
      if (change === 'completion') {
        await s.sheet.waitFor()
        expect(await s.sheet.locator('.sheet-preview img').getAttribute('src')).toBe(await s.thumbs.locator('img').getAttribute('src'))
      }
      await s.shot(`held-${change}`, { remaining: await s.thumbs.count() })
      if (change === 'completion') { await s.p.keyboard.press('Escape'); await s.sheet.waitFor({ state: 'detached' }) }
      expect(s.calls.length).toBe(shift ? 3 : preview ? 1 : 2)
      expect(await s.thumbs.count()).toBe(shift ? 2 : 1)
      expect(await s.thumbs.last().getAttribute('data-key')).toBe(key)
      expect(await s.sheet.count()).toBe(0)
      await s.thumbs.last().locator('.upload-thumb-remove').tap()
      await expect.poll(() => s.thumbs.count()).toBe(shift ? 1 : 0)
      await s.check()
    } finally { await s.close() }
  })
}
