// The film's three portraits: a slow full picture must not leave just the black
// backdrop. The next picture slides in beside this one, even after a diagonal start.
import { afterAll, beforeAll, expect, test } from 'vitest'
import sharp from 'sharp'
import { ready, MODES, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold, thread: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Review the portraits' })
  thread = t.id
  const files = await Promise.all(['#3888aa', '#994488', '#339977'].map(async (background, i) => ({
    name: `frame-${i}.png`, attachment: await sharp({ create: { width: 780, height: 1688, channels: 3, background } }).png().toBuffer(),
  })))
  await t.send({ content: 'Three screenshots', files })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [mode, app] of MODES) test.skipIf(!ready)(`phone as ${mode}: the viewer keeps the tile while loading and pages without starting a dismissal`, async () => {
  for (const theme of stage ? ['dark', 'vocorum'] : ['vocorum']) {
    const p = await f.page('phone', { theme }, { touch: true, ...app })
    const still = async (part: string) => {
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${app.ios ? 'app' : 'web'}-${theme}-${part}.png` })
    }
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${thread}`)
      const tiles = p.locator('.chat-history .mosaic-3 .media-open')
      await tiles.nth(2).waitFor()
      await expect.poll(() => tiles.locator('img').evaluateAll(images => images.filter(i => (i as HTMLImageElement).naturalWidth > 0).length)).toBe(3)
      const first = (await tiles.first().boundingBox())!
      await p.route('**/attachments/**', async r => {
        if (!new URL(r.request().url()).searchParams.has('width')) await held
        await r.continue().catch(() => {})
      })
      const panel = p.locator('.lightbox')
      const picture = panel.locator('.lightbox-stage img').first()
      const settle = () => panel.evaluate(async el => { await Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)) })
      const moves = await p.evaluateHandle(() => {
        const runs: string[] = []
        document.addEventListener('animationstart', e => {
          if ((e.target as Element).matches('.lightbox-stage img')) runs.push(e.animationName)
        })
        return runs
      })
      const pixel = async (x: number) => Array.from(await sharp(await p.screenshot({ clip: { x, y: 400, width: 1, height: 1 } })).removeAlpha().raw().toBuffer())
      // Thumbnail resampling can move a colour by a level or two.
      const painted = (x: number, rgb: number[]) => expect.poll(async () => Math.max(...(await pixel(x)).map((v, i) => Math.abs(v - rgb[i]!)))).toBeLessThanOrEqual(2)
      await tiles.first().tap()
      await panel.waitFor()
      await settle()
      await still('held')
      if (stage !== 'before') {
        // A pending full-size request can report naturalWidth=0 even while the
        // decoded thumbnail is painted. Check the actual centre pixel.
        await painted(195, [56, 136, 170])
        expect((await picture.boundingBox())!.width).toBeGreaterThan(first.width)
      }
      release()
      await expect.poll(() => picture.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(780)
      const touch = (type: string, x = 0, y = 0) => panel.evaluate((el, { type, x, y }) => {
        const finger = new Touch({ identifier: 1, target: el, clientX: 215 + x, clientY: 400 + y })
        el.dispatchEvent(new TouchEvent(type, { touches: type === 'touchend' ? [] : [finger], changedTouches: [finger], bubbles: true, cancelable: true }))
      }, { type, x, y })
      await touch('touchstart')
      await touch('touchmove', -4, 11)
      await touch('touchmove', -51, 34)
      await touch('touchmove', -150, 38)
      await still('sideways')
      if (stage !== 'before') {
        expect(Number(await panel.evaluate(el => getComputedStyle(el, '::before').opacity))).toBe(1)
        expect((await picture.boundingBox())!.x).toBeLessThan(-90)
        await painted(300, [153, 68, 136])
      }
      await touch('touchend', -150, 38)
      if (stage === 'before') continue
      await expect.poll(() => panel.getAttribute('aria-label')).toBe('frame-1.png')
      await settle()
      await still('next')
      await painted(195, [153, 68, 136])
      await touch('touchstart')
      await touch('touchmove', 0, 260)
      await touch('touchend', 0, 260)
      await panel.waitFor({ state: 'detached' })
      expect(await tiles.first().boundingBox()).toEqual(first)
      expect(await moves.jsonValue()).toEqual(['from-tile', 'to-tile'])
    } finally { release(); await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('a picture closed while it still comes from its tile goes back into it from where it is', async () => {
  const p = await f.page('phone', { theme: 'vocorum' }, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${thread}`)
    const tile = p.locator('.chat-history .mosaic-3 .media-open').first(), panel = p.locator('.lightbox')
    await expect.poll(() => tile.locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    /** The picture's box at that part of its move, which is held there. */
    const during = (name: string, part: number) => p.evaluate(async ({ name, part }) => {
      const run = () => document.getAnimations().find((a) => (a as CSSAnimation).animationName === name)
      while (!run()) await new Promise(requestAnimationFrame)
      const move = run()!
      move.pause()
      move.currentTime = part * Number(move.effect!.getComputedTiming().endTime)
      const { x, y, width, height } = (move.effect as KeyframeEffect).target!.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    }, { name, part })
    await tile.tap()
    await panel.evaluate(async (el) => { await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)) })
    await p.keyboard.press('Escape')
    const home = await during('to-tile', 1)
    await p.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
    await panel.waitFor({ state: 'detached' })
    await tile.tap()
    const here = await during('from-tile', 0.2)
    await p.keyboard.press('Escape')
    const [from, to] = [await during('to-tile', 0), await during('to-tile', 1)]
    const apart = (a: number[], b: number[]) => Math.max(...a.map((n, i) => Math.abs(n - b[i]!)))
    expect(apart(from, here), `it set off from ${from}, and was at ${here}`).toBeLessThanOrEqual(2)
    expect(apart(to, home), `it went to ${to}, its tile is at ${home}`).toBeLessThanOrEqual(2)
    expect(apart(here, home), 'it was on its way').toBeGreaterThan(20)
  } finally { await p.context().close() }
}, 60_000)
