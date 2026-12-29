// What moves in a list glides there (rows-glide.ts). A list may stand in another (a group in a page of settings): a row is moved by
// the inner one alone, and pressed again on the way it goes on from where it is drawn.
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, executablePath, webkitEnv, webkitRun } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

const check = test.runIf(!!executablePath)
let browser: Browser, script: string
beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  script = (await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir, loader: 'ts', contents: `import { lineGlide } from './line-glide.ts'; import { placesGlide } from './places-glide.ts'; import { rowsGlide } from './rows-glide.ts'; Object.assign(window, { lineGlide, placesGlide, rowsGlide })` } })).outputFiles[0]!.text
  browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) : await chromium.launch({ executablePath })) as Browser
}, 60_000)
afterAll(async () => { await browser?.close() })

check('a row of a list in a list, pressed again on its way, goes on from where it is', async () => {
  const p = await browser.newPage()
  // At an address of its own: a blank page has no storage.
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: '<div id="page"><section id="group"><div id="open"></div><p id="under">Under it</p></section><p id="last">Last</p></div>' }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  await watchLeaps(p)
  const moved = await p.evaluate(async () => {
    const at = (id: string) => document.getElementById(id)!, glide = (window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide
    glide(at('group'))
    glide(at('page'))
    const frame = () => new Promise(requestAnimationFrame), tops: number[] = []
    const press = () => { const open = at('open'); if (open.firstChild) open.replaceChildren(); else { const row = document.createElement('div'); row.style.height = '300px'; open.append(row) } }
    await frame(); await frame()
    for (let i = 0; i < 60; i++) {
      if (i % 7 === 0 && i < 28) press()
      await frame()
      tops.push(at('under').getBoundingClientRect().top)
    }
    return Math.max(...tops) - Math.min(...tops)
  })
  expect(moved).toBeGreaterThan(20)
  // Asked by its clock: of a glide that is over, WebKit on a busy computer tells for a frame where it was long before.
  expect((await leaps(p)).found).toEqual([])
})

check('a card on its way goes on as a whole when something else in the list changes', async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: '<div id="list"><div id="open"></div><div id="card" style="padding: 10px; background: #888"><p>What</p><p>Where</p></div><i id="more">1</i></div>' }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const went = await p.evaluate(async () => {
    const at = (id: string) => document.getElementById(id)!, card = at('card'), top = () => card.getBoundingClientRect().top
    ;(window as unknown as { rowsGlide: (list: HTMLElement) => () => void }).rowsGlide(at('list'))
    const was = top()
    at('open').append(Object.assign(document.createElement('div'), { style: 'height: 200px' }))
    await new Promise((done) => setTimeout(done))
    const by = [top() - was]
    at('more').textContent = '2'
    await new Promise((done) => setTimeout(done))
    by.push(top() - was)
    await Promise.all(card.getAnimations().map((run) => run.finished))
    return [...by.map((n) => n < 150), Math.round(top() - was)]
  })
  expect(went).toEqual([true, true, 200])
  await p.close()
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

check('what comes in by a way of its own is no row that moved: a sign and its sparks stand still as its words change, and a row that came so goes on from its place', async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<style>@keyframes flies { from { translate: 18px 16px; scale: 0 } } #spark, #came { animation: flies 200ms 100ms backwards }</style>
    <div id="list"><div id="room"></div><div id="sign" style="position: relative; width: 72px; height: 72px"><i id="spark" style="position: absolute; top: 0; left: 0; width: 8px; height: 8px"></i></div><b id="says">No bookmarks</b><p id="came">One row</p></div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const went = await p.evaluate(async () => {
    const el = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
    // As the list is drawn for the first time.
    const list = el('list'), parent = list.parentElement!
    list.remove(); parent.append(list)
    ;(window as unknown as { rowsGlide: (list: HTMLElement) => () => void }).rowsGlide(list)
    const change = async (act: () => void) => { act(); await wait(0); return ['spark', 'came'].map((id) => el(id).getAnimations().filter((a) => !(a instanceof CSSAnimation)).map((a) => (a.effect as KeyframeEffect).getKeyframes()[0]!['transform'])) }
    const coming = await change(() => { el('says').textContent = 'No reminders' })
    while (el('spark').getAnimations().length || el('came').getAnimations().length) await frame()
    await wait(100)
    return { coming, there: await change(() => { el('says').textContent = 'No bookmarks' }), moved: await change(() => { el('room').style.height = '40px'; el('says').textContent = 'No reminders' }) }
  })
  expect(went).toEqual({ coming: [[], []], there: [[], []], moved: [[], ['translate(0px, -40px)']] })
})

