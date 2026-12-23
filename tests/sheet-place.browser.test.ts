// Position and return (propagation bullet 4): a sheet keeps what he reads in place when its width
// changes. His profile, scrolled to its status rows and turned on its side and back, came back at
// its top: the sheet kept a pixel offset, which the other layout clamped.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { longProfile, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) await longProfile((f = await startFold()).hub) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const motion of ['reduce', 'no-preference'] as const)
  test.skipIf(!ready)(`phone (motion ${motion}): his profile, turned on its side and back, shows the row he was reading`, async () => {
    const p = await f.page('phone', { theme: 'dark' }, { ios: true })
    try {
      await p.emulateMedia({ reducedMotion: motion })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      const sheet = p.locator('.sheet.self-sheet > .sheet-scroll')
      await sheet.waitFor()
      await p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)))
      // What he reads: the box at the sheet's top edge, and how far into it. `start`: first scrolled
      // to the middle of the one about a third of the way down.
      const reading = (start = false) => sheet.evaluate((el, start) => {
        const crossing = () => {
          const box = el.getBoundingClientRect()
          return document.elementsFromPoint(box.left + box.width / 2, box.top + 1).find((at) => {
            for (let up: Element | null = at; up && up !== el; up = up.parentElement) if (/sticky|fixed|absolute/.test(getComputedStyle(up).position)) return false
            return at !== el && el.contains(at)
          }) ?? null
        }
        if (start) {
          el.scrollTop = 200
          const r = crossing()!.getBoundingClientRect()
          el.scrollTop += r.top + r.height / 2 - el.getBoundingClientRect().top
        }
        const box = crossing(), r = box?.getBoundingClientRect()
        return box && r ? { box: `${box.tagName} ${box.textContent!.trim().slice(0, 16)}`, into: Math.round(((el.getBoundingClientRect().top - r.top) / r.height) * 10) / 10 } : null
      }, start)
      await reading(true)
      // As a finger's scroll is: its scroll events out (WebKit sends them at its next frame).
      await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      const before = await reading()
      expect(before?.into).toBe(0.5)
      await p.setViewportSize({ width: 844, height: 390 })
      await p.waitForTimeout(600)
      await p.setViewportSize({ width: 390, height: 844 })
      await p.waitForTimeout(600)
      await expect.poll(() => reading()).toEqual(before)
    } finally { await p.context().close() }
  }, 60_000)
