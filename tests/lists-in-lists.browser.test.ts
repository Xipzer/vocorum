// What moves in a list glides there (rows-glide.ts). A list may stand in another (a group in a page of settings): a row is moved by
// the inner one alone, and pressed again on the way it goes on from where it is drawn.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
let browser: Browser, script: string
beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  script = (await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir, loader: 'ts', contents: `import { rowsGlide } from './rows-glide.ts'; Object.assign(window, { rowsGlide })` } })).outputFiles[0]!.text
  browser = await chromium.launch({ executablePath })
}, 60_000)
afterAll(async () => { await browser?.close() })

check('a row of a list in a list, pressed again on its way, goes on from where it is', async () => {
  const p = await browser.newPage()
  // At an address of its own: a blank page has no storage.
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: '<div id="page"><section id="group"><div id="open"></div><p id="under">Under it</p></section><p id="last">Last</p></div>' }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const most = await p.evaluate(async () => {
    const at = (id: string) => document.getElementById(id)!, glide = (window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide
    glide(at('group'))
    glide(at('page'))
    const frame = () => new Promise(requestAnimationFrame), tops = { under: [] as number[], last: [] as number[] }
    const press = () => { const open = at('open'); if (open.firstChild) open.replaceChildren(); else { const row = document.createElement('div'); row.style.height = '300px'; open.append(row) } }
    await frame(); await frame()
    for (let i = 0; i < 60; i++) {
      if (i % 7 === 0 && i < 28) press()
      await frame()
      for (const id of ['under', 'last'] as const) tops[id].push(at(id).getBoundingClientRect().top)
    }
    const most = (of: number[]) => Math.max(...of.map((y, i) => (i ? Math.abs(y - of[i - 1]!) : 0)))
    return { under: most(tops.under), last: most(tops.last), moved: Math.max(...tops.under) - Math.min(...tops.under) }
  })
  expect(most.moved).toBeGreaterThan(20)
  // A few frames may be lost on a busy computer: the whole way at once is 300.
  expect(most.under).toBeLessThan(200)
  expect(most.last).toBeLessThan(200)
})

check('what finds no room in its line any more goes to the next one from where it stood, and back; what only gets longer stays', async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<div id="list" style="width: 400px">
    <div style="display: flex; flex-wrap: wrap; gap: 6px"><b style="flex: 1 1 200px">Find</b><div id="filters" style="display: flex; gap: 6px"><i style="width: 80px">2 failed</i><i id="stopped" style="width: 80px">1 stopped</i></div></div>
    <div id="open"></div><p id="says" style="width: fit-content; margin: 0 0 0 auto">Read</p></div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const went = await p.evaluate(async () => {
    const el = (id: string) => document.getElementById(id)!, at = (id: string) => { const { left, right, top } = el(id).getBoundingClientRect(); return [left, right, top].map(Math.round) }
    ;(window as unknown as { rowsGlide: (list: HTMLElement) => () => void }).rowsGlide(el('list'))
    /** Where the two stood, where they are drawn as their way begins, and at its end. */
    const change = async (act: () => void) => {
      const all = () => ({ stopped: at('stopped'), says: at('says') }), stood = all()
      act()
      await new Promise((done) => setTimeout(done))
      const runs = document.getAnimations()
      for (const run of runs) { run.pause(); run.currentTime = 0 }
      const begins = all()
      for (const run of runs) run.finish()
      return { stood, begins, ends: all() }
    }
    const more = document.createElement('i')
    more.style.width = '80px'
    return [await change(() => { el('filters').append(more) }), await change(() => { more.remove() }), await change(() => { el('open').style.height = '30px'; el('says').textContent = 'Read by all of them' })]
  })
  const [out, back, longer] = went as [typeof went[number], typeof went[number], typeof went[number]]
  expect(out.begins).toEqual(out.stood)
  expect(out.ends.stopped[0]).toBeLessThan(out.stood.stopped[0]! - 100)
  expect(out.ends.stopped[2]).toBeGreaterThan(out.stood.stopped[2]!)
  expect(back.begins).toEqual(back.stood)
  expect(back.ends).toEqual(out.stood)
  // Its end stands at the edge, and its words begin further left from the first frame.
  expect(longer.begins.says).toEqual([longer.ends.says[0], longer.stood.says[1], longer.stood.says[2]])
  expect(longer.ends.says[0]).toBeLessThan(longer.stood.says[0]! - 20)
})
