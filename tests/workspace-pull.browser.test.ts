import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { finger, frames, settle, springAt } from './touch-kit.ts'

let f: Fold
const run = behaviour && engine === 'chromium'
beforeAll(async () => { if (run) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) test.skipIf(!run)(`Workspace: scrolling, lifting from the top and cancelling never activate a row, ${theme}`, async () => {
  const p = await f.page('phone', { theme }, { ios: true })
  const hand = await finger(p, { x: 142 })
  const t = await f.demo.kimaki.threads.create({ name: 'Review survey' })
  const content = '# Coast\n\n' + 'Survey point\n\n'.repeat(90)
  const file = (name: string) => new AttachmentBuilder(Buffer.from(content), { name })
  await t.send({ files: [file('map.md')] })
  const post = await t.send({ files: [file('coast.md')] })
  const sheet = p.locator('.wsp-sheet'), body = sheet.locator('.look-body')
  const start = p.locator(`#m-${post.id}`).locator('button.text-file-name')
  const draft = p.locator('.app > .chat .composer textarea').first()
  const text = 'Review\nStill editing'
  const at = async () => p.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.wsp-sheet')
    return { y: el?.getBoundingClientRect().top ?? innerHeight, mode: el?.dataset.mode ?? 'closed', scroll: el?.querySelector('.look-body')?.scrollTop, menu: !!document.querySelector('.sheet-layer'), focus: document.activeElement?.getAttribute('aria-label') }
  })
  const proof: Record<string, Awaited<ReturnType<typeof at>>> = {}
  const sample = async (key: string) => {
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    proof[key] = await at()
    if (process.env['DRAWER_PROBE']) fs.writeFileSync(`${process.env['DRAWER_PROBE']}/workspace-${theme}.json`, JSON.stringify(proof, null, 2))
    return proof[key]!
  }
  // The finger's own clock times each event, so a flick is a flick and a rest a rest under any load.
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', y?: number) =>
    type === 'touchStart' ? hand.down(y!) : type === 'touchMove' ? hand.move(y!) : type === 'touchEnd' ? hand.up() : hand.cancel()
  // A stop tapped from its buttons has been reached: its mode is set and the sheet stands still there.
  const reached = async (mode: string) => {
    await p.waitForFunction((m) => document.querySelector<HTMLElement>('.wsp-sheet')?.dataset.mode === m, mode)
    await settle(p, '.wsp-sheet')
  }
  const slide = async (y: number, delta: number, steps = 6, quick = false) => {
    await touch('touchStart', y)
    for (let i = 1; i <= steps; i++) await hand.move(y + delta * i / steps, undefined, { quick })
  }
  try {
    await f.go(p, `#/c/${t.id}`)
    await draft.fill(text)
    await start.press('Enter')
    await sheet.locator('.look-doc h1').waitFor()
    await sheet.getByLabel('Full screen').tap()
    await reached('full')
    await sample('full')
    await body.evaluate(el => { el.scrollTop = 340 })
    await slide(310, 110)
    const within = await sample('within')
    expect(within.y).toBe(0)
    expect(within.scroll).toBeLessThan(340)
    await touch('touchCancel')
    await body.evaluate(el => { el.scrollTop = 70 })
    await slide(284, 228, 12)
    const passed = await sample('through')
    expect.soft(passed.y, 'surplus pull after reaching the top').toBeGreaterThan(30)
    await touch('touchCancel')
    expect((await sample('cancel')).mode).toBe('full')
    await body.evaluate(el => { el.scrollTop = 0 })
    await slide(300, 148)
    expect.soft((await sample('down')).y, 'body pull').toBeGreaterThan(50)
    await touch('touchMove', 338)
    await touch('touchMove', 300)
    await touch('touchEnd')
    expect((await sample('reverse')).mode).toBe('full')
    await slide(320, -135)
    expect((await sample('native')).scroll).toBeGreaterThan(0)
    // Let go at rest, so the list has no momentum: a touch on a list still coasting stops it and
    // presses nothing (the browser makes no click), and the tap on Smaller would be that touch.
    hand.rest(130)
    await touch('touchEnd')
    await sheet.getByLabel('Smaller').tap()
    await reached('peek')
    await body.evaluate(el => { el.scrollTop = 0 })
    const peek = await sample('peek')
    // A flick: five frames of travel and let go at once, however slowly a loaded machine sends them.
    await slide(630, 152, 5, true)
    expect.soft((await sample('flick')).y).toBeGreaterThan(peek.y + 60)
    await hand.up({ quick: true })
    expect.soft((await sample('end')).mode).toBe('closed')
    if (!await sheet.count()) await start.press('Enter')
    await body.waitFor()
    await sheet.locator('.wsp-title').tap()
    await p.locator('.sheet-item', { hasText: 'map.md' }).waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    expect((await sample('nested')).mode).toBe('peek')
    await slide(630, 138)
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    expect((await sample('interrupted')).mode).toBe('peek')
    await touch('touchCancel')
    await sheet.locator('.wsp-title').tap()
    await p.locator('.sheet-item', { hasText: 'map.md' }).tap()
    await sheet.locator('.wsp-title', { hasText: 'map.md' }).waitFor()
    expect((await sample('picked')).mode).toBe('peek')
    // Reversing a body pull back to the starting point cancels it at
    // both lower stops. Only a deliberate handle lift should grow it.
    await slide(630, 144)
    await touch('touchMove', 701)
    await touch('touchMove', 630)
    await touch('touchEnd')
    expect((await sample('peek-return')).mode).toBe('peek')
    await slide(peek.y + 10, -448, 8)
    hand.rest(130) // release at rest instead of flicking to full
    await touch('touchEnd')
    expect((await sample('handle-up')).mode).toBe('tall')
    await slide(308, 160)
    await touch('touchMove', 380)
    await touch('touchMove', 308)
    await touch('touchEnd')
    expect((await sample('tall-return')).mode).toBe('tall')
    expect(await draft.inputValue()).toBe(text)
  } finally { await p.context().close() }
}, 40_000)

