// Back in the app after another app was in front (his iPad, Smart Keyboard attached): whatever
// the keyboard left (a docked height, a frame scrolled to show the box, the app's last word of a
// keyboard that is gone) is measured again, and the chat's header, the box and the user panel are
// on the screen.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const inView = (p: import('playwright-core').Page) => p.evaluate(() => {
  const on = (sel: string) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= -1 && r.bottom <= innerHeight + 1 }
  return { header: on('.app .chat-header'), box: on('.app .composer'), panel: on('.user-panel') }
})

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: coming back to the app puts the header, the box and the user panel back on the screen`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await expect.poll(() => inView(p)).toEqual({ header: true, box: true, panel: true })
    // What another app's keyboard may leave: a docked height the size of the old screen, the frames
    // scrolled to show the box, the app's word of a keyboard that is no longer there; no field focused.
    await p.evaluate(() => {
      const r = document.documentElement
      r.dataset['keyboard'] = 'open'
      r.style.setProperty('--app-height', `${innerHeight + 300}px`)
      for (const sel of ['.app > .chat', '.app > section', '.app > .sidebar']) { const el = document.querySelector(sel) as HTMLElement | null; if (el) el.scrollTop = 120 }
      window.scrollTo(0, 200)
      ;(document.activeElement as HTMLElement | null)?.blur()
    })
    // Back in front.
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(() => inView(p)).toEqual({ header: true, box: true, panel: true })
    expect(await p.evaluate(() => [document.documentElement.dataset['keyboard'] ?? null, document.documentElement.style.getPropertyValue('--app-height')])).toEqual([null, ''])
    await p.context().close()
  }, 60_000)
}
