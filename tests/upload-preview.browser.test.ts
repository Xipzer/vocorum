// The pictures of a message sent while they go up are drawn from the files picked, from Send until the hub's copies
// are there: in no frame is a tile in view empty, grey or gone, however far the upload is.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import fs from 'node:fs'
import path from 'node:path'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })
const image = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))

for (const count of [12, 13, 14]) test.skipIf(!behaviour)(`visible pictures at upload and message handoff: ${count}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Pictures ${count}` })
  await thread.send('Ready')
  const p = await f.page('desktop', { theme: count === 13 ? 'vocorum' : 'dark' }, { windows: engine === 'webkit' })
  const upload = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>()
  const requests: string[] = [], errors: Error[] = []
  let posts = 0
  p.on('pageerror', e => errors.push(e))
  try {
    await p.emulateMedia({ reducedMotion: count === 12 ? 'no-preference' : 'reduce' })
    await p.route('**/client/uploads', async route => {
      requests.push(route.request().headers()['x-filename']!)
      await upload.promise
      await route.continue()
    })
    await p.route('**/client/channels/*/messages', async route => {
      if (route.request().method() === 'POST') { posts++; await answer.promise }
      await route.fallback()
    })
    await f.go(p, `#/c/${thread.id}`)
    const box = p.locator('.composer textarea')
    const text = `Holding ${count} pictures`
    await box.fill(text)
    const files = Array.from({ length: count }, (_, i) => ({ name: `picture-${i}.png`, mimeType: 'image/png', buffer: image }))
    await p.locator('.composer > input[type=file]').setInputFiles(files)
    await box.press('Enter')
    const row = p.locator('.message').filter({ hasText: text })
    await row.locator('.upload-state').getByRole('progressbar').waitFor({ timeout: 2000 })
    expect(await box.inputValue()).toBe('')
    await expect.poll(() => row.locator('.media-cell').count()).toBe(count)
    const edge = () => row.evaluate(el => {
      const root = el.closest('.chat-history')!
      const first = el.querySelector('.media-cell')!
      return Math.round(first.getBoundingClientRect().bottom - root.getBoundingClientRect().top)
    })
    const ready = () => row.locator('.media-cell img').first().evaluate((img: HTMLImageElement) =>
      img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity !== '0')
    // Place the first tile just beyond the real scroller, inside the space
    // the progress line will give back. Also visit and leave a much farther position.
    const height = 900 - await edge() - 8
    const size = async (h: number) => {
      await p.setViewportSize({ width: 1440, height: h })
      await p.waitForFunction(h => innerHeight === h, h, { timeout: 2000 })
    }
    await size(height - 120)
    await expect.poll(edge).toBeLessThan(-100)
    await size(height + 30)
    await size(height - 120)
    await size(height)
    // A rapid reverse resize can leave the scroller above the bottom in
    // WebKit. The progress line moves the row only in the pinned case.
    await row.evaluate(el => {
      const root = el.closest('.chat-history')!
      root.scrollTop = root.scrollHeight
    })
    await expect.poll(edge).toBe(-8)
    await expect.poll(() => row.evaluate(el => {
      const view = el.closest('.chat-history')!.getBoundingClientRect()
      return [...el.querySelectorAll('.media-cell')].every(cell => {
        const r = cell.getBoundingClientRect(), img = cell.querySelector('img')
        return r.bottom <= view.top || r.top >= view.bottom || Boolean(img?.complete && img.naturalWidth && getComputedStyle(img).opacity !== '0')
      })
    }), { timeout: 2000 }).toBe(true)
    await row.evaluate((el, count) => {
      const root = el.closest('.chat-history')!
      const title = el.querySelector('.markdown')!.textContent
      const seen = new Set<string>()
      const gaps: string[] = []
      let frame = 0
      const sample = () => {
        const target = [...root.querySelectorAll('.message')].find(m => m.querySelector('.markdown')?.textContent === title)
        const phase = target?.matches('.uploading') ? 'upload' : target?.matches('.sending') ? 'sending' : target ? 'sent' : 'missing'
        const view = root.getBoundingClientRect()
        const cells = target?.querySelectorAll('.media-cell')
        if (cells?.length !== count) gaps.push(phase)
        cells?.forEach((cell, i) => {
          const r = cell.getBoundingClientRect()
          if (r.bottom <= view.top || r.top >= view.bottom) return
          const img = cell.querySelector('img')
          if (!img?.complete || !img.naturalWidth || getComputedStyle(img).opacity === '0') gaps.push(`${phase}:${i}`)
        })
        seen.add(phase)
        frame = requestAnimationFrame(sample)
      }
      Object.assign(window, { beginFrames: sample, endFrames: () => {
        cancelAnimationFrame(frame)
        return { seen: [...seen], gaps }
      } })
    }, count)
    await expect.poll(ready, { timeout: 2000 }).toBe(true)
    await p.evaluate(() => (window as unknown as { beginFrames(): void }).beginFrames())
    expect(posts).toBe(0)
    upload.resolve()
    await expect.poll(() => posts).toBe(1)
    // The line gives back its 20px, and the pictures, last in the row now, keep Discord's 2px above the row's end.
    // With motion the line stays until the hub has the message, and then closes its space.
    const still = count !== 12
    if (still) await expect.poll(edge).toBe(10)
    const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await frames()
    answer.resolve()
    await p.locator('.message:not(.sending):not(.uploading)').filter({ hasText: text }).waitFor()
    await expect.poll(() => row.locator('.media-cell img[src^="/attachments/"]').count()).toBe(count)
    await frames()
    const result = await p.evaluate(() => (window as unknown as { endFrames(): { seen: string[]; gaps: string[] } }).endFrames())
    await expect.poll(edge).toBe(10)
    // The line itself is gone, not only closed.
    await expect.poll(() => row.locator('.upload-state').count()).toBe(0)
    expect(await edge()).toBe(10)
    expect(result.seen).toEqual(['upload', 'sending', 'sent'])
    expect(result.gaps).toEqual([])
    expect(requests.sort()).toEqual(files.map(file => file.name).sort())
    expect(posts).toBe(1)
    expect(await box.inputValue()).toBe('')
    expect(errors).toEqual([])
  } finally {
    upload.resolve()
    answer.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 40_000)

