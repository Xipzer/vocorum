// Scrolled down in a list, what he looks at stays where it is while rows come and go above it and below it, in each picture and
// with motion on (scroll-anchor.ts, rows-glide.ts): in a panel, and in a phone's drawer, whose panel is scrolled whole by the sheet
// it lies in. Under his finger nothing moves away, and while the list goes on from his finger nobody writes its place.
import path from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { held, scrollList, watchHeld } from './holds-kit.ts'

const check = test.skipIf(!ready)
const AT_WORK = ['Harbour map', 'Tide tables', 'Lamp list', 'Boat names', 'Rope lengths', 'Chart copies', 'Buoy lights', 'Ferry times', 'Quay repairs'], AT_REST = ['Net prices', 'Knot drawings', 'Shell counts']
const LIST = '.agents-panel .panel-body'
let f: Fold, script: string
const ids: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  script = (await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir, loader: 'ts', contents: `import { anchorScroll } from './scroll-anchor.ts'; import { rowsGlide } from './rows-glide.ts'; Object.assign(window, { anchorScroll, rowsGlide })` } })).outputFiles[0]!.text
  f = await startFold({ motion: true })
  for (const name of [...AT_WORK, ...AT_REST, 'New sails', 'New oars']) ids[name] = (await f.demo.kimaki.threads.create({ name })).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const now = Date.now()
const works = (title: string, ago: number) => ({ id: ids[title]!, title, state: 'busy', projectId: 'harbour', project: 'harbour', machine: 'desktop', since: new Date(now - ago * 60_000).toISOString(), runStartedAt: now - ago * 60_000, lastStep: `shell Reads the ${title.toLowerCase()}`, model: { id: 'claude-opus-5-5', provider: 'anthropic', effort: 'high' }, activity: { source: 'agent', working: true, workers: false } })
const rests = (title: string, ago: number, background = 2) => ({ ...works(title, ago), state: 'done', runStartedAt: undefined, lastStep: undefined, activity: { source: 'agent', working: false, workers: false, ...(background && { background }) } })
const all = () => [...AT_WORK.map((name, i) => works(name, i + 1)), ...AT_REST.map((name, i) => rests(name, 40 + i))]
const tell = (...sessions: Array<{ id: string }>) => { for (const s of sessions) f.hub.events.send('SESSION_STATE', s as never, { channelId: s.id }) }
const rows = (p: Page) => p.locator(`${LIST} .ov-title`).allTextContents()
async function running(size: 'phone' | { width: number; height: number } = 'phone', touch = true) {
  const p = await f.page(size, {}, { touch, ios: touch })
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions: all(), server_time_ms: now } }))
  await f.go(p, touch ? '#/channels' : '#/none')
  await openDashboardTab(p, 'Running', touch)
  await p.locator(`${LIST} .run-row`).first().waitFor()
  await p.waitForTimeout(700)
  return p
}

const soon = (title: string) => works(title, -1)
// What changes, and what the list is then.
const CHANGES: Record<string, { act: () => void; is: (rows: string[]) => boolean }> = {
  'one starts': { act: () => tell(soon('New sails')), is: (r) => r[0] === 'New sails' },
  'one of the background starts again': { act: () => tell(soon('Shell counts')), is: (r) => r[0] === 'Shell counts' },
  'one ends as another starts': { act: () => tell(rests('Harbour map', 1, 0), soon('New sails')), is: (r) => r[0] === 'New sails' && !r.includes('Harbour map') },
  'one begins its next run': { act: () => tell(soon('Tide tables')), is: (r) => r[0] === 'Tide tables' },
  'two start, one soon after the other': { act: () => { tell(soon('New sails')); setTimeout(() => tell(works('New oars', -2)), 120) }, is: (r) => r[0] === 'New oars' && r[1] === 'New sails' },
  'the last one of the background ends': { act: () => tell(rests('Shell counts', 42, 0)), is: (r) => !r.includes('Shell counts') },
}
for (const where of ['end', 'middle'] as const) check(`a phone, Running scrolled to its ${where}: all he sees stays by the pixel as agents start and end`, async () => {
  const p = await running({ width: 390, height: 600 })
  const found: Record<string, unknown> = {}
  try {
    for (const [name, { act, is }] of Object.entries(CHANGES)) {
      const at = await scrollList(p, LIST, where)
      expect(at, 'the list scrolls').toBeGreaterThan(100)
      await watchHeld(p, LIST)
      act()
      await expect.poll(async () => is(await rows(p)), { timeout: 5000 }).toBe(true)
      const { moved, went } = await held(p)
      if (moved.length || went.length) found[name] = { moved, went }
      tell(...all(), rests('New sails', 1, 0), rests('New oars', 1, 0))
      await expect.poll(() => rows(p), { timeout: 5000 }).toEqual([...AT_WORK, ...AT_REST])
      await p.waitForTimeout(400)
    }
    expect(found).toEqual({})
  } finally { await p.context().close() }
}, 120_000)

