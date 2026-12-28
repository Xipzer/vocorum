// One HoldRow in a fresh phone document (real HoldRow, Sheet, usePress and history; Chromium's own
// touches, so a lift makes the click a finger makes): what a review of the hold menus asked to be held
// (batch460). The Actions button a keyboard reaches is drawn; a menu or question let go of never comes
// back as it was; an open menu offers the row's actions as they are now; what keeps its own touch keeps
// its own menu; a disabled row has none; a lift after a hold presses nothing under the finger; and a
// confirmed action that draws its row anew (as Delete does a queue row) takes one Back step, not two.
// And the quick buttons: the one or two most used stand on the row,
// sized to the row's own text, the ground drawn under a press a small box inside the row, 44 px to a finger;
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
        const [s, set] = useState({ off: false, gone: false, disabled: false, n: 0, quick: 0, size: 12 })
        window.setRow = (next) => set((v) => ({ ...v, ...next }))
        const actions = s.gone ? [] : [
          { id: 'keep', label: 'Keep', icon: 'check', quick: s.quick > 0 || undefined, run: () => window.log.push('keep'), disabled: s.off },
          { id: 'drop', label: 'Drop', name: 'Drop row one', icon: 'trash', tone: 'destructive', quick: s.quick > 1 || undefined, confirm: { title: 'Drop it?', label: 'Drop' }, run: () => { window.log.push('drop'); set((v) => ({ ...v, n: v.n + 1 })) } },
          { id: 'third', label: 'Third', icon: 'pin', quick: s.quick > 2 || undefined, run: () => window.log.push('third') },
        ]
        return <><button className="before">Before</button><ul data-live-rows="" style={{ listStyle: 'none', margin: 0, padding: 0 }}><li>
          <HoldRow key={s.n} label="row one" actions={actions} disabled={s.disabled}>
            <div style={{ display: 'grid', gap: 8, padding: 12, width: '100%', fontSize: 15 }}>
              <button className="row-button" onClick={() => window.log.push('button')}>Open</button>
              <input className="field" defaultValue="Words" />
              <span className="swipe-off" data-swipe="off">Its own touch</span>
              <span className="handle" data-drag-handle="">Handle</span>
              <span className="plain">Plain words of the row</span>
            </div>
          </HoldRow>
        </li></ul>
        {/* Two low rows, one under the other with nothing between: one line of words, a smaller word before it, and words only a screen reader has. */}
        <ul className="low" style={{ listStyle: 'none', margin: 0, padding: 0 }}>{s.quick > 0 && ['low one', 'low two'].map((name) => <li key={name}>
          <HoldRow label={name} actions={[{ id: 'remove', label: 'Remove', icon: 'close', tone: 'destructive', quick: true, run: () => window.log.push(name) }]}>
            <span className="low-words" style={{ fontSize: s.size, lineHeight: '16px' }}><small style={{ fontSize: 10 }}>Mon</small> Words of {name}<span className="visually-hidden" style={{ fontSize: 30 }}>For a screen reader</span></span>
          </HoldRow>
        </li>)}</ul>
        {/* Two cards with a gap between them, which can move away under a finger. */}
        <ul className="cards" style={{ listStyle: 'none', margin: '40px 20px', padding: 0, display: 'grid', gap: 12, translate: '0 ' + (s.down ?? 0) + 'px' }}>{s.cards && ['card one', 'card two'].map((name) => <li key={name}>
          <HoldRow card label={name} actions={[{ id: 'open', label: 'Open', run: () => window.log.push(name) }]}><span style={{ padding: 20 }}>{name}</span></HoldRow>
        </li>)}</ul></>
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
    // Drawn whole, its icon in view, a small box inside the row (the size of a quick button on a row whose
    // words are not read: 16 in 28); a finger's tap still goes to what it is drawn over.
    const row = el.parentElement!.getBoundingClientRect()
    return { width: Math.round(r.width), height: Math.round(r.height), icon: Math.round(icon?.width ?? 0), inRow: r.top >= row.top && r.bottom <= row.bottom && r.right <= row.right, clip: s.clipPath, shown: s.visibility === 'visible' && Number(s.opacity) === 1 && Boolean(icon?.width), focus: el.matches(':focus-visible'), taps: s.pointerEvents }
  })
  expect(seen).toEqual({ width: 28, height: 28, icon: 16, inRow: true, clip: 'none', shown: true, focus: true, taps: 'none' })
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