test.skipIf(!behaviour)('cancelling an upload keeps the pictures in the box, and nothing is uploaded again', async () => {
  const p = await f.page('desktop', {}, { windows: engine === 'webkit' })
  const upload = Promise.withResolvers<void>()
  const errors: Error[] = []
  let posts = 0, requests = 0
  p.on('pageerror', error => errors.push(error))
  p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/messages')) posts++ })
  try {
    await p.route('**/client/uploads', async r => { requests++; await upload.promise; await r.continue() })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea')
    await box.fill('Keep pictures')
    const files = ['a.png', 'b.png', 'SPOILER_c.png'].map(name => ({ name, mimeType: 'image/png', buffer: image }))
    await p.locator('.composer > input[type=file]').setInputFiles(files)
    const tiles = p.locator('.composer-box .upload-tile img')
    await expect.poll(() => tiles.count()).toBe(3)
    const sources = () => tiles.evaluateAll(imgs => imgs.map(img => img.getAttribute('src')))
    const before = await sources()
    await box.press('Enter')
    const row = p.locator('.message.uploading').filter({ hasText: 'Keep pictures' })
    await row.locator('.media-cell.spoiler').waitFor()
    await row.getByRole('button', { name: 'Cancel' }).click()
    expect(await box.inputValue()).toBe('Keep pictures')
    upload.resolve()
    await expect.poll(() => p.locator('.composer-box .upload-tile:not(.busy):not(.failed)').count()).toBe(3)
    expect(await sources()).toEqual(before)
    expect(requests).toBe(3)
    expect(posts).toBe(0)
    expect(errors).toEqual([])
  } finally {
    upload.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 40_000)