check('one that ends in view: what stands above it stays, and what is below closes the gap in one move', async () => {
  const p = await running()
  try {
    await scrollList(p, LIST, 'middle')
    // From where each sets out, by its name.
    await p.evaluate((list) => {
      const w = window as unknown as { sets: string[] }, { animate } = Element.prototype
      w.sets = []
      Element.prototype.animate = function (...how) {
        if (this.closest(list) && this.matches(':is(.ov-item, .run-row)')) w.sets.push(`${this.querySelector('.ov-title')?.textContent}: ${(how[0] as Keyframe[])[0]!['transform']}`)
        return animate.apply(this, how)
      }
    }, LIST)
    const above = p.locator(`${LIST} :is(.ov-item, .run-row)`, { hasText: 'Rope lengths' }), below = p.locator(`${LIST} :is(.ov-item, .run-row)`, { hasText: 'Buoy lights' }), before = (await above.boundingBox())!.y, under = (await below.boundingBox())!.y
    tell(rests('Chart copies', 6, 0))
    await expect.poll(async () => (await rows(p)).includes('Chart copies')).toBe(false)
    await p.waitForTimeout(700)
    expect(Math.abs((await above.boundingBox())!.y - before)).toBeLessThan(1)
    const gap = Math.round(under - (await below.boundingBox())!.y)
    expect(gap).toBe(52)
    const sets = await p.evaluate(() => (window as unknown as { sets: string[] }).sets)
    expect(sets[0]).toBe(`Buoy lights: translate(0px, ${gap}px)`)
    expect(new Set(sets).size, 'each goes once').toBe(sets.length)
  } finally { await p.context().close() }
}, 60_000)

check('at the very top a new one pushes the others down; under his finger nothing moves until he lets go', async () => {
  const p = await running()
  try {
    const row = p.locator(`${LIST} :is(.ov-item, .run-row)`, { hasText: 'Lamp list' }), at = (await row.boundingBox())!, before = at.y
    const finger = (type: 'touchstart' | 'touchend') => row.evaluate((el, type) => {
      const target = el.querySelector('.ov-title')!, make = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
      const old = (() => { try { new Touch({ identifier: 1, target, clientX: 0, clientY: 0 }); return false } catch { return true } })(), { left, top } = target.getBoundingClientRect()
      const touch = old ? make.createTouch!(window, target, 1, left, top, left, top) : new Touch({ identifier: 1, target, clientX: left, clientY: top }), list = (t: Touch[]) => (old ? make.createTouchList!(...t) : t) as unknown as Touch[]
      const on = type === 'touchstart' ? [touch] : []
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(on), targetTouches: list(on), changedTouches: list([touch]) }))
    }, type)
    await finger('touchstart')
    await watchHeld(p, LIST)
    tell(soon('New sails'))
    const { moved } = await held(p, 400)
    expect(moved).toEqual([])
    expect(await rows(p)).toEqual([...AT_WORK, ...AT_REST])
    await finger('touchend')
    await expect.poll(async () => (await rows(p))[0]).toBe('New sails')
    await expect.poll(async () => Math.round((await row.boundingBox())!.y - before)).toBe(52)
  } finally { await p.context().close() }
}, 60_000)

