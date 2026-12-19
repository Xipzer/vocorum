// One HoldRow in a fresh phone document (real HoldRow, Sheet, usePress and history; Chromium's own
// touches, so a lift makes the click a finger makes): what a review of the hold menus asked to be held
// (batch460). The Actions button a keyboard reaches is drawn; a menu or question let go of never comes
// back as it was; an open menu offers the row's actions as they are now; what keeps its own touch keeps
// its own menu; a disabled row has none; a lift after a hold presses nothing under the finger; and a
// confirmed action that draws its row anew (as Delete does a queue row) takes one Back step, not two.
// And the quick buttons (his ruling, 19 Dec): the one or two most used stand on the row, 44 px and apart;
// the hold's menu still has them all.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const url = 'http://127.0.0.1:9877/'
let browser: Browser, script: string, css: string, p: Page, errors: string[]

beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  const assets = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'local-only', setup(b) {
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, args => args.kind === 'url-token' ? { path: args.path, external: true } : undefined)
    } }],
    stdin: { resolveDir, loader: 'tsx', contents: `
      import './motion.ts'
      import './stylesheets.ts'
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { HoldRow } from './HoldRow.tsx'
      window.log = []
      function Host() {
        const [s, set] = useState({ off: false, gone: false, disabled: false, n: 0, quick: 0 })
        window.setRow = (next) => set((v) => ({ ...v, ...next }))
        const actions = s.gone ? [] : [
          { id: 'keep', label: 'Keep', icon: 'check', quick: s.quick > 0 || undefined, run: () => window.log.push('keep'), disabled: s.off },
          { id: 'drop', label: 'Drop', name: 'Drop row one', icon: 'trash', tone: 'destructive', quick: s.quick > 1 || undefined, confirm: { title: 'Drop it?', label: 'Drop' }, run: () => { window.log.push('drop'); set((v) => ({ ...v, n: v.n + 1 })) } },
          { id: 'third', label: 'Third', icon: 'pin', quick: s.quick > 2 || undefined, run: () => window.log.push('third') },
        ]
        return <><button className="before">Before</button><ul data-live-rows="" style={{ listStyle: 'none', margin: 0, padding: 0 }}><li>
          <HoldRow key={s.n} label="row one" actions={actions} disabled={s.disabled}>
            <div style={{ display: 'grid', gap: 8, padding: 12, width: '100%' }}>
              <button className="row-button" onClick={() => window.log.push('button')}>Open</button>
              <input className="field" defaultValue="Words" />
              <span className="swipe-off" data-swipe="off">Its own touch</span>
              <span className="handle" data-drag-handle="">Handle</span>
              <span className="plain">Plain words of the row</span>
            </div>
          </HoldRow>
        </li></ul></>
      }
      createRoot(document.querySelector('#root')).render(<Host />)
    ` },
  })
  script = assets.outputFiles.find(f => f.path.endsWith('.js'))!.text
  css = assets.outputFiles.find(f => f.path.endsWith('.css'))!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })
afterEach(async () => { await p?.context().close(); expect(errors).toEqual([]) })

async function launch(desktop = false) {
  const ctx = await browser.newContext(desktop ? { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
  errors = []
  p = await ctx.newPage()
  p.on('pageerror', e => errors.push(e.stack?.slice(0, 500) ?? e.message))
  p.setDefaultTimeout(2800)
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', r => {
    const req = r.request()
    if (req.url() === url) return r.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-theme="dark"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>' })
    if (req.url() === url + 'row.js') return r.fulfill({ contentType: 'application/javascript', body: script })
    if (req.url() === url + 'row.css') return r.fulfill({ contentType: 'text/css', body: css })
    return r.abort()
  })
  await p.goto(url)
  await p.addStyleTag({ url: '/row.css' })
  await p.addScriptTag({ url: '/row.js' })
  await p.locator('.hold-row').waitFor()
}

const menu = () => p.locator('.sheet[role=menu]:not(.confirm)')
const question = () => p.locator('.sheet.confirm')
const log = () => p.evaluate(() => (window as unknown as { log: string[] }).log)
const setRow = (s: object) => p.evaluate(s => (window as unknown as { setRow: (s: object) => void }).setRow(s), s)
const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// A finger held on `at` for `ms` with Chromium's own touch events: its lift makes the click a real one does.
async function hold(at: Locator, ms = 700) {
  const b = (await at.boundingBox())!
  const c = await p.context().newCDPSession(p)
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  await p.waitForTimeout(ms)
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await c.detach()
  await p.waitForTimeout(350)
}

