// A finger draws the + drawer (or the emoji picker) down: the message box comes with it, as when the drawer goes
// by itself. The drawer went alone, the box stayed at its height, and the gap (up to 59 px on his iPhone, 22 Dec)
// closed only after the finger was gone. As the app, whose keyboard lies over the page, in both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { liftOff, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const PHOTOS = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const all = Array.from({ length: 40 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1765500000000 - i * 600000, name: 'IMG_' + i + '.jpg' }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => cmd === 'photos_status' ? 'granted' : cmd === 'photos_recent' ? all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit) : base(cmd, args)
})()`

// WebKit reads a running move at the instant of each question, a fraction of a millisecond apart: the box is asked
// before and after the drawer.
type Frame = { sheet: number | null; before: number; box: number; last: number }
/** Where the drawer's top, the box's foot and the last message's foot are drawn now. */
const now = (p: Page) => p.evaluate((): Frame => {
  const y = (s: string, side: 'top' | 'bottom') => [...document.querySelectorAll(s)].at(-1)?.getBoundingClientRect()[side] ?? null
  return { before: y('.chat .composer-box', 'bottom')!, sheet: y('.attach-sheet', 'top'), box: y('.chat .composer-box', 'bottom')!, last: y('.chat-history .message', 'bottom')! }
})
/** Every frame of the next second, as drawn. */
const film = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __film?: Promise<unknown> }
  w.__film = new Promise((done) => {
    const frames: unknown[] = [], until = performance.now() + 1000
    const look = () => {
      const y = (s: string, side: 'top' | 'bottom') => [...document.querySelectorAll(s)].at(-1)?.getBoundingClientRect()[side] ?? null
      frames.push({ before: y('.chat .composer-box', 'bottom'), sheet: y('.attach-sheet', 'top'), box: y('.chat .composer-box', 'bottom'), last: y('.chat-history .message', 'bottom') })
      if (performance.now() < until) requestAnimationFrame(look)
      else done(frames)
    }
    requestAnimationFrame(look)
  })
})
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { __film: Promise<Frame[]> }).__film)
// 8 px each 40 ms: a finger with no throw in it.
const slow = (to: number) => Array.from({ length: Math.round(to / 8) }, (_, i) => [8 * (i + 1), 40 * (i + 1)] as const)

for (const what of ['photos', 'emoji'] as const)
  test.skipIf(!behaviour)(`as the app on a phone, the box comes down with the ${what} drawer under a finger, and back up with it`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick'] })
    try {
      await p.addInitScript(PHOTOS)
      await p.context().route('**/app/photos/thumb/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL }))
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.composer textarea').waitFor()
      await settle(p)
      const low = await now(p)
      const open = async () => {
        if (what === 'photos') { await p.locator('.composer .icon-button.attach').tap(); await p.locator('.attach-tile img').first().waitFor() }
        else { await p.getByRole('button', { name: 'Emoji', exact: true }).tap(); await p.locator('.emoji-drawer .emoji-cell').first().waitFor() }
        await settle(p)
        await p.waitForTimeout(100)
        return now(p)
      }
      const up = await open()
      expect(low.box - up.box, 'the drawer lifts the box').toBeGreaterThan(200)
      const grab = async () => { const b = (await p.locator('.attach-grab').boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
      const under = up.sheet! - up.box
      const slips = (rows: Frame[]) => Math.max(0, ...rows.filter((r) => r.sheet !== null).map((r) => {
        const box = r.sheet! - under
        return Math.max(Math.min(r.before, r.box) - box, box - Math.max(r.before, r.box))
      }))

      // Held 60 px down: all of it is 60 px lower.
      await stroke(p, await grab(), 'down', slow(64), true)
      const held = await now(p)
      expect(held.sheet! - up.sheet!, 'the drawer under the finger').toBeGreaterThan(40)
      expect(slips([held]), 'the box comes along').toBeLessThanOrEqual(1)
      expect(Math.abs(held.last - up.last - (held.box - up.box)), 'the messages come along').toBeLessThanOrEqual(1)

      // Let go there: it goes back up, in one piece, from where it was.
      await film(p)
      await liftOff(p)
      const back = await filmed(p)
      expect(slips(back), 'one piece on its way back').toBeLessThanOrEqual(1)
      expect(back.filter((r) => r.box < held.box - 2 && r.box > up.box + 2).length, 'frames on its way back up').toBeGreaterThan(2)
      expect(Math.abs(back.at(-1)!.box - up.box), 'back at its height').toBeLessThanOrEqual(1)

      // Further, and let go: it goes on down from the finger, never up first, in one piece.
      await stroke(p, await grab(), 'down', slow(120), true)
      const far = await now(p)
      expect(slips([far])).toBeLessThanOrEqual(1)
      await film(p)
      await liftOff(p)
      const gone = await filmed(p)
      expect(slips(gone), 'one piece on its way out').toBeLessThanOrEqual(1)
      expect(Math.min(...gone.map((r) => r.box)), 'never up first').toBeGreaterThanOrEqual(far.box - 1)
      await p.locator('.attach-sheet').waitFor({ state: 'detached' })
      await settle(p)
      const rest = await now(p)
      expect([Math.abs(rest.box - low.box), Math.abs(rest.last - low.last)].every((d) => d <= 1), `at rest as before: ${JSON.stringify([low, rest])}`).toBe(true)

      // A cancelled stroke, and the drawer opened again after it: at its height.
      expect(Math.abs((await open()).box - up.box), 'opened again').toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 60_000)

// iOS draws the text cursor itself, and set it once as the box sets off: it hung under the box until the keyboard
// was up. Until then the page asks for none; it has its colour again as the box comes to rest.
test.skipIf(!behaviour)('as the app on a phone, no text cursor is drawn while the keyboard carries the box up', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport'] })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea').first()
    await box.waitFor()
    await settle(p)
    const rows = await box.evaluate(async (el: HTMLTextAreaElement) => {
      const root = document.documentElement, frames: { y: number; caret: string }[] = []
      const own = getComputedStyle(el).caretColor
      el.focus()
      root.style.setProperty('--kb-duration', '250ms')
      root.style.setProperty('--kb-height', '336px')
      root.style.setProperty('--kb-cover', '336px')
      root.dataset['kbAt'] = String(Date.now())
      root.dataset['kb'] = 'open'
      window.dispatchEvent(new Event('vocorum:viewport'))
      const until = performance.now() + 700
      await new Promise<void>((done) => {
        const look = () => {
          frames.push({ y: el.getBoundingClientRect().bottom, caret: getComputedStyle(el).caretColor })
          if (performance.now() < until) requestAnimationFrame(look)
          else done()
        }
        requestAnimationFrame(look)
      })
      return { own, frames }
    })
    const end = rows.frames.at(-1)!, moving = rows.frames.filter((r) => Math.abs(r.y - end.y) > 2)
    expect(moving.length, 'frames on its way up').toBeGreaterThan(2)
    expect([...new Set(moving.map((r) => r.caret))], 'the cursor on its way').toEqual(['rgba(0, 0, 0, 0)'])
    expect(end.caret, 'the cursor at rest').toBe(rows.own)
    expect(end.caret).not.toBe('rgba(0, 0, 0, 0)')
  } finally { await p.context().close() }
}, 60_000)
