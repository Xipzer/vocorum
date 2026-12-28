// Scrolled down in a list, what he looks at stays where it is while rows come and go above it and below it, in each picture and
// with motion on (scroll-anchor.ts, rows-glide.ts): in a panel, and in a phone's drawer, whose panel is scrolled whole by the sheet
// it lies in. Under his finger nothing moves away, and while the list goes on from his finger nobody writes its place.
import path from 'node:path'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { held, scrollList, watchHeld } from './holds-kit.ts'

const check = test.skipIf(!ready)
const AT_WORK = ['Harbour map', 'Tide tables', 'Lamp list', 'Boat names', 'Rope lengths', 'Chart copies', 'Buoy lights', 'Ferry times', 'Quay repairs'], AT_REST = ['Net prices', 'Knot drawings', 'Shell counts']
const LIST = '.agents-panel .panel-body'
let f: Fold, script: string
const ids: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  script = (await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir, loader: 'ts', contents: `import { whenListRests } from './scroll-anchor.ts'; import { rowsGlide } from './rows-glide.ts'; import { cardGrows } from './card-grows.ts'; Object.assign(window, { whenListRests, rowsGlide, cardGrows })` } })).outputFiles[0]!.text
  f = await startFold({ motion: true, classicScrollbars: true, args: engine === 'chromium' ? ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] : [] })
  for (const name of [...AT_WORK, ...AT_REST, 'New sails', 'New oars']) ids[name] = (await f.demo.kimaki.threads.create({ name })).id
}, 120_000)
afterAll(async () => { await f?.stop() })
// What is put right as sizes are told must ask for none of them once more: a browser calls that an error of the page.
const errors: string[] = []
afterEach(() => { expect(errors.splice(0)).toEqual([]) })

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
type Bare = { /** Once the list has come to rest, and `ms` at least. */ rests: (ms: number) => Promise<void>; /** So much more room a box has at its foot than its page gave it. */ room: (el: Element) => number }
const bare = async (css = '', inside = rowsOf(30), glides = 'list', touch = true) => {
  const p = await f.page({ width: 390, height: 640 }, {}, { touch })
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('http://127.0.0.1:9877/', (r) => r.fulfill({ contentType: 'text/html', body: `<meta name="viewport" content="width=device-width"><style>* { box-sizing: border-box; margin: 0 } #list { height: 500px; overflow-y: auto; padding: 10px 0 20px } .row { height: 60px; margin-top: 8px } ${css}</style><div id="list">${inside}</div>` }))
  await p.goto('http://127.0.0.1:9877/')
  await p.addScriptTag({ content: script })
  await p.evaluate((glides) => {
    const w = window as unknown as Bare & { rowsGlide: (el: HTMLElement) => () => void; whenListRests: (el: HTMLElement, run: () => void) => void }
    w.rowsGlide(document.getElementById(glides)!)
    const own = new Map([...document.querySelectorAll('[id]')].map((el) => [el.id, parseFloat(getComputedStyle(el).paddingBottom)]))
    w.room = (el) => Math.round(parseFloat(getComputedStyle(el).paddingBottom) - own.get(el.id)!)
    // On a busy computer it comes to rest late.
    w.rests = async (ms) => { await new Promise((done) => setTimeout(done, ms)); await new Promise<void>((done) => w.whenListRests(document.getElementById(glides)!, done)); await new Promise(requestAnimationFrame) }
  }, glides)
  return p
}
for (const [how, fast, css] of [['', 6, ''], [', also in a flick as fast as a row is tall', 60, ''], [', also where its page eases the rows\' margins', 6, '.row { transition: margin 300ms }']] as const) check(`while the list goes on from his finger nobody writes its place, and what he sees goes on as it went; then the place is right${how}`, async () => {
  const p = await bare(css, rowsOf(120))
  try {
    const is = await p.evaluate(async (fast) => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!, wrote: number[] = []
      const goes = (top: number) => { own.set!.call(list, top) }
      Object.defineProperty(Element.prototype, 'scrollTop', { ...own, set(top: number) { wrote.push(top); own.set!.call(this, top) } })
      const touch = (type: string) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { touches: type === 'touchend' ? [] : [{ clientX: 20, clientY: 300 }], changedTouches: [] }); document.getElementById('r10')!.dispatchEvent(e) }
      goes(500); await frame(); await frame()
      const row = document.getElementById('r12')!, off: number[] = []
      touch('touchstart')
      // Down by so much a picture: under the finger, then by itself. In the middle of it a row comes above, and another goes.
      let at = 500
      for (let i = 0; i < 40; i++) {
        const was = row.getBoundingClientRect().top
        if (i === 5 || i === 22) list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
        if (i === 30) document.getElementById('r2')!.remove()
        if (i === 12) touch('touchend')
        at = own.get!.call(list) + fast
        goes(at)
        await frame()
        off.push(Math.round(row.getBoundingClientRect().top - was + fast))
      }
      const during = [...wrote], last = row.getBoundingClientRect().top
      await (window as unknown as Bare).rests(900)
      return { off: off.filter(Boolean), during, after: wrote.length, last, then: row.getBoundingClientRect().top, margins: [...list.children].filter((el) => getComputedStyle(el).marginTop !== '8px').length, at: own.get!.call(list), goesOn: at }
    }, fast)
    expect(is.off).toEqual([])
    expect(is.during).toEqual([])
    expect(is.after).toBe(1)
    expect(Math.abs(is.then - is.last)).toBeLessThan(1)
    expect(is.margins).toBe(0)
    // Two of 68 came above, one went.
    expect(is.at - is.goesOn).toBe(68)
  } finally { await p.context().close() }
}, 60_000)

check('at the end of a list what goes above or below him leaves what he sees where it is, also in the very step of his scroll', async () => {
  const p = await bare()
  try {
    const found = await p.evaluate(async () => {
      const w = window as unknown as { rowsGlide: (el: HTMLElement) => () => void; whenListRests: (el: HTMLElement, run: () => void) => void }
      const by = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      const touch = (type: string) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { touches: type === 'touchend' ? [] : [{ clientX: 20, clientY: 300 }], changedTouches: [] }); by('r10').dispatchEvent(e) }
      const found: string[] = []
      const place = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      // `asked`: something in the page asks for a size in that step too: as the rows go, and the browser fits the list's place there and
      // then; or as it hears of that, by an observer that is there longer than the list is held.
      const one = async (how: 'one scroll' | 'a wheel' | 'a finger', after: number, what: 'below' | 'above' | 'both', asked = '') => {
        const list = by('fresh').cloneNode(true) as HTMLElement
        list.id = 'list'
        by('list').replaceWith(list)
        const stop = w.rowsGlide(list), asks = new MutationObserver(() => { void list.scrollHeight })
        if (asked === 'by an observer') asks.observe(list, { childList: true })
        await frame()
        // Told at once of where it has gone: so what goes then goes in the same step, on a slow computer too.
        const goes = (top: number) => { list.scrollTop = top; list.dispatchEvent(new Event('scroll')) }
        if (how === 'one scroll') { list.scrollTop = 9999; await frame() } else {
          if (how === 'a finger') touch('touchstart')
          goes(1200)
          goes(9999)
          if (how === 'a finger') touch('touchend')
        }
        if (after) await wait(after)
        const row = by('r24'), was = row.getBoundingClientRect().top, off = new Set<number>(), look = () => off.add(Math.round(row.getBoundingClientRect().top - was))
        if (what !== 'above') for (const id of ['r27', 'r28', 'r29']) by(id).remove()
        if (what !== 'below') for (const id of ['r2', 'r3']) by(id).remove()
        if (asked === 'at once') void list.scrollHeight
        // Nobody writes its place while it goes on from his finger, unless the browser has done that itself.
        let wrote = 0
        Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => place.get!.call(list), set(to: number) { wrote++; place.set!.call(list, to) } })
        for (let i = 0; i < 3; i++) { await frame(); look() }
        if (how === 'a finger' && after === 0 && asked !== 'at once' && wrote) found.push(`${how}, ${what}, asked ${asked}: its place was written on its way`)
        delete (list as { scrollTop?: number }).scrollTop
        const rests = async () => { await frame(); await frame(); await new Promise<void>((done) => w.whenListRests(list, done)); await frame() }
        await rests(); look()
        const gap = () => Math.round(list.getBoundingClientRect().bottom - list.lastElementChild!.getBoundingClientRect().bottom), stood = gap()
        // Up a little, less than the room that holds it: all goes by as much, and the room gets less by that.
        const seen = row.getBoundingClientRect().top
        list.scrollTop -= 60; await frame()
        const went = [Math.round(row.getBoundingClientRect().top - seen)]
        await rests(); went.push(Math.round(row.getBoundingClientRect().top - seen))
        list.scrollTop = list.scrollHeight; await rests()
        const less = [stood, gap()]
        // Up past all of it, and back to the end: the list ends at its last row.
        list.scrollTop -= 300; await rests()
        list.scrollTop = list.scrollHeight; await rests()
        const moved = [...off].filter(Boolean), says = `${how}, ${after} ms after it, ${what}${asked && `, asked ${asked}`}: `
        if (moved.length || gap() !== 20 || (window as unknown as Bare).room(list)) found.push(`${says}went ${moved.join(' and ')}, ends ${gap()} above its foot`)
        const way = what === 'above' ? '20 then 20' : `${20 + 3 * 68} then ${20 + 3 * 68 - 60}`
        if (went.some((by) => by !== 60) || less.join(' then ') !== way) found.push(`${says}he drew it by 60 and it went ${went.join(' and ')}, its end stood ${less.join(' then ')} above its foot`)
        stop()
        asks.disconnect()
      }
      const fresh = by('list').cloneNode(true) as HTMLElement
      fresh.id = 'fresh'
      document.body.append(Object.assign(document.createElement('div'), { hidden: true }))
      document.body.lastElementChild!.append(fresh)
      for (const how of ['one scroll', 'a wheel', 'a finger'] as const) for (const what of ['below', 'above', 'both'] as const) {
        for (const after of [0, 90, 500]) await one(how, after, what)
        for (const asked of ['at once', 'by an observer']) await one(how, 0, what, asked)
      }
      return found
    })
    expect(found).toEqual([])
  } finally { await p.context().close() }
}, 180_000)