// The browser gives a finger that comes down between two rows to the nearest, as it does a tap: that row lit, and no menu came.
check('a finger between two rows: the one that lights is the one whose menu comes; one that moved on meanwhile opens its own, and out of sight none', async () => {
  await launch()
  await setRow({ cards: true })
  const cards = p.locator('.cards .hold-row')
  await cards.nth(1).waitFor()
  const [one, two] = [(await cards.nth(0).boundingBox())!, (await cards.nth(1).boundingBox())!]
  const lit = () => cards.evaluateAll(all => all.map(el => el.matches('[data-pressing]')))
  const c = await p.context().newCDPSession(p)
  const down = (x: number, y: number) => c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  const up = async () => { await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(350) }
  // Under the first, over the second, and past a round corner of each.
  for (const [x, y, n] of [[one.x + 120, one.y + one.height + 3, 0], [two.x + 120, two.y - 3, 1], [one.x - 3, one.y + one.height + 3, 0], [two.x + two.width + 3, two.y - 3, 1]] as const) {
    await down(x, y)
    await expect.poll(lit, { message: `lit, ${x} ${y}` }).toEqual([n === 0, n === 1])
    await menu().waitFor()
    expect(await menu().locator('.sheet-title').innerText()).toBe(['card one', 'card two'][n])
    await up()
    expect(await lit()).toEqual([false, false])
    await p.keyboard.press('Escape')
    await menu().waitFor({ state: 'detached' })
  }
  // On the row or beside it, a list that moves on under a still finger: what he held counts, while it is in sight.
  for (const y of [one.y + 10, one.y + one.height + 3]) for (const by of [200, 3000]) {
    await down(one.x + 120, y)
    await expect.poll(lit).toEqual([true, false])
    await setRow({ down: by })
    if (by === 200) {
      await menu().waitFor()
      expect(await menu().locator('.sheet-title').innerText()).toBe('card one')
      await up()
      await p.keyboard.press('Escape')
      await menu().waitFor({ state: 'detached' })
    } else {
      await expect.poll(lit, { message: `dark, ${y}` }).toEqual([false, false])
      await up()
      expect(await p.locator('.sheet').count()).toBe(0)
    }
    await setRow({ down: 0 })
  }
  await c.detach()
  expect(await log()).toEqual([])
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

check('quick actions: the first two so marked stand on the row, sized to its text, 44 px to a finger; a tap runs that one; the menu keeps them all', async () => {
  await launch()
  const group = p.getByRole('group', { name: 'Quick actions for row one' })
  expect(await group.count()).toBe(0)
  await setRow({ quick: 3 })
  await group.waitFor()
  // Two at most, in the list's order, named for VoiceOver by what they act on.
  expect(await group.getByRole('button').evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Keep', 'Drop row one'])
  // The row's words are 15 px: a 16 px glyph in a 28 px box (the button's ::before: what a press lights), in
  // the row's middle. The button is what a finger has, 44 x 44 here (the row is taller) and not drawn: the
  // two stand edge to edge, from where the row's words end to where the row does, each its own to its edge.
  const seen = await group.evaluate(el => {
    const row = el.closest('.hold-row')!.getBoundingClientRect(), words = el.closest('.hold-row')!.querySelector('.hold-row-content')!.getBoundingClientRect()
    const buttons = [...el.querySelectorAll('button')]
    const [a, b] = buttons.map(x => x.getBoundingClientRect()) as [DOMRect, DOMRect]
    const icon = el.querySelector('svg')!.getBoundingClientRect()
    // (The box is put in the button's middle by its margins: where it is drawn is its inset and its margin.)
    const box = (x: Element) => { const s = getComputedStyle(x, '::before'), r = x.getBoundingClientRect(); return { size: [parseFloat(s.width), parseFloat(s.height)], radius: s.borderRadius, middle: Math.abs(parseFloat(s.left) + parseFloat(s.marginLeft) + parseFloat(s.width) / 2 - r.width / 2) < 0.6 && Math.abs(parseFloat(s.top) + parseFloat(s.marginTop) + parseFloat(s.height) / 2 - r.height / 2) < 0.6 } }
    const at = (x: Element, dx: number, dy: number) => { const r = x.getBoundingClientRect(); return x.contains(document.elementFromPoint(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy)) }
    return { reach: [a.width, a.height, b.width, b.height], boxes: buttons.map(box), between: Math.round(b.left - a.right), fromWords: Math.round(a.left - words.right), fromEnd: Math.round(row.right - b.right),
      centred: Math.abs(a.top + a.height / 2 - (row.top + row.height / 2)) <= 1, icon: [Math.round(icon.width), Math.round(icon.height)],
      own: buttons.every(x => [-21, 0, 21].every(d => at(x, 0, d) && at(x, d, 0))) && !at(buttons[0]!, 23, 0) && !at(buttons[1]!, -23, 0),
      undrawn: buttons.every(x => getComputedStyle(x).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(x, '::before').backgroundColor === 'rgba(0, 0, 0, 0)') }
  })
  const drawn = { size: [28, 28], radius: '6px', middle: true }
  expect(seen).toEqual({ reach: [44, 44, 44, 44], boxes: [drawn, drawn], between: 0, fromWords: 0, fromEnd: 0, centred: true, icon: [16, 16], own: true, undrawn: true })
  // What a press lights is that box, and nothing of the 44 px round it.
  {
    const keep = group.getByRole('button', { name: 'Keep' }), box = (await keep.boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.down()
    await expect.poll(() => keep.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el, '::before').backgroundColor !== 'rgba(0, 0, 0, 0)'])).toEqual(['rgba(0, 0, 0, 0)', true])
    await p.mouse.move(5, 5)
    await p.mouse.up()
    expect(await log()).toEqual([])
  }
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
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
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
    const r = el.getBoundingClientRect(), row = el.parentElement!.getBoundingClientRect(), first = el.parentElement!.querySelector('.hold-row-quick button')!.getBoundingClientRect()
    // The size of a quick button's box, inside the row, 8 px clear of the 44 px of the nearest one.
    return [el.matches(':focus-visible'), r.width, r.height, r.top >= row.top && r.bottom <= row.bottom, Math.round(first.left - r.right)]
  })).toEqual([true, 28, 28, true, 8])
  // A row that cannot be held has none.
  await setRow({ disabled: true })
  await expect.poll(() => group.count()).toBe(0)
})

