// The foot of every page: on every surface (surfaces-kit.ts), in its states (states-kit.ts), long and short, the last thing ends
// clear of what covers the end of it, on a phone, an iPad and a computer. How it is read, and the numbers, are in foot-kit.ts.
// FOOT_ON=, SURFACES= are regexes; FOOT_OUT=<dir> writes every foot and a picture of each that falls short.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, expect, test, vi } from 'vitest'
import { appDress } from './app-dress-kit.ts'
import { atRest, behaviour, namedBars, startFold, turnBars, type Fold } from './fold-kit.ts'
import { feet, footShot, missing, type Foot } from './foot-kit.ts'
import { inTurn } from './helpers.ts'
import { STATES } from './states-kit.ts'
import { fillSurfaces, SCREENS, SURFACES, walkSurfaces, type Screen } from './surfaces-kit.ts'

const out = process.env['FOOT_OUT']
const filter = (name: string) => new RegExp(process.env[name] || '.')
/** `home`: the home bar's room. */
type Size = { width: number; height: number; top?: number; home?: number; side?: number }
/** As high as the screen is, for pages that are short, and as low as a small window, so that the others run on. */
const SIZES: Record<Screen, Size[]> = {
  phone: [{ width: 440, height: 956, top: 62, home: 34 }, { width: 440, height: 560, top: 62, home: 34 }, { width: 956, height: 440, home: 21, side: 62 }],
  iPad: [{ width: 834, height: 1194, top: 24, home: 20 }, { width: 1194, height: 640, top: 24, home: 20 }],
  computer: [{ width: 1440, height: 900 }, { width: 1100, height: 560 }],
}
/** Nearer on purpose: the place as the walk names it, how far from its edge it still ends, and why. */
const MEANT: Array<[place: RegExp, px: number, why: string]> = [
  [/^page: .* in div\.rail in nav\./, 5, 'the servers keep to the account panel the gap they have to each other'],
  [/^page: .* in div\.messages\.chat-history in html > body, over (div\.footer|span\.tip-line\.over-box|\.tally > span)$/, 15, 'a line over the message box, who writes or what is at work, stands in the room of the chat'],
  [/^page: button\.lightbox-react in div\.lightbox, over the home bar$/, 18, 'the bar under a picture stands still, as the message box does'],
  [/^(page: div\.attach-bar|bar: \.emoji-rail-item > \S+) in div\.attach-sheet/, -9, 'the actions of the + drawer and the groups of its emoji stand as low as Discord has them, measured on an iPhone'],
  [/^page: img\.emoji in div\.emoji-scroll in div\.attach-sheet\S*, over nav\.emoji-rail$/, 17, 'the emoji of a drawer keep to the groups under them a little more than the rows keep to each other'],
  [/^page: li\.upload-tile\S* in ul\.upload-tiles in html > body, over \.composer > textarea$/, 10, 'the files in the message box, over its field'],
  [/^card: li\.share-file in ul\.share-files in div\.modal\.share, over \.share-message > textarea$/, 0, 'the files of a message and its words are one, and the words bring the room of their field'],
  [/^card: iframe\.wsp-frame(\.wss-frame)? in aside\.workspace-pop\.panel, /, 0, 'a page an agent made fills its card, and has a foot of its own'],
  [/^page: .*, over div\.walk-card$/, -Infinity, 'the card of Show me stands before the page it tells of, clear of what it points at'],
]
const placeOf = (one: Foot) => `${one.of}: ${one.last} in ${one.box}${one.layer ? ` in ${one.layer}` : ''}, over ${one.cover.replace(/, (over|under) it$/, '')}`
const used = new Set<RegExp>()
const meant = (one: Foot) => {
  const why = MEANT.filter(([place, px]) => place.test(placeOf(one)) && (one.of === 'sheet' ? one.seen : one.free) >= px - 0.5)
  for (const [place] of why) used.add(place)
  return why.length > 0
}

