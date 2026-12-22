import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold, type Size } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const shots = process.env['SYSTEM_PAIRS']
const draft = 'Continue here\n  with spaces'
const channels: { id: string; rows: string[] }[] = []
const sticker = (id: string, name: string, format_type = 1) => ({ id, name, format_type })
const graphic = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><circle cx="80" cy="80" r="68" fill="#489f86"/></svg>'
// Two colours, 200 ms per frame, looping. No remote media.
const gif = Buffer.from('R0lGODlhAQABAIAAADyEx911QSH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAAQABAAACAkQBACH5BAAUAAAALAAAAAABAAEAAAICTAEAOw==', 'base64')
const apng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEABQAAUSN37QAAAAxJREFUeJxjsGk5DgAChwGItR3IxAAAABpmY1RMAAAAAQAAAAEAAAABAAAAAAAAAAAAAQAFAADKUJ05AAAAEGZkQVQAAAACeJxjuFvqCAADxgGUOIw33AAAAABJRU5ErkJggg==', 'base64')

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.website.threads.create({ name: 'System notices' })
  for (const c of [f.demo.website, thread]) {
    const rows = []
    for (let i = 0; i < 3; i++) rows.push((await c.send(`Line ${i}`)).id)
    channels.push({ id: c.id, rows })
  }
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const loaded = (el: Locator) => expect.poll(() => el.locator('img').evaluateAll(imgs => imgs.filter(img => (img as HTMLImageElement).naturalWidth).length)).toBe(1)
async function copy(el: Locator) {
  return el.evaluate(node => {
    const range = document.createRange(), selection = getSelection()!, data = new DataTransfer()
    range.selectNodeContents(node); selection.removeAllRanges(); selection.addRange(range)
    document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true }))
    selection.removeAllRanges()
    return { text: data.getData('text/plain'), remote: data.getData('text/html').includes('/stickers/') }
  })
}