// A phone's page of a channel: the sheet scrolls all of it, under a head that stays.
check("a phone's drawer: its members stay where he sees them while something comes and goes above and below them", async () => {
  const p = await f.page({ width: 390, height: 480 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.channel-panel .panel-body').waitFor()
    await p.waitForTimeout(700)
    const body = p.locator('.sheet-layer.phone .panel-sheet .panel-body')
    // Long enough on any screen.
    await body.evaluate((el) => { for (let i = 0; i < 24; i++) { const row = document.createElement('div'); row.className = 'made'; row.textContent = `Row ${i}`; row.style.cssText = 'height: 44px; flex: none'; el.append(row) } })
    const found: Record<string, unknown> = {}
    for (const where of ['middle', 'end'] as const) for (const what of ['above', 'gone above', 'below'] as const) {
      if (what === 'gone above') await body.evaluate((el) => { el.prepend(Object.assign(document.createElement('div'), { className: 'gone', style: 'height: 90px; flex: none' })) })
      await p.waitForTimeout(300)
      expect(await scrollList(p, '.panel-sheet .panel-body', where)).toBeGreaterThan(200)
      await watchHeld(p, '.panel-sheet .panel-body')
      await body.evaluate((el, what) => {
        const row = Object.assign(document.createElement('div'), { className: 'came', textContent: 'It came', style: 'height: 90px; flex: none' })
        if (what === 'above') el.prepend(row)
        else if (what === 'gone above') el.querySelector('.gone')!.remove()
        else el.lastElementChild!.remove()
      }, what)
      const { moved, went } = await held(p)
      if (moved.length || went.length) found[`${what}, at the ${where}`] = { moved, went }
      await body.evaluate((el) => { el.querySelectorAll('.came, .gone').forEach((e) => e.remove()) })
    }
    expect(found).toEqual({})
  } finally { await p.context().close() }
}, 90_000)

// A list of its own on a bare page: the finger's events and the glide after it are made, as no test browser has them.
const rowsOf = (n: number, name = 'r') => Array.from({ length: n }, (_, i) => `<div class="row" id="${name}${i}">Row ${i}</div>`).join('')
const bare = async (css = '', inside = rowsOf(30), glides = 'list') => {
  const p = await f.page({ width: 390, height: 640 }, {}, { touch: true })
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<meta name="viewport" content="width=device-width"><style>* { box-sizing: border-box; margin: 0 } #list { height: 500px; overflow-y: auto; padding: 10px 0 20px } .row { height: 60px; margin-top: 8px } ${css}</style><div id="list">${inside}</div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  await p.evaluate((glides) => {
    const w = window as unknown as { anchorScroll: (el: HTMLElement) => () => void; rowsGlide: (el: HTMLElement) => () => void }
    w.anchorScroll(document.getElementById('list')!)
    w.rowsGlide(document.getElementById(glides)!)
  }, glides)
  return p
}
check('while the list goes on from his finger nobody writes its place, and what he sees goes on as it went; then the place is right', async () => {
  const p = await bare()
  try {
    const is = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!, wrote: number[] = []
      const goes = (top: number) => { own.set!.call(list, top) }
      Object.defineProperty(Element.prototype, 'scrollTop', { ...own, set(top: number) { wrote.push(top); own.set!.call(this, top) } })
      const touch = (type: string) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { touches: type === 'touchend' ? [] : [{ clientX: 20, clientY: 300 }], changedTouches: [] }); document.getElementById('r10')!.dispatchEvent(e) }
      goes(500); await frame(); await frame()
      const row = document.getElementById('r12')!, off: number[] = []
      touch('touchstart')
      // Down by 6 px a picture: under the finger, then by itself. In the middle of it a row comes above, and another goes.
      let at = 500
      for (let i = 0; i < 40; i++) {
        const was = row.getBoundingClientRect().top
        if (i === 5 || i === 22) list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
        if (i === 30) document.getElementById('r2')!.remove()
        if (i === 12) touch('touchend')
        at = own.get!.call(list) + 6
        goes(at)
        await frame()
        off.push(Math.round(row.getBoundingClientRect().top - was + 6))
      }
      const during = [...wrote], last = row.getBoundingClientRect().top
      await wait(900)
      return { off: off.filter(Boolean), during, after: wrote.length, last, then: row.getBoundingClientRect().top, margins: [...list.children].filter((el) => (el as HTMLElement).style.marginTop).length, at: own.get!.call(list), goesOn: at }
    })
    expect(is.off).toEqual([])
    expect(is.during).toEqual([])
    expect(is.after).toBe(1)
    expect(Math.abs(is.then - is.last)).toBeLessThan(1)
    expect(is.margins).toBe(0)
    // Two of 68 came above, one went.
    expect(is.at - is.goesOn).toBe(68)
  } finally { await p.context().close() }
}, 60_000)