/** From now on its pages have the bars of a screen and, on a phone and an iPad, are the app's; what this returns sets it back. */
const dress = (f: Fold, screen: Screen) => {
  const { page } = f
  f.page = async (...how) => { const p = await page(...how); await namedBars(p, { top: SIZES[screen][0]!.top ?? 0, bottom: SIZES[screen][0]!.home ?? 0 }); return p }
  const undress = screen === 'computer' ? () => {} : appDress(f)
  return () => { undress(); f.page = page }
}

let made: Promise<{ f: Awaited<ReturnType<typeof startFold>>; s: Awaited<ReturnType<typeof fillSurfaces>> }> | undefined
const surfaces = () => (made ??= (async () => { process.env['VOCORUM_DOCK'] = '1'; const f = await startFold(); return { f, s: await fillSurfaces(f) } })())
afterAll(async () => { await (await made)?.f.stop(); vi.useRealTimers() })

const walked = new Set<string>()
/** A walk of every surface goes in six parts: a test file has four minutes in a round. */
const PARTS = (Object.keys(SIZES) as Screen[]).flatMap((screen) => [0, 1, 2, 3, 4, 5].map((part) => ({ screen, part, title: `${screen}, ${part + 1} of 6` })))
for (const { screen, part, title } of inTurn(PARTS, 2)) {
  if (!filter('FOOT_ON').test(title)) continue
  test.skipIf(!behaviour)(`the last thing on a page ends clear of what covers its foot: ${title}`, async () => {
    const { f, s } = await surfaces(), undress = dress(f, screen), found = new Map<string, { one: Foot; by: number; where: string; at: string }>()
    const all: Array<Omit<Foot, 'at'> & { where: string; at: string }> = []
    const look = async (p: Page, where: string) => {
      const own = p.viewportSize()!, bars = (one: Size) => turnBars(p, { top: one.top ?? 0, bottom: one.home ?? 0, left: one.side ?? 0, right: one.side ?? 0 })
      for (const size of SIZES[screen]) {
        await p.setViewportSize({ width: size.width, height: size.height })
        await bars(size)
        await atRest(p, '.app, [role="dialog"], .sheet')
        for (const one of await feet(p, size.home ?? 0, Boolean(out))) {
          const at = `${size.width} by ${size.height}`, by = missing(one, size.home ?? 0), place = placeOf(one)
          if (out) all.push({ ...one, where, at })
          if (by <= 0 || meant(one) || (found.get(place)?.by ?? 0) >= by) continue
          found.set(place, { one, by, where, at })
          if (out) { fs.mkdirSync(out, { recursive: true }); await footShot(p, one, path.join(out, `${title.replace(/\W+/g, '-')}-${[...found.keys()].indexOf(place)}.png`)) }
        }
      }
      await p.setViewportSize(own)
      await bars({ ...SIZES[screen][0]!, side: 0 })
      await atRest(p, '.app, [role="dialog"], .sheet')
    }
    const missed = await walkSurfaces(f, s, screen, look, undefined, SCREENS[screen], [...SURFACES, ...STATES].filter((_, i) => i % 6 === part))
    undress()
    walked.add(title)
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${title.replace(/\W+/g, '-')}.json`), JSON.stringify({ missed, all }, null, 1)) }
    expect([...found].map(([place, { one, by, where, at }]) => `${where}, ${at}: ${place}: ${one.of === 'sheet' ? one.seen : one.free} px, ${Math.round(by * 10) / 10} short`)).toEqual([])
    expect(missed, 'not reached, so not read').toEqual([])
  }, 3_600_000)
}

test.skipIf(!behaviour || inTurn(PARTS, 2).length < PARTS.length || ['FOOT_ON', 'SURFACES'].some((name) => process.env[name]))('what ends nearer on purpose is still there', () => {
  expect(PARTS.map((one) => one.title).filter((title) => !walked.has(title)), 'walks that did not come to their end').toEqual([])
  expect(MEANT.filter(([place]) => !used.has(place)).map(([place]) => String(place)), 'meant so, and nowhere any more').toEqual([])
})

// What finds nothing is green for good: so it is shown a page of each kind, with its room and without.
const rows = (n: number) => Array.from({ length: n }, (_, i) => `<p>Row ${i + 1}</p>`).join('')
const SHOWN: Array<[what: string, html: string, short: string[]]> = [
  ['a long page that ends above the home bar', `<div class="page" style="padding-bottom:58px">${rows(40)}</div>`, []],
  ['a long page with the room of its sides', `<div class="page" style="padding-bottom:16px">${rows(40)}</div>`, ['page: Row 40, 36 short']],
  ['a short page whose button stands at the foot', `<div class="page" style="display:flex;flex-direction:column;padding-bottom:20px">${rows(2)}<button style="margin-top:auto">Done</button></div>`, ['page: Done, 34 short']],
  ['a list stretched to the window, that runs out through its own foot', `<div class="page" style="display:flex;padding:0"><nav style="padding-bottom:60px">${rows(40)}</nav></div>`, ['page: Row 40, 52 short']],
  ['the same, as tall as its rows', `<div class="page" style="display:flex;align-items:flex-start;padding:0"><nav style="padding-bottom:60px">${rows(40)}</nav></div>`, []],
  ['a list under a bar', `<div class="page" style="padding-bottom:56px">${rows(40)}</div><div class="bar">2 of 3</div>`, ['page: Row 40, 14 short']],
  ['a list free of its bar', `<div class="page" style="padding-bottom:80px">${rows(40)}</div><div class="bar">2 of 3</div>`, []],
  ['a list in a sheet, with a pager over its end', `<div class="sheet-layer phone"><div class="sheet" style="padding:0;height:400px"><div style="position:absolute;inset:0;overflow-y:auto;padding:16px 16px 84px">${rows(40)}</div><div class="bar" style="bottom:40px">2 of 3</div></div></div>`, ['page: Row 40, 14 short']],
  ['a sheet above the home bar', `<div class="sheet-layer phone"><div class="sheet" style="padding-bottom:34px"><button>Cancel</button></div></div>`, []],
  ['a sheet with the room of its sides', `<div class="sheet-layer phone"><div class="sheet" style="padding-bottom:16px"><button>Cancel</button></div></div>`, ['sheet: Cancel, 14 short']],
  ['a menu, and one whose last row stands on its edge', `<div class="menu" role="menu" style="top:40px;padding-bottom:8px">${rows(6)}</div><div class="menu" role="menu" style="top:320px;padding-bottom:1px">${rows(6)}</div>`, ['card: Row 6, 5 short']],
]
test.skipIf(!behaviour)('a page, a sheet and a menu that end too near are found, and no other', async () => {
  const { f } = await surfaces(), p = await f.browser.newPage({ viewport: { width: 400, height: 600 } })
  const sheet = `body { margin: 0; height: 600px; background: #111; color: #eee; font: 14px/20px sans-serif } p { margin: 0 } button { height: 40px; border: 0; border-radius: 8px; background: #55e; color: #fff }
    .page { position: fixed; inset: 0; box-sizing: border-box; overflow-y: auto; padding: 16px; background: #181818 }
    .bar { position: fixed; left: 8px; bottom: 12px; width: 200px; height: 40px; border-radius: 8px; background: #333 }
    .sheet { position: fixed; left: 0; right: 0; bottom: 0; padding: 100px 16px 0; border-radius: 24px 24px 0 0; background: #222 }
    .menu { position: fixed; left: 40px; width: 200px; padding: 8px 8px 0; border-radius: 8px; background: #333 }`
  try {
    for (const [what, html, short] of SHOWN) {
      await p.setContent(`<!doctype html><style>${sheet}</style>${html}`)
      const read = (await feet(p, 34)).map((one) => ({ one, by: missing(one, 34) })).filter(({ by }) => by > 0)
      expect.soft([...new Set(read.map(({ one, by }) => `${one.of}: ${one.words}, ${Math.round(by)} short`))], what).toEqual(short)
    }
  } finally { await p.close() }
}, 120_000)