const sizes: Size[] = shots ? ['desktop', 'phone', { width: 834, height: 1194 }] : ['phone']
for (const theme of shots ? ['vocorum', 'dark'] : ['vocorum']) for (const size of sizes) {
  const touch = size !== 'desktop', label = `${theme} ${typeof size === 'string' ? size : 'tablet'}`
  async function scene(patches: object[], thread = true, reduce = false) {
    const { id, rows } = channels[Number(thread)]!
    const p = await f.page(size, { theme, ...(reduce && { 'reduce-motion': 'on' }) }, { touch, ios: touch, windows: !touch })
    // WebKit sends no Secure cookie on a plain localhost socket: the hub's live updates (a renamed
    // author, a sticker arriving) reach it through the shared bridge, as its sibling files do.
    if (engine === 'webkit') await pairedEvents(f, p)
    const messages: object[] = [], reads: string[] = [], writes: string[] = [], errors: string[] = []
    p.on('pageerror', e => errors.push(e.name))
    await p.route('**/stickers/**', r => {
      const file = new URL(r.request().url()).pathname.split('/').pop()!
      reads.push(file)
      if (file === '72.png') return r.fulfill({ status: 404 })
      if (file.endsWith('.gif')) return r.fulfill({ contentType: 'image/gif', body: gif })
      if (file === '74.png') return r.fulfill({ contentType: 'image/png', body: apng })
      return r.fulfill({ contentType: 'image/svg+xml', body: graphic })
    })
    await p.route('**/reactions/**', r => { writes.push(r.request().method()); return r.fulfill({ status: 204 }) })
    await p.route(`**/client/channels/${id}/messages?*`, async r => {
      const data = await (await r.fetch()).json()
      for (const m of data.messages) {
        const i = rows.indexOf(m.id)
        if (i >= 0) messages[i] = Object.assign(m, patches[i])
      }
      await r.fulfill({ json: data })
    })
    const row = (i: number) => p.locator(`#m-${rows[i]}`)
    const box = p.locator('.composer textarea').first()
    const open = async () => {
      await f.go(p, `#/c/${id}`)
      await row(2).waitFor()
      await box.fill(draft); await box.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(1, 5)); await box.blur()
      await settle(p)
    }
    const edit = async (i: number, patch: object) => {
      patches[i] = { ...patches[i], ...patch }
      f.hub.events.send('MESSAGE_UPDATE', { ...messages[i], ...patches[i] }, { channelId: id })
      await f.hub.events.flush()
    }
    const shot = async (name: string, data: object) => {
      if (!shots) return
      const file = path.join(shots, `${name}-${theme}-${p.viewportSize()!.width}`)
      await p.screenshot({ path: `${file}.png` })
      fs.writeFileSync(`${file}.json`, JSON.stringify(data))
    }
    const check = async () => {
      expect(await box.inputValue()).toBe(draft)
      expect(await box.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])).toEqual([1, 5])
      expect(writes).toEqual([])
      expect(errors).toEqual([])
    }
    return { p, row, open, edit, shot, check, reads }
  }

  for (const thread of [false, true]) test.skipIf(!behaviour)(`join and literal rename retain both names and their times: ${label} ${thread ? 'session' : 'channel'}`, async () => {
    const base = Date.UTC(2026, 10, 14, 12, 34)
    const timestamp = new Date(base - base % 13 + 2).toISOString()
    const name = 'Welcome_reader_with_a_long_name', author = { id: '915', username: 'reader', global_name: name }
    const title = 'build__test__  <@123>   **release**_with_the_original_name'
    const { p, open, row, edit, shot, check } = await scene([
      { author, type: 7, content: '', timestamp }, { author, type: 4, content: title, timestamp },
    ], thread)
    try {
      await open(); await row(0).scrollIntoViewIfNeeded()
      const states = []
      for (const i of [0, 1]) {
        const line = row(i).locator('.clip, .system-rename').first()
        const info = await line.evaluate(el => ({ text: (el as HTMLElement).innerText.slice(0, -(el.querySelector<HTMLElement>('.message-time')?.innerText.length ?? 0) || undefined), clipped: el.scrollWidth > el.clientWidth + 1 }))
        const stamp = row(i).locator('.message-time')
        states.push({ ...info, time: await stamp.innerText(), full: await stamp.getAttribute('title') })
        expect.soft(info.clipped).toBe(false)
        expect.soft(info.text).toBe(i ? `${name} renamed the ${thread ? 'session' : 'channel'} to ${title}` : `Welcome, ${name}. We hope you brought pizza.`)
        expect(await row(i).locator('a, button, .mention').count()).toBe(0)
        expect.soft(await stamp.getAttribute('datetime')).toBe(timestamp)
        expect.soft(await stamp.getAttribute('title')).toBeTruthy()
      }
      await shot(thread ? 'session' : 'channel', { states })
      await edit(0, { author: { ...author, global_name: 'New reader' } })
      await edit(1, { content: 'Final_name' })
      await expect.poll(() => row(0).innerText()).toContain('Welcome, New reader. We hope you brought pizza.')
      await expect.poll(() => row(1).innerText()).toContain('Final_name')
      expect(await row(1).innerText()).not.toContain('release')
      for (const i of [0, 1]) expect(await row(i).locator('.message-time').innerText()).toBe(states[i]!.time)
      await check()
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`a changed sticker source recovers after failure even with the same id: ${label}`, async () => {
    const { p, open, row, edit, shot, reads, check } = await scene([{ sticker_items: [sticker('72', 'Unavailable'), sticker('73', 'Motion', 3)] }])
    try {
      await open()
      const group = row(0).locator('.stickers')
      await expect.poll(() => group.locator('.missing').allInnerTexts()).toEqual(['Unavailable', 'Motion'])
      expect(reads).not.toContain('73.png')
      expect(await group.getByRole('button').count()).toBe(0)
      expect(await copy(group)).toEqual({ text: 'Unavailable Motion', remote: false })
      await edit(0, { sticker_items: [sticker('72', 'Replacement', 4)] })
      await group.getByRole('img', { name: 'Replacement' }).waitFor()
      await settle(p); await shot('replacement', { reads })
      expect(await group.locator('.missing').count()).toBe(0)
      await loaded(group)
      expect(reads).toContain('72.gif')
      await check()
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`a sticker discloses its name, returns focus and retires on replacement: ${label}`, async () => {
    const { p, row, open, check, edit, shot } = await scene([{ sticker_items: [sticker('71', 'Orbit'), sticker('72', 'Gone'), sticker('73', 'Wave', 3)] }])
    try {
      await open()
      const group = row(0).locator('.stickers'), art = group.getByRole('img', { name: 'Orbit' })
      await loaded(group); await expect.poll(() => group.locator('.missing').count()).toBe(2)
      expect(await copy(group)).toEqual({ text: 'Orbit Gone Wave', remote: false })
      const button = group.getByRole('button', { name: /Orbit/ }), dialog = p.getByRole('dialog', { name: 'Sticker' })
      if (touch) await art.tap(); else await art.click()
      await settle(p); await shot('disclosure', { dialogs: await dialog.count(), triggers: await button.count() })
      expect(await dialog.count()).toBe(1)
      expect(await dialog.innerText()).toContain('Orbit')
      expect(await dialog.locator('a, [download]').count()).toBe(0)
      await dialog.getByRole('button', { name: 'Close' }).click()
      await dialog.waitFor({ state: 'detached' })
      await button.focus(); await p.keyboard.press('Enter'); await dialog.waitFor()
      expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await p.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' })
      expect(await button.evaluate(el => document.activeElement === el)).toBe(true)
      await p.keyboard.press('Space'); await dialog.waitFor()
      await edit(0, { sticker_items: [sticker('71', 'Now unavailable', 3)] })
      await dialog.waitFor({ state: 'detached' })
      await group.getByRole('img', { name: 'Now unavailable' }).waitFor()
      expect(await group.getByRole('button').count()).toBe(0)
      expect(await p.locator('#root[aria-hidden], .sheet-layer').count()).toBe(0)
      await check()
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`sticker holds still belong to the message and missing art cannot double-react: ${label}`, async () => {
    const { p, row, open, check, shot } = await scene([{ sticker_items: [sticker('71', 'Orbit'), sticker('72', 'Gone')] }])
    try {
      await open()
      const art = row(0).getByRole('img', { name: 'Orbit' }), gone = row(0).getByRole('img', { name: 'Gone' })
      await row(0).locator('.missing').waitFor()
      if (touch) {
        const c = await p.context().newCDPSession(p)
        await art.tap({ trial: true })
        const b = (await art.boundingBox())!
        await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
        await p.locator('.sheet-item').filter({ hasText: 'Reply' }).first().waitFor()
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else await art.click({ button: 'right' })
      await p.locator('.sheet-item').filter({ hasText: 'Reply' }).first().waitFor()
      await shot('hold', { stickerDialogs: await p.getByRole('dialog', { name: 'Sticker' }).count() })
      await p.keyboard.press('Escape'); await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      if (touch) { await gone.tap(); await gone.tap() }
      await settle(p)
      expect(await p.getByRole('dialog', { name: 'Sticker' }).count()).toBe(0)
      await check()
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`forwarded stickers honour the app motion setting in their disclosure: ${label}`, async () => {
    const snapshot = { content: 'Forwarded note', timestamp: '2026-06-12T12:00:00Z', sticker_items: [sticker('75', 'Orange', 4)] }
    const { p, open, row, shot, edit, check } = await scene([{
      message_reference: { type: 1 }, message_snapshots: [{ message: snapshot }],
    }], true, true)
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await open()
      const group = row(0).locator('.forwarded .stickers')
      await loaded(group)
      const art = group.getByRole('img', { name: 'Orange' })
      if (touch) await art.tap(); else await art.click()
      const dialog = p.getByRole('dialog', { name: 'Sticker' })
      await settle(p)
      await shot('forward', { dialogs: await dialog.count(), setting: await p.evaluate(() => document.documentElement.dataset.motion) })
      expect(await dialog.count()).toBe(1)
      await loaded(dialog)
      const first = await dialog.getByRole('img').boundingBox()
      const clip = { x: first!.x + first!.width / 2, y: first!.y + first!.height / 2, width: 6, height: 6 }
      const frames = new Set<string>(), start = Date.now()
      do { frames.add((await p.screenshot({ clip })).toString('base64')) } while (Date.now() - start < 550)
      expect(frames.size).toBe(1)
      await edit(0, { message_snapshots: [{ message: { ...snapshot, sticker_items: [sticker('71', 'Orbit')] } }] })
      await dialog.waitFor({ state: 'detached' })
      await group.getByRole('img', { name: 'Orbit' }).waitFor()
      expect(await copy(group)).toEqual({ text: 'Orbit', remote: false })
      await check()
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`animated stickers follow reduced motion during reading: ${label}`, async () => {
    const { p, open, row, shot, check } = await scene([{ sticker_items: [sticker('74', 'Blue', 2), sticker('75', 'Orange', 4)] }])
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await open()
      const group = row(0).locator('.stickers')
      await group.scrollIntoViewIfNeeded()
      await expect.poll(() => group.locator('img').evaluateAll(els => els.filter(el => (el as HTMLImageElement).naturalWidth).length)).toBe(2)
      const sample = async () => {
        const first = (await group.boundingBox())!
        const frames = new Set<string>()
        const start = Date.now()
        // Observe more than one complete two-frame cycle in the rendered app.
        do {
          const strip = await p.screenshot({ clip: { x: first.x, y: first.y + 78, width: first.width, height: 4 } })
          frames.add(strip.toString('base64'))
        } while (Date.now() - start < 550)
        return frames.size
      }
      let moving = 0
      await expect.poll(async () => moving = await sample()).toBeGreaterThan(1)
      await p.emulateMedia({ reducedMotion: 'reduce' }); await settle(p)
      const reduced = await sample()
      await shot('motion', { moving, reduced })
      expect.soft(reduced).toBe(1)
      expect(await copy(group)).toEqual({ text: 'Blue Orange', remote: false })
      await p.emulateMedia({ reducedMotion: 'no-preference' }); await settle(p)
      await expect.poll(sample).toBeGreaterThan(1)
      await check()
    } finally { await p.context().close() }
  })
}
