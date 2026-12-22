// The + pressed again and again (his films of 7 and 12 Dec: "spam loses control"): the space under the
// message box is one thing, taken by the keyboard or by the drawer, so however fast he turns between
// them the box goes up once and stays there, the drawer hangs from the box in every frame, and what is
// left at the end is what the last press asked for. As the app, whose keyboard lies over the page: here
// it follows the focus as iOS's does, saying so 60 ms late. Both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, overlayOn, ready, startFold, type Fold } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Frame = { box: number; sheet: number | null; angle: number }
const KEYBOARD = 336

const open = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await overlayOn(p)
  await p.evaluate((height) => {
    const r = document.documentElement
    let up = false, said = 0
    const say = () => {
      window.clearTimeout(said)
      said = window.setTimeout(() => {
        const want = Boolean(document.activeElement?.matches('textarea'))
        if (want === up) return
        up = want
        r.dataset['kbAt'] = String(Date.now())
        r.style.setProperty('--kb-duration', '250ms')
        r.style.setProperty('--kb-curve', 'cubic-bezier(0.38, 0.7, 0.125, 1)')
        r.dataset['kb'] = up ? 'open' : 'closed'
        r.style.setProperty('--kb-cover', `${up ? height : 0}px`)
        r.style.setProperty('--kb-height', `${up ? height : 0}px`)
        window.dispatchEvent(new Event('vocorum:viewport'))
      }, 60)
    }
    document.addEventListener('focusin', say)
    document.addEventListener('focusout', say)
  }, KEYBOARD)
  await settle(p)
  return p
}
const foot = (p: Page) => p.locator('.composer-box').first().evaluate((el) => el.getBoundingClientRect().bottom)
const pressed = (p: Page, times: number, gap: number) => p.evaluate(async ([times, gap]) => {
  const plus = document.querySelector<HTMLElement>('.composer .icon-button.attach')!, box = document.querySelector('.composer-box')!
  const frames: Frame[] = []
  let left = times!, next = performance.now(), quiet = 0
  await new Promise<void>((done) => {
    const look = () => {
      const sheet = document.querySelector('.attach-sheet'), m = new DOMMatrix(getComputedStyle(plus.querySelector('svg')!).transform)
      // One move carries both (.chat-foot). WebKit's clock can go on between two questions of a frame, 2 to 4 px at this
      // speed: the box is asked again after the drawer, until it has not moved in between.
      let at = box.getBoundingClientRect().bottom, top: number | null = null
      for (let i = 0; i < 5; i++) {
        top = sheet ? sheet.getBoundingClientRect().top : null
        const now = box.getBoundingClientRect().bottom
        if (now === at) break
        at = now
      }
      frames.push({ box: at, sheet: top, angle: Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI) })
      if (left && performance.now() >= next) {
        left--; next += gap!
        plus.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }))
        plus.click()
      } else if (!left && ++quiet > 70) return done()
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return frames
}, [times, gap] as const)

for (const start of ['down', 'up'] as const) for (const gap of [70, 130, 230]) for (const times of [5, 6])
  test.skipIf(!behaviour)(`+ pressed ${times} times ${gap} ms apart with the keyboard ${start}: the box stays up, the drawer hangs from it, and the last press is what is left`, async () => {
    const p = await open()
    try {
      const low = await foot(p)
      if (start === 'up') {
        await p.locator('.composer textarea').first().tap()
        await expect.poll(() => foot(p)).toBeLessThan(low - 200)
        await p.waitForTimeout(400)
      }
      const from = await foot(p)
      const frames = await pressed(p, times, gap)
      await settle(p)
      const drawer = times % 2 === 1
      expect(await p.locator('.attach-sheet').count(), 'the drawer at the end').toBe(drawer ? 1 : 0)
      // Pressed so fast that no keyboard had the time to come: that is down too.
      expect(await p.evaluate(() => document.documentElement.dataset['kb'] ?? 'closed'), 'the keyboard at the end').toBe(drawer ? 'closed' : 'open')
      expect(frames.at(-1)!.angle, 'the +').toBe(drawer ? 45 : 0)
      const gaps = frames.flatMap((r) => (r.sheet === null ? [] : [Math.round(r.sheet - r.box)]))
      expect(Math.max(...gaps) - Math.min(...gaps), 'how far the drawer slips from under the box').toBeLessThanOrEqual(1)
      // The drawer here is the bar alone, lower than the keyboard: the box may come down to it, never below.
      const floor = Math.max(...frames.slice(frames.findIndex((r) => r.box < low - 80)).map((r) => r.box))
      expect.soft(floor, 'the lowest the box stands once it has risen').toBeLessThan(low - 80)
    } finally { await p.context().close() }
  }, 60_000)
