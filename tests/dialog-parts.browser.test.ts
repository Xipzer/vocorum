// What comes into a dialog above something else in it makes its room in one move: the card grows, and what stands under the new
// line goes with it. It had moved at once and come back with the card, and a sheet still on its way in took its new height in one frame.
import path from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { channels, dialog, fillSurfaces, menu, people, pick, SCREENS, type Filled, type Walk } from './surfaces-kit.ts'

let f: Fold, s: Filled, script: string
beforeAll(async () => {
  if (!behaviour) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  script = (await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir, loader: 'ts', contents: `import { cardGrows } from './card-grows.ts'; import { rowsGlide } from './rows-glide.ts'; Object.assign(window, { cardGrows, rowsGlide })` } })).outputFiles[0]!.text
  f = await startFold({ motion: true })
  s = await fillSurfaces(f)
}, 180_000)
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

// A panel of the test's own on a bare page, as the app draws one (09-dialogs.css): its body scrolls once it is as high as it may be.
const PANEL = `* { box-sizing: border-box; margin: 0 } body { height: 900px; display: grid; place-items: center }
  #panel { width: 400px; max-height: 400px; display: flex; flex-direction: column; overflow: hidden; background: #ddd } .panel-body { display: flex; flex-direction: column; overflow-y: auto } .panel-body > * { flex: none }
  #panel[data-grows] > .panel-body { flex: 1 1 auto; min-height: 0 } #panel[data-grows=''] > .panel-body { overflow-y: hidden } #inner[data-grows] { overflow: clip }`
const line = (id: string, high = 40) => `<div id="${id}" style="height: ${high}px">${id}</div>`
const ALONE = `${line('first')}<div id="more"></div>${line('heading')}`, NESTED = `${line('first')}<div id="more"></div><div id="inner">${line('in it')}</div>${line('heading')}${line('under it', 60)}`
type Case = { name: string; inside: string; /** Which boxes grow, in the order in which they are told of a change. */ grows: string[]; /** Moves its rows itself (rows-glide.ts). */ list?: string; /** After so many ms, so much more in that one. */ acts: Array<[number, string, number]> }
const CASES: Case[] = [
  { name: 'a panel that comes to its greatest height, changed twice', inside: `${ALONE}${line('under it', 240)}`, grows: ['panel'], acts: [[0, 'more', 60], [30, 'more', 60]] },
  { name: 'a panel whose body moves its rows itself', inside: ALONE, grows: ['panel'], list: 'body', acts: [[0, 'more', 60], [100, 'more', 60]] },
  ...[['told after it', ['panel', 'inner']], ['told before it', ['inner', 'panel']]].flatMap(([how, grows]) => [
    { name: `a box that grows in a panel that grows, ${how}`, inside: NESTED, grows, acts: [[0, 'inner', 60]] },
    { name: `a box that grows in a panel that grows, ${how}, and what stands over it on its way`, inside: NESTED, grows, acts: [[0, 'inner', 60], [60, 'more', 40], [80, 'more', 40]] },
  ] as Case[]),
]
for (const { name, inside, grows, list, acts } of CASES) test.skipIf(!behaviour)(`${name}: the heading under what comes goes down with it`, async () => {
  const p = await f.page({ width: 800, height: 900 }, {}, { touch: false })
  try {
    await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<style>${PANEL}</style><div id="panel" class="popout"><div id="body" class="panel-body">${inside}</div></div>` }))
    await p.goto('http://127.0.0.1:9877/')
    await p.addScriptTag({ content: script })
    await p.evaluate(({ grows, list }) => {
      const kit = window as unknown as Record<'cardGrows' | 'rowsGlide', (box: HTMLElement) => void>
      for (const id of grows) kit.cardGrows(document.getElementById(id)!)
      if (list) kit.rowsGlide(document.getElementById(list)!)
    }, { grows, list })
    await p.waitForTimeout(200)
    await watchLeaps(p)
    const { went, back } = await p.evaluate(async (acts) => {
      const top = () => document.getElementById('heading')!.getBoundingClientRect().top, tops = [top()]
      let on = true
      const each = () => requestAnimationFrame(() => { tops.push(top()); if (on) each() })
      each()
      for (const [after, id, high] of acts) {
        if (after) await new Promise((done) => setTimeout(done, after))
        document.getElementById(id)!.append(Object.assign(document.createElement('div'), { textContent: 'New', style: `height: ${high}px` }))
      }
      await new Promise((done) => setTimeout(done, 700))
      on = false
      return { went: top() - tops[0]!, back: Math.max(0, ...tops.slice(1).map((y, i) => tops[i]! - y)) }
    }, acts)
    expect(went, 'it went nowhere').toBeGreaterThan(20)
    // (WebKit goes on with a glide while it is asked, and not with the card's height: read by itself, a place there is of two moments.)
    if (engine !== 'webkit') expect(back, 'it went up on its way down').toBeLessThan(3)
    expect((await leaps(p)).found.map((l) => `${l.at} ms ${l.x}, ${l.y}: ${l.what}`)).toEqual([])
  } finally { await p.context().close() }
}, 30_000)