check('a keyboard reaches the Actions button and sees it; its menu and question give the focus back', async () => {
  await launch()
  const actions = p.getByRole('button', { name: 'Actions for row one' })
  expect(await actions.boundingBox()).toMatchObject({ width: 1, height: 1 })
  await p.locator('.before').focus()
  for (let i = 0; i < 8 && !(await actions.evaluate(el => el === document.activeElement)); i++) await p.keyboard.press('Tab')
  const seen = await actions.evaluate(el => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el), icon = el.querySelector('svg')?.getBoundingClientRect()
    // Drawn whole, its icon in view; a finger's tap still goes to what it is drawn over.
    return { width: Math.round(r.width), height: Math.round(r.height), clip: s.clipPath, shown: s.visibility === 'visible' && Number(s.opacity) === 1 && Boolean(icon?.width), focus: el.matches(':focus-visible'), taps: s.pointerEvents }
  })
  expect(seen).toEqual({ width: 44, height: 44, clip: 'none', shown: true, focus: true, taps: 'none' })
  await p.keyboard.press('Enter')
  await menu().waitFor()
  expect(await menu().evaluate(el => el.contains(document.activeElement))).toBe(true)
  await p.keyboard.press('Escape')
  await menu().waitFor({ state: 'detached' })
  await expect.poll(() => actions.evaluate(el => el === document.activeElement)).toBe(true)
  // Its question: the focus is in it, and put away it gives it back too, having sent nothing.
  await p.keyboard.press('Enter')
  await menu().waitFor()
  for (let i = 0; i < 4 && !(await menu().getByRole('menuitem', { name: 'Drop', exact: true }).evaluate(el => el === document.activeElement)); i++) await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Enter')
  await question().waitFor()
  await expect.poll(() => question().evaluate(el => el.contains(document.activeElement))).toBe(true)
  await p.keyboard.press('Escape')
  await question().waitFor({ state: 'detached' })
  await expect.poll(() => actions.evaluate(el => el === document.activeElement)).toBe(true)
  expect(await log()).toEqual([])
})

check('a menu or question let go of while the row cannot be held never comes back as it was', async () => {
  await launch()
  await hold(p.locator('.plain'))
  await menu().waitFor()
  await setRow({ disabled: true })
  await menu().waitFor({ state: 'detached' })
  await setRow({ disabled: false })
  await frames()
  expect(await p.locator('.sheet').count()).toBe(0)
  // A question whose action leaves the row goes with it, and does not return with the action.
  await hold(p.locator('.plain'))
  await menu().getByRole('menuitem', { name: 'Drop', exact: true }).tap()
  await question().waitFor()
  await setRow({ gone: true })
  await question().waitFor({ state: 'detached' })
  await setRow({ gone: false })
  await frames()
  expect(await p.locator('.sheet').count()).toBe(0)
  expect(await log()).toEqual([])
})

check('an open menu offers the row\'s actions as they are now', async () => {
  await launch()
  await hold(p.locator('.plain'))
  const keep = menu().getByRole('menuitem', { name: 'Keep', exact: true })
  await keep.waitFor()
  expect(await keep.isDisabled()).toBe(false)
  // In flight elsewhere: off in the menu already open.
  await setRow({ off: true })
  await expect.poll(() => keep.isDisabled()).toBe(true)
  await keep.tap({ force: true })
  await frames()
  expect(await log()).toEqual([])
  await setRow({ off: false })
  await expect.poll(() => keep.isDisabled()).toBe(false)
  await keep.tap()
  await expect.poll(log).toEqual(['keep'])
})

check('what keeps its own touch keeps its own hold and menu; a disabled row has none; a plain hold opens it', async () => {
  await launch()
  for (const own of ['.field', '.swipe-off', '.handle']) {
    await hold(p.locator(own))
    expect(await p.locator('.sheet').count(), own).toBe(0)
    // A right click or the system's long-press menu on it is its own too.
    expect(await p.locator(own).evaluate(el => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented }), own).toBe(false)
    await frames()
    expect(await p.locator('.sheet').count(), own).toBe(0)
  }
  await setRow({ disabled: true })
  await hold(p.locator('.plain'))
  expect(await p.locator('.sheet').count()).toBe(0)
  await setRow({ disabled: false })
  await hold(p.locator('.plain'))
  await menu().waitFor()
})

check('the lift that ends a hold on a button presses nothing; a tap still does', async () => {
  await launch()
  await hold(p.locator('.row-button'))
  await menu().waitFor()
  expect(await log()).toEqual([])
  await p.keyboard.press('Escape')
  await menu().waitFor({ state: 'detached' })
  await p.waitForTimeout(400)
  await p.locator('.row-button').tap()
  await expect.poll(log).toEqual(['button'])
  expect(await p.locator('.sheet').count()).toBe(0)
})

