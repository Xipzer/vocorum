// Every surface as a picture, for one build to be laid beside another: what a day's changes did to pages they were not about.
// Runs only where LOOK_OUT names a folder. FOLD_WEB gives the build that is drawn; LOOK_SCREEN and LOOK_THEME what it is drawn on.
// The same build twice gives the same pictures: one minute for all that is told, one colour for every id, one surface after the other,
// and a picture is taken once nothing moves any more.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, HELD, SCREENS, SURFACES, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'

const OUT = process.env['LOOK_OUT'], SCREEN = (process.env['LOOK_SCREEN'] ?? 'phone') as Screen, THEME = process.env['LOOK_THEME'] ?? 'onyx'
const AT = Date.UTC(2026, 11, 28, 14, 20), TOLD = AT + 55_000
// An address the app draws as a code to scan is the same one each time.
const PORT = 49_317
const draws = behaviour && Boolean(OUT)

/** The hub's clock goes on from the held hour, so that what waits in it still ends. It goes by steps of six: a face without a picture has one of
 *  six colours by the moment in its id (src/own-colour.ts), here always the same. */
function hubsClock() {
  const Real = Date, from = Real.now(), now = () => AT + Math.floor((Real.now() - from) / 6) * 6
  globalThis.Date = new Proxy(Real, {
    construct: (_, args, as) => Reflect.construct(Real, args.length ? args : [now()], as) as object,
    apply: () => new Real(now()).toString(),
    get: (_, key) => key === 'now' ? now : Reflect.get(Real, key) as unknown,
  })
  return () => { globalThis.Date = Real }
}
/** The page's stands still within that minute, and what the hub made since then was made in it too, one after the other. What it says of
 *  a time some hours off ("until 14:20 tomorrow") is as far from that minute as it was from when the hub said it. */
const pagesClock = (p: Page) => p.addInitScript(({ at, told }) => {
  const Real = Date, HOUR = 3_600_000, held = (t: number) => {
    const since = (((t - at) % HOUR) + HOUR) % HOUR
    return t > at - HOUR && t <= at || t >= at + HOUR / 2 && t < at + HOUR || since >= HOUR / 2 ? t : t - since + Math.min(Math.floor(since / 20), told - at)
  }
  globalThis.Date = new Proxy(Real, {
    construct: (_, args, as) => Reflect.construct(Real, args.length ? args.length === 1 ? [held(new Real(args[0] as number).getTime())] : args : [told], as) as object,
    apply: () => new Real(told).toString(),
    get: (_, key) => key === 'now' ? () => told : key === 'parse' ? (s: string) => held(Real.parse(s)) : Reflect.get(Real, key) as unknown,
  })
  let seed = 7
  Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
}, { at: AT, told: TOLD })

/** What stands where: the classes of all that is drawn, for a change to be told by the part it is in. */
const parts = (p: Page) => p.evaluate(() => {
  const found: Array<[string, number, number, number, number]> = []
  for (const el of document.querySelectorAll('body *')) {
    if (!(el instanceof HTMLElement) && !(el instanceof SVGSVGElement)) continue
    const r = el.getBoundingClientRect(), name = typeof el.className === 'string' ? el.className : el.getAttribute('class') ?? ''
    if (!name || !r.width || !r.height || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue
    // What lies under a sheet is not what he sees.
    const top = document.elementFromPoint((Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2, (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2)
    if (top && !el.contains(top) && !top.contains(el)) continue
    found.push([name.trim(), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)])
  }
  return found
})

/** The picture once three in a row are the same: what loads is in, what glides has come to rest. */
async function drawn(p: Page) {
  await p.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((done) => { i.onload = i.onerror = done; setTimeout(done, 3000) }))) })
  let last = await p.screenshot({ animations: 'disabled' }), same = 0
  for (let n = 0; n < 40; n++) {
    await p.waitForTimeout(120)
    const now = await p.screenshot({ animations: 'disabled' })
    if (now.equals(last)) { if (++same === 2) return { png: now, still: true } } else same = 0
    last = now
  }
  return { png: last, still: false }
}

let f: Fold, s: Filled, back: () => void
beforeAll(async () => { if (!draws) return; back = hubsClock(); HELD.at = TOLD; process.env['VOCORUM_DOCK'] = '1'; f = await startFold({ port: PORT }); s = await fillSurfaces(f) }, 240_000)
afterAll(async () => { delete process.env['VOCORUM_DOCK']; await f?.stop(); back?.() })

test.skipIf(!draws)(`every surface on a ${SCREEN}, as a picture`, async () => {
  const to = path.join(OUT!, SCREEN)
  fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to, { recursive: true })
  // A surface that is walked once more leaves nothing of its first time.
  const files = new Map<string, string[]>(), taken = new Set<string>(), moving: string[] = []
  let fresh = true
  const missed = await walkSurfaces(f, s, SCREEN, async (p, where, surface) => {
    if (fresh) { for (const file of files.get(surface) ?? []) { taken.delete(file); for (const end of ['png', 'json']) fs.rmSync(path.join(to, `${file}.${end}`)) } files.set(surface, []); fresh = false }
    const plain = `${surface}--${where}`.replace(/[^\w]+/g, '-').slice(0, 120)
    let file = plain
    for (let n = 2; taken.has(file); n++) file = `${plain}-${n}`
    taken.add(file); files.get(surface)!.push(file)
    const { png, still } = await drawn(p)
    if (!still) moving.push(file)
    fs.writeFileSync(path.join(to, `${file}.png`), png)
    fs.writeFileSync(path.join(to, `${file}.json`), JSON.stringify({ surface, where, parts: await parts(p) }))
  }, null, SCREEN === 'iPad' ? { width: 834, height: 1194 } : SCREENS[SCREEN], SURFACES, async (p) => { fresh = true; await pagesClock(p); await p.addInitScript((t) => localStorage.setItem('theme', t), THEME) }, 1)
  fs.writeFileSync(path.join(to, 'walk.json'), JSON.stringify({ pictures: taken.size, missed, moving }))
  expect(taken.size).toBeGreaterThan(100)
}, 3_000_000)
