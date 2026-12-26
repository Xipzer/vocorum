// What is pushed or laid over the app and goes again (web/src/taken-off.ts): closed while it still comes, or on its way back
// from a finger, it goes from where he sees it; taken off, and not let go after all (its owner asks first, a step back is never
// answered), it comes back in one move and can be closed again; and what he leaves is, on its way out, as he left it. The
// app's own parts and stylesheets, with an owner who can say no. That it stands there on no frame more once it has gone is
// looked at in the app itself (flash-walk, swiped-off).
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { slower } from './flash-kit.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { settle, stroke } from './touch-kit.ts'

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
      import './motion.ts'
      import './stylesheets.ts'
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { Dialog } from './Dialog.tsx'
      import { PanelFrame } from './Panels.tsx'
      import { Shell } from './Settings.tsx'
      import { Sheet } from './Sheet.tsx'
      const w = window, groups = [{ items: ['Colours', 'Sounds'].map((label) => ({ id: label, label })) }]
      Object.assign(w, { no: false, asked: 0, pressed: 0 })
      const body = <><button className="button" onClick={() => w.pressed++}>Press</button><input aria-label="Name" /><div style={{ height: 1800 }} /></>
      const menu = { title: 'A menu', groups: [['One', 'Two', 'Three', 'Four', 'Five'].map((label) => ({ label, toggle: true, run: () => {} }))] }
      function Host() {
        const [open, set] = useState(null), [section, pick] = useState(null)
        w.show = set
        const unless = (go) => { w.asked++; if (!w.no) go() }
        const close = () => unless(() => set(null))
        const settings = { label: 'Settings', title: 'Settings', groups, section, onSection: (id) => id === null ? unless(() => pick(null)) : pick(id), onClose: close, children: body }
        return <div className="app"><section className="chat"><p>The chat</p></section>
          {open === 'menu' && <Sheet spec={menu} onClose={close} />}
          {open === 'dialog' && <Dialog title="A dialog" onClose={close}><button className="button" onClick={() => w.pressed++}>Press</button><div style={{ height: 300 }} /></Dialog>}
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

type Way = 'Escape' | 'by a finger'
type Part = { show: string; /** What moves, and which way. */ el: string; along: 'x' | 'y'; ways: Way[]; /** On from there to what is meant. */ then?: (p: Page) => Promise<unknown>; /** It is out of sight before it asks the history. */ asks?: true }
const PARTS: Record<string, Part> = {
  'a menu': { show: 'menu', el: '.sheet-layer .sheet', along: 'y', ways: ['Escape', 'by a finger'], asks: true },
  'a dialog': { show: 'dialog', el: '.overlay > .modal', along: 'y', ways: ['Escape', 'by a finger'] },
  'Settings': { show: 'settings', el: '.settings-layer', along: 'y', ways: ['Escape', 'by a finger'] },
  'a section of Settings': { show: 'settings', el: '.settings-push.page', along: 'x', ways: ['by a finger'], then: (p) => p.getByRole('button', { name: 'Sounds' }).tap() },
  'settings over the page they are of': { show: 'pushed', el: '.settings-push.list', along: 'x', ways: ['Escape', 'by a finger'] },
  'a page': { show: 'page', el: '.side-panel', along: 'x', ways: ['Escape'] },
  'a panel': { show: 'panel', el: '.side-panel', along: 'y', ways: ['Escape', 'by a finger'] },
}

async function app() {
  const p = await f.page({ width: 393, height: 852 }, { theme: 'dark' }, { touch: true, ios: true, motion: true, scale: 1 })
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
  if (along === 'x') return stroke(p, { x: 6, y: 500 }, 'right', [[60, 60], [150, 120], [280, 200]])
  const top = await p.locator(el).last().evaluate((e) => e.getBoundingClientRect().top)
  return stroke(p, { x: 196, y: Math.max(top, 0) + 14 }, 'down', [[40, 30], [140, 60], [300, 100]])
}

/** From now on, frame by frame: how far from its place it is, in px along its way (null: it is not in the page). `slow`: what
 *  moves once it is off does so at a quarter of the speed, so that a busy machine draws enough of the way back. */
const film = (p: Page, { el, along }: Part, place: number, slow = false) => p.evaluate(([el, along, place, slow]) => {
  const w = window as unknown as { film: Array<number | null>; on?: () => void }, all: Array<number | null> = w.film = []
  let on = true
  w.on?.()
  w.on = () => { on = false }
  const look = () => {
    const at = [...document.querySelectorAll(el)].at(-1)?.getBoundingClientRect()
    all.push(at ? Math.round(at[along] - place) : null)
    if (slow && all.at(-1)! > 300) for (const a of document.getAnimations()) if (a.playbackRate === 1) a.playbackRate = 0.25
  }
  const next = () => requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); if (on) { look(); next() } }); last.observe(document.documentElement) })
  look()
  next()
}, [el, along, place, slow] as const)
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { film: Array<number | null> }).film)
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
for (const [what, part] of Object.entries(PARTS)) for (const way of part.ways) for (const no of ['its owner says no', ...(part.asks ? ['the history never answers'] : [])] as No[]) test.skipIf(!behaviour)(`${what}, closed ${way === 'Escape' ? 'with Escape' : way}, and ${no}: it comes back in one move, and can be closed again`, async () => {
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

for (const [what, part] of Object.entries(PARTS)) test.skipIf(!behaviour)(`${what}, closed while it still comes, goes from where it is`, async () => {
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
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a menu on its way back from a finger, closed at once, goes from where it is', async () => {
  const p = await app(), part = PARTS['a menu']!
  try {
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
