// The V a page starts with stands in index.html before any script runs, and the app draws its own over it, and once more
// as the hub answers: one V to whoever looks, drawn once and turning on, at one place: the window's middle, whatever the
// app itself puts at the window's edges (its title bar, the room of a phone's bars).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, screenBars, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Look = { of: number; left: number; turns: number | null; x: number; y: number }
const SURFACES: Array<[string, Size, { windows?: boolean; ios?: boolean; touch?: boolean }]> = [
  ['a browser', 'desktop', {}],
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
    await p.route((u) => /^\/client\/(auth\/status|state)$/.test(u.pathname), async (r) => { await new Promise((d) => setTimeout(d, 1200)); await r.continue().catch(() => {}) })
    await p.addInitScript(() => {
      const looks: Look[] = [], marks: Element[] = []
      Object.assign(window, { looks })
      const look = () => {
        const path = document.querySelector('.splash .mark-v')
        if (path) {
          if (!marks.includes(path)) marks.push(path)
          // Its place without the turn it is in.
          const svg = path.closest('svg')!, turned = svg.getAnimations()
          const at = turned.map((a) => a.effect!)
          for (const a of turned) a.effect = null
          const box = svg.getBoundingClientRect()
          turned.forEach((a, i) => { a.effect = at[i]! })
          looks.push({ of: marks.indexOf(path), left: parseFloat(getComputedStyle(path).strokeDashoffset), turns: (path.closest('svg')!.getAnimations()[0]?.startTime ?? null) as number | null, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat .messages').first().waitFor()
    const looks = await p.evaluate(() => (window as unknown as { looks: Look[] }).looks)
    expect(new Set(looks.map((l) => l.of)).size).toBeGreaterThan(1)
    expect(looks.filter((l, i) => i && l.left > looks[i - 1]!.left + 0.5)).toEqual([])
    // One turn too: each goes on from where the one before it was, to a frame (WebKit may begin a V's drawing and its turn
    // some ms apart, and the drawing's beginning is what is handed on).
    const turns = looks.map((l) => l.turns).filter((t) => t !== null)
    expect(Math.max(...turns) - Math.min(...turns)).toBeLessThan(1000 / 60)
    const { width, height } = p.viewportSize()!
    expect([...new Set(looks.map((l) => `${l.x},${l.y}`))]).toEqual([`${width / 2},${height / 2}`])
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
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
    expect(await p.locator('.splash .mark-v').count()).toBe(1)
  } finally { held.resolve(); await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)