check('more than a view is tall goes at the end of a list: what is left of what he sees stays there, and sets off from nowhere', async () => {
  // With rows that glide to their places, and with none.
  for (const glides of ['list', 'r0']) {
    const p = await bare('', rowsOf(60), glides)
    try {
      expect(await p.evaluate(async () => {
        const list = document.getElementById('list')!, by = (id: number) => document.getElementById(`r${id}`)!, { rests, room } = window as unknown as Bare, is: string[] = []
        for (const [what, goes, stays] of [['above him', [4, 13], 59], ['above him, and the last one', [14, 23, 59], 55], ['all he sees but the last', [44, 57], 58]] as const) {
          list.scrollTop = 0
          await rests(400)
          list.scrollTop = 9999
          await rests(400)
          const row = by(stays), was = row.getBoundingClientRect().top, off = new Set<number>()
          for (let i = goes[0]; i <= goes[1]; i++) by(i).remove()
          if (goes[2]) by(goes[2]).remove()
          for (let i = 0; i < 24; i++) { await new Promise(requestAnimationFrame); off.add(Math.round(row.getBoundingClientRect().top - was)) }
          is.push(`${what}: ${[...off].join(' ')}, room ${room(list)}`)
        }
        return is
      }), glides).toEqual(['above him: 0, room 0', 'above him, and the last one: 0, room 68', 'all he sees but the last: 0, room 0'])
    } finally { await p.context().close() }
  }
}, 60_000)

check('room at the foot is for what he sees: a page that fits once it was turned gets none for the way back, and what fills its box none at all', async () => {
  // As the first screens are: the card is as tall as its page at least, and its button stands at the foot.
  const card = (more: string) => `#list { display: flex; padding: 0 } #card { flex: 1; height: max-content; min-height: calc(100% + ${more}); display: flex; flex-direction: column } #foot { margin-top: auto }`
  const run = async (more: string, rows: number, act: string, also = '') => {
    const p = await bare(card(more) + also, `<div id="card">${rowsOf(rows)}<div class="row" id="foot">Go</div></div>`)
    try {
      return await p.evaluate(async (act) => {
        const by = (id: string) => document.getElementById(id)!, list = by('list'), frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
        const reads = async () => {
          const all = new Set<string>()
          for (let i = 0; i < 20; i++) { await frame(); all.add(`at ${list.scrollTop}, the button ${Math.round(list.getBoundingClientRect().bottom - by('foot').getBoundingClientRect().bottom)} above the foot, room ${(window as unknown as Bare).room(list) || 'none'}`) }
          return [...all].join(' | ')
        }
        const goes = async (top: number) => { list.scrollTop = top; await frame(); await wait(300) }
        return await (new Function('list', 'by', 'goes', 'reads', 'frame', `return (async () => { ${act} })()`) as (...a: unknown[]) => Promise<string[]>)(list, by, goes, reads, frame)
      }, act)
    } finally { await p.context().close() }
  }
  expect(await run('0px', 8, `
    await goes(9999); const first = await reads()
    list.style.width = '300px'; list.style.height = '900px'; await goes(list.scrollTop)
    by('r1').textContent = 'Another word'; const turned = await reads()
    list.style.width = list.style.height = ''; return [first, turned, await reads()]`)).toEqual([
    'at 104, the button 0 above the foot, room none', 'at 0, the button 0 above the foot, room none', 'at 104, the button 0 above the foot, room none'])
  // As tall as its page and the keyboard under it: one that goes from it moves its button nowhere.
  expect(await run('40px', 6, `await goes(30); const first = await reads(); by('r4').remove(); return [first, await reads()]`)).toEqual([
    'at 30, the button -10 above the foot, room none', 'at 30, the button -10 above the foot, room none'])
  // Also one that was longer than that until they went.
  expect(await run('40px', 8, `await goes(40); const first = await reads(); for (const id of ['r4', 'r5', 'r6']) by(id).remove(); for (let i = 0; i < 3; i++) await goes(list.scrollTop); return [first, await reads()]`)).toEqual([
    'at 40, the button -64 above the foot, room none', 'at 40, the button 0 above the foot, room none'])
  // What asks the page how tall it is within looks as it did, and what he sees stays by room under it.
  expect(await run('0px', 14, `
    await goes(9999); const top = () => Math.round(by('r9').getBoundingClientRect().top - list.getBoundingClientRect().top), was = top(), look = () => getComputedStyle(by('r9')).marginTop
    const first = look(); by('foot').remove(); by('r13').remove(); await frame(); await goes(list.scrollTop)
    return [first, look(), 'went ' + (top() - was), 'room ' + (window.room(by('card')) ? 'in the card' : window.room(list) ? 'in the page' : 'none')]`,
    '#list { container-type: size } @container (max-height: 440px) { .row { margin-top: 2px } }')).toEqual(['8px', '8px', 'went 0', 'room in the card'])
}, 90_000)

check('where a scrollbar takes room beside the rows it goes once all of them fit: that is read once, not in a circle', async () => {
  const words = (i: number) => 'and some more words of it that go on '.repeat(1 + (i % 3))
  const p = await bare('::-webkit-scrollbar { width: 10px } .row { height: auto; padding: 20px 0 }', Array.from({ length: 30 }, (_, i) => `<div class="row" id="r${i}">Row ${i} ${words(i)}</div>`).join(''), 'list', false)
  try {
    const is = await p.evaluate(async () => {
      const list = document.getElementById('list')!, rows = [...list.children], frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms)), is: string[] = []
      // A row that still glides up from below has the list as long as it was, and its bar there.
      const reads = async (what: string) => {
        await frame()
        await Promise.allSettled(list.getAnimations({ subtree: true }).map((a) => a.finished))
        await (window as unknown as Bare).rests(100)
        is.push(`${what}: at ${list.scrollTop}, room ${(window as unknown as Bare).room(list) ? 'some' : 'none'}, bar ${list.offsetWidth - list.clientWidth}`)
      }
      const at = async (top: number, has = rows) => { list.replaceChildren(...has); await frame(); list.scrollTop = top; await frame(); await wait(300) }
      await at(9999); rows.slice(0, -3).forEach((row) => row.remove()); await reads('the last three left')
      await at(500); list.replaceChildren(...['A', 'B', 'C'].map((word) => Object.assign(document.createElement('div'), { className: 'row', textContent: word }))); await reads('three others')
      const few = rows.filter((_, i) => i % 3 === 0).slice(0, 9)
      await at(60, few); const seen = few[2]!.getBoundingClientRect().top; few.slice(5).forEach((row) => row.remove()); await reads('the last four go')
      is.push(`what he sees went ${Math.round(few[2]!.getBoundingClientRect().top - seen)}`)
      list.scrollTop -= 20; await reads('he scrolls')
      list.scrollTop = 0; await reads('up to its top')
      return is
    })
    expect(is).toEqual(['the last three left: at 0, room none, bar 0', 'three others: at 0, room none, bar 0', 'the last four go: at 60, room some, bar 10', 'what he sees went 0', 'he scrolls: at 40, room some, bar 10', 'up to its top: at 0, room none, bar 0'])
  } finally { await p.context().close() }
}, 60_000)

