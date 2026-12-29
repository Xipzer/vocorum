// What comes into a dialog above something else in it makes its room in one move: the card grows, and what stands under the new
// line goes with it. It had moved at once and come back with the card, and a sheet still on its way in took its new height in one frame.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { channels, dialog, fillSurfaces, menu, people, pick, SCREENS, type Filled, type Walk } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (!behaviour) return; f = await startFold({ motion: true }); s = await fillSurfaces(f) }, 180_000)
afterAll(async () => { await f?.stop() })

for (const screen of ['phone', 'computer'] as const) test.skipIf(!behaviour)(`${screen}: an answer that comes into Share with, early or late, moves nothing at once`, async () => {
  const touch = screen === 'phone', p = await f.page(SCREENS[screen], { theme: 'dark' }, { touch, ios: touch })
  try {
    p.setDefaultTimeout(15_000)
    let answers = 0
    const at = { p, f, s, screen, touch, press: async (on) => { await atRest(p); await (touch ? on.tap() : on.click()) }, look: async () => {} } satisfies Walk
    await people(at)
    await channels(at, f.demo.thread.id)
    await p.route('**/client/shares/found', async (r) => { await new Promise((done) => setTimeout(done, answers)); await r.fallback() })
    // He presses as the sheet still comes in, and once it stands; the answer finds the first move on its way, and over.
    for (const late of [100, 700]) for (answers of [0, 120, 400]) {
      await watchLeaps(p)
      await menu(at, p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`))
      await pick(at, 'Share with…')
      const ask = dialog(at, /^Share/)
      await ask.locator('.modal-footer').waitFor()
      await p.waitForTimeout(late)
      await ask.getByRole('radio', { name: 'Everything so far' }).dispatchEvent('click')
      await ask.getByRole('button', { name: 'Look' }).waitFor()
      await atRest(p)
      await p.waitForTimeout(300)
      expect((await leaps(p)).found.map((l) => `${Math.round(l.x)}, ${Math.round(l.y)}: ${l.what.slice(0, 120)}`), `pressed after ${late} ms, answered after ${answers}`).toEqual([])
      await p.keyboard.press('Escape')
      await ask.waitFor({ state: 'detached' })
      await p.waitForTimeout(300)
    }
  } finally { await p.context().close() }
}, 120_000)