// The sizes come from the row (the glyphs were too large for their rows' text, and the
// ground a press drew was as tall as the row or taller). Two low rows, one under the other, one line each.
check('quick actions follow the row\'s text: glyph and drawn box by its main line, inside the row with room, and no row made 44 px tall by its button', async () => {
  await launch()
  await setRow({ quick: 1 })
  const rows = p.locator('.low .hold-row')
  await rows.nth(1).waitFor()
  const look = () => rows.evaluateAll(all => all.map(row => {
    const r = row.getBoundingClientRect(), b = row.querySelector('.hold-row-quick button')!, reach = b.getBoundingClientRect(), icon = b.querySelector('svg')!.getBoundingClientRect(), drawn = getComputedStyle(b, '::before')
    const box = [parseFloat(drawn.width), parseFloat(drawn.height)], top = reach.top + parseFloat(drawn.top) + parseFloat(drawn.marginTop)
    return { row: r.height, glyph: [icon.width, icon.height], box, over: top - r.top, under: r.bottom - top - box[1]!, radius: drawn.borderRadius, reach: [reach.width, reach.height], inRow: reach.top >= r.top && reach.bottom <= r.bottom }
  }))
  // The glyph is the size of the row's words, on whole even px and never under 14 (a smaller word before
  // them and a larger one only a screen reader has do not count); its box is 12 px more, with 4 px or more
  // of the row over and under it; the row is as low as 36 px, never 44 for its button; and a finger has
  // 44 px across and the row's whole height, no more. 12, 13 and 14 px words: 14 in 26. 15 and 16: 16 in
  // 28. 17: 18 in 30, the row 38.
  for (const size of [12, 13, 14, 15, 16, 17]) {
    await setRow({ size })
    const glyph = Math.max(14, 2 * Math.ceil(size / 2)), box = glyph + 12, row = Math.max(36, box + 8)
    const one = { row, glyph: [glyph, glyph], box: [box, box], over: (row - box) / 2, under: (row - box) / 2, radius: '6px', reach: [44, row], inRow: true }
    await expect.poll(look, { message: `${size} px words` }).toEqual([one, one])
  }
  // Words set larger with nothing drawn anew (a turn of the phone lays a row out again): read again.
  await p.locator('.low-words').first().evaluate(el => { el.style.fontSize = '20px'; el.style.lineHeight = '24px' })
  await expect.poll(async () => (await look()).map(r => r.glyph[0])).toEqual([20, 18])
  await setRow({ size: 12 })
  await expect.poll(async () => (await look()).map(r => [r.row, r.box[0]])).toEqual([[36, 26], [36, 26]])
  // Two rows 36 px apart, each with its button: the two meet at the line between the rows and neither is
  // over the other's row. Every px of a row at its button, to the row's edge, is that row's own; sideways
  // each has its 44 px.
  const split = await rows.evaluateAll(all => {
    const [a, b] = all.map(row => row.querySelector('.hold-row-quick button')!) as [Element, Element]
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), x = ra.x + ra.width / 2
    const own = (el: Element, y: number, dx = 0) => el.contains(document.elementFromPoint(x + dx, y))
    const whole = (el: Element, row: DOMRect) => [0, 4, row.height / 2, row.height - 4, row.height - 1].every(dy => [-21, 0, 21].every(dx => own(el, row.top + dy, dx)))
    return { apart: rb.top - ra.top, meet: ra.bottom === rb.top, rows: whole(a, all[0]!.getBoundingClientRect()) && whole(b, all[1]!.getBoundingClientRect()) }
  })
  expect(split).toEqual({ apart: 36, meet: true, rows: true })
  // A tap on each runs its own.
  await rows.nth(0).locator('.hold-row-quick button').tap()
  await rows.nth(1).locator('.hold-row-quick button').tap()
  expect(await log()).toEqual(['low one', 'low two'])
})

check('quick actions on a desktop: nothing changes, each action a button beside the row once', async () => {
  await launch(true)
  await setRow({ quick: 2 })
  await frames()
  expect(await p.locator('.hold-row-quick').count()).toBe(0)
  expect(await p.locator('[data-live-rows] .hold-row-inline button').evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Keep', 'Drop row one', 'Third'])
})
