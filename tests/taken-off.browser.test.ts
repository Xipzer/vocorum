// What is pushed or laid over the app and goes again (web/src/taken-off.ts): closed while it still comes, in the moment it has
// come, or on its way back from a finger, it goes from where he sees it; taken off, and not let go after all (its owner asks
// first, a step back is never answered), it comes back in one move and can be closed again, by Back too; and what he leaves is, on its way
// out, as he left it. The app's own parts and stylesheets, with an owner who can say no. That it stands there on no frame more
// once it has gone is looked at in the app itself (flash-walk, swiped-off).
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { slower, thinSoFar, watchFlashes } from './flash-kit.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { liftOff, settle, stroke } from './touch-kit.ts'

let f: Fold, script: string, css: string
beforeAll(async () => {
  if (!behaviour) return
  const made = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'parts', setup(b) {
      // Two parts of the app that only their own files draw.
      for (const [file, part] of [['Settings', 'Shell'], ['Panels', 'PanelFrame']]) b.onLoad({ filter: new RegExp(`/web/src/${file}\\.tsx$`) }, (a) => ({ loader: 'tsx', contents: `${fs.readFileSync(a.path, 'utf8')}\nexport { ${part} }` }))
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, (a) => a.kind === 'url-token' ? { path: a.path, external: true } : undefined)
    } }],
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), loader: 'tsx', contents: `
      import { asSeen } from './motion.ts'
      import './stylesheets.ts'
      import { goesFromHere } from './taken-off.ts'
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { Dialog } from './Dialog.tsx'
      import { PanelFrame } from './Panels.tsx'
      import { Shell } from './Settings.tsx'
      import { Sheet } from './Sheet.tsx'
      const w = window, groups = [{ items: ['Colours', 'Sounds'].map((label) => ({ id: label, label })) }]
      Object.assign(w, { no: false, asked: 0, pressed: 0, asSeen, goesFromHere })
      const body = <><button className="button" onClick={() => w.pressed++}>Press</button><input aria-label="Name" /><div style={{ height: 1800 }} /></>
      const rows = (...labels) => [labels.map((label) => ({ label, toggle: true, run: () => {} }))]
      const menu = { title: 'A menu', groups: rows('One', 'Two', 'Three', 'Four', 'Five') }
      // One that opens before it has its rows.
      const late = { title: 'A menu', groups: rows('Loading'), later: new Promise((done) => { w.come = () => done({ groups: rows('One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven') }) }) }
      // What it brings, or leads to, is a dialog of its own.
      function First({ onClose }) {
        const [there, come] = useState(false)
        w.come = () => come(true)
        return there ? <Second onClose={onClose} /> : <Dialog title="On its way" onClose={onClose}><div style={{ height: 40 }} /></Dialog>
      }
      const Second = ({ onClose }) => <Dialog title="There" onClose={onClose}><div style={{ height: 300 }} /></Dialog>
      function Host() {
        const [open, set] = useState(null), [section, pick] = useState(null), [sure, ask] = useState(false)
        w.show = set
        const unless = (go) => { w.asked++; if (!w.no) go() }
        const close = () => unless(() => set(null))
        const settings = { label: 'Settings', title: 'Settings', groups, section, onSection: (id) => id === null ? unless(() => pick(null)) : pick(id), onClose: close, children: body }
        return <div className="app"><section className="chat"><p>The chat</p></section>
          {open === 'menu' && <Sheet spec={menu} onClose={close} />}
          {open === 'late' && <Sheet spec={late} onClose={close} />}
          {open === 'dialog' && <Dialog title="A dialog" onClose={close}><button className="button" onClick={() => w.pressed++}>Press</button><div style={{ height: 300 }} /></Dialog>}
          {open === 'first' && <First onClose={close} />}
          {open === 'asks' && <Dialog title="A dialog" onClose={() => { w.asked++; ask(true) }}><div style={{ height: 300 }} /></Dialog>}
          {sure && <Dialog title="Sure" onClose={() => ask(false)}><div style={{ height: 60 }} /></Dialog>}
          {open === 'settings' && <Shell {...settings} />}
          {open === 'pushed' && <Shell {...settings} sheet from={() => {}} />}
          {open === 'page' && <PanelFrame title="A page" kind="search" onClose={close}><div className="panel-body">{body}</div></PanelFrame>}
          {open === 'panel' && <PanelFrame title="A panel" kind="agents" onClose={close}><div className="panel-body">{body}</div></PanelFrame>}
        </div>
      }
      createRoot(document.querySelector('#root')).render(<Host />)` },
  })
  script = made.outputFiles.find((o) => o.path.endsWith('.js'))!.text
  css = made.outputFiles.find((o) => o.path.endsWith('.css'))!.text
  f = await startFold({ motion: true })
}, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