// A pull past an end is made too, as an iPhone has it: its place lies past the end, and all of it is drawn by as much.
const GIVES = '#list { position: relative } #list::before { content: ""; position: absolute; top: 0; left: 0; width: 1px; height: calc(100% + 1px) }'
check('a pull past an end is no scroll: nobody writes its place until it has sprung back, and then what he sees is where it was', async () => {
  const pulled = async (rows: number, top: number, by: number, first: string, act: string, look: string) => {
    const p = await bare(GIVES, rowsOf(rows))
    try {
      return await p.evaluate(async ({ top, by, first, act, look }) => {
        const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
        const does = (what: string) => (new Function('list', 'row', what) as (...a: unknown[]) => void)(list, () => Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
        list.scrollTop = top; await wait(500); does(first); await wait(500)
        const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!, { getBoundingClientRect } = Element.prototype
        let past = 0, wrote = 0
        Object.defineProperty(list, 'scrollTop', { get: () => own.get!.call(list) + past, set(to: number) { wrote++; own.set!.call(list, to) } })
        Element.prototype.getBoundingClientRect = function () { const r = getBoundingClientRect.call(this); return past && this !== list && list.contains(this) ? new DOMRect(r.x, r.y - past, r.width, r.height) : r }
        const under = list.children[3]!, touch = (type: string) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { touches: type === 'touchend' ? [] : [{ clientX: 20, clientY: 300 }], changedTouches: [] }); under.dispatchEvent(e) }
        const it = document.getElementById(look)!, at = () => Math.round(it.getBoundingClientRect().top + past), stood = at(), { room } = window as unknown as Bare, foot = room(list), off = new Set<number>()
        touch('touchstart')
        for (let i = 1; i <= 24; i++) {
          if (i === 13) touch('touchend')
          past = Math.round(by * Math.sin((i / 24) * Math.PI))
          list.dispatchEvent(new Event('scroll'))
          if (i === 6 || i === 18) does(act)
          await frame()
          off.add(at() - stood)
        }
        const meanwhile = wrote
        await (window as unknown as Bare).rests(900)
        return { off: [...off].filter((px) => px && ![...list.children].some((row) => row.getAnimations().length)), meanwhile, went: at() - stood, top: own.get!.call(list), foot: room(list) === foot, room: foot > 0 }
      }, { top, by, first, act, look })
    } finally { await p.context().close() }
  }
  const comes = 'list.prepend(row())'
  // At its end: what comes in above meanwhile is above him afterwards.
  expect(await pulled(30, 9999, 90, '', comes, 'r27')).toEqual({ off: [], meanwhile: 0, went: 0, top: 1570 + 2 * 68, foot: true, room: false })
  // Held there with room at its foot, for the rows that went from it: he sees the rest where it was, and the room stays under it.
  expect(await pulled(30, 9999, 90, 'list.lastElementChild.remove(); list.lastElementChild.remove()', '', 'r24')).toEqual({ off: [], meanwhile: 0, went: 0, top: 1570, foot: true, room: true })
  // What goes below him as he pulls: it is held where it was before the pull, not where it was drawn to.
  expect(await pulled(30, 9999, 90, '', 'list.lastElementChild.remove()', 'r24')).toMatchObject({ off: [], meanwhile: 0, went: 0, top: 1570, foot: false })
  // At its very top, and with all of it in view: what comes in first is seen, and pushes the rest down.
  expect(await pulled(30, 0, -90, '', comes, 'r3')).toMatchObject({ meanwhile: 0, went: 136, top: 0, room: false })
  expect(await pulled(4, 0, 90, '', comes, 'r3')).toMatchObject({ meanwhile: 0, went: 136, top: 0, room: false })
  // As it has come to rest on what it gives.
  expect(await pulled(4, 1, 0, '', comes, 'r3')).toMatchObject({ meanwhile: 0, went: 136, room: false })
}, 90_000)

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

/** On the bare page: scrolls, does, and says how far the named ones went from where he saw them, and where the lists stand. */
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
  // On a busy computer a glide sets off late.
  await Promise.allSettled(document.getAnimations().map((a) => a.finished))
  return { went: look.map((id, i) => Math.round(by(id).getBoundingClientRect().top - stood[i]!)), scrolled: Object.keys(at).map((id, i) => Math.round(by(id).scrollTop - tops[i]!)), glides }
}, { act, at, look })

check('a list in a list keeps its own place, and the one around it sees one row', async () => {
  const p = await bare('#inner { height: 300px; overflow-y: auto; margin-top: 8px } #inner .row:first-child { margin-top: 0 }', `${rowsOf(4)}<div id="inner">${rowsOf(20, 'i')}</div>${rowsOf(20, 'z')}`)
  try {
    // The inner one begins above what he sees of the outer one.
    expect(await does(p, 'by("inner").prepend(row())', { list: 330, inner: 400 }, ['i9', 'z0'])).toMatchObject({ went: [0, 0], scrolled: [0, 68] })
    // At its own top it pushes its rows down, and nothing else moves.
    expect(await does(p, 'by("inner").prepend(row("next"))', { list: 330, inner: 0 }, ['z0'])).toMatchObject({ went: [0], scrolled: [0, 0] })
  } finally { await p.context().close() }
}, 60_000)

check('what changes in what he sees leaves all above it where it is: under the first row in view, in the first card, and under his press', async () => {
  const cards = ['a', 'b', 'c', 'd'].map((c) => `<section class="card" id="${c}">${rowsOf(6, c)}</section>`).join('')
  const rows = await bare(), page = await bare('.card { padding: 8px 0; margin-top: 24px; background: #ddd }', cards)
  try {
    // The first whole row in view is r8.
    expect(await does(rows, 'by("r8").after(row())', { list: 500 }, ['r8', 'r9', 'r12'])).toMatchObject({ went: [0, 68, 68], scrolled: [0] })
    expect(await does(rows, 'by("new").remove()', { list: 500 }, ['r8', 'r9', 'r12'])).toMatchObject({ went: [0, -68, -68], scrolled: [0] })
    // Also as something above him goes in the same step.
    expect(await does(rows, 'by("r2").remove(); by("r9").after(row())', { list: 500 }, ['r8', 'r9', 'r10'])).toMatchObject({ went: [0, 0, 68], scrolled: [-68] })
    // One that rises out of view is no measure, and of those it leaves the fewest move.
    expect(await does(rows, 'by("list").prepend(by("new"))', { list: 500 }, ['r9', 'r10', 'r12'])).toMatchObject({ went: [68, 0, 0], scrolled: [0] })
    expect(await does(rows, 'by("r9").remove(); by("list").prepend(by("r10"))', { list: 500 }, ['r8', 'r11', 'r12'])).toMatchObject({ went: [0, -136, -136], scrolled: [68] })
    // The second card begins 40 px under the edge.
    expect(await does(page, 'by("b1").after(row())', { list: 442 }, ['b0', 'b1', 'b2', 'c0'])).toMatchObject({ went: [0, 0, 68, 68], scrolled: [0] })
    expect(await does(page, 'by("new").remove(); by("b").append(row())', { list: 442 }, ['b0', 'b1', 'b2', 'c0'])).toMatchObject({ went: [0, 0, -68, 0], scrolled: [0] })
    // What his press opens is there at once, and some of it comes later.
    await rows.evaluate(() => {
      const row = document.getElementById('r8')!, opens = () => row.after(Object.assign(document.createElement('div'), { className: 'row', textContent: 'More' }))
      row.onclick = () => { opens(); setTimeout(opens, 300) }
    })
    const at = async (id: string) => Math.round((await rows.locator(`#${id}`).boundingBox())!.y), pressed = await at('r8'), under = await at('r11')
    await rows.locator('#r8').tap()
    await expect.poll(() => at('r11')).toBe(under + 136)
    expect(await at('r8')).toBe(pressed)
  } finally { await rows.context().close(); await page.context().close() }
}, 60_000)

check('what grows and folds above him by less than a pixel a picture takes him nowhere either', async () => {
  const p = await bare()
  try {
    const off = await p.evaluate(async () => {
      const by = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame), drawn = () => new Promise<void>((done) => { requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); done() }); last.observe(document.documentElement) }) })
      by('list').scrollTop = 700
      await new Promise((done) => setTimeout(done, 400))
      const stood = by('r14').getBoundingClientRect().top, off: number[] = []
      for (const way of [0.4, -0.6]) for (let i = 1; i <= 60; i++) {
        by('r3').style.height = `${parseFloat(getComputedStyle(by('r3')).height) + way}px`
        await drawn()
        off.push(by('r14').getBoundingClientRect().top - stood)
      }
      await frame()
      return { most: Math.max(...off.map(Math.abs)), last: off.at(-1)! }
    })
    expect(off.most).toBeLessThan(1.01)
    expect(Math.abs(off.last)).toBeLessThan(1.01)
  } finally { await p.context().close() }
}, 60_000)

check('in a sheet that ends between two pixels what he sees stays to the pixel, however often something comes and goes above it', async () => {
  const p = await bare('#list { position: fixed; inset: auto 0 0; height: auto; max-height: 92% }', rowsOf(40))
  try {
    const seen = await p.evaluate(async () => {
      const { rests } = window as unknown as Bare, list = document.getElementById('list')!, wait = () => new Promise((done) => setTimeout(done, 120)), row = document.getElementById('r31')!, came = Object.assign(document.createElement('div'), { className: 'row' })
      // Its end is not far: it has ample room at its foot while something changes.
      list.scrollTop = 1900
      await rests(400)
      const stood = row.getBoundingClientRect().top, off: number[] = []
      for (let i = 0; i < 12; i++) { if (i % 2) came.remove(); else list.prepend(came); await wait(); off.push(row.getBoundingClientRect().top - stood) }
      return { off: off.map((px) => Math.round(px * 100) / 100), tall: list.getBoundingClientRect().height }
    })
    expect(seen.tall % 1).toBeGreaterThan(0.05)
    expect(seen.off).toEqual(seen.off.map(() => 0))
  } finally { await p.context().close() }
}, 60_000)

check('a row that comes or goes above in the very picture he begins to scroll takes nothing along, with a finger and with a wheel', async () => {
  const p = await bare('', rowsOf(120))
  try {
    const off = await p.evaluate(async () => {
      const { rests } = window as unknown as Bare, list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), off: number[] = []
      const row = () => [...list.children].find((r) => r.getBoundingClientRect().top > list.getBoundingClientRect().top + 100)!
      const touch = (type: string, on: Element) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { touches: type === 'touchend' ? [] : [{ clientX: 20, clientY: 300 }], changedTouches: [] }); on.dispatchEvent(e) }
      const came = Object.assign(document.createElement('div'), { className: 'row' })
      list.scrollTop = 3000
      for (const how of ['finger', 'wheel']) for (const by of [7, -7]) for (const comes of [true, false]) {
        await rests(300)
        const seen = row(), stood = seen.getBoundingClientRect().top
        if (how === 'finger') touch('touchstart', seen)
        await frame()
        for (let i = 1; i <= 8; i++) {
          if (how === 'wheel') row().dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: by }))
          list.scrollTop += by
          if (i === 1) { if (comes) list.prepend(came); else came.remove() }
          await frame()
          off.push(Math.round(seen.getBoundingClientRect().top - stood + i * by))
        }
        if (how === 'finger') touch('touchend', seen)
      }
      return off
    })
    expect(off).toEqual(off.map(() => 0))
  } finally { await p.context().close() }
}, 60_000)

