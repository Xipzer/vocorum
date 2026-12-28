// Every box that scrolls, on every surface (surfaces-kit.ts), as a phone, an iPad and a computer show it, with motion on: scrolled
// to its middle and to its end, what he sees in it stays by the pixel, in each picture, while something comes in above it, goes
// above it and goes below it; and as something comes and goes right in view, all that stands above that (scroll-anchor.ts). It finds
// the boxes by itself: a new page is walked with its line in SURFACES.
// On a computer with the scrollbars that take room beside the rows. All of it takes a quarter of an hour, so a plain run walks a few surfaces, each time on another screen.
// SURFACES=. walks them all; SURFACES, SCREEN and EVERY=1 (each box on each surface, not each kind once) choose; WALK_OUT=<file> writes what was found.
import fs from 'node:fs'
import { afterAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { heldBoxes } from './holds-kit.ts'
import { apple, fillSurfaces, SCREENS, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'

// Low, so that much of it scrolls. (An iPad lower than 600 is a phone on its side.)
const LOW: Record<Screen, number> = { phone: 640, iPad: 620, computer: 560 }
const FEW = /^(agents|settings|dialogs of the server|workspace|page of a thread)$/
const { SURFACES, SCREEN, EVERY, WALK_OUT } = process.env
const screens = (['phone', 'iPad', 'computer'] as const satisfies Screen[]).filter((screen) => !SCREEN || screen === SCREEN)
let all: Promise<{ f: Fold; s: Filled }> | undefined
afterAll(async () => { await (await all)?.f.stop() })
for (const screen of SURFACES || SCREEN ? screens : inTurn(screens, 1)) test.skipIf(!ready)(`what he sees stays while things come and go above it, in it and below it, on every surface: ${screen}`, async () => {
  process.env['VOCORUM_DOCK'] = '1'
  const { f, s } = await (all ??= startFold({ motion: true, classicScrollbars: true, args: engine === 'chromium' ? ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] : [] }).then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const first: Record<string, string[]> = {}, found: typeof first = {}, read: string[] = [], known = new Set<string>(), again = new Set<string>()
  const walk = (wants: (box: string, where: string) => boolean, into: typeof found, only: RegExp) => walkSurfaces(f, s, screen, async (p, where, surface) => {
    // As a phone has it once something was written: the keyboard has been up, and from then on a foot can be eased.
    if (screen !== 'computer') await p.evaluate(() => { document.documentElement.dataset['kb'] = 'closed' })
    for (const { box, wrong } of await heldBoxes(p, (box) => wants(box, `${where}: ${box}`))) {
      read.push(`${where}: ${box}`)
      if (wrong.length) { into[`${where}: ${box}`] = wrong; again.add(surface) }
    }
  }, only, { ...SCREENS[screen], height: LOW[screen] }, undefined, screen === 'computer' ? undefined : apple)
  // Each kind of box once: what holds it is the same on every page.
  const missed = await walk((box) => EVERY === '1' || (!known.has(box) && !!known.add(box)), first, SURFACES ? new RegExp(SURFACES) : FEW)
  // What the other pages do meanwhile (a right is taken away, a channel made) changes a list too: what was found is read once more, alone.
  for (const surface of [...again]) missed.push(...await walk((_, where) => where in first, found, new RegExp(`^${surface}$`)))
  for (const where in first) if (read.indexOf(where) === read.lastIndexOf(where)) found[where] = first[where]!
  if (WALK_OUT) fs.writeFileSync(`${WALK_OUT}-${screen}.json`, JSON.stringify({ found, first, missed, read }, null, 1))
  expect(found).toEqual({})
  expect(missed, 'not reached, so not read').toEqual([])
  expect(read.length, 'boxes that scroll').toBeGreaterThan(SURFACES ? 0 : 4)
}, EVERY === '1' ? 3_600_000 : 1_800_000)