check('what changes out of his sight is not drawn on its way, and a row that rises past those he sees does not fly over them', async () => {
  const p = await bare()
  try {
    const is = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      list.scrollTop = 500; await frame(); await frame()
      const goes = async (act: () => void) => { act(); await wait(0); const ids = [...list.children].filter((el) => el.getAnimations().length).map((el) => el.id || 'new'); await wait(500); return ids }
      const row = () => Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' })
      return {
        above: await goes(() => list.prepend(row())),
        below: await goes(() => list.append(row())),
        rises: await goes(() => list.prepend(document.getElementById('r11')!)),
        ends: await goes(() => document.getElementById('r12')!.remove()),
      }
    })
    expect(is.above).toEqual([])
    expect(is.below).toEqual([])
    // Those below the gap close it, and the one that rose goes nowhere he could see.
    expect(is.rises).not.toContain('r11')
    expect(is.rises[0]).toBe('r12')
    expect(is.ends[0]).toBe('r13')
    expect(is.ends).not.toContain('r10')
  } finally { await p.context().close() }
}, 60_000)

check('what he presses stays under his hand, at the very top of a list too', async () => {
  const p = await bare()
  try {
    const row = p.locator('#r2'), at = (await row.boundingBox())!, off = async () => Math.abs((await row.boundingBox())!.y - at.y)
    const comes = () => p.evaluate(() => { document.getElementById('list')!.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' })) })
    await p.mouse.move(at.x + 40, at.y + 20)
    await p.mouse.down()
    await comes()
    await p.waitForTimeout(400)
    expect(await off()).toBeLessThan(1)
    await p.mouse.up()
    await p.waitForTimeout(400)
    expect(await off()).toBeLessThan(1)
    // Back at the top, with nothing pressed, a new one pushes the rest down.
    await p.evaluate(() => { document.getElementById('list')!.scrollTop = 0 })
    await p.waitForTimeout(100)
    const top = (await row.boundingBox())!.y
    await comes()
    await p.waitForTimeout(500)
    expect((await row.boundingBox())!.y - top).toBeCloseTo(68, 0)
  } finally { await p.context().close() }
}, 60_000)

const does = (p: Page, act: string, at: Record<string, number>, look: string[]) => p.evaluate(async ({ act, at, look }) => {
  const by = (id: string) => document.getElementById(id)!, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
  for (const [id, top] of Object.entries(at)) by(id).scrollTop = top
  await wait(400)
  const stood = look.map((id) => by(id).getBoundingClientRect().top), tops = Object.keys(at).map((id) => by(id).scrollTop)
  const row = (id = 'new') => Object.assign(document.createElement('div'), { className: 'row', id, textContent: 'New' })
  ;(new Function('by', 'row', act) as (...a: unknown[]) => void)(by, row)
  await wait(0)
  const glides = document.getAnimations().length
  await wait(500)
  return { went: look.map((id, i) => Math.round(by(id).getBoundingClientRect().top - stood[i]!)), scrolled: Object.keys(at).map((id, i) => Math.round(by(id).scrollTop - tops[i]!)), glides }
}, { act, at, look })

check('a list that something over it moves whole has gone nowhere itself: at its next word none of its rows comes back from where it was', async () => {
  for (const at of [0, 300]) {
    const p = await bare('', `<div id="over" class="row"></div><div id="rows">${rowsOf(30)}</div>`, 'rows')
    const is = { went: [0], glides: 0 }
    try {
      await does(p, '', at ? { list: at } : {}, [])
      // At once and without a word, as a part over it opens or a picture gives way. Then the list changes, then both do in one step.
      expect(await does(p, 'by("over").style.height = "200px"', {}, ['r5']), `${at}`).toMatchObject(at ? is : { went: [140], glides: 0 })
      expect(await does(p, 'by("r5").textContent = "Another word"', {}, ['r5']), `${at}`).toMatchObject(is)
      expect(await does(p, 'by("over").style.height = "100px"; by("r5").textContent = "And one more"', {}, ['r5']), `${at}`).toMatchObject(at ? is : { went: [-100], glides: 0 })
      expect(await does(p, 'by("over").remove(); by("r5").textContent = "The last"', {}, ['r5']), `${at}`).toMatchObject(at ? is : { went: [-108], glides: 0 })
      // What its own rows do is seen as ever.
      expect((await does(p, 'by("r5").remove()', {}, [])).glides, `${at}`).toBeGreaterThan(0)
    } finally { await p.context().close() }
  }
}, 60_000)
