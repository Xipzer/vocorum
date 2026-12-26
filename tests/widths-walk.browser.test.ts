// Every page at every width: each surface (surfaces-kit.ts) is opened once on a phone, an iPad and a computer, and as it
// stands there its window is drawn through all the widths and heights of that device; what does not fit is read at each
// (widths-kit.ts). So what is open is also seen to stay open while the window changes.
// WIDTHS=. walks all the sizes, with usual names, long ones, and the largest and smallest letters (at night); a plain run
// every surface at the hardest sizes with long names, and a round two of the four devices, in turn.
// SURFACES=, WIDTHS_ON=, WIDTHS_WITH= are regexes; WIDTHS_OUT=<dir> writes all finds and a picture of each.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { fillSurfaces, SCREENS, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'
import { misfits, type Find } from './widths-kit.ts'

const ALL = Boolean(process.env['WIDTHS']), out = process.env['WIDTHS_OUT']
const filter = (name: string, plain: RegExp) => (process.env[name] ? new RegExp(process.env[name]!) : plain)
type Size = readonly [width: number, height: number]
const over = (widths: number[], ...heights: number[]) => heights.flatMap((h) => widths.map((w): Size => [w, h]))
/** An iPad beside another app is narrow and as tall as ever; a computer's window can be low, at 200% lower still. */
/** `few`: how many of them a plain run looks at, the hardest first. */
const WALKS: Array<{ name: string; screen: Screen; few: number; sizes: Size[] }> = [
  { name: 'phone', screen: 'phone', few: 3, sizes: [[320, 844], [320, 568], [844, 390], [744, 1100], ...over([360, 375, 393, 430], 844), [375, 600], ...over([507, 639], 1100)] },
  { name: 'iPad', screen: 'iPad', few: 3, sizes: [[820, 1180], [1180, 820], [820, 600], ...over([981, 1024], 1180), ...over([1024, 1280, 1366], 820), [1180, 600]] },
  { name: 'computer', screen: 'computer', few: 2, sizes: [[820, 600], [1280, 900], [2560, 900], ...over([820, 981, 1024, 1180, 1440, 1920], 900), ...over([1024, 1280], 600)] },
  { name: 'small window', screen: 'computer', few: 2, sizes: [[380, 520], [720, 450], [744, 900], [639, 700], [507, 900]] },
]
/** What names, counts and letters he may have. */
const WITH: Record<string, { kept?: Record<string, string>; names?: true }> = { usual: {}, long: { names: true }, large: { kept: { chatFont: '24' } }, small: { kept: { chatFont: '12', messageDisplay: 'compact' } } }

const LONG = 'Move the whole harbour archive to the new shelves before the summer visitors come back to it'
/** The names on the page, as long as somebody may give them, each time it is drawn anew. */
const longNames = (p: Page) => p.evaluate((title) => {
  // A computer's in words with dashes, a channel's one word without a space, a person's several.
  const longer: Array<[names: RegExp, more: string]> = [[/^(workstation|studio|laptop)$/i, '-up-on-the-highest-floor'], [/^(website|kimaki|quiet|ideas|lounge)$/, 'andeverythingelsethatbelongstoit'], [/^(Sam|Robin|Garden)$/, ' who keeps the harbour lights']]
  const titles = ['Review the cover', 'Publish the preview', 'Sort the pictures', 'Tidy the changelog', 'Site speed', 'Pier', 'Every card', 'Import the archive', 'Shut for the winter', 'Fix footer on short turns', 'Harbour timetable', 'Release notes', 'Where things stand', 'Shop preview', 'Post the morning summary', 'Dark mode for the docs', 'Autumn labels']
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const at = node.parentElement!, words = node.nodeValue!, one = words.trim()
    if (at.closest('.markdown, textarea, svg, .button')) continue
    const more = longer.find(([names]) => names.test(one))?.[1]
    if (more) node.nodeValue = words.replace(one, one + more)
    else if (titles.includes(one)) node.nodeValue = words.replace(one, title)
    else if (/^\d{1,3}$/.test(one) && at.closest('.badge, [class*=count], [class*=badge]')) node.nodeValue = words.replace(one, '4821')
  }
}, LONG)

let f: Fold, s: Filled
beforeAll(async () => {
  if (!behaviour) return
  process.env['VOCORUM_DOCK'] = '1'
  f = await startFold()
  s = await fillSurfaces(f)
}, 180_000)
afterAll(async () => { await f?.stop() })

type Found = Find & { walk: string; mode: string; where: string; at: string[] }
const [onWalks, onModes] = [filter('WIDTHS_ON', /./), filter('WIDTHS_WITH', ALL ? /./ : /^long$/)]
for (const [mode, { kept, names }] of Object.entries(WITH)) for (const { name, screen, few, sizes } of inTurn(WALKS, 2)) {
  if (!onWalks.test(name) || !onModes.test(mode)) continue
  test.skipIf(!behaviour)(`every page fits at every width: ${name}, ${mode}`, async () => {
    const found = new Map<string, Found>(), own = SCREENS[screen]
    let looks = 0
    const page = f.page
    if (kept) f.page = (size, storage, more) => page(size, { ...storage, ...kept }, more)
    const missed = await walkSurfaces(f, s, screen, async (p, where) => {
      for (const [width, height] of ALL ? sizes : sizes.slice(0, few)) {
        await p.setViewportSize({ width, height })
        await atRest(p, '.app, [role="dialog"]')
        if (names) await longNames(p)
        looks++
        // Read again a moment later: a chat still on its way to its end is no find.
        let all = await misfits(p)
        if (all.length) { await p.waitForTimeout(250); const still = await misfits(p); all = still.filter((x) => all.some((y) => y.rule === x.rule && y.what === x.what)) }
        for (const one of all) {
          const key = `${one.rule} ${one.what} ${where}`, was = found.get(key), size = `${width}x${height}`
          if (was) { if (!was.at.includes(size)) was.at.push(size); continue }
          found.set(key, { ...one, walk: name, mode, where, at: [size] })
          if (!out) continue
          const [x, y, w, h] = one.box, clip = { x: Math.max(0, Math.min(x - 160, width - 480)), y: Math.max(0, Math.min(y - 100, height - 260)), width: Math.min(480, width), height: Math.min(260, height) }
          await p.evaluate(([x, y, w, h]) => { const i = document.createElement('i'); i.id = 'found-here'; i.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;outline:2px solid #ff2d95;left:${x}px;top:${y}px;width:${w}px;height:${h}px`; document.body.append(i) }, [x, y, w, h] as const)
          fs.mkdirSync(out, { recursive: true })
          await p.screenshot({ path: path.join(out, `${name}-${mode}-${key}-${size}.png`.replace(/[^\w.-]+/g, '_').slice(0, 180)), clip }).catch(() => {})
          await p.evaluate(() => document.getElementById('found-here')?.remove())
        }
      }
      await p.setViewportSize(own)
      await atRest(p, '.app, [role="dialog"]')
    })
    f.page = page
    const list = [...found.values()]
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${name}-${mode}.json`), JSON.stringify({ looks, missed, list }, null, 1)) }
    expect(list.map((x) => `${x.where}: ${x.rule} ${x.what} "${x.words}" by ${x.by} at ${x.at.join(' ')}`)).toEqual([])
    expect(missed, 'not reached, so not read').toEqual([])
  }, 3_600_000)
}
