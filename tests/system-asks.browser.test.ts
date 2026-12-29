// What the system asks for: a contrast theme (its own few colours, no shadows), more contrast, less that is seen through. On one page
// of each kind what was told by a ground, a shadow or a colour is still told, and nobody who asked for nothing meets any of it.
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ratioOf, weakInk, MEANT } from './contrast-kit.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, SURFACES, walkSurfaces } from './surfaces-kit.ts'

const reads = behaviour && engine === 'chromium'
let f: Fold, filled: Awaited<ReturnType<typeof fillSurfaces>>
beforeAll(async () => { if (reads) filled = await fillSurfaces(f = await startFold()) }, 180_000)
afterAll(async () => { await f?.stop() })

const PAGES = SURFACES.filter((one) => ['cards', 'machines', 'settings', 'server settings', 'dialogs of a thread'].includes(one.name))
/** The parts that say something without a word: each has to stand out from what is around it. */
const SAYS = ['.settings-switch', '.settings-dot', '.settings-search', '.select-trigger', '.measure-bar', '.st', '.avatar', '.button', '.settings-input']

/** Those of them that are on the page and cannot be told from their ground, three to one. */
async function lost(p: Page): Promise<string[]> {
  const at = await p.evaluate((says) => says.flatMap((what) => {
    const el = [...document.querySelectorAll(what)].find((one) => {
      const r = one.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2), edge = document.elementFromPoint(r.x + 2, r.y + r.height / 2)
      return r.width > 3 && r.x > 2 && r.y > 2 && r.right < innerWidth - 2 && r.bottom < innerHeight - 2 && !one.closest(':disabled, [aria-disabled=true]') && Boolean(edge && (one.contains(edge) || edge.contains(one)) && hit && (one.contains(hit) || hit.contains(one) && hit.closest('button, label') === one.closest('button, label')))
    })
    const r = el?.getBoundingClientRect()
    return r ? [{ what, words: el!.textContent!.trim().slice(0, 24), x: Math.floor(r.x) - 2, y: Math.floor(r.y) - 2, width: Math.ceil(r.width) + 4, height: Math.ceil(r.height) + 4 }] : []
  }), SAYS)
  const out: string[] = []
  for (const { what, words, ...clip } of at) {
    const { data, info } = await sharp(await p.screenshot({ clip })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const dot = (x: number, y: number) => { const n = (y * info.width + x) * 3; return [data[n]!, data[n + 1]!, data[n + 2]!] as [number, number, number] }
    // Straight across its middle, over the edge: words inside do not count for what has an edge of its own.
    const row = Math.floor(info.height / 2), line = Array.from({ length: Math.min(Math.floor(info.width / 2), 9) }, (_, x) => dot(x, row))
    // A face has the colour he gave it: it is there, as pale as that may be.
    if (!line.some((c) => ratioOf(c, line[0]!) >= (what === '.avatar' ? 1.3 : 3))) out.push(`${what} "${words}" ${JSON.stringify(clip)}`)
  }
  return out
}

test.skipIf(!reads)('under a contrast theme every sign, switch, field and face is seen, and what is chosen is marked', async () => {
  const bad = new Set<string>()
  const missed = await walkSurfaces(f, filled, 'computer', async (p, where) => {
    await p.emulateMedia({ forcedColors: 'active' })
    // A page still on its way is looked at once more.
    if ((await lost(p)).length) { await p.waitForTimeout(500); for (const what of await lost(p)) bad.add(`${what} (${where})`) }
    const unmarked = await p.evaluate(() => [...document.querySelectorAll('.channel.active, .settings-nav-item[aria-current]')].filter((el) => el.checkVisibility() && getComputedStyle(el).outlineStyle === 'none').length)
    if (unmarked) bad.add(`the chosen row (${where})`)
    await p.emulateMedia({ forcedColors: 'none' })
  }, undefined, undefined, PAGES)
  expect([...bad]).toEqual([])
  expect(missed, 'not reached, so not read').toEqual([])
}, 400_000)

for (const theme of ['dark', 'light'])
  test.skipIf(!reads)(`with more contrast words stand seven to one from their ground; ${theme}`, async () => {
    const weak = new Set<string>()
    const missed = await walkSurfaces(f, filled, 'computer', async (p, where) => {
      await p.emulateMedia({ contrast: 'more' })
      for (const w of await weakInk(p, { meant: MEANT, more: true })) weak.add(`${w.ratio} "${w.what}" ${w.ink} on ${w.ground}, ${w.at} (${where})`)
      await p.emulateMedia({ contrast: 'no-preference' })
    }, undefined, undefined, PAGES.map((one) => ({ ...one, kept: { ...one.kept, theme } })))
    expect([...weak]).toEqual([])
    expect(missed, 'not reached, so not read').toEqual([])
  }, 400_000)

test.skipIf(!reads)('a control over a picture has a ground of its own where nothing should be seen through, and only there', async () => {
  const p = await f.page('desktop', {})
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const ground = () => p.evaluate(() => { const el = Object.assign(document.createElement('div'), { className: 'media-play' }); document.body.append(el); const c = getComputedStyle(el).backgroundColor; el.remove(); return c })
    expect(await ground()).toMatch(/\/|rgba/)
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
    expect(await ground()).toBe('rgb(0, 0, 0)')
  } finally { await p.context().close() }
}, 60_000)