check('rows that are no whole pixels high do not leap as one comes above him while something up there is a part of a pixel taller', async () => {
  const p = await bare('.row { height: 52px }', rowsOf(60))
  try {
    const most = await p.evaluate(async () => {
      const { rests } = window as unknown as Bare, list = document.getElementById('list')!, first = document.getElementById('r1')!, frame = () => new Promise(requestAnimationFrame)
      list.scrollTop = 1500
      await rests(300)
      const row = [...list.children].find((r) => r.getBoundingClientRect().top > list.getBoundingClientRect().top)!, stood = row.getBoundingClientRect().top, off: number[] = []
      for (const [part, tall] of [[0.7, 52.85], [0.4, 40.3], [0.9, 61.65], [0.2, 33.55], [0.6, 47.95], [0.8, 52.75]] as const) {
        first.style.height = `${52 + part}px`
        await frame(); await frame()
        const came = Object.assign(document.createElement('div'), { className: 'row', style: `height: ${tall}px` })
        list.prepend(came)
        for (let i = 0; i < 6; i++) { await frame(); off.push(Math.abs(row.getBoundingClientRect().top - stood)) }
        came.remove()
        for (let i = 0; i < 6; i++) { await frame(); off.push(Math.abs(row.getBoundingClientRect().top - stood)) }
      }
      // And where its page makes up for the row by itself, in whole pixels too.
      for (const [part, tall] of [[0.9, 52.45], [-0.9, 52.55], [0.9, 61.4]] as const) {
        first.style.height = ''
        await frame(); await frame()
        list.scrollTop = 1400
        await rests(300)
        first.style.height = `${52 + part}px`
        await frame(); await frame()
        const stood = row.getBoundingClientRect().top, came = Object.assign(document.createElement('div'), { className: 'row', style: `height: ${tall}px` })
        const was = first.getBoundingClientRect().top
        list.prepend(came)
        list.scrollTop += Math.round(first.getBoundingClientRect().top - was)
        for (let i = 0; i < 6; i++) { await frame(); off.push(Math.abs(row.getBoundingClientRect().top - stood)) }
        came.remove()
        await rests(300)
      }
      return Math.max(...off)
    })
    expect(most).toBeLessThan(1.5)
  } finally { await p.context().close() }
}, 60_000)

check('what folds above him by and by takes nothing he sees along, at rest and as he scrolls', async () => {
  for (const way of [0, 7]) {
    const p = await bare('.row { transition: height 0.4s ease-in-out }', rowsOf(60))
    try {
      const off = await p.evaluate(async (way) => {
        const by = (id: string) => document.getElementById(id)!, list = by('list'), drawn = () => new Promise<void>((done) => { requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); done() }); last.observe(document.documentElement) }) })
        list.scrollTop = 1300
        await new Promise((done) => setTimeout(done, 400))
        const seen = by('r26'), off: number[] = []
        let at = seen.getBoundingClientRect().top
        const folds = ['r3', 'r5', 'r8'].map(by)
        for (let i = 0; i < 50; i++) {
          if (i % 12 === 3) folds.pop()?.style.setProperty('height', '0')
          if (way) list.scrollTop += way
          at -= way
          await drawn()
          off.push(seen.getBoundingClientRect().top - at)
        }
        return Math.max(...off.map(Math.abs))
      }, way)
      expect(off, `${way} px a picture`).toBeLessThan(way ? 2.01 : 1.01)
    } finally { await p.context().close() }
  }
}, 60_000)

check('what stands in a box as tall as the others make it is no measure for them: the form beside a picture stays where it is', async () => {
  // As the wide card of the first screens has them: the picture in the middle of its side, and that is as tall as the form.
  const p = await bare('.card { display: grid; grid-template-columns: 1fr 1fr } .picture { contain: size; display: grid; place-content: center }', `<section class="card"><div class="picture"><i>V</i><b>Name</b><p>A line</p></div><div id="form">${rowsOf(30)}</div></section>`, 'form')
  try {
    expect(await does(p, 'by("form").prepend(row())', { list: 800 }, ['r12', 'r14'])).toEqual({ went: [0, 0], scrolled: [68], glides: 0 })
    expect(await does(p, 'by("r1").remove()', { list: 868 }, ['r12', 'r14'])).toEqual({ went: [0, 0], scrolled: [-68], glides: 0 })
  } finally { await p.context().close() }
}, 60_000)

check('a press on what is pinned over the rows holds the rows, and a page that goes to the top of what it filters gets there', async () => {
  const p = await bare('#head { position: sticky; top: 0; height: 40px; background: #888; z-index: 1 }', `<div id="head">Head</div>${rowsOf(30)}`)
  try {
    await p.evaluate(() => { document.getElementById('list')!.scrollTop = 600 })
    await p.mouse.move(60, 20)
    await p.mouse.down()
    expect(await does(p, 'by("head").after(row())', { list: 600 }, ['r12', 'head'])).toMatchObject({ went: [0, 0], scrolled: [68] })
    await p.mouse.up()
    // Laid out before the list hears of it, as a page that measures something does.
    const filters = 'by("list").scrollTop = 0; for (let i = 4; i < 30; i++) by("r" + i).remove(); by("list").scrollHeight'
    expect(await does(p, filters, { list: 1600 }, ['head'])).toMatchObject({ scrolled: [expect.any(Number)] })
    expect(await p.locator('#list').evaluate((el) => [el.scrollTop, (window as unknown as Bare).room(el)])).toEqual([0, 0])
  } finally { await p.context().close() }
}, 60_000)

check('what is pinned stands where he sees it as something comes and goes, however far he has scrolled since the last time', async () => {
  // A heading over the rows, and a column beside them with rows of its own, as the roles stand beside their rights.
  const p = await bare('#pin, #side { position: sticky; top: 0; background: #ccc } #pin { height: 40px } #two { display: grid; grid-template-columns: 100px 1fr; align-items: start } #side { top: 48px }',
    `${rowsOf(2, 'a')}<div id="pin">Rights</div><div id="two"><div id="side">${rowsOf(2, 's')}</div><div id="rows">${rowsOf(30)}</div></div>`)
  try {
    const all = ['pin', 'side', 's1', 'r12']
    expect(await does(p, 'by("rows").append(row())', { list: 900 }, all)).toEqual({ went: [0, 0, 0, 0], scrolled: [0], glides: 0 })
    expect(await does(p, 'by("new").remove()', { list: 700 }, all)).toEqual({ went: [0, 0, 0, 0], scrolled: [0], glides: 0 })
    // Also in the very step of a scroll, which is heard of after that.
    expect(await does(p, 'by("list").scrollTop += 60; by("rows").append(row())', { list: 760 }, all)).toEqual({ went: [0, 0, 0, -60], scrolled: [60], glides: 0 })
    // As long as it has not come to its place there, it goes with the rows.
    expect(await does(p, 'by("a1").after(row("next"))', { list: 0 }, ['a1', 'pin', 'side', 's1'])).toMatchObject({ went: [0, 68, 68, 68], scrolled: [0] })
  } finally { await p.context().close() }
}, 60_000)

check('what comes while a page scrolls its list somewhere does not stop it on the way', async () => {
  const p = await bare()
  try {
    const at = await p.evaluate(async () => {
      const list = document.getElementById('list')!, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      list.scrollTop = 200
      await wait(400)
      list.scrollTo({ top: 1200, behavior: 'smooth' })
      const on: number[] = []
      for (let i = 0; i < 400 && list.scrollTop < 1190; i++) {
        await new Promise(requestAnimationFrame)
        if (on.push(list.scrollTop) === 6) list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
      }
      await (window as unknown as Bare).rests(900)
      return { on: on.filter((top) => top > 210 && top < 1190).length, end: list.scrollTop }
    })
    expect(at.on, 'pictures on the way').toBeGreaterThan(3)
    expect(Math.round(at.end)).toBe(1268)
  } finally { await p.context().close() }
}, 60_000)

check('what a page has made up for by a place of its own is not made up for twice, also on its way', async () => {
  const p = await bare('', rowsOf(120))
  try {
    const off = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), off: number[] = []
      list.scrollTop = 5000
      await new Promise((done) => setTimeout(done, 500))
      for (let i = 0; i < 40; i++) {
        const row = [...list.children].find((row) => row.getBoundingClientRect().top > 100)!, was = row.getBoundingClientRect().top
        list.scrollTop -= 20
        await frame()
        if (i % 10 === 5) {
          const tall = list.scrollHeight
          list.prepend(...Array.from({ length: 5 }, () => Object.assign(document.createElement('div'), { className: 'row', textContent: 'Older' })))
          list.scrollTop += list.scrollHeight - tall
        }
        await frame()
        off.push(Math.round(row.getBoundingClientRect().top - was - 20))
      }
      const row = [...list.children].find((row) => row.getBoundingClientRect().top > 100)!, was = row.getBoundingClientRect().top
      await new Promise((done) => setTimeout(done, 700))
      off.push(Math.round(row.getBoundingClientRect().top - was))
      return off
    })
    expect(off).toEqual(off.map(() => 0))
  } finally { await p.context().close() }
}, 60_000)