/** With motion back on the sheet comes up once more: at rest again. */
const arrived = async (p: Page) => {
  await p.locator('html:not([data-motion=reduce])').waitFor({ state: 'attached' })
  await p.locator('.wsp-sheet').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => {}))
}

for (const theme of ['vocorum', 'dark']) for (const cancel of [false, true]) {
  test.skipIf(!run)(`Workspace catches a ${cancel ? 'cancelled' : 'released'} pull at contact, ${theme}`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    const hand = await finger(p, { x: 142 })
    const t = await f.demo.kimaki.threads.create({ name: 'Field notes' })
    const file = new AttachmentBuilder(Buffer.from('# Field\n\n' + 'Track\n\n'.repeat(90)), { name: 'field.md' })
    const post = await t.send({ files: [file] })
    const sheet = p.locator('.wsp-sheet')
    const at = () => sheet.evaluate(el => ({
      y: el.getBoundingClientRect().top, mode: el.getAttribute('data-mode'),
      down: Number(document.body.dataset.down), scroll: el.querySelector('.look-body')!.scrollTop,
    }))
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', y?: number) => {
      await (type === 'touchStart' ? hand.down(y!) : type === 'touchMove' ? hand.move(y!) : type === 'touchEnd' ? hand.up() : hand.cancel())
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    }
    try {
      await f.go(p, `#/c/${t.id}`)
      const draft = p.locator('.app > .chat .composer textarea').first()
      await draft.fill('Keep my place')
      await p.locator(`#m-${post.id}`).locator('button.text-file-name').press('Enter')
      await sheet.locator('.look-doc h1').waitFor()
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await arrived(p)
      await sheet.evaluate(el => {
        document.addEventListener('touchstart', () => {
          document.body.dataset.down = String(el.getBoundingClientRect().top)
        }, { capture: true, passive: true })
      })
      const rest = await at()
      await touch('touchStart', 641)
      await touch('touchMove', cancel ? 758 : 699)
      const pulled = await at()
      if (!cancel) hand.rest(130) // let go at rest: it settles back, it is not flung
      // Caught two frames into its return, however late the next contact comes.
      const spring = await springAt(p, '.wsp-sheet', 32)
      await touch(cancel ? 'touchCancel' : 'touchEnd')
      await spring()
      await touch('touchStart', 745)
      await p.waitForTimeout(350) // Past the end of the original transition.
      const held = await at(), displacement = Math.round(held.down - rest.y)
      await touch('touchMove', 783)
      const moved = await at()
      await touch('touchMove', 745 - displacement - 24)
      const reverse = await at()
      await touch(cancel ? 'touchCancel' : 'touchEnd')
      await frames(p)
      await settle(p, '.wsp-sheet')
      const after = await at()
      const dir = process.env['DRAWER_PROBE']
      if (dir) fs.writeFileSync(`${dir}/catch-${theme}-${cancel}.json`, JSON.stringify({ rest, pulled, held, moved, reverse, after }))
      expect(pulled.y - rest.y).toBeGreaterThan(30)
      expect(displacement).toBeGreaterThan(1)
      expect.soft(Math.abs(held.y - held.down), 'stationary contact').toBeLessThanOrEqual(1)
      expect.soft(Math.abs(moved.y - held.down - 38), 'follow the whole move').toBeLessThanOrEqual(1)
      expect.soft(Math.abs(reverse.y - rest.y), 'back to the original stop').toBeLessThanOrEqual(1)
      expect.soft(Math.abs(reverse.scroll - 24), 'remaining movement scrolls the file').toBeLessThanOrEqual(1)
      expect(after).toMatchObject({ mode: 'peek', y: rest.y, scroll: reverse.scroll })
      expect(await draft.inputValue()).toBe('Keep my place')
    } finally { await p.context().close() }
  }, 30_000)
}