check('a confirmed action that draws its row anew takes one Back step and runs once', async () => {
  await launch()
  const at = () => p.evaluate(() => ({ index: (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index, href: location.href }))
  const start = await at()
  await hold(p.locator('.plain'))
  await menu().getByRole('menuitem', { name: 'Drop', exact: true }).tap()
  await question().getByRole('menuitem', { name: 'Drop', exact: true }).tap()
  await expect.poll(log).toEqual(['drop'])
  await p.waitForTimeout(600)
  expect(await at()).toEqual(start)
  expect(await p.locator('.sheet').count()).toBe(0)
})

check('a hold moves the focus to the row before its menu opens: put away it is the row\'s, and the list\'s once the row goes', async () => {
  await launch()
  await p.locator('.before').focus()
  await hold(p.locator('.plain'))
  await menu().waitFor()
  await p.keyboard.press('Escape')
  await menu().waitFor({ state: 'detached' })
  // Not back on what had it before the hold.
  await expect.poll(() => p.evaluate(() => document.activeElement?.className)).toBe('row-button')
  // Its action takes the row away (drawn anew): the list has the focus, never the page.
  await p.locator('.before').focus()
  await hold(p.locator('.plain'))
  await menu().getByRole('menuitem', { name: 'Drop', exact: true }).tap()
  await question().getByRole('menuitem', { name: 'Drop', exact: true }).tap()
  await expect.poll(log).toEqual(['drop'])
  await expect.poll(() => p.evaluate(() => document.activeElement?.tagName)).toBe('UL')
})

check('quick actions: the first two so marked stand on the row, 44 px and apart; a tap runs that one; the menu keeps them all', async () => {
  await launch()
  const group = p.getByRole('group', { name: 'Quick actions for row one' })
  expect(await group.count()).toBe(0)
  await setRow({ quick: 3 })
  await group.waitFor()
  // Two at most, in the list's order, named for VoiceOver by what they act on.
  expect(await group.getByRole('button').evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Keep', 'Drop row one'])
  const seen = await group.evaluate(el => {
    const row = el.closest('.hold-row')!.getBoundingClientRect(), words = el.closest('.hold-row')!.querySelector('.hold-row-content')!.getBoundingClientRect()
    const [a, b] = [...el.querySelectorAll('button')].map(x => x.getBoundingClientRect()) as [DOMRect, DOMRect]
    const icon = el.querySelector('svg')!.getBoundingClientRect()
    return { sizes: [a.width, a.height, b.width, b.height], between: Math.round(b.left - a.right), fromWords: Math.round(a.left - words.right), centred: Math.abs(a.top + a.height / 2 - (row.top + row.height / 2)) <= 1, inRow: b.right <= row.right + 0.5, icon: [Math.round(icon.width), Math.round(icon.height)],
      top: [...el.querySelectorAll('button')].every(x => { const r = x.getBoundingClientRect(); return [-20, 0, 20].every(d => x.contains(document.elementFromPoint(r.x + r.width / 2 + d, r.y + r.height / 2)) && x.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + d))) }) }
  })
  expect(seen).toEqual({ sizes: [44, 44, 44, 44], between: 8, fromWords: 8, centred: true, inRow: true, icon: [20, 20], top: true })
  // Quiet at rest, the destructive one as the plain one: no column of red marks down a list.
  const [plain, danger] = await group.getByRole('button').evaluateAll(all => all.map(b => getComputedStyle(b).color))
  expect(danger).toBe(plain)
  // A tap runs that one alone: no menu, nothing of the row's.
  await group.getByRole('button', { name: 'Keep' }).tap()
  await expect.poll(log).toEqual(['keep'])
  expect(await p.locator('.sheet').count()).toBe(0)
  // A hold begun on one is not the row's: no menu, the row unlit.
  const b = (await group.getByRole('button', { name: 'Keep' }).boundingBox())!
  const c = await p.context().newCDPSession(p)
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 22, y: b.y + 22 }] })
  await p.waitForTimeout(700)
  expect([await p.locator('.sheet').count(), await p.locator('.hold-row[data-pressing]').count()]).toEqual([0, 0])
  await c.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  await c.detach()
  // One that asks first asks through the same question, and runs once on the answer.
  await group.getByRole('button', { name: 'Drop row one' }).tap()
  await question().waitFor()
  expect(await question().locator('.sheet-title, .sheet-head').first().innerText()).toContain('Drop it?')
  expect(await log()).toEqual(['keep'])
  await p.keyboard.press('Escape')
  await question().waitFor({ state: 'detached' })
  expect(await log()).toEqual(['keep'])
  // The hold's menu is the full set, the quick ones in it.
  await hold(p.locator('.plain'))
  expect((await menu().getByRole('menuitem').allInnerTexts()).map(t => t.trim())).toEqual(['Keep', 'Third', 'Drop'])
  await p.keyboard.press('Escape')
  await menu().waitFor({ state: 'detached' })
  // A keyboard's Actions button is drawn beside them, over neither.
  const actions = p.getByRole('button', { name: 'Actions for row one' })
  await actions.focus()
  await p.keyboard.press('Shift+Tab')
  await p.keyboard.press('Tab')
  expect(await actions.evaluate(el => {
    const r = el.getBoundingClientRect()
    return el.matches(':focus-visible') && [...el.parentElement!.querySelectorAll('.hold-row-quick button')].every(q => { const b = q.getBoundingClientRect(); return r.right <= b.left || r.left >= b.right })
  })).toBe(true)
  // A row that cannot be held has none.
  await setRow({ disabled: true })
  await expect.poll(() => group.count()).toBe(0)
})

check('quick actions on a desktop: nothing changes, each action a button beside the row once', async () => {
  await launch(true)
  await setRow({ quick: 2 })
  await frames()
  expect(await p.locator('.hold-row-quick').count()).toBe(0)
  expect(await p.locator('.hold-row-inline button').evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Keep', 'Drop row one', 'Third'])
})