/** A list whose rows wrap, which can be turned, and what he sees of it: the rows that are whole, and where the first of them stands. */
const wraps = async () => {
  const words = (n: number) => 'and a few words more '.repeat(n % 4 * 3)
  const p = await bare('.row { height: auto; padding: 10px } body { width: 300px }', Array.from({ length: 40 }, (_, i) => `<div class="row" id="r${i}">Row ${i} ${words(i)}</div>`).join(''))
  const turn = (wide: number) => p.evaluate(async (wide) => { document.body.style.width = `${wide}px`; await new Promise((done) => setTimeout(done, 400)) }, wide)
  const sees = () => p.evaluate(() => {
    const list = document.getElementById('list')!, view = list.getBoundingClientRect(), rows = [...list.children].filter((row) => { const r = row.getBoundingClientRect(); return r.top >= view.top && r.bottom <= view.bottom })
    return { rows: rows.map((row) => row.id), at: Math.round(rows[0]!.getBoundingClientRect().top - view.top), top: list.scrollTop }
  })
  return { p, turn, sees }
}
check('he goes on from where he was for a moment, and turns the phone before the list has come to rest: it shows where he went', async () => {
  const { p, turn, sees } = await wraps()
  try {
    await p.evaluate(async () => {
      const list = document.getElementById('list')!, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      list.scrollTop = 200
      await wait(40)
      list.scrollTop = 900
      await wait(130)
    })
    const first = await sees()
    await turn(700)
    expect((await sees()).rows).toEqual(expect.arrayContaining(first.rows.slice(0, 3)))
    await turn(300)
    expect(await sees()).toEqual(first)
  } finally { await p.context().close() }
}, 60_000)

check('at another width what he went to stays, and turned back the list shows just what it showed, also with a row that has risen since', async () => {
  const { p, turn, sees } = await wraps()
  try {
    await p.evaluate(() => { document.getElementById('list')!.scrollTop = 900 })
    // Turned at once, before it is known to stand.
    await p.waitForTimeout(60)
    const first = await sees()
    await turn(700)
    const wide = await sees()
    expect(wide.rows).toEqual(expect.arrayContaining(first.rows.slice(0, 3)))
    expect(wide.top).toBeLessThan(first.top - 50)
    await turn(300)
    expect(await sees()).toEqual(first)
    // The first of them goes to the top of the list by itself.
    await p.evaluate((id) => { const row = document.getElementById(id)!; row.parentElement!.prepend(row) }, first.rows[0]!)
    await p.waitForTimeout(400)
    const risen = await sees()
    expect(risen.rows).toEqual(expect.arrayContaining(first.rows.slice(1, 4)))
    await turn(700)
    expect((await sees()).rows).toEqual(expect.arrayContaining(first.rows.slice(1, 3)))
    await turn(300)
    expect(await sees()).toEqual(risen)
  } finally { await p.context().close() }
}, 60_000)

check('gone away and back to just where the list had been put is his own way too: turned and turned back it shows what he saw there', async () => {
  const { p, turn, sees } = await wraps()
  const goes = async (top: number) => { await p.evaluate((top) => { document.getElementById('list')!.scrollTop = top }, top); await p.waitForTimeout(500) }
  try {
    await goes(900)
    const first = await sees()
    for (const away of [false, true]) {
      if (away) { await goes(200); await goes(900) }
      await turn(700)
      await turn(300)
      expect(await sees(), away ? 'gone away and back' : 'at first').toEqual(first)
    }
  } finally { await p.context().close() }
}, 60_000)

// Settings, Devices: on a phone on its side its parts are others, and one of them unfolds there. That begins once the list has been put
// right, and makes it shorter than it takes for that: its browser fits it to that end, which is no way of his.
for (const [how, after] of [['', 8], [', also where it is all in view for a moment', 2]] as const) check(`a page drawn another way for another width, in which a part unfolds then, shows what he saw, and turned back just what it showed${how}`, async () => {
  const p = await bare('.part { display: flow-root; overflow: clip }', '')
  try {
    expect(await p.evaluate(async (after) => {
      const list = document.getElementById('list')!, said: string[] = [], frame = () => new Promise(requestAnimationFrame), rows = (from: number, n: number, as: string) => Array.from({ length: n }, (_, i) => `<${as} class="row">Row ${from + i}</${as}>`).join('')
      let wide = 0
      const draw = () => { const as = wide > 300 ? 'div' : 'section'; list.innerHTML = `<${as} class="part">${rows(0, 20, as)}</${as}>${rows(20, after, as)}` }
      new ResizeObserver(() => { if (wide !== list.clientWidth) { wide = list.clientWidth; setTimeout(draw, 30) } }).observe(list)
      new MutationObserver(async () => {
        const part = list.querySelector<HTMLElement>('.part')!, whole = part.offsetHeight
        for (let high = 100; high < whole; high += 90) { part.style.height = `${high}px`; await frame() }
        part.style.height = ''
      }).observe(list, { childList: true })
      const says = async () => {
        await new Promise((done) => setTimeout(done, 900))
        const view = list.getBoundingClientRect().top, first = [...list.querySelectorAll('.row')].find((one) => one.getBoundingClientRect().top >= view)!
        said.push(`${first.textContent} at ${Math.round(first.getBoundingClientRect().top - view)}`)
      }
      await says()
      list.scrollTop = 800
      await says()
      for (const width of ['250px', '', '250px', '']) { list.style.width = width; await says() }
      return said
    }, after)).toEqual(['Row 0 at 18', ...Array(5).fill('Row 12 at 34')])
  } finally { await p.context().close() }
}, 60_000)

// Settings on a phone: on its side there is room for all of a row, and once the page knows, each of them is another box of another height,
// and there can be more under them, or over them. What he read is known by its words; where all say the same he stays as far down.
for (const [how, name, more, seen, line] of [
  ['', 'Row', [0, 0], ['Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42'], false],
  [', also with more under them and over them there', 'Row', [260, 1900], ['Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42'], false],
  [', also where each is one line there, and boxes in boxes here', 'Row', [0, 0], Array(5).fill('Row 18 at 42'), true],
  [', also where all of them say the same', '', [0, 0], ['18 at 42', '18 at 58', '18 at 42', '18 at 58', '18 at 42'], false],
] as const) check(`a page that draws its rows another way for another width shows the same ones, and turned back just what it showed${how}`, async () => {
  const p = await bare('', '')
  try {
    expect(await p.evaluate(async ([name, [over, under], line]) => {
      const list = document.getElementById('list')!, said: string[] = [], box = (high: number, inside: string) => `<div style="height: ${high}px">${inside}</div>`
      let wide = 0
      const row = (_: unknown, i: number) => (line ? (wide > 300 ? `<div class="row" style="padding-top: 20px" data-n="${i}"><p><b>${name} ${i}</b></p></div>` : `<section class="row" data-n="${i}">${name} ${i}</section>`) : wide > 300 ? `<div class="row" data-n="${i}"><b>${name ? `${name} ${i}` : 'A row'}</b><i>more</i></div>` : `<section class="row" style="height: 90px" data-n="${i}"><p><b>${name ? `${name} ${i}` : 'A row'}</b></p><i>more</i></section>`)
      const draw = () => { list.innerHTML = `${wide > 300 ? '' : box(over, 'Over them')}${Array.from({ length: 40 }, row).join('')}${wide > 300 ? '' : box(under, 'Under them')}` }
      new ResizeObserver(() => { if (wide !== list.clientWidth) { wide = list.clientWidth; setTimeout(draw, 30) } }).observe(list)
      const rests = () => new Promise((done) => setTimeout(done, 400))
      const says = async () => {
        await rests()
        const view = list.getBoundingClientRect().top, first = [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.getBoundingClientRect().top >= view)!
        said.push(`${name ? `${name} ` : ''}${first.dataset['n']} at ${Math.round(first.getBoundingClientRect().top - view)}`)
      }
      await rests()
      list.scrollTop = 1200
      await says()
      for (const width of ['250px', '', '250px', '']) { list.style.width = width; await says() }
      return said
    }, [name, more, line] as const)).toEqual(seen)
  } finally { await p.context().close() }
}, 60_000)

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
      // Drawn off its place whole, as the side of a first screen under its picture: no row of it goes for that.
      expect(await does(p, 'by("rows").animate([{ transform: "translateY(80px)" }, {}], 200); by("r4").textContent = "On its way"', {}, ['r4']), `${at}`).toMatchObject({ went: [0], glides: 1 })
    } finally { await p.context().close() }
  }
}, 60_000)

check('a list he has gone past draws none of its rows into his view as one of them goes', async () => {
  const p = await bare('', `<div id="rows">${rowsOf(12)}</div>${rowsOf(30, 'z')}`, 'rows')
  try {
    expect(await does(p, 'by("r3").remove()', { list: 12 * 68 + 12 }, ['z0', 'z4'])).toEqual({ went: [0, 0], scrolled: [-68], glides: 0 })
    expect(await does(p, 'by("r2").before(row())', { list: 11 * 68 + 12 }, ['z0', 'z4'])).toEqual({ went: [0, 0], scrolled: [68], glides: 0 })
  } finally { await p.context().close() }
}, 60_000)

check('a row he saw cut by the edge goes in one move, also as something over its list grows in the same step', async () => {
  const p = await bare('', `<div id="over" class="row"></div><div id="rows">${rowsOf(30)}</div>`, 'rows')
  try {
    const way = await p.evaluate(async () => {
      const by = (id: string) => document.getElementById(id)!, foot = by('list').getBoundingClientRect().bottom, cut = [...by('rows').children].find((row) => row.getBoundingClientRect().bottom > foot)!
      const seen = foot - cut.getBoundingClientRect().top
      by('over').style.height = '90px'
      by('rows').prepend(cut)
      await new Promise((done) => setTimeout(done, 0))
      return { seen, ways: cut.getAnimations().map((a) => Object.keys((a.effect as KeyframeEffect).getKeyframes()[0]!).filter((key) => /opacity|transform/.test(key))) }
    })
    expect(way.seen).toBeGreaterThan(0)
    expect(way.seen, 'less than what grows over it').toBeLessThan(30)
    expect(way.ways).toEqual([['transform']])
  } finally { await p.context().close() }
}, 60_000)