// On to another of its heights it was not caught: it went on under the finger, and at the first move leapt back to where that
// had come down.
test.skipIf(!run)('Workspace touched on its way to its next height stops there, follows the finger, and goes where that draws it', async () => {
  const p = await f.page('phone', {}, { ios: true }), hand = await finger(p, { x: 142 })
  try {
    const t = await f.demo.kimaki.threads.create({ name: 'Shore notes' })
    const post = await t.send({ files: [new AttachmentBuilder(Buffer.from('# Shore\n\n' + 'Track\n\n'.repeat(90)), { name: 'shore.md' })] })
    await f.go(p, `#/c/${t.id}`)
    await p.locator(`#m-${post.id}`).locator('button.text-file-name').press('Enter')
    await p.locator('.wsp-sheet .look-doc h1').waitFor()
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await arrived(p)
    const at = () => p.locator('.wsp-sheet').evaluate((el) => ({ top: el.getBoundingClientRect().top, mode: el.getAttribute('data-mode') }))
    /** Drawn by its handle to `to` and let go of there; stopped a moment later, held still, drawn `on` and let go of. */
    const stopped = async (to: number, on: number) => {
      const from = (await at()).top + 24
      await hand.down(from)
      for (let i = 1; i <= 4; i++) await hand.move(from + ((to - from) * i) / 4)
      hand.rest(130) // let go at rest
      const spring = await springAt(p, '.wsp-sheet', 50)
      await hand.up()
      await spring()
      const seen = (await at()).top
      await hand.down(seen + 24)
      await p.waitForTimeout(300)
      const still = (await at()).top - seen
      await hand.move(seen + 24 + on)
      await frames(p)
      const follows = (await at()).top - seen
      hand.rest(130)
      await hand.up()
      await frames(p)
      await settle(p, '.wsp-sheet')
      return `slid ${Math.round(still)}, followed ${Math.round(follows)}, then ${(await at()).mode}`
    }
    // (The handle measures from its first deliberate move: a quarter of each stroke is not counted.)
    expect((await at()).mode).toBe('peek')
    expect(await stopped(180, -30), 'on its way up, and pushed on').toBe('slid 0, followed -30, then tall')
    expect(await stopped(470, 30), 'on its way down, and drawn on').toBe('slid 0, followed 30, then peek')
  } finally { await p.context().close() }
}, 40_000)

