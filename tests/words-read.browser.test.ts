// Every word over what really lies under it, on every surface: Light, Ash and the themes with a colour of their own lay the
// same words on other grounds than Dark, whose greys and accent were chosen first.
// And no slanted word loses a piece of its last letter.
// SURFACES (a pattern of the names in surfaces-kit.ts) walks only some of them.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { asDiscord, MEANT, weakInk } from './contrast-kit.ts'
import { inTurn } from './helpers.ts'
import { cutSlant } from './slant-kit.ts'
import { fillSurfaces, SURFACES, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'

const reads = behaviour && engine === 'chromium'
let f: Fold, filled: Filled
beforeAll(async () => {
  if (!reads) return
  process.env['VOCORUM_DOCK'] = '1'
  filled = await fillSurfaces(f = await startFold())
}, 180_000)
afterAll(async () => { await f?.stop() })

const CASES: Array<[name: string, screen: Screen, kept: Record<string, string>]> = [
  ['Light on a computer', 'computer', { theme: 'light' }],
  ['a light colour on a phone', 'phone', { theme: 'light', themeGradient: 'mint-apple' }],
  ['a dark colour on a computer', 'computer', { theme: 'dark', themeGradient: 'sunset' }],
  ['Light on a phone', 'phone', { theme: 'light' }],
  ['a light colour on a computer', 'computer', { theme: 'light', themeGradient: 'mint-apple' }],
  ['a dark colour on a phone', 'phone', { theme: 'dark', themeGradient: 'sunset' }],
  ['Ash on a computer', 'computer', { theme: 'ash' }],
  ['Ash on a phone', 'phone', { theme: 'ash' }],
]

test.skipIf(!reads)('a faint word is found, and one that is meant to be faint is not', async () => {
  const p = await f.page('desktop', { theme: 'light' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0 auto auto 0;z-index:99999;padding:8px;background:#fff"><b class="faint" style="color:#8a8a8a">Too faint</b> <b class="meant" style="color:#8a8a8a">So meant</b> <b class="plain" style="color:#666">Plain</b></div>'))
    const found = (await weakInk(p, { meant: ['.meant'] })).filter((w) => /faint|meant|plain/.test(w.at))
    expect(found).toEqual([expect.objectContaining({ what: 'Too faint', ink: '#8a8a8a', ground: '#ffffff' })])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!reads)('the hint in an empty field can be read in every theme, in a hollow of a card and on it', async () => {
  for (const theme of ['vocorum', 'light', 'ash', 'dark', 'onyx']) {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0 auto auto 0;z-index:99999;width:300px;padding:16px;background:var(--bg-3)"><label class="service-search"><input placeholder="On a card"></label><input class="forward-search" placeholder="In a hollow"></div>'))
      expect((await weakInk(p)).filter((w) => /On a card|In a hollow/.test(w.what)), theme).toEqual([])
    } finally { await p.context().close() }
  }
}, 90_000)

for (const [name, screen, kept] of inTurn(CASES, 1)) {
  test.skipIf(!reads)(`every word can be read: ${name}`, async () => {
    const weak = new Set<string>(), theirs = asDiscord(kept)
    const missed = await walkSurfaces(f, filled, screen, async (p, where) => {
      for (const w of await weakInk(p, { meant: MEANT })) if (!theirs(w)) weak.add(`${w.ratio} "${w.what}" ${w.ink} on ${w.ground}, ${w.at} (${where})`)
      for (const cut of await cutSlant(p)) weak.add(`${cut} (${where})`)
    }, undefined, undefined, SURFACES.map((one) => ({ ...one, kept: { ...one.kept, ...kept } })))
    expect([...weak]).toEqual([])
    expect(missed, 'not reached, so not read').toEqual([])
  }, 600_000)
}
