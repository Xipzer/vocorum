// A thread's talk on its screen (web/src/Talk.tsx), from the first word to the last: everything on it keeps its place as the
// talk goes on, his words as they are sent too, and in a small window the newest words of the reply are in view.
// Needs a web build and a Playwright Chromium.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (behaviour) { f = await startFold(); s = await fillSurfaces(f) } }, 180_000)
afterAll(async () => { await f?.stop() })

const read = (p: Page) => p.evaluate(() => {
  const box = (sel: string) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && [r.left, r.top, r.width].map(Math.round) }
  const stage = document.querySelector('.talk-screen .talk-stage')!, foot = stage.getBoundingClientRect().bottom
  return {
    places: { figure: box('.talk-screen .voice-figure'), words: box('.talk-stage-words'), controls: box('.talk-screen-controls'), ...(document.querySelector('.figure-tail') && { his: box('.figure-tail')!.slice(0, 2) }) },
    hidden: [Math.max(0, stage.scrollHeight - stage.clientHeight), ...[...document.querySelectorAll('.talk-screen .figure-tail')].map((el) => Math.max(0, Math.round(el.getBoundingClientRect().bottom - foot)))].some((n) => n > 0),
  }
})

for (const [screen, width, height] of [['phone', 440, 956], ['phone', 360, 640], ['phone', 320, 568], ['iPad', 507, 834], ['computer', 1440, 900], ['computer', 820, 600]] as Array<[Screen, number, number]>) {
  test.skipIf(!behaviour)(`a talk at ${width} by ${height}: nothing moves as it goes on, and the newest words are in view`, async () => {
    const at: Record<string, Awaited<ReturnType<typeof read>>> = {}
    const missed = await walkSurfaces(f, s, screen, async (p, where) => { if (await p.locator('.talk-screen:not([data-leaving])').count()) at[where] = await read(p) }, /^a talk$/, { width, height })
    expect(missed).toEqual([])
    const all = Object.entries(at), whole = all.at(-1)![1].places
    expect(all.length).toBeGreaterThan(8)
    for (const [where, { places, hidden }] of all) {
      expect(places, where).toEqual(places.his ? whole : { ...whole, his: undefined })
      expect(hidden, `${where}: words under its edge`).toBe(false)
    }
  }, 180_000)
}