for (const theme of ['vocorum', 'dark']) for (const action of ['resize', 'file', 'expand'] as const) {
  test.skipIf(!run)(`Workspace: ${action} supersedes the old contact, ${theme}`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    const c = await p.context().newCDPSession(p)
    const t = await f.demo.kimaki.threads.create({ name: 'Coast path' })
    const file = (name: string) => new AttachmentBuilder(Buffer.from(`# ${name}\n\n` + 'Waypoint\n\n'.repeat(90)), { name })
    await t.send({ files: [file('north.md')] })
    const post = await t.send({ files: [file('south.md')] })
    const sheet = p.locator('.wsp-sheet')
    const at = () => p.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.wsp-sheet')
      return { mode: el?.dataset.mode, title: el?.querySelector('.wsp-title')?.textContent, height: el?.getBoundingClientRect().height,
        viewport: innerHeight, held: el?.hasAttribute('data-dragging'), focus: !!el?.contains(document.activeElement) }
    })
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', y?: number) => {
      await c.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 142, y }] })
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    }
    try {
      await f.go(p, `#/c/${t.id}`)
      const draft = p.locator('.app > .chat .composer textarea').first()
      await draft.fill('New draft')
      await p.locator(`#m-${post.id}`).locator('button.text-file-name').press('Enter')
      await sheet.locator('.look-doc h1').waitFor()
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await arrived(p)
      await touch('touchStart', 645)
      await touch('touchMove', 740)
      // Caught two frames into its return, however late the next contact comes.
      const spring = await springAt(p, '.wsp-sheet', 32)
      await touch('touchCancel')
      await spring()
      await touch('touchStart', 720)
      await p.waitForTimeout(350)
      const caught = await at()
      expect(caught.held).toBe(true)
      if (action === 'resize') await p.setViewportSize({ width: 412, height: 932 })
      if (action === 'expand') await sheet.getByLabel('Full screen').press('Enter')
      if (action === 'file') {
        await sheet.locator('.wsp-title').press('Enter')
        await p.locator('.sheet-item', { hasText: 'north.md' }).press('Enter')
        await sheet.locator('.wsp-title', { hasText: 'north.md' }).waitFor({ timeout: 3000 })
      }
      await frames(p)
      await settle(p, '.wsp-sheet')
      const next = await at()
      await touch('touchMove', 810)
      await touch('touchEnd')
      await frames(p)
      await settle(p, '.wsp-sheet')
      const after = await at()
      const dir = process.env['DRAWER_PROBE']
      if (dir) fs.writeFileSync(`${dir}/interrupt-${theme}-${action}.json`, JSON.stringify({ caught, next, after }))
      for (const snapshot of [next, after]) {
        expect.soft(snapshot.held).toBe(false)
        expect.soft(snapshot.mode).toBe(action === 'expand' ? 'full' : 'peek')
        expect.soft(snapshot.title).toContain(action === 'file' ? 'north.md' : 'south.md')
        expect.soft(Math.abs((snapshot.height ?? 0) - snapshot.viewport * (action === 'expand' ? 1 : 0.4))).toBeLessThanOrEqual(1)
      }
      expect(await draft.inputValue()).toBe('New draft')
    } finally { await p.context().close() }
  }, 25_000)
}