check('a list first read as its dialog came in smaller has none of its rows set off as one comes above what he sees', async () => {
  const p = await bare('', `<div style="height: 300px">Over it</div><div id="rows">${rowsOf(30)}</div><div id="other"></div>`, 'other')
  try {
    expect(await p.evaluate(async () => {
      const by = (id: string) => document.getElementById(id)!, list = by('list'), rows = by('rows'), frame = () => new Promise(requestAnimationFrame)
      const comes = list.animate([{ transform: 'scale(0.9)' }, { transform: 'none' }], 200)
      comes.pause()
      ;(window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide(rows)
      await frame(); await frame()
      comes.finish()
      await frame()
      list.scrollTop = 900; await frame(); await frame()
      const row = by('r12'), was = row.getBoundingClientRect().top, off = new Set<number>()
      rows.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
      for (let i = 0; i < 4; i++) { await frame(); off.add(Math.round(row.getBoundingClientRect().top - was)) }
      return { off: [...off], sets: [...rows.children].filter((el) => el.getAnimations().length).length, top: list.scrollTop }
    })).toEqual({ off: [0], sets: 0, top: 968 })
  } finally { await p.context().close() }
}, 60_000)

check('a list drawn smaller, under another card or as its dialog comes in, holds what he looks at by where it stands', async () => {
  const p = await bare('body { transform-origin: 50% 0 }', rowsOf(60))
  const drawn = (scale: string) => p.evaluate((scale) => { document.body.style.scale = scale }, scale)
  try {
    // Another card came over it as he stood there, a row came in above, and the card went.
    await does(p, '', { list: 900 }, [])
    await drawn('0.94')
    await does(p, 'by("list").prepend(row())', {}, [])
    await drawn('')
    expect(await p.locator('#list').evaluate((el) => Math.round(el.scrollTop))).toBe(968)
    // It was put there as it still came in.
    await drawn('0.9')
    await does(p, '', { list: 1400 }, [])
    await drawn('')
    expect(await does(p, 'by("list").prepend(row("next"))', {}, ['r24'])).toMatchObject({ went: [0] })
    expect(await p.locator('#list').evaluate((el) => Math.round(el.scrollTop))).toBe(1468)
  } finally { await p.context().close() }
}, 60_000)

// WebKit goes on with the glide of a sheet (one rides up with the keyboard) while it is asked where its things stand, by a step each ms: what came
// above him meanwhile had his list up to 14 px off. Here every fifth question finds it 3 px further.
check('in a sheet that is on its way itself what he sees stays where it is in its list', async () => {
  const p = await bare('', rowsOf(60))
  try {
    await does(p, '', { list: 900 }, [])
    expect(await p.evaluate(async () => {
      const list = document.getElementById('list')!, ask = Element.prototype.getBoundingClientRect, frame = () => new Promise(requestAnimationFrame), at: number[] = []
      let asked = 0
      Element.prototype.getBoundingClientRect = function () { const { x, y, width, height } = ask.call(this); return new DOMRect(x, y - 3 * Math.floor(++asked / 5), width, height) }
      for (let i = 0; i < 6; i++) {
        list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
        await frame(); await frame()
        at.push(list.scrollTop)
      }
      return at
    })).toEqual([968, 1036, 1104, 1172, 1240, 1308])
  } finally { await p.context().close() }
}, 60_000)

check('a view that gets taller, as the keyboard goes, shows the end of the list at its foot, and leaves the rest where it is', async () => {
  const p = await bare('', rowsOf(30))
  const tall = (px: number) => p.evaluate(async (px) => { document.getElementById('list')!.style.height = `${px}px`; await new Promise((done) => setTimeout(done, 300)) }, px)
  const stands = () => p.locator('#list').evaluate((el) => ({ room: (window as unknown as Bare).room(el), top: el.scrollTop, gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) }))
  try {
    await does(p, '', { list: 9999 }, [])
    await tall(300)
    await does(p, '', { list: 9999 }, [])
    await tall(500)
    expect(await stands()).toMatchObject({ room: 0, gap: 0 })
    await does(p, '', { list: 700 }, [])
    await tall(300)
    await tall(500)
    expect(await stands()).toMatchObject({ room: 0, top: 700 })
  } finally { await p.context().close() }
}, 60_000)

// A page of Settings with a code that runs out: the clock's word changes as its card is on its way to a lower height. The card is measured
// anew then, and is as low as it will be for as long as that takes: the browser fitted the list to that end, 67 px up.
check('a card folds at the end of a list, and a clock in it goes on meanwhile: what he sees stays by the pixel, and so it does above him', async () => {
  const p = await bare('.card { background: #ddd } .card .row:first-child { margin-top: 0 }', `<div class="card" id="over">${rowsOf(8, 'o')}</div>${rowsOf(20)}<div class="card" id="card">${rowsOf(12, 'c')}</div>`)
  try {
    await p.evaluate(() => { for (const id of ['over', 'card']) (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById(id)!) })
    for (const [id, last, where] of [['card', 'c', 'end'], ['over', 'o', 'end'], ['over', 'o', 'middle']] as const) {
      await scrollList(p, '#list', where)
      await p.waitForTimeout(400)
      await watchHeld(p, '#list')
      const low = await p.evaluate(async ([id, last, where]) => {
        const card = document.getElementById(id!)!, frame = () => new Promise(requestAnimationFrame), was = card.offsetHeight
        // The rows that go stand below what he sees, or above it.
        for (let n = where === 'end' && id === 'card' ? 9 : 5; n < 20; n++) document.getElementById(`${last}${n}`)?.remove()
        // Slowly, so that a busy computer draws it half-way too.
        for (const run of card.getAnimations()) run.playbackRate = 0.25
        const heights = new Set<number>()
        for (let i = 0; i < 12; i++) {
          await frame()
          heights.add(card.offsetHeight)
          if (i % 4 === 3) document.getElementById(`${last}0`)!.textContent = `${i} left`
        }
        return { was, heights: heights.size }
      }, [id, last, where] as const)
      if (id === 'card') expect(low.heights, 'it folds meanwhile').toBeGreaterThan(3)
      expect((await held(p)).moved, `${id}, ${where}`).toEqual([])
    }
  } finally { await p.context().close() }
}, 60_000)

// The channel list's foot goes down with an iPhone's keyboard, and the emoji's stays until their sheet has come: written in the same place,
// what holds him came by and by with that and was read before it was there. An empty strip as tall as the list was left under its last row.
check('a foot its page eases takes nothing from the room that holds him, nor that from the foot: each counts at once and by itself', async () => {
  const eased = (ms: string) => `#list { padding-bottom: var(--own, 20px); transition: padding-bottom ${ms} linear } #list.at-once { transition: none }`
  for (const ms of ['300ms', '0s 300ms']) {
    const p = await bare(eased(ms), rowsOf(30))
    try {
      expect(await p.evaluate(async () => {
        const { room, rests } = window as unknown as Bare, list = document.getElementById('list')!, by = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame)
        const own = async (px: number, atOnce: boolean) => { list.classList.toggle('at-once', atOnce); await frame(); list.style.setProperty('--own', `${px}px`); await frame() }
        const top = (id: string) => by(id).getBoundingClientRect().top, under = () => Math.round(list.getBoundingClientRect().bottom - list.lastElementChild!.getBoundingClientRect().bottom), is: Record<string, unknown> = {}
        list.scrollTop = 9999; await rests(300)
        by('r28').textContent = 'Another word'; await rests(700)
        is['at its end'] = `room ${room(list)}, its last row ${under()} above its foot`
        const was = top('r24'), off = new Set<number>()
        by('r29').remove(); by('r28').remove()
        for (let i = 0; i < 20; i++) { await frame(); off.add(Math.round(top('r24') - was)) }
        await rests(700)
        is['two go from it'] = `went ${[...off].join(' and ')}, room ${room(list)}`
        // The keyboard comes: there is room for it besides, and the last row goes clear of it.
        await own(320, true); list.scrollTop = 9999; await frame()
        is['the keyboard comes'] = `its last row ${under()} above its foot`
        await rests(300); list.scrollTop -= 300; await rests(300); list.scrollTop = 9999; await rests(300)
        const less = under()
        // It goes, he stands at the end, and rows above him change meanwhile: all goes down with the foot. One comes as a picture is
        // made, one between two, one only gets longer.
        const at = new Set<number>(), { port1, port2 } = new MessageChannel(), comes = () => { list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' })) }
        port1.onmessage = comes
        await own(20, false)
        for (let i = 0; i < 60; i++) {
          if (i === 2) comes()
          if (i === 5) port2.postMessage(0)
          if (i === 8) by('r3').style.height = '99px'
          await frame()
          if (i !== 8) at.add(Math.round(list.scrollHeight - list.scrollTop - list.clientHeight))
        }
        await rests(500)
        is['it goes'] = `from ${less}, off its end by ${[...at].join(' and ')}, its last row ${under()} above its foot`
        // Told by nothing else: he stood that far from its end already.
        await own(320, true); list.scrollTop = 9999; await rests(300)
        list.scrollTop -= 300; await rests(300); await own(20, false); await rests(700)
        const before = top('r24')
        by('r27').remove(); await rests(300)
        is['one goes after that'] = `went ${Math.round(top('r24') - before)}`
        return is
      }), ms).toEqual({
        'at its end': 'room 0, its last row 20 above its foot', 'two go from it': 'went 0, room 136', 'the keyboard comes': 'its last row 456 above its foot',
        'it goes': 'from 320, off its end by 0, its last row 20 above its foot', 'one goes after that': 'went 0' })
    } finally { await p.context().close() }
  }
}, 90_000)