// A row of Settings whose words are lifted by the line that folds in under them, and stays as high as its button is.
check('what a fold has moved inside its row stands there: the next change in the list neither moves it once more nor fades it in', async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<style>#fold { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 100ms } #fold.open { grid-template-rows: 1fr } #line { min-height: 0; overflow: hidden } #row { display: flex; align-items: center; height: 64px }</style>
    <div id="list"><div id="room"></div><div id="row"><div><b id="label" style="display: block">Checking</b><div id="fold"><div id="line">Checked a moment ago</div></div></div><button>Check now<i id="ring"></i></button></div></div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const went = await p.evaluate(async () => {
    const el = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame), top = () => el('label').getBoundingClientRect().top
    ;(window as unknown as { rowsGlide: (list: HTMLElement) => () => void }).rowsGlide(el('list'))
    const change = async (act: () => void) => { act(); await new Promise((done) => setTimeout(done)); return ['label', 'fold', 'line', 'row'].flatMap((id) => el(id).getAnimations().filter((a) => !(a instanceof CSSTransition)).map((a) => `${id} ${JSON.stringify((a.effect as KeyframeEffect).getKeyframes()[0]!['transform'] ?? 'fades')}`)) }
    await frame(); await frame()
    const before = top()
    // On its way as well, and once it is there.
    el('fold').className = 'open'
    const opens = el('fold').getAnimations()[0]!
    opens.pause()
    opens.currentTime = 50
    await frame(); await frame()
    const halfway = await change(() => { el('ring').textContent = '.' })
    opens.finish()
    await frame(); await frame()
    return { lifted: Math.round(before - top()) > 5, halfway, there: await change(() => { el('ring').textContent = '..' }), moved: await change(() => { el('room').style.height = '40px'; el('ring').textContent = '...' }) }
  })
  expect(went).toEqual({ lifted: true, halfway: [], there: [], moved: ['row "translate(0px, -40px)"'] })
})

// A dialog comes in by growing to its size, and what it has read is there a moment later.
check('what stands in a dialog that still grows to its size is noted where it stands: a change after that moves only what it moves', async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<style>* { box-sizing: border-box } @keyframes pop { from { scale: 0.9 } } #dialog { width: 640.5px; padding: 20px; animation: pop 200ms -50ms linear paused } #list > div { height: 60px }</style>
    <div id="dialog"><div id="list"><div id="first">First<div id="room"></div></div><div>Second</div><div>Third</div><div id="last">Last</div></div></div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const went = await p.evaluate(async () => {
    const el = (id: string) => document.getElementById(id)!, list = el('list'), grows = el('dialog').getAnimations()[0]!
    ;(window as unknown as { rowsGlide: (list: HTMLElement) => () => void }).rowsGlide(list)
    const change = async (act: () => void) => { act(); await new Promise((done) => setTimeout(done)); return [...list.children].flatMap((row) => row.getAnimations().map((a) => `${row.id} ${String((a.effect as KeyframeEffect).getKeyframes()[0]!['transform'])}`)) }
    const growing = await change(() => { el('room').textContent = '.' })
    grows.finish()
    return { growing, grown: await change(() => { el('room').textContent = '..' }), moved: await change(() => { el('last').before(document.createElement('div')); el('room').textContent = '...' }) }
  })
  expect(went).toEqual({ growing: [], grown: [], moved: [' undefined', 'last translate(0px, -60px)'] })
})

