// A list of its own on a bare page, with the app's own hold, glide and cards that grow (scroll-anchor.ts, rows-glide.ts, card-grows.ts):
// the finger's events and the way a list goes on after it are made, as no test browser has them.
import path from 'node:path'
import { build } from 'esbuild'
import type { Page } from 'playwright-core'
import { engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, script: string
/** What is put right as sizes are told must ask for none of them once more: a browser calls that an error of the page. */
export const errors: string[] = []
export async function startBare(): Promise<Fold> {
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  script = (await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir, loader: 'ts', contents: `import { showWhole, whenListRests } from './scroll-anchor.ts'; import { rowsGlide } from './rows-glide.ts'; import { cardGrows } from './card-grows.ts'; Object.assign(window, { showWhole, whenListRests, rowsGlide, cardGrows })` } })).outputFiles[0]!.text
  f = await startFold({ motion: true, classicScrollbars: true, args: engine === 'chromium' ? ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] : [] })
  return f
}

export const rowsOf = (n: number, name = 'r') => Array.from({ length: n }, (_, i) => `<div class="row" id="${name}${i}">Row ${i}</div>`).join('')
export type Bare = { /** Once the list has come to rest, and `ms` at least. */ rests: (ms: number) => Promise<void>; /** So much more room a box has at its foot than its page gave it. */ room: (el: Element) => number }
export const bare = async (css = '', inside = rowsOf(30), glides = 'list', touch = true) => {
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

/** On the bare page: scrolls, does, and says how far the named ones went from where he saw them, and where the lists stand. */
export const does = (p: Page, act: string, at: Record<string, number>, look: string[]) => p.evaluate(async ({ act, at, look }) => {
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

/** Presses it for real, with `act` as what that does: how far off it is drawn in each picture, and how far it and others went in the end.
 *  It stands 400 px down in the view, or the list is where `top` says. */
export const presses = async (p: Page, id: string, act: string, look: string[] = [], { how = 'mouse', later = 0, top }: { how?: 'mouse' | 'finger' | 'key'; later?: number; top?: number } = {}) => {
  await p.evaluate(async ({ id, act, look, later, top }) => {
    const by = (id: string) => document.getElementById(id)!, list = by('list'), w = window as unknown as Bare & { read: () => unknown }
    const row = (id = 'new') => Object.assign(document.createElement('div'), { className: 'row', id, textContent: 'New' }), at = (id: string) => by(id).getBoundingClientRect().top
    list.scrollTop = top ?? list.scrollTop + at(id) - 400
    await w.rests(400)
    // (A list in WebKit goes by whole pixels: less than one is none.)
    const seen = [id, ...look], stood = seen.map(at), was = list.scrollTop, ways = seen.map(() => new Set<number>()), went = (id: string, i: number) => { const by = at(id) - stood[i]!; return Math.abs(by) < 1 ? 0 : Math.round(by) }
    let on = true
    by(id).onclick = () => { by(id).onclick = null; const does = () => (new Function('by', 'row', act) as (...a: unknown[]) => void)(by, row); if (later) window.setTimeout(does, later); else does() }
    // As it is drawn: once the list has been put right for this picture.
    const each = () => requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); seen.forEach((id, i) => ways[i]!.add(went(id, i))); if (on) each() }); last.observe(document.documentElement) })
    each()
    w.read = () => { on = false; return { off: [...ways[0]!].filter(Boolean), went: seen.map(went), steps: ways.at(-1)!.size, scrolled: Math.round(list.scrollTop - was), room: w.room(list) } }
  }, { id, act, look, later, top })
  if (how === 'mouse') await p.locator(`#${id}`).click()
  else if (how === 'finger') await p.locator(`#${id}`).tap()
  else { await p.locator(`#${id}`).evaluate((el) => (el as HTMLElement).focus({ preventScroll: true })); await p.keyboard.press('Enter') }
  await p.waitForTimeout(700 + later)
  await p.evaluate(async () => { await Promise.allSettled(document.getAnimations().map((a) => a.finished)) })
  return p.evaluate(() => (window as unknown as { read: () => { off: number[]; went: number[]; steps: number; scrolled: number; room: number } }).read())
}