type Way = 'Escape' | 'Back' | 'by a finger'
type Part = { show: string; /** What moves, and which way. */ el: string; along: 'x' | 'y'; ways: Way[]; /** On from there to what is meant. */ then?: (p: Page) => Promise<unknown>; /** It is out of sight before it asks the history. */ asks?: true }
const PARTS: Record<string, Part> = {
  'a menu': { show: 'menu', el: '.sheet-layer .sheet', along: 'y', ways: ['Escape', 'Back', 'by a finger'], asks: true },
  'a dialog': { show: 'dialog', el: '.overlay > .modal', along: 'y', ways: ['Escape', 'Back', 'by a finger'] },
  'Settings': { show: 'settings', el: '.settings-layer', along: 'y', ways: ['Escape', 'Back', 'by a finger'] },
  'a section of Settings': { show: 'settings', el: '.settings-push.page', along: 'x', ways: ['by a finger'], then: (p) => p.getByRole('button', { name: 'Sounds' }).tap() },
  'settings over the page they are of': { show: 'pushed', el: '.settings-push.list', along: 'x', ways: ['Escape', 'Back', 'by a finger'] },
  'a page': { show: 'page', el: '.side-panel', along: 'x', ways: ['Escape', 'Back'] },
  'a panel': { show: 'panel', el: '.side-panel', along: 'y', ways: ['Escape', 'Back', 'by a finger'] },
}

async function app(phone = true) {
  const p = await f.page(phone ? { width: 393, height: 852 } : { width: 1280, height: 800 }, { theme: 'dark' }, { touch: phone, ios: phone, motion: true, scale: 1 })
  await p.route('**/*', (r) => r.request().url().endsWith('/part') ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-theme="dark"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>' }) : r.abort())
  await p.goto(`${f.origin}/part`)
  await p.addStyleTag({ content: css })
  await p.addScriptTag({ content: script })
  await p.waitForFunction(() => 'show' in window)
  return p
}
const show = (p: Page, what: string) => p.evaluate((what) => (window as unknown as { show: (v: string) => void }).show(what), what)
type No = 'its owner says no' | 'the history never answers'
const says = (p: Page, no: No | null) => p.evaluate((no) => {
  const w = window as unknown as { no: boolean; back?: () => void }
  w.no = no === 'its owner says no'
  w.back ??= history.back.bind(history)
  history.back = no === 'the history never answers' ? () => {} : w.back
}, no)
const open = async (p: Page, { show: what, el, then }: Part) => {
  await show(p, what)
  if (then) { await settle(p); await then(p) }
  await p.locator(el).last().waitFor()
}
const leave = async (p: Page, { el, along }: Part, way: Way) => {
  if (way === 'Escape') return p.keyboard.press('Escape')
  if (way === 'Back') return p.goBack()
  if (along === 'x') return stroke(p, { x: 6, y: 500 }, 'right', [[60, 60], [150, 120], [280, 200]])
  const top = await p.locator(el).last().evaluate((e) => e.getBoundingClientRect().top)
  return stroke(p, { x: 196, y: Math.max(top, 0) + 14 }, 'down', [[40, 30], [140, 60], [300, 100]])
}

/** From now on, frame by frame: how far from its place it is, in px along its way (null: it is not in the page). `slow`: what
 *  sets off once it is off the screen does so at a quarter of the speed, so that a busy machine draws enough of the way back. */
const film = (p: Page, { el, along }: Part, place: number, slow = false) => p.evaluate(([el, along, place, slow]) => {
  const w = window as unknown as { film: Array<number | null>; moves: Set<Animation>; on?: () => void }, all: Array<number | null> = w.film = [], moves = w.moves = new Set()
  let on = true, were: Set<Animation> | undefined
  w.on?.()
  const slows = () => { if (were) for (const a of document.getAnimations()) if (!were.has(a) && a.playbackRate === 1) a.playbackRate = 0.25 }
  const timer = slow ? setInterval(slows, 5) : 0
  w.on = () => { on = false; clearInterval(timer) }
  const look = () => {
    const it = [...document.querySelectorAll(el)].at(-1), at = it?.getBoundingClientRect(), runs = it?.getAnimations() ?? []
    // Once the time of its move is up, and until the page has let go of that, WebKit tells how it stood long before (web/src/motion.ts,
    // byTheClock): he sees it at its end.
    const old = all.length > 0 && runs.some((a) => {
      const { endTime, progress } = a.effect!.getComputedTiming()
      return a.startTime !== null && (performance.now() - Number(a.startTime)) * a.playbackRate >= Number(endTime) && !(a.playState === 'finished' && progress !== null)
    })
    all.push(!at ? null : old ? all.at(-1)! : Math.round(at[along] - place))
    for (const a of runs) if (Number.isFinite(a.effect!.getComputedTiming().endTime)) moves.add(a)
    if (slow && all.at(-1)! >= (along === 'x' ? innerWidth : innerHeight - place) - 1) were ??= new Set(document.getAnimations())
    slows()
  }
  const next = () => requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); if (on) { look(); next() } }); last.observe(document.documentElement) })
  look()
  next()
}, [el, along, place, slow] as const)
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { film: Array<number | null> }).film)
/** How many moves of it the film has seen. */
const moves = (p: Page) => p.evaluate(() => (window as unknown as { moves: Set<Animation> }).moves.size)
/** Every place it was at, in turn. */
const steps = (all: Array<number | null>) => all.filter((at, i) => i === 0 || at !== all[i - 1])
const place = (p: Page, { el, along }: Part) => p.locator(el).last().evaluate((e, along) => e.getBoundingClientRect()[along], along)

/** It is on its way in, with so much of it still to go. */
const comes = (p: Page, { el, along }: Part, home: number, [least, most]: [number, number]) => p.waitForFunction(([el, along, home, least, most]) => {
  const at = [...document.querySelectorAll(el)].at(-1)?.getBoundingClientRect(), far = along === 'x' ? innerWidth : innerHeight - home
  return at && at[along] - home < far * most && at[along] - home > far * least
}, [el, along, home, least, most] as const, { polling: 'raf' })

