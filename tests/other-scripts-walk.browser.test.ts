// Names and words that are not English, on every surface (other-scripts-kit.ts): read in their own order, none of a letter cut off.
// Five minutes for a script and a screen: a round takes a quarter of one, the night all of WALKS. By hand any of them, whole:
// SCRIPTS=, SURFACES=, SCREENS= are regexes; SCRIPTS_OUT=<dir> writes all finds and a picture of every surface.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appDress } from './app-dress-kit.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { readScripts, SCRIPTS, speakIn, type Script, type Wrong } from './other-scripts-kit.ts'
import { STATES } from './states-kit.ts'
import { fillSurfaces, SURFACES, walkSurfaces, type Filled, type Screen } from './surfaces-kit.ts'

const out = process.env['SCRIPTS_OUT'], filter = (name: string) => new RegExp(process.env[name] || '.')
const WIDE: Record<Screen, { width: number; height: number }> = { computer: { width: 1440, height: 900 }, iPad: { width: 1024, height: 1366 }, phone: { width: 440, height: 956 } }
let f: Fold, s: Filled
beforeAll(async () => {
  if (!behaviour) return
  process.env['VOCORUM_DOCK'] = '1'
  f = await startFold()
  s = await fillSurfaces(f)
}, 180_000)
afterAll(() => f?.stop())

const EVERY = [...SURFACES, ...STATES], part = (n: number) => EVERY.filter((_, i) => i % 4 === n)
const WALKS: Array<[Script, Screen]> = [['Arabic', 'phone'], ['Thai', 'computer'], ['German', 'phone'], ['Arabic', 'iPad'], ['Chinese', 'phone'], ['emoji', 'computer'], ['mixed', 'phone']]
const CASES = ['SCRIPTS', 'SCREENS', 'SURFACES'].some((name) => process.env[name])
  ? (Object.keys(SCRIPTS) as Script[]).filter((one) => filter('SCRIPTS').test(one)).flatMap((script) => (['computer', 'iPad', 'phone'] as const).filter((one) => filter('SCREENS').test(one)).map((screen) => ({ script, screen, name: `${script} on a ${screen}`, surfaces: EVERY })))
  : WALKS.flatMap(([script, screen]) => [0, 1, 2, 3].map((n) => ({ script, screen, name: `${script} on a ${screen}, ${n + 1} of 4`, surfaces: part(n) })))
for (const { script, screen, name, surfaces } of inTurn(CASES, 1)) {
  test.skipIf(!behaviour)(name, async () => {
    const found = new Map<string, Wrong & { where: string[] }>(), undress = screen === 'computer' ? () => {} : appDress(f)
    let shot = 0
    const look = async (p: Page, where: string) => {
      const wrong = await readScripts(p)
      for (const one of wrong) { const key = `${one.rule} ${one.what} ${one.note.replace(/\d+/g, '')}`, had = found.get(key); if (had) { if (!had.where.includes(where)) had.where.push(where); if (one.by > had.by) Object.assign(had, one) } else found.set(key, { ...one, where: [where] }) }
      if (!out) return
      const dir = path.join(out, `${script}-${screen}`)
      fs.mkdirSync(dir, { recursive: true })
      await p.screenshot({ path: path.join(dir, `${String(++shot).padStart(3, '0')}-${where.replace(/[^\w]+/g, '-').slice(0, 60)}.png`) }).catch(() => {})
    }
    let missed: string[] = []
    try { missed = await walkSurfaces(f, s, screen, look, undefined, WIDE[screen], surfaces, (p) => speakIn(p, script)) } finally { undress() }
    const list = [...found.values()]
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${script}-${screen}.json`), JSON.stringify({ missed, list }, null, 1)) }
    // A mark a pixel or two lower than the box after its last line is the font's: what lies under it is the next line, unseen.
    expect(list.filter((one) => one.rule !== 'marks' || one.by > 2).map((one) => `${one.where[0]}: ${one.rule} ${one.what} “${one.words}” by ${one.by}, ${one.note}`)).toEqual([])
    // An emoji is a picture, in which no words are found.
    if (script === 'emoji') expect(missed.length).toBeLessThan(18)
    else expect(missed, 'not reached, so not read').toEqual([])
  }, 1_800_000)
}