check('of tall rows in a low view the one he sees the end of holds it once the only other one goes', async () => {
  const p = await bare('#list { height: 200px } .row { height: 150px }')
  try {
    // At its end: the end of the last but one, and the last one whole.
    expect(await does(p, 'by("r29").remove()', { list: 9999 }, ['r28'])).toMatchObject({ went: [0] })
    // In the middle what is below it comes up, and it stays as ever.
    expect(await does(p, 'by("r12").remove()', { list: 1772 }, ['r11'])).toMatchObject({ went: [0], scrolled: [0] })
  } finally { await p.context().close() }
}, 60_000)

check('a box that shows another page from now on holds nothing of the one before', async () => {
  const p = await bare('', rowsOf(60))
  try {
    // As long as where he stands and a little more, and much shorter than that.
    for (const rows of [40, 12]) {
      await does(p, `by("list").innerHTML = '${rowsOf(rows, 'other')}'`, { list: 2600 }, ['list'])
      expect(await p.locator('#list').evaluate((el) => ({ room: (window as unknown as Bare).room(el), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) }))).toEqual({ room: 0, gap: 0 })
      await p.evaluate((rows) => { document.getElementById('list')!.innerHTML = rows }, rowsOf(60))
    }
  } finally { await p.context().close() }
}, 60_000)

check('what comes in twice above him on his way, and is taller than what is above him, is not drawn over what he sees', async () => {
  const p = await bare('', rowsOf(60))
  try {
    const said = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      const view = list.getBoundingClientRect(), box = (row: Element) => row.getBoundingClientRect()
      const older = () => list.prepend(...Array.from({ length: 12 }, () => Object.assign(document.createElement('div'), { className: 'row', textContent: 'Older' })))
      const rows = [...list.children], off: number[] = []
      let over = 0
      // Two of those in view where one belongs.
      const look = () => { const seen = [...list.children].map(box).filter((r) => r.bottom > view.top && r.top < view.bottom).sort((a, b) => a.top - b.top); over += seen.filter((r, i) => i && r.top < seen[i - 1]!.bottom - 1).length }
      list.scrollTop = 900
      await wait(500)
      for (let i = 0; i < 20; i++) {
        const row = rows.find((row) => box(row).top > view.top + 60)!, was = box(row).top
        list.scrollTop -= 20
        await frame()
        if (i === 4 || i === 10) older()
        await frame()
        look()
        off.push(Math.round(box(row).top - was - 20))
      }
      const row = rows.find((row) => box(row).top > view.top + 60)!, was = box(row).top
      for (let i = 0; i < 20; i++) { await wait(30); look(); off.push(Math.round(box(row).top - was)) }
      return { off: off.filter(Boolean), over, margins: [...list.children].filter((row) => getComputedStyle(row).marginTop !== '8px').length }
    })
    expect(said).toEqual({ off: [], over: 0, margins: 0 })
  } finally { await p.context().close() }
}, 60_000)

check('of a long list only the rows about what he sees are read as he scrolls', async () => {
  const p = await bare('', rowsOf(3000))
  try {
    const reads = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), { getBoundingClientRect } = Element.prototype
      const rests = () => new Promise((done) => setTimeout(done, 600))
      list.scrollTop = 150_000
      await rests()
      let reads = 0
      const began = performance.now()
      Element.prototype.getBoundingClientRect = function () { reads++; return getBoundingClientRect.call(this) }
      for (let i = 0; i < 60; i++) { list.scrollTop += 300; await frame() }
      await rests()
      Element.prototype.getBoundingClientRect = getBoundingClientRect
      // Ten looks a second, however slow the pictures come.
      return { all: reads, each: reads / ((performance.now() - began) / 100) }
    })
    expect(reads.all).toBeGreaterThan(0)
    expect(reads.each, 'a look').toBeLessThan(40)
    expect(await does(p, 'by("list").prepend(row())', { list: 170_000 }, ['r2502'])).toMatchObject({ went: [0], scrolled: [68] })
  } finally { await p.context().close() }
}, 60_000)

