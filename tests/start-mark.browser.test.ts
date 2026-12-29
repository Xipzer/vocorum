// The V a page starts with stands in index.html before any script runs, and the app draws its own over it, and once more
// as the hub answers: one V to whoever looks, drawn once and turning on, at one place: the window's middle, whatever the
// app itself puts at the window's edges (its title bar, the room of a phone's bars).
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, screenBars, startFold, type Fold, type Size } from './fold-kit.ts'
import { whileBusy } from './painted-frames.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Look = { of: number; wide: number; left: number; turns: number | null; x: number; y: number }
const SURFACES: Array<[string, Size, { windows?: boolean; ios?: boolean; touch?: boolean; behind?: boolean }]> = [
  ['a browser', 'desktop', {}],
  ['a browser behind another window, where its turn is held', 'desktop', { behind: true }],
  ["a phone's browser", 'phone', {}],
  ['the app with its own title bar', { width: 1100, height: 700 }, { windows: true }],
  ['the same, maximised', { width: 1920, height: 1040 }, { windows: true }],
  ['the iPhone app', 'phone', { ios: true }],
  ['the iPad app', { width: 1376, height: 1032 }, { ios: true, touch: true }],
]
for (const [name, size, app] of SURFACES) test.skipIf(!behaviour)(`the V of a start is drawn once and stays in its place: ${name}`, async () => {
  const p = await f.page(size, {}, { ...app, motion: true })
  try {
    if (app.ios) await screenBars(p, { top: 59, bottom: 34 })
    if (app.behind) await p.addInitScript(() => { document.hasFocus = () => false })
    await p.route((u) => /^\/client\/(auth\/status|state)$/.test(u.pathname), async (r) => { await new Promise((d) => setTimeout(d, 1200)); await r.continue().catch(() => {}) })
    await p.addInitScript(() => {
      const looks: Look[] = [], marks: Element[] = []
      Object.assign(window, { looks })
      const look = () => {
        const mark = document.querySelector('.splash .mark')
        if (mark) {
          if (!marks.includes(mark)) marks.push(mark)
          // Its place without the turn it is in.
          const turned = mark.getAnimations()
          const at = turned.map((a) => a.effect!)
          for (const a of turned) a.effect = null
          const box = mark.getBoundingClientRect()
          turned.forEach((a, i) => { a.effect = at[i]! })
          // So many ms until both its arms are there.
          const left = Math.max(0, ...[...mark.querySelectorAll('.mark-arm')].flatMap((arm) => arm.getAnimations()).map(({ effect }) => { const { endTime, localTime } = effect!.getComputedTiming(); return Number(endTime) - Number(localTime) }))
          looks.push({ of: marks.indexOf(mark), wide: box.width, left, turns: (mark.getAnimations()[0]?.startTime ?? null) as number | null, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat .messages').first().waitFor()
    const looks = await p.evaluate(() => (window as unknown as { looks: Look[] }).looks)
    expect(new Set(looks.map((l) => l.of)).size).toBeGreaterThan(1)
    // One drawing and one turn: each goes on from where the one before it was, to a frame (WebKit may begin a V's moves some ms apart,
    // and the beginning of one of them is what is handed on).
    expect(looks.flatMap((l, i) => (i && l.left > looks[i - 1]!.left + 1000 / 60 ? [[looks[i - 1]!, l]] : []))).toEqual([])
    const turns = looks.map((l) => l.turns).filter((t) => t !== null)
    if (!app.behind) expect(Math.max(...turns) - Math.min(...turns)).toBeLessThan(1000 / 60)
    const { width, height } = p.viewportSize()!
    expect([...new Set(looks.map((l) => `${l.x},${l.y}`))]).toEqual([`${width / 2},${height / 2}`])
    expect([...new Set(looks.map((l) => l.wide))]).toEqual([180])
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

// Its two arms come each under a cut that goes along it (36-loading.css), and no one is to see that there are two: what is painted is
// held against the V drawn in one line, white on black, with every size the app has and every scale a screen has, on whole px and between.
const most = (all: number[]) => all.reduce((a, b) => Math.max(a, b), 0)
const SIZES = [180, 56, 48, 44, 32, 16], CELL = 204
for (const scale of [1, 1.25, 1.5, 2, 3]) test.skipIf(!behaviour)(`the V is painted as one line paints it, at rest and in its turn, and stands where it was drawn: a screen at ${scale * 100} %`, async () => {
  const p = await f.page({ width: SIZES.length * CELL, height: 2 * CELL }, {}, { scale, motion: true })
  try {
    // The V of index.html, with no app to take it on.
    await p.route(/\/assets\/.*\.js/, (r) => r.abort())
    await p.goto(f.origin)
    await p.evaluate(({ SIZES, CELL }) => {
      const mark = document.querySelector('.splash .mark')!, one = mark.cloneNode() as Element, stage = document.createElement('div')
      one.append(mark.querySelector('.mark-arm > svg')!.cloneNode(true))
      one.querySelector('path')!.setAttribute('d', 'M12 14 24 34 36 14')
      Object.assign(stage.style, { position: 'fixed', inset: 0, background: '#000' })
      SIZES.forEach((size, i) => [mark, one].forEach((of, row) => {
        const el = stage.appendChild(of.cloneNode(true)) as HTMLElement
        Object.assign(el.style, { position: 'absolute', left: `${i * CELL + 12}px`, top: `${row * CELL + 12}px`, width: `${size}px`, height: `${size}px` })
        for (const line of el.querySelectorAll<SVGElement>('.mark-v')) Object.assign(line.style, { stroke: '#fff', strokeLinejoin: 'round' })
      }))
      document.body.append(stage)
      for (const a of stage.getAnimations({ subtree: true })) a.pause()
      Object.assign(window, { stage })
    }, { SIZES, CELL })
    for (const between of [0, 0.5]) {
      let there: number[][] = []
      // The second arm as good as there, the V at rest, its turn as it begins and on its way.
      for (const ms of [372, 500, 601, 850, 1000]) {
        await p.evaluate(([ms, between]) => {
          const { stage } = window as unknown as { stage: HTMLElement }
          stage.style.inset = `${between}px`
          for (const a of stage.getAnimations({ subtree: true })) a.currentTime = ms!
        }, [ms, between])
        const { data, info } = await sharp(await p.screenshot({ animations: 'allow' })).removeAlpha().extractChannel(0).raw().toBuffer({ resolveWithObject: true })
        const at = (x: number, y: number) => data[y * info.width + x]! / 255, cell = CELL * scale, was = there
        there = []
        for (const [i, size] of SIZES.entries()) {
          const px: number[] = [], off: number[] = [], uneven: number[] = [], [left, top, wide] = [(i * CELL + 12) * scale, 12 * scale, size * scale] as const
          for (let y = 0; y < cell - top; y++) for (let x = 0; x < cell - top; x++) { px.push(at(left + x, top + y)); off.push(Math.abs(px.at(-1)! - at(left + x, top + cell + y))) }
          if (!between && ms === 500) for (let y = 0; y < wide; y++) for (let x = 0; x < wide / 2; x++) uneven.push(Math.abs(at(left + x, top + y) - at(left + wide - 1 - x, top + y)))
          const said = `${size} px${between ? ' between two px' : ''}, ${ms} ms`
          expect(px.reduce((all, one) => all + one, 0), `${said}: what is painted`).toBeGreaterThan(wide)
          // The smoothing of one or two px at the foot, where the arms meet. An arm that is half a px off differs in dozens.
          for (const [what, far] of [['against the one line', off], ['left against right', uneven]] as const) {
            expect(most(far), `${said}, ${what}: the most that one px is off`).toBeLessThan(0.5)
            expect(far.filter((by) => by > 0.12).length, `${said}, ${what}: px that are off`).toBeLessThan(8 * Math.max(1, size / 56))
          }
          if (ms <= 601) expect(most((was[i] ?? px).map((one, k) => Math.abs(one - px[k]!))), `${said}: the most that one px is off from before`).toBeLessThan(0.5)
          there.push(px)
        }
      }
    }
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

// The iPhone and iPad app have a V at rest on the screen from the press on, and take it away as this page has painted.
for (const [theme, colour] of [['onyx', 'rgb(255, 255, 255)'], ['light', 'rgb(107, 109, 118)']] as const) test.skipIf(!behaviour)(`an app that has the V on the screen already: it stands in the first picture, and the line is drawn over it, ${theme}`, async () => {
  const p = await f.page('phone', { theme }, { ios: true, touch: true, motion: true })
  try {
    await p.addInitScript(() => {
      Object.assign(window, { vocorumShell: { place: 1, mark: 1 } })
      const looks: Array<{ rest: boolean; left: number }> = []
      Object.assign(window, { looks })
      const look = () => {
        const mark = document.querySelector('.splash .mark')
        if (mark) looks.push({ rest: getComputedStyle(mark.querySelector('.mark-rest')!).visibility === 'visible', left: Math.max(0, ...[...mark.querySelectorAll('.mark-arm')].flatMap((arm) => arm.getAnimations()).map(({ effect }) => { const { endTime, localTime } = effect!.getComputedTiming(); return Number(endTime) - Number(localTime) })) })
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.route((u) => /^\/client\/(auth\/status|state)$/.test(u.pathname), async (r) => { await new Promise((d) => setTimeout(d, 1200)); await r.continue().catch(() => {}) })
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat .messages').first().waitFor()
    // At every look: the one at rest, or the line whole. Never both for longer than a frame, never neither.
    const looks = await p.evaluate(() => (window as unknown as { looks: Array<{ rest: boolean; left: number }> }).looks)
    expect(looks[0]).toMatchObject({ rest: true })
    expect(looks.filter((l) => l.rest !== l.left > 0 && l.left > 1000 / 60)).toEqual([])
    expect(looks.at(-1)).toEqual({ rest: false, left: 0 })
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
  // The first picture, and the one before the line is whole, against the V at rest alone.
  const q = await f.page('phone', { theme }, { ios: true, touch: true, motion: true })
  try {
    await q.route(/\/assets\/.*\.js/, (r) => r.abort())
    await q.addInitScript(() => Object.assign(window, { vocorumShell: { place: 1, mark: 1 } }))
    await q.goto(f.origin)
    expect(await q.locator('.splash .mark-rest').evaluate((el) => getComputedStyle(el).stroke)).toBe(colour)
    // Drawn anew and held: a move that is over is not among an element's any more, and cannot be put back to its beginning.
    await q.evaluate(() => { const mark = document.querySelector('.splash .mark')!, anew = mark.cloneNode(true) as Element; mark.replaceWith(anew); for (const a of anew.getAnimations({ subtree: true })) a.pause() })
    const { width, height } = q.viewportSize()!, clip = { x: width / 2 - 100, y: height / 2 - 100, width: 200, height: 200 }
    const ink = async (ms: number) => {
      await q.evaluate((ms) => { for (const a of document.querySelector('.splash')!.getAnimations({ subtree: true })) { a.pause(); a.currentTime = ms } }, ms)
      const { data, info } = await sharp(await q.screenshot({ clip, animations: 'allow' })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const at: number[][] = []
      let line = 0
      for (let i = 0; i < data.length; i += 3) if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) - Math.min(data[i]!, data[i + 1]!, data[i + 2]!) > 40) line++
      for (let i = 0; i < data.length; i += 3) if (Math.max(...[0, 1, 2].map((c) => Math.abs(data[i + c]! - data[c]!))) > 60) at.push([(i / 3) % info.width, Math.floor(i / 3 / info.width)])
      return { left: Math.min(...at.map(([x]) => x!)), right: Math.max(...at.map(([x]) => x!)), top: Math.min(...at.map(([, y]) => y!)), bottom: Math.max(...at.map(([, y]) => y!)), many: at.length, line }
    }
    const [first, waits, half, whole] = [await ink(0), await ink(99), await ink(250), await ink(480)]
    // Until the app's is gone there is nothing of the line, not even its round end.
    expect([first.line, waits.line]).toEqual([0, 0])
    expect(half.line).toBeGreaterThan(300)
    for (const side of ['left', 'right', 'top', 'bottom'] as const) for (const later of [half, whole]) expect(Math.abs(later[side] - first[side]), side).toBeLessThanOrEqual(1)
    for (const later of [half, whole]) expect(Math.abs(later.many / first.many - 1)).toBeLessThan(0.03)
  } finally { await q.unrouteAll({ behavior: 'ignoreErrors' }); await q.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with reduced motion the V stands there whole, and nothing of it moves', async () => {
  const p = await f.page('phone', {}, { motion: 'reduced' })
  try {
    await p.route(/\/assets\/.*\.js/, (r) => r.abort())
    await p.goto(f.origin)
    expect(await p.locator('.splash .mark').evaluate((mark) => [mark.querySelectorAll('.mark-arm').length, mark.getAnimations({ subtree: true }).length])).toEqual([2, 0])
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

// It stands there while the app's code is read, which keeps the page busy.
test.skipIf(!behaviour)('the V is drawn on while the page is busy', async () => {
  const p = await f.page('phone', {}, { motion: true }), held = Promise.withResolvers<void>()
  try {
    await p.route((u) => /^\/client\/(auth\/status|state)$/.test(u.pathname), async (r) => { await held.promise; await r.continue().catch(() => {}) })
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await p.locator('.splash .mark').waitFor()
    // Lying on its side, with its end on top: so far has it come as the topmost of it. Slower, so that a loaded computer paints enough of it.
    await p.addStyleTag({ content: '.splash .mark { rotate: -90deg; animation: none !important } .mark-v { stroke: #f00 !important }' })
    const { width, height } = p.viewportSize()!
    const { places } = await whileBusy(p, { x: width / 2 - 90, y: height / 2 - 90, width: 180, height: 180 }, '.mark-arm', () => p.evaluate(() => {
      const mark = document.querySelector('.splash .mark')!, anew = mark.cloneNode(true) as Element
      mark.replaceWith(anew)
      for (const a of anew.getAnimations({ subtree: true })) { const { delay, duration } = a.effect!.getTiming(); a.effect!.updateTiming({ delay: delay! * 4, duration: Number(duration) * 4 }) }
    }))
    expect(places).toBeGreaterThan(4)
  } finally { held.resolve(); await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

// The V's ground takes the whole window, so it runs under the bar: the bar has to stay on top of it, to press and to drag by.
test.skipIf(!behaviour)('the app\'s own title bar takes a press and a drag while the V stands', async () => {
  const p = await f.page({ width: 1100, height: 700 }, {}, { windows: true, motion: true })
  const held = Promise.withResolvers<void>()
  try {
    await p.route((u) => /^\/client\/(auth\/status|state)$/.test(u.pathname), async (r) => { await held.promise; await r.continue().catch(() => {}) })
    await p.addInitScript(() => {
      const told: string[] = [], app = (window as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string, args?: { action?: string }): Promise<unknown> } }).__TAURI_INTERNALS__, invoke = app.invoke
      Object.assign(window, { told })
      app.invoke = (cmd, args) => { if (cmd === 'window_control') told.push(args!.action!); return invoke(cmd, args) }
    })
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await p.locator('.titlebar-controls .close').waitFor()
    const at = await p.evaluate(() => {
      const bar = document.querySelector('.titlebar')!, box = bar.getBoundingClientRect()
      const middle = (el: Element) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
      const points = [...[...bar.querySelectorAll('.titlebar-controls button')].map(middle), ...[0.25, 0.5, 0.75].flatMap((x) => [1, box.height / 2, box.height - 1].map((y) => ({ x: box.width * x, y })))]
      return points.map(({ x, y }) => ({ x, y, hits: document.elementFromPoint(x, y)?.closest('.titlebar, .splash')?.className.split(' ')[0] }))
    })
    expect(at.filter((h) => h.hits !== 'titlebar')).toEqual([])
    for (const { x, y } of [at[0]!, at[1]!, at[2]!, at[3]!]) await p.mouse.click(x, y)
    expect(await p.evaluate(() => (window as unknown as { told: string[] }).told)).toEqual(['minimize', 'toggle_maximize', 'close', 'drag'])
    expect(await p.locator('.splash .mark').count()).toBe(1)
  } finally { held.resolve(); await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)