// WebKit goes on with a page's glide while the page is asked where its things stand. Here every question finds it 1 px further.
check('a list that changes while its page is on its way: its rows go up or down, and not aside', async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<div id="list"><p id="says">Read</p>${'<p>A row</p>'.repeat(30)}<p id="last">Last</p></div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  const went = await p.evaluate(async () => {
    const list = document.getElementById('list')!, ask = Element.prototype.getBoundingClientRect
    let gone = 0
    Element.prototype.getBoundingClientRect = function () { const { x, y, width, height } = ask.call(this); return new DOMRect(x + (gone += 1), y, width, height) }
    ;(window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide(list)
    await new Promise(requestAnimationFrame)
    const more = document.createElement('div')
    more.style.height = '60px'
    document.getElementById('says')!.after(...Array.from({ length: 4 }, () => document.createElement('p')), more)
    await new Promise((done) => setTimeout(done))
    return [...new Set(document.getAnimations().map((a) => String((a.effect as KeyframeEffect).getKeyframes()[0]!['transform'])).filter((t) => t !== 'undefined'))].map((t) => t.split(',')[0])
  })
  expect([...new Set(went)]).toEqual(['translate(0px'])
})

// The screen goes on with a glide without the page, and what a busy page says of its place is that of the last frame it drew.
for (const [how, first, more] of [
  ['rows', '<div id="list"><div id="room"></div><p id="goes">It goes</p><p id="says">Read</p></div>', 'const room = document.getElementById("room"); room.style.height = "300px"; room.append("More")'],
  ['places', '<div id="list" style="display: flex"><div id="room" class="thing" style="width: 20px; height: 20px"></div><p id="goes" class="thing" style="width: 40px">It</p></div>', 'const more = document.createElement("div"); more.style.cssText = "width: 300px; height: 20px"; more.className = "thing"; document.getElementById("room").after(more)'],
  ['a line', '<div id="list" style="display: flex"><b id="room">A</b><b id="goes">It goes</b><b id="says">Read</b></div>', 'const more = document.createElement("b"); more.style.width = "300px"; document.getElementById("room").after(more)'],
] as const) check(`${how}: changed again while the page is busy, what is on its way goes on from where he sees it`, async () => {
  const p = await browser.newPage()
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: first }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  // Busy in the middle of its way, and until long after its end: how far off its place it sets out anew, and how far it was by the clock.
  for (const busy of [90, 500]) {
    const { way, sets, seen } = await p.evaluate(async ({ how, more, busy }) => {
      const list = document.getElementById('list')!, goes = document.getElementById('goes')!, kit = window as unknown as { rowsGlide: (el: HTMLElement) => () => void; lineGlide: (el: HTMLElement, piece: string) => { stop: () => void }; placesGlide: (el: HTMLElement, things: string, grounds: string) => () => void }
      const before = list.innerHTML, off = how === 'rows' ? kit.rowsGlide(list) : how === 'places' ? kit.placesGlide(list, '.thing', '.none') : kit.lineGlide(list, 'b').stop
      const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame) }
      const from = (run: Animation) => { const k = (run.effect as KeyframeEffect).getKeyframes()[0]!; return Math.max(...String(k['transform'] ?? k['translate']).match(/-?[\d.]+(?=px)/g)!.map((n) => Math.abs(Number(n)))) }
      await frames(3)
      ;(0, eval)(more)
      while (!goes.getAnimations().length) await Promise.resolve()
      const run = goes.getAnimations()[0]!
      await run.ready
      const way = from(run), began = Number(run.startTime)
      await frames(1)
      for (const until = performance.now() + busy; performance.now() < until;);
      list.append(document.createElement(how === 'a line' ? 'b' : 'p'))
      const at = Math.min(1, (performance.now() - began) / 300)
      await Promise.resolve()
      await new Promise((done) => queueMicrotask(() => queueMicrotask(() => done(null))))
      const next = goes.getAnimations().find((a) => a !== run), sets = next ? from(next) : 0
      // The same curve, by the browser.
      const clock = new Animation(new KeyframeEffect(null, null, { duration: 1, easing: 'cubic-bezier(0.42, 0, 0.58, 1)', fill: 'both' }))
      clock.currentTime = at
      const seen = way * (1 - clock.effect!.getComputedTiming().progress!)
      off()
      list.innerHTML = before
      return { way, sets, seen }
    }, { how, more, busy })
    expect(way, 'it did not go far').toBeGreaterThan(200)
    expect(Math.abs(sets - seen), `busy for ${busy} ms: it set out ${Math.round(sets)} px off its place, and was seen ${Math.round(seen)} px off`).toBeLessThan(20)
  }
})