/** Past its place by a few px and back: how a sheet comes in. */
const NEAR = 12
// All of them each night, and by hand; a round before a release has some of each kind (inTurn), others each time.
const EACH = Object.entries(PARTS)
const REFUSED = EACH.flatMap(([what, part]) => part.ways.flatMap((way) => ['its owner says no', ...(part.asks && way !== 'Back' ? ['the history never answers'] : [])].map((no) => [what, part, way, no as No] as const)))
for (const [what, part, way, no] of inTurn(REFUSED, 3)) test.skipIf(!behaviour)(`${what}, closed ${way === 'by a finger' ? way : `with ${way}`}, and ${no}: it comes back in one move, and can be closed again`, async () => {
  const p = await app()
  try {
    await open(p, part)
    await settle(p)
    await says(p, no)
    const home = await place(p, part), far = part.along === 'x' ? 393 : 852 - home
    await film(p, part, home, true)
    await leave(p, part, way)
    await expect.poll(async () => Math.max(...(await filmed(p)).map((at) => at ?? 0)), { message: 'it goes' }).toBeGreaterThanOrEqual(far - 1)
    await expect.poll(async () => (await filmed(p)).at(-1), { message: 'it comes back', timeout: 8000 }).toBe(0)
    await settle(p)
    const all = await filmed(p), off = all.findIndex((at) => at! >= far - 1), back = all.slice(off)
    expect(back.every((at, i) => at !== null && (i === 0 || at <= Math.max(back[i - 1]! + 1, NEAR))), `one way, no jump: ${steps(back)}`).toBe(true)
    expect(steps(back).length, `a move, not a leap: ${steps(back)}`).toBeGreaterThan(4)
    // His again: what is on it takes a finger, and it closes as ever once he may.
    if (part.show !== 'menu' && what !== 'Settings' && !what.startsWith('settings over')) {
      await p.locator(part.el).last().getByRole('button', { name: 'Press' }).tap()
      expect(await p.evaluate(() => (window as unknown as { pressed: number }).pressed)).toBe(1)
    }
    await says(p, null)
    await film(p, part, home)
    await leave(p, part, way)
    await p.locator(part.el).last().waitFor({ state: 'detached', timeout: 5000 })
    const again = await filmed(p)
    expect(again.filter((at): at is number => at !== null).every((at, i, those) => i === 0 || at >= those[i - 1]! - 1), `off, and not back: ${steps(again)}`).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

const asked = (p: Page) => p.evaluate(() => (window as unknown as { asked: number }).asked)
/** How many steps back what is open has in the history. */
const backs = (p: Page) => p.evaluate(() => (history.state?.layers ?? []).length as number)
test.skipIf(!behaviour)('a section that its owner does not let go is asked for each time, by Escape, Back and its arrow, and nothing under it goes instead', async () => {
  const p = await app(), part = PARTS['a section of Settings']!
  try {
    await open(p, part)
    await settle(p)
    await says(p, 'its owner says no')
    const page = p.locator(part.el)
    // Its own step is gone with the first, and nothing lies over it: the second asks at once.
    for (const n of [1, 2]) { await p.keyboard.press('Escape'); await expect.poll(() => asked(p)).toBe(n) }
    await expect.poll(() => backs(p), { message: 'it has a step again', timeout: 5000 }).toBe(2)
    await p.goBack()
    await expect.poll(() => asked(p)).toBe(3)
    await page.getByRole('button', { name: 'Back' }).tap()
    await expect.poll(() => asked(p)).toBe(4)
    await expect.poll(() => backs(p), { timeout: 5000 }).toBe(2)
    expect(await page.count()).toBe(1)
    await says(p, null)
    await p.goBack()
    await page.waitFor({ state: 'detached' })
    expect(await p.locator('.settings-layer').count()).toBe(1)
    await p.goBack()
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what asks first, with a question over it: Back is the question’s, then its own again', async () => {
  const p = await app(), sure = p.getByRole('dialog', { name: 'Sure' }), dialog = p.getByRole('dialog', { name: 'A dialog' })
  try {
    await show(p, 'asks')
    await dialog.waitFor()
    await settle(p)
    for (const n of [1, 2]) {
      await p.goBack()
      await sure.waitFor()
      expect(await asked(p)).toBe(n)
      await settle(p)
      // As long as he likes: the dialog stands there again behind it, and takes no step over that of the question.
      await p.waitForFunction(() => !document.querySelector('.overlay[data-leaving]'))
      await p.waitForTimeout(1200)
      expect(await backs(p)).toBe(1)
      await p.goBack()
      await sure.waitFor({ state: 'detached' })
      await expect.poll(() => backs(p), { timeout: 5000 }).toBe(1)
      expect(await asked(p), 'the dialog was not asked by that Back').toBe(n)
      expect(await dialog.count()).toBe(1)
    }
  } finally { await p.context().close() }
}, 60_000)

for (const [what, part] of inTurn(EACH, 2)) test.skipIf(!behaviour)(`${what}, closed while it still comes, goes from where it is`, async () => {
  const p = await app()
  try {
    await open(p, part)
    await settle(p)
    const home = await place(p, part)
    await p.keyboard.press('Escape')
    await p.locator(part.el).last().waitFor({ state: 'detached' })
    await slower(p, 6)
    if (part.then) await part.then(p); else await show(p, part.show)
    await comes(p, part, home, [0.1, 0.6])
    await film(p, part, home)
    await p.keyboard.press('Escape')
    await p.locator(part.el).last().waitFor({ state: 'detached', timeout: 10_000 })
    // It may come a little further until the key is heard, then it only goes.
    const all = (await filmed(p)).filter((at): at is number => at !== null), turn = all.indexOf(Math.min(...all))
    expect(Math.min(...all), `it never stood in its place: ${steps(all)}`).toBeGreaterThan(5)
    expect(all.slice(turn).every((at, i, those) => i === 0 || at >= those[i - 1]! - 1), `then only off: ${steps(all)}`).toBe(true)
    expect(await moves(p), `its way in, and a slide off, not a cut: ${steps(all)}`).toBeGreaterThan(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('each of them is all there from the first frame he sees of it: he does not look through it', async () => {
  const p = await app(), seen: Record<string, string[]> = {}, due = inTurn(EACH, 2)
  try {
    await slower(p)
    // The eye is tried on each: one that does come up by a fade is told.
    await p.addStyleTag({ content: '@keyframes fades { from { opacity: 0 } } [data-fades] :is(.sheet-layer, .overlay, .settings-layer, .settings-push, .side-panel) { animation: fades 900ms !important }' })
    for (const [what, part] of due) for (const fades of [false, true]) {
      if (part.then) { await show(p, part.show); await settle(p) }
      await p.evaluate((fades) => document.documentElement.toggleAttribute('data-fades', fades), fades)
      await watchFlashes(p)
      if (part.then) await part.then(p); else await show(p, part.show)
      await p.locator(part.el).last().waitFor()
      await settle(p)
      seen[`${what}${fades ? ', made to fade' : ''}`] = (await thinSoFar(p, part.el)).filter((x) => x.itself).map((x) => x.what)
      for (let i = 0; i < 3 && (await p.locator('.sheet-layer, .overlay, .settings-layer, .side-panel').count()); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(300); await settle(p) }
    }
    for (const [what] of due) {
      expect(seen[what], what).toEqual([])
      expect(seen[`${what}, made to fade`], `the eye, on ${what}`).toHaveLength(1)
    }
  } finally { await p.context().close() }
}, 60_000)

/** The dark behind it, where that fades by itself. */
const DARK: Record<string, [el: string, part?: '::before']> = { 'a menu': ['.sheet-layer', '::before'], 'a dialog': ['.overlay', '::before'], 'Settings': ['.settings-dim'], 'a panel': ['.panel-shield'] }
for (const [what, dark] of inTurn(Object.entries(DARK), 1)) test.skipIf(!behaviour)(`the dark behind ${what}, closed while it still comes, only clears from then on`, async () => {
  const p = await app()
  try {
    await slower(p, 6)
    await show(p, PARTS[what]!.show)
    const { all, most } = await p.evaluate(async ([el, part]) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done)), it = () => document.querySelector(el), dark = () => Number(getComputedStyle(it()!, part).opacity), all: number[] = [], way: number[] = []
      const moves = () => it()?.getAnimations({ subtree: true }).filter(({ effect }) => { const { target, pseudoElement } = effect as KeyframeEffect; return target === it() && pseudoElement === (part ?? null) }) ?? []
      while (!moves().length) await frame()
      const run = moves()[0]!, end = Number(run.effect!.getComputedTiming().endTime)
      for (let at = 0; at < end; at += 10) { run.currentTime = at; way.push(dark()) }
      // Not yet half as dark as it gets, and the key in the same moment. Until the app has heard that, it goes on coming.
      const from = way.findIndex((at) => at >= 0.3), began = Number(document.timeline.currentTime)
      run.currentTime = from * 10
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      while (it() && !document.querySelector('[data-leaving]') && moves().every((a) => a === run)) await frame()
      const most = way[from + Math.ceil((performance.now() - began) / 10) + 1] ?? 1
      for (; it(); await frame()) all.push(dark())
      return { all, most }
    }, dark)
    const said = `as dark as ${most.toFixed(2)} by then, ${all.map((at) => at.toFixed(2)).join(' ')}`
    expect(all[0], `from where he sees it: ${said}`).toBeLessThanOrEqual(most + 0.001)
    expect(all.every((at, i) => i === 0 || at <= all[i - 1]! + 0.001), `one way: ${said}`).toBe(true)
    expect(all.at(-1), `clear before it is gone: ${said}`).toBeLessThan(0.1)
  } finally { await p.context().close() }
}, 60_000)

type Edge = 'x' | 'y' | 'bottom'
/** The way in of `el`, as he sees it: how far from its place it is, each 10 ms of the page's clock from `first` on. Looked up as it
 *  begins, held at each of them for that. */
const wayIn = (p: Page, el: string, along: Edge) => p.evaluate(async ([el, along]) => {
  const it = () => [...document.querySelectorAll(el)].at(-1), started = () => (it()?.getAnimations() ?? []).filter((a) => a.startTime !== null && Number.isFinite(a.effect!.getComputedTiming().endTime))
  for (let i = 0; !started().length; i++) { if (i > 200) throw new Error(`${el} does not move`); await new Promise((done) => requestAnimationFrame(done)) }
  const runs = started(), began = runs.map((a) => Number(a.startTime)), first = Math.min(...began), end = Math.max(...runs.map((a, i) => began[i]! + Number(a.effect!.getComputedTiming().endTime)))
  for (const a of runs) a.pause()
  const held = (at: number) => { for (const [i, a] of runs.entries()) a.currentTime = Math.min(at, end - 0.01) - began[i]!; return it()!.getBoundingClientRect()[along] }
  const home = held(end), way = Array.from({ length: Math.ceil((end - first) / 10) + 1 }, (_, i) => Math.round(held(first + i * 10) - home))
  for (const [i, a] of runs.entries()) a.startTime = began[i]!
  return { first, end, home, way }
}, [el, along] as const)
type Comes = Awaited<ReturnType<typeof wayIn>>
const saw = ({ first, way }: Comes, at: number) => way[Math.max(0, Math.min(way.length - 1, Math.round((at - first) / 10)))]!
/** It goes on from where he saw it between those two times (the first less a frame): never from where it was before, nor from
 *  where he has not seen it yet. */
const goesOn = (way: Comes, from: number, since: number, until: number) => {
  const [before, then] = [saw(way, since - 20), saw(way, until + 10)], said = `it was ${before} px from its place, then ${then}, and goes on from ${from}`
  expect(from, said).toBeLessThanOrEqual(before + 2)
  expect(from, said).toBeGreaterThanOrEqual(then - 2)
}
/** The page is busy until `at`, and hears of the key right after, before it has drawn another frame: where `el` sets off again,
 *  when the key was, and by when it had set off, which on a busy computer is a while later. `asked`: for the time, before all
 *  that. WebKit's clock then stands still until the page is through; else it is on time, and only what it says of a move is not. */
const keyOnBusyPage = (p: Page, el: string, along: Edge, { home }: Comes, at: number, asked: boolean) => p.evaluate(async ([el, along, home, at, asked]) => {
  const runs = () => [...document.querySelectorAll(el)].at(-1)!.getAnimations().filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime))
  const came = runs()
  await new Promise((done) => setTimeout(done, at - 200 - performance.now()))
  if (asked) void document.timeline.currentTime
  while (performance.now() < at) { /* busy */ }
  const key = performance.now()
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  const goes = () => runs().filter((a) => !came.includes(a))
  for (let i = 0; !goes().length; i++) { if (i > 200) throw new Error(`${el} does not go`); await new Promise((done) => requestAnimationFrame(done)) }
  const off = goes(), until = performance.now()
  for (const a of off) { a.pause(); a.currentTime = 0 }
  const from = Math.round([...document.querySelectorAll(el)].at(-1)!.getBoundingClientRect()[along] - home)
  for (const a of off) a.play()
  return { from, key, until }
}, [el, along, home, at, asked] as const)

const MOMENTS = [['on its way in', 0.3], ['in the moment it has come', 1]] as const
for (const [what, part, when, share] of inTurn(EACH.flatMap(([what, part]) => MOMENTS.map(([when, share]) => [what, part, when, share] as const)), 3))
  test.skipIf(!behaviour)(`${what}, closed on a busy page ${when}, goes from where he sees it`, async () => {
    const p = await app()
    try {
      await open(p, part)
      await settle(p)
      await p.keyboard.press('Escape')
      await p.locator(part.el).last().waitFor({ state: 'detached' })
      await slower(p)
      for (const asked of [true, false]) {
        if (part.then) await part.then(p); else await show(p, part.show)
        await p.locator(part.el).last().waitFor()
        const way = await wayIn(p, part.el, part.along), { from, key, until } = await keyOnBusyPage(p, part.el, part.along, way, way.first + share * (way.end - way.first) + (share < 1 ? 0 : 5), asked)
        goesOn(way, from, key, until)
        await p.locator(part.el).last().waitFor({ state: 'detached', timeout: 10_000 })
      }
    } finally { await p.context().close() }
  }, 60_000)

for (const [when, share] of inTurn(MOMENTS, 1))
  test.skipIf(!behaviour)(`the message box over the emoji drawer, closed on a busy page ${when}, goes from where he sees it`, async () => {
    const p = await f.page({ width: 393, height: 852 }, { theme: 'dark' }, { touch: true, ios: true, motion: true, scale: 1 }), box = '.app > .chat .chat-foot'
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const emoji = p.locator('.app > .chat .composer .emoji-button').first()
      await emoji.tap()
      await p.locator('.attach-sheet').waitFor()
      await settle(p)
      await p.keyboard.press('Escape')
      await p.locator('.attach-sheet').waitFor({ state: 'detached' })
      await settle(p)
      await slower(p)
      for (const asked of [true, false]) {
        await emoji.tap()
        // (By its foot: a line that comes in over the box just then makes it higher.)
        const way = await wayIn(p, box, 'bottom'), { from, key, until } = await keyOnBusyPage(p, box, 'bottom', way, way.first + share * (way.end - way.first) + (share < 1 ? 0 : 5), asked)
        goesOn(way, from, key, until)
        await p.locator('.attach-sheet').waitFor({ state: 'detached', timeout: 10_000 })
        await settle(p)
      }
    } finally { await p.context().close() }
  }, 60_000)

for (const what of inTurn(['a menu', 'a dialog', 'a panel', 'Settings'], 1)) test.skipIf(!behaviour)(`${what}, taken by a finger on a busy page on its way in, is in his hand where he sees it`, async () => {
  const p = await app(), part = PARTS[what]!
  try {
    await slower(p, 6)
    await show(p, part.show)
    const way = await wayIn(p, part.el, part.along)
    // (The card is under the finger by then, also where it was before the page was busy.)
    await p.waitForFunction((at) => performance.now() > at, way.first + 0.3 * (way.end - way.first) - 200, { polling: 10 })
    const [down, through] = await stroke(p, { x: 196, y: 838 }, 'down', [[15, 40], [30, 90], [40, 140]], true, 200)
    const at = await place(p, part) - way.home
    expect(saw(way, down), 'it was on its way').toBeGreaterThan(20)
    goesOn(way, Math.round(at - 40), down, through)
    await liftOff(p)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('where he sees a thing is asked by the clock: on its way, and once its move is over, before the page has drawn a frame since', async () => {
  const p = await app()
  try {
    const off = await p.evaluate(async () => {
      const { asSeen } = window as unknown as { asSeen: <T>(el: Element, read: (style: CSSStyleDeclaration) => T) => T }, all: Record<string, number> = {}, frame = () => new Promise((done) => requestAnimationFrame(done))
      // A px for each ms: 600 px below its place, or as many above it, and there.
      document.head.append(Object.assign(document.createElement('style'), { textContent: '@keyframes comes { from { translate: 0 600px } } .comes { animation: comes 600ms linear } .slides { transition: translate 600ms linear }' }))
      for (const [when, key] of [['on its way', 300], ['over', 605]] as const) for (const asked of [true, false]) {
        const those = ['a script', 'a script, added to it', 'the stylesheet', 'a transition'].flatMap((by) => [0, -600].map((home) => {
          const el = document.body.appendChild(document.createElement('div'))
          el.style.cssText = `position: fixed; top: 700px; width: 200px; height: 60px; translate: 0 ${by === 'a transition' ? 600 : home}px`
          return { by, home, el }
        }))
        await frame(); await frame()
        const runs = those.map(({ by, home, el }) => {
          if (by.startsWith('a script')) el.animate([{ translate: `0 ${by === 'a script' ? 600 : 600 - home}px` }, by === 'a script' ? {} : { translate: '0 0' }], { duration: 600, easing: 'linear', composite: by === 'a script' ? 'replace' : 'add' })
          else if (by === 'the stylesheet') el.className = 'comes'
          else { el.className = 'slides'; void el.offsetHeight; el.style.translate = `0 ${home}px` }
          return el.getAnimations()[0]!
        })
        await Promise.all(runs.map((run) => run.ready))
        const last = Math.max(...runs.map((run) => Number(run.startTime))), began = runs.map((run) => Number(run.startTime))
        await new Promise((done) => setTimeout(done, last + key - 100 - performance.now()))
        // (Asked now, WebKit's clock stands still until the page is through; else it is on time, and what it says of a move is not.)
        if (asked) void document.timeline.currentTime
        while (performance.now() < last + key) { /* busy */ }
        for (const [i, { by, home, el }] of those.entries()) {
          const what = `${by}, to ${home}, ${when}${asked ? ', its clock standing still' : ''}`, right = () => 600 + (home - 600) * Math.min(1, (performance.now() - began[i]!) / 600)
          // (A busy computer can take a while over it: it was somewhere between there and there.)
          const far = (read: () => number) => { const from = right(), at = read(); return Math.max(0, at - from, right() - at) }
          all[`${what}: its style`] = far(() => asSeen(el, (style) => parseFloat(style.translate.split(' ')[1] ?? '0')))
          all[`${what}: its place`] = far(() => asSeen(el, () => el.getBoundingClientRect().top) - 700)
          all[`${what}: its move goes on as before`] = when === 'over' ? 0 : Math.abs(Number(runs[i]!.startTime) - began[i]!)
        }
        for (const { el } of those) el.remove()
      }
      return all
    })
    expect(Object.keys(off)).toHaveLength(96)
    for (const [what, far] of Object.entries(off)) expect(far, what).toBeLessThan(4)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what goes from where he sees it goes by the curve that the stylesheet gives it', async () => {
  const p = await app()
  try {
    const off = await p.evaluate(() => {
      const { goesFromHere } = window as unknown as { goesFromHere: (go: () => void) => void }, CURVE = 'cubic-bezier(0.4, 0, 0.9, 0.3)', all: Record<string, number> = {}
      document.head.append(Object.assign(document.createElement('style'), { textContent: `@keyframes goes { to { translate: 0 700px } } .goes { animation: goes 400ms ${CURVE} forwards } .slides { translate: 0 700px; transition: translate 400ms ${CURVE} }` }))
      const curve = new Animation(new KeyframeEffect(null, null, { duration: 400, easing: CURVE }))
      for (const off of ['goes', 'slides']) {
        const el = document.body.appendChild(document.createElement('div'))
        el.style.cssText = 'position: fixed; top: 100px; width: 200px; height: 60px'
        const comes = el.animate([{ translate: '0 400px' }, { translate: '0 0' }], { duration: 600, easing: 'linear' })
        comes.pause()
        comes.currentTime = 300
        goesFromHere(() => { el.className = off })
        const way = el.getAnimations().find((a) => a !== comes)!
        way.pause()
        for (const at of [0, 100, 200, 300]) {
          way.currentTime = curve.currentTime = at
          all[`it ${off}, after ${at} ms`] = el.getBoundingClientRect().top - 100 - (200 + 500 * curve.effect!.getComputedTiming().progress!)
        }
        el.remove()
      }
      return all
    })
    expect(Object.keys(off)).toHaveLength(8)
    for (const [what, far] of Object.entries(off)) expect(Math.abs(far), `${what}: ${far} px from there`).toBeLessThan(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what sets off in the moment its last move is over has its whole way, from its place', async () => {
  const p = await app()
  try {
    const from = await p.evaluate(async () => {
      const { goesFromHere } = window as unknown as { goesFromHere: (go: () => void) => void }, all: Record<string, number | null> = {}, frame = () => new Promise((done) => requestAnimationFrame(done))
      document.head.append(Object.assign(document.createElement('style'), { textContent: '@keyframes comes { from { translate: 0 600px } } @keyframes goes { to { translate: 0 700px } } .comes { animation: comes 600ms linear } .goes { animation: goes 400ms linear forwards } .slides { translate: 0 700px; transition: translate 400ms linear }' }))
      for (const asked of [true, false]) {
        const those = ['a script', 'a script, added to it', 'the stylesheet'].flatMap((by) => ['goes', 'slides'].map((off) => {
          const el = document.body.appendChild(document.createElement('div'))
          el.style.cssText = 'position: fixed; top: 100px; width: 200px; height: 60px'
          return { by, off, el }
        }))
        await frame(); await frame()
        const runs = those.map(({ by, el }) => {
          if (by === 'the stylesheet') el.className = 'comes'
          else el.animate([{ translate: '0 600px' }, { translate: '0 0' }], { duration: 600, easing: 'linear', composite: by === 'a script' ? 'replace' : 'add' })
          return el.getAnimations()[0]!
        })
        await Promise.all(runs.map((run) => run.ready))
        const over = Math.max(...runs.map((run) => Number(run.startTime))) + 605
        await new Promise((done) => setTimeout(done, over - 150 - performance.now()))
        if (asked) void document.timeline.currentTime
        while (performance.now() < over) { /* busy */ }
        goesFromHere(() => { for (const { off, el } of those) el.className = off })
        for (const [i, { by, off, el }] of those.entries()) {
          const way = el.getAnimations().find((a) => a !== runs[i])
          if (way) { way.pause(); way.currentTime = 0 }
          all[`${by}, and it ${off}${asked ? ', its clock standing still' : ''}`] = way ? Math.round(el.getBoundingClientRect().top - 100) : null
        }
        for (const { el } of those) el.remove()
      }
      return all
    })
    expect(from).toEqual(Object.fromEntries(Object.keys(from).map((what) => [what, 0])))
    expect(Object.keys(from)).toHaveLength(12)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a menu on its way back from a finger, closed at once, goes from where it is', async () => {
  const p = await app(), part = PARTS['a menu']!
  try {
    await slower(p)
    await open(p, part)
    await settle(p)
    const home = await place(p, part)
    await film(p, part, home)
    // The key in the first frame of the way back, a little along it: from then on it only goes.
    const seen = p.evaluate(([el, home]) => new Promise<number>((done) => {
      const look = () => {
        const run = document.getAnimations().find((a) => a.id === 'sheet-return')
        if (!run) return void requestAnimationFrame(look)
        run.currentTime = 40
        const at = document.querySelector(el)!.getBoundingClientRect().y - home
        ;(window as unknown as { film: unknown[] }).film.length = 0
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        done(Math.round(at))
      }
      requestAnimationFrame(look)
    }), [part.el, home] as const)
    await stroke(p, { x: 196, y: home + 14 }, 'down', [[20, 100], [40, 300], [60, 600], [60, 900]])
    const from = await seen
    await p.locator(part.el).waitFor({ state: 'detached' })
    const all = [from, ...(await filmed(p)).filter((at): at is number => at !== null)]
    expect(from).toBeGreaterThan(4)
    // (WebKit's clock goes on within the frame: a px or two of the way back still.)
    expect(all.every((at, i) => i === 0 || at >= all[i - 1]! - (i === 1 ? NEAR : 1)), `only off: ${steps(all)}`).toBe(true)
    expect(steps(all).length, `a slide: ${steps(all)}`).toBeGreaterThan(3)
  } finally { await p.context().close() }
}, 60_000)

for (const [screen, when] of inTurn([['phone', 'on its way in'], ['computer', 'at rest'], ['computer', 'on its way in'], ['phone', 'at rest']] as const, 2)) test.skipIf(!behaviour)(`${screen}: a dialog that comes in another one's place, ${when}, goes on from where that stands`, async () => {
  const p = await app(screen === 'phone')
  try {
    await slower(p, 6)
    await show(p, 'first')
    await p.locator('.overlay > .modal').waitFor()
    if (when === 'at rest') await settle(p)
    else await p.waitForFunction(() => document.getAnimations().some((a) => a.effect!.getComputedTiming().progress! > 0.3), null, { polling: 'raf' })
    // Its top edge, how much of it he sees, and how dark it is behind it, frame by frame.
    await p.evaluate(() => {
      const w = window as unknown as { film: Array<[string, number, number, number] | null>; come: () => void }, all: typeof w.film = w.film = []
      const look = () => {
        const layer = document.querySelector('.overlay'), card = layer?.firstElementChild
        all.push(card ? [card.getAttribute('aria-label')!, Math.round(card.getBoundingClientRect().top), Number(getComputedStyle(card).opacity), Number(getComputedStyle(layer!).opacity) * Number(getComputedStyle(layer!, '::before').opacity)] : null)
        requestAnimationFrame(look)
      }
      look()
      requestAnimationFrame(() => requestAnimationFrame(w.come))
    })
    await p.getByRole('dialog', { name: 'There' }).waitFor()
    await settle(p)
    const all = await p.evaluate(() => (window as unknown as { film: Array<[string, number, number, number] | null> }).film), said = JSON.stringify(all.filter((at, i) => i === 0 || JSON.stringify(at) !== JSON.stringify(all[i - 1])))
    expect(all.every((at) => at !== null), `on every frame: ${said}`).toBe(true)
    // It comes up, or grows from its middle, and is never more seen through, nor the dark behind it less.
    expect(all.every((at, i) => i === 0 || (at![1] <= all[i - 1]![1] + 1 && at![2] >= all[i - 1]![2] - 0.01 && at![3] >= all[i - 1]![3] - 0.01)), said).toBe(true)
    expect(new Set(all.filter((at) => at![0] === 'There').map((at) => at![1])).size, `a move, not a leap: ${said}`).toBeGreaterThan(2)
  } finally { await p.context().close() }
}, 60_000)

for (const [when, first, way] of inTurn([['once it goes', false, 'Escape'], ['in the moment before', true, 'Back'], ['once it goes', false, 'Back'], ['in the moment before', true, 'Escape']] as const, 2)) test.skipIf(!behaviour)(`a menu whose rows come ${when}, closed with ${way}, goes off as he left it`, async () => {
  const p = await app(), part = PARTS['a menu']!
  try {
    await slower(p, 4)
    await show(p, 'late')
    await p.locator(part.el).waitFor()
    await settle(p)
    const home = await place(p, part), far = 852 - home
    await film(p, part, home)
    const said = await p.evaluate(async ([el, way, first]) => {
      const w = window as unknown as { come: () => void }, frame = () => new Promise((done) => requestAnimationFrame(done)), sheet = () => document.querySelector(el), goes = () => document.querySelector('.sheet-layer')?.hasAttribute('data-leaving')
      // (Heard in the same task: the rows are on their way to it, and it has not been drawn with them.)
      const back = new Promise((done) => window.addEventListener('popstate', () => { if (first) w.come(); done(0) }, { once: true, capture: true }))
      if (way === 'Back') { history.back(); await back } else {
        if (first) { w.come(); for (let i = 0; i < 3; i++) await null }
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      }
      while (!goes()) await frame()
      if (!first) { await frame(); await frame(); w.come() }
      let said = ''
      for (; sheet(); await frame()) said = sheet()!.textContent!
      return said
    }, [part.el, way, first] as const)
    // (Come a moment before, they can be there as he closes it.)
    if (!first) expect(said).toContain('Loading')
    const all = (await filmed(p)).filter((at): at is number => at !== null)
    expect(all.every((at, i) => i === 0 || at >= all[i - 1]! - 1), `only off: ${steps(all)}`).toBe(true)
    expect(all.at(-1), `out of sight before it is gone: ${steps(all)}`).toBeGreaterThan(far * 0.92)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a menu whose rows come as it goes, and it is not let go: it has them when it is back', async () => {
  const p = await app(), part = PARTS['a menu']!
  try {
    await show(p, 'late')
    await p.locator(part.el).waitFor()
    await settle(p)
    await says(p, 'its owner says no')
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer[data-leaving]').waitFor()
    await p.evaluate(() => (window as unknown as { come: () => void }).come())
    await p.getByText('Seven').waitFor()
    // (Between its way out and its way back nothing moves for a moment: a busy computer looked just then.)
    await p.locator('.sheet-layer[data-leaving]').waitFor({ state: 'detached' })
    await settle(p)
    expect(Math.round(await p.locator(part.el).evaluate((el) => el.getBoundingClientRect().bottom))).toBe(852)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a section of Settings, caught as it comes and pulled past the edge: the list beneath stops at its place', async () => {
  const p = await app(), part = PARTS['a section of Settings']!
  try {
    await show(p, part.show)
    await settle(p)
    await slower(p, 6)
    await part.then!(p)
    await comes(p, part, 0, [0.45, 0.8])
    await film(p, { ...part, el: '.settings-push.list' }, 0)
    await leave(p, part, 'by a finger')
    await p.locator(part.el).waitFor({ state: 'detached' })
    await settle(p)
    const all = (await filmed(p)).filter((at): at is number => at !== null)
    expect(all.at(-1)).toBe(0)
    expect(Math.max(...all), `no further than its place: ${steps(all)}`).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a section of Settings goes off as he left it: the same page, where he had scrolled it, with what he typed', async () => {
  const p = await app(), part = PARTS['a section of Settings']!
  try {
    await open(p, part)
    await settle(p)
    await p.getByLabel('Name').fill('Harbour')
    await p.locator('.settings-content').evaluate((el) => { el.scrollTop = 420; el.setAttribute('data-his', '') })
    await slower(p, 4)
    await p.keyboard.press('Escape')
    await p.locator('.settings-push.page.off').waitFor()
    expect(await p.locator('.settings-push.page.off .settings-content').evaluate((el) => ({ his: el.hasAttribute('data-his'), at: el.scrollTop, name: el.querySelector('input')!.value }))).toEqual({ his: true, at: 420, name: 'Harbour' })
    await p.locator('.settings-push.page').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