check('a card takes at once what comes in it out of his sight, above or below, and grows for what he sees come', async () => {
  const p = await bare('.card { padding: 8px 0; margin-top: 8px; background: #ddd }', `<section class="card" id="card">${rowsOf(12)}</section><section class="card">${rowsOf(20, 'z')}</section>`)
  try {
    await p.evaluate(() => { (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById('card')!) })
    expect(await does(p, 'by("r0").before(row())', { list: 500 }, ['r8', 'r11', 'z0'])).toEqual({ went: [0, 0, 0], scrolled: [68], glides: 0 })
    // Gone again, and with the list at its end, which the browser fits by itself.
    expect(await does(p, 'by("new").remove()', { list: 568 }, ['r8', 'r11', 'z0'])).toEqual({ went: [0, 0, 0], scrolled: [-68], glides: 0 })
    await p.evaluate(() => { for (let i = 5; i < 20; i++) document.getElementById(`z${i}`)!.remove() })
    expect(await does(p, 'by("r0").before(row())', { list: 9999 }, ['r11', 'z0', 'z4'])).toEqual({ went: [0, 0, 0], scrolled: [68], glides: 0 })
    expect(await does(p, 'by("new").remove()', { list: 9999 }, ['r11', 'z0', 'z4'])).toEqual({ went: [0, 0, 0], scrolled: [-68], glides: 0 })
    const seen = await does(p, 'by("r9").before(row("in"))', { list: 500 }, ['r8', 'z0'])
    expect(seen).toMatchObject({ went: [0, 68], scrolled: [0] })
    expect(seen.glides).toBeGreaterThan(0)
    // Nor does it go there with its foot out of sight under what he sees.
    expect(await does(p, 'by("in").remove()', { list: 100 }, ['r2', 'r5'])).toEqual({ went: [0, 0], scrolled: [0], glides: 0 })
    expect(await does(p, 'by("r11").after(row("under"))', { list: 100 }, ['r2', 'r5'])).toEqual({ went: [0, 0], scrolled: [0], glides: 0 })
    // Nor where what comes in it is no whole pixels high, and what he sees already stands a part of one off.
    expect(await p.evaluate(async () => {
      const list = document.getElementById('list')!, card = document.getElementById('card')!, tall = document.getElementById('r1')!, frame = () => new Promise(requestAnimationFrame), { rests } = window as unknown as Bare
      let glides = 0
      for (const [part, high] of [[0.9, 52.45], [0.8, 47.4], [-0.9, 52.55], [-0.7, 60.6]] as const) {
        tall.style.height = ''
        list.scrollTop = list.scrollTop === 500 ? 520 : 500
        await rests(300)
        tall.style.height = `${tall.offsetHeight + part}px`
        await frame(); await frame()
        const came = Object.assign(document.createElement('div'), { className: 'row', style: `height: ${high}px` })
        document.getElementById('r0')!.before(came)
        for (let i = 0; i < 3; i++) { await frame(); glides += card.getAnimations().length }
        await rests(300)
        came.remove()
        await rests(300)
      }
      return glides
    })).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// A page of Settings on an iPad: what came first in a card had the first line's margin of -12 px count no more, so all in the card went 12 px
// further than the card grew. By the sum alone the card was taken for one in his sight, and all under it leapt up by 90 px and came back.
check('cards take at once what changes above him also where more than that changes in the same step, and glide only what he sees come', async () => {
  // Its cards are no rows that glide: that would draw those under it back to where they stood.
  const p = await bare('.card { margin-top: 24px; background: #ddd } .card > :first-child { margin-top: -12px } .card > .row.new:first-child { margin-top: 0 }',
    `<section class="card" id="a">${rowsOf(6, 'a')}</section><section class="card" id="b">${rowsOf(8, 'b')}</section><section class="card" id="c">${rowsOf(20, 'c')}</section>`, 'c')
  try {
    await p.evaluate(() => { for (const id of ['a', 'b']) (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById(id)!) })
    /** In each picture: how far what he sees above what comes in his sight went, and what is under that; and all of it at the end. */
    const goes = (act: string, stays: string[], under: string) => p.evaluate(async ({ act, stays, under }) => {
      const by = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame), list = by('list'), row = (id = 'new') => Object.assign(document.createElement('div'), { className: 'row new', id, textContent: 'New' })
      await (window as unknown as Bare).rests(400)
      const top = (id: string) => Math.round(by(id).getBoundingClientRect().top), stood = stays.map(top), was = top(under), at = list.scrollTop, off = new Set<number>(), way: number[] = []
      ;(new Function('by', 'row', act) as (...a: unknown[]) => void)(by, row)
      const until = performance.now() + 700
      do {
        await frame()
        stays.forEach((id, i) => off.add(top(id) - stood[i]!))
        way.push(top(under) - was)
      } while (performance.now() < until || list.getAnimations({ subtree: true }).some((run) => run.playState === 'running'))
      return { stays: [...off], under: { least: Math.min(...way), most: Math.max(...way), end: way.at(-1), onItsWay: way.some((px) => Math.abs(px) > 2 && Math.abs(px - way.at(-1)!) > 2) }, scrolled: list.scrollTop - at }
    }, { act, stays, under })
    const still = { least: 0, most: 0, end: 0, onItsWay: false }
    // b2 is the first row in view, with b7 and the card under it.
    await p.evaluate(() => { document.getElementById('list')!.scrollTop = 560 })
    const cut = await p.evaluate(() => { const list = document.getElementById('list')!.getBoundingClientRect(), b = document.getElementById('b')!.getBoundingClientRect(); return b.top < list.top && b.bottom < list.bottom })
    expect(cut, 'the second card begins above what he sees and ends in it').toBe(true)
    expect(await goes('by("b0").before(row())', ['b3', 'b7', 'c0'], 'c1'), 'before the first line: the card is 68 px longer, and 12 lower').toEqual({ stays: [0], under: still, scrolled: 80 })
    expect(await goes('by("new").remove()', ['b3', 'b7', 'c0'], 'c1'), 'and gone again').toEqual({ stays: [0], under: still, scrolled: -80 })
    expect(await goes('by("a1").after(row("one")); by("b0").after(row("two"), row("three"))', ['b3', 'b7', 'c0'], 'c1'), 'in two cards').toEqual({ stays: [0], under: still, scrolled: 204 })
    expect(await goes('by("one").remove(); by("two").remove()', ['b3', 'b7', 'c0'], 'c1'), 'gone from two').toEqual({ stays: [0], under: still, scrolled: -136 })
    // Above him and in his sight in one card: that above is there at once, and only the other comes.
    const both = await goes('by("three").remove(); by("b5").after(row("in"), row("more"))', ['b3', 'b5'], 'c0')
    expect(both, 'above and in view').toMatchObject({ stays: [0], under: { end: 136, onItsWay: true }, scrolled: -68 })
    expect(both.under.least, 'never the other way').toBeGreaterThanOrEqual(0)
    expect(both.under.most, 'nor past it').toBeLessThanOrEqual(136)
    // Above him in one card, in his sight in another.
    const apart = await goes('by("a2").remove(); by("in").remove()', ['b3', 'b5'], 'c0')
    expect(apart, 'above, and in view in the next one').toMatchObject({ stays: [0], under: { end: -68, onItsWay: true }, scrolled: -68 })
    expect(apart.under.most).toBeLessThanOrEqual(0)
    expect(apart.under.least).toBeGreaterThanOrEqual(-68)
    // What he has his finger on stays, also in a card that begins in his sight: what comes over it there goes up.
    await p.evaluate(async () => { document.getElementById('list')!.scrollTop = 12; await (window as unknown as Bare).rests(400) })
    const at = (await p.locator('#a3').boundingBox())!
    await p.mouse.move(at.x + 20, at.y + 20)
    await p.mouse.down()
    expect(await goes('by("a0").after(row("over"))', ['a3', 'a5'], 'b0'), 'over what he presses').toEqual({ stays: [0], under: still, scrolled: 68 })
    await p.mouse.up()
  } finally { await p.context().close() }
}, 60_000)

for (const [how, deep] of [['', 0], [', also deeper in it than the glide looks', 4]] as const) check(`a row that begins above what he sees and gets longer up there moves none of what he sees${how}`, async () => {
  const p = await bare('.tall { height: auto } .tall p { height: 50px }', `${rowsOf(6)}<section>${rowsOf(3, 'a')}<div class="row tall" id="tall">${'<div>'.repeat(deep)}<div id="parts"><p id="p1">One</p><p id="p2">Two</p><p id="p3">Three</p></div>${'</div>'.repeat(deep)}</div>${rowsOf(20, 'z')}</section>`)
  try {
    await p.evaluate(() => { (window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide(document.getElementById('list')!) })
    const row = await p.evaluate(() => { const list = document.getElementById('list')!; return document.getElementById('p2')!.getBoundingClientRect().top - list.getBoundingClientRect().top })
    // Its first part is out of sight, its second is cut by the edge.
    expect(await does(p, 'by("p1").before(row())', { list: row + 20 }, ['p2', 'p3', 'z0', 'z3'])).toEqual({ went: [0, 0, 0, 0], scrolled: [60], glides: 0 })
    expect(await does(p, 'by("new").remove()', { list: row + 80 }, ['p2', 'p3', 'z0', 'z3'])).toEqual({ went: [0, 0, 0, 0], scrolled: [-60], glides: 0 })
  } finally { await p.context().close() }
}, 60_000)

// The rule for the next page: it has nothing to do for it, and nobody to tell.
check('a box that nobody told of, in a sheet and in a dialog, keeps what he looks at when something above it grows', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true }), found: Record<string, unknown> = {}
  const holds = async (where: string, into: string) => {
    await p.waitForTimeout(500)
    await p.locator(into).last().evaluate((el) => {
      const box = Object.assign(document.createElement('div'), { id: 'made', style: 'height: 240px; overflow-y: auto; flex: none' })
      box.append(Object.assign(document.createElement('p'), { id: 'grows', textContent: 'It grows', style: 'height: 40px; margin: 0' }))
      for (let i = 0; i < 20; i++) box.append(Object.assign(document.createElement('p'), { textContent: `Row ${i}`, style: 'height: 40px; margin: 0' }))
      el.append(box)
      box.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      box.scrollTop = 300
    })
    await p.waitForTimeout(600)
    for (const [what, act] of Object.entries({
      'a picture that has loaded': () => p.locator('#grows').evaluate((el) => { el.style.height = '130px' }),
      'more words': () => p.locator('#grows').evaluate((el) => { el.before(Object.assign(document.createElement('p'), { textContent: 'More', style: 'height: 90px; margin: 0' })) }),
    })) {
      await watchHeld(p, '#made')
      await act()
      const { moved, went } = await held(p, 400)
      if (moved.length || went.length) found[`${where}, ${what}`] = { moved, went }
    }
    expect(await p.locator('#made').evaluate((el) => el.scrollTop), where).toBe(480)
    await p.locator('#made').evaluate((el) => el.remove())
  }
  try {
    await f.go(p, '#/channels')
    await p.locator('.side-title').tap()
    await p.getByRole('menuitem', { name: 'Create Channel' }).waitFor()
    await holds('a sheet', '.sheet-layer .sheet')
    await p.getByRole('menuitem', { name: 'Create Channel' }).dispatchEvent('click')
    await p.getByRole('dialog', { name: 'Create Channel' }).waitFor()
    await holds('a dialog', '.modal-body')
    expect(found).toEqual({})
  } finally { await p.context().close() }
}, 90_000)

check('it holds no chat, no field and nothing that only scrolls sideways', async () => {
  const box = (name: string, inside: string, more = '') => `<div id="${name}" ${more} style="height: 200px; overflow: auto; overflow-anchor: none">${inside}</div>`
  const p = await bare('', `${box('chat', rowsOf(20, 'c'), 'class="chat-history"')}${box('words', rowsOf(20, 'w'), 'contenteditable="true"')}${box('code', '<pre style="width: 2000px">One long line</pre>')}<textarea id="field" style="height: 80px; display: block">${'A line\n'.repeat(60)}</textarea>${rowsOf(20)}`)
  try {
    // Whatever is watched for what changes in it is held.
    const held = await p.evaluate(async () => {
      const { observe } = MutationObserver.prototype, watched: string[] = [], frame = () => new Promise(requestAnimationFrame)
      MutationObserver.prototype.observe = function (target, how) { watched.push((target as Element).id); return observe.call(this, target, how) }
      for (const id of ['chat', 'words', 'code', 'field', 'list']) {
        const el = document.getElementById(id)!
        el.scrollLeft = 50
        el.scrollTop = 60
        ;(el.firstElementChild ?? el).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, clientX: 10, clientY: 10 }))
        window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }))
        for (let i = 0; i < 4; i++) await frame()
      }
      MutationObserver.prototype.observe = observe
      return [...new Set(watched)]
    })
    expect(held).toEqual(['list'])
    // At its very top what comes in first is seen, and pushes the rest down.
    expect(await does(p, 'by("list").prepend(row())', { list: 0 }, ['r0'])).toMatchObject({ went: [68], scrolled: [0] })
    // What comes in above in a chat is the chat's own to answer.
    expect(await does(p, 'by("chat").prepend(row())', { list: 0, chat: 400 }, ['c8'])).toMatchObject({ went: [68], scrolled: [0, 0] })
  } finally { await p.context().close() }
}, 60_000)

check('a page that jumps to a row, and one that goes from row to row by the keys, gets where it goes', async () => {
  const p = await bare()
  try {
    // In one step with what comes in above; from then on that row is what he looks at.
    const at = await does(p, 'by("list").prepend(row()); by("r20").scrollIntoView({ block: "center" })', { list: 300 }, ['list'])
    expect(at.scrolled[0]).toBeGreaterThan(700)
    const middle = () => p.evaluate(() => { const box = (id: string) => document.getElementById(id)!.getBoundingClientRect(), list = box('list'), row = box('r20'); return Math.round(row.top + row.height / 2 - list.top - list.height / 2) })
    expect(Math.abs(await middle())).toBeLessThan(2)
    await p.evaluate(() => { document.getElementById('list')!.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'Next' })) })
    await p.waitForTimeout(400)
    expect(Math.abs(await middle())).toBeLessThan(2)
    // The arrow held down, with a row that comes in above on the way.
    const seen = await p.evaluate(async () => {
      const list = document.getElementById('list')!, seen: boolean[] = []
      for (let i = 20; i < 30; i++) {
        const row = document.getElementById(`r${i}`)!
        row.scrollIntoView({ block: 'nearest' })
        await new Promise(requestAnimationFrame)
        if (i === 25) list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
        await new Promise((done) => setTimeout(done, 33))
        const box = row.getBoundingClientRect(), view = list.getBoundingClientRect()
        seen.push(box.top >= view.top - 1 && box.bottom <= view.bottom + 1)
      }
      return seen
    })
    expect(seen).toEqual(seen.map(() => true))
    await p.waitForTimeout(600)
    expect(await p.evaluate(() => { const box = document.getElementById('r29')!.getBoundingClientRect(), view = document.getElementById('list')!.getBoundingClientRect(); return box.bottom <= view.bottom + 1 && box.top > view.top })).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
