// Real phone Settings shell, modal stack, nested Sheet and styles. Only the contents are synthetic.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const proof = process.env['SETTINGS_PULL_PROOF']
const url = 'http://127.0.0.1:9876/', menu = '.settings-phone-list', body = '.settings-content'
let browser: Browser, script: string, css: string, p: Page, client: CDPSession, errors: string[]
beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  const assets = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'settings-only', setup(b) {
      // Expose the private shell only to this in-memory fixture.
      b.onLoad({ filter: /\/Settings\.tsx$/ }, a => ({ loader: 'tsx', contents: fs.readFileSync(a.path, 'utf8') + '\nexport { Shell }' }))
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, a => a.kind === 'url-token' ? { path: a.path, external: true } : undefined)
    } }],
    stdin: { resolveDir, loader: 'tsx', contents: `
      import './motion.ts'
      import './stylesheets.ts'
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { Shell } from './Settings.tsx'
      import { Sheet } from './Sheet.tsx'
      const groups = [{ items: Array.from({ length: 36 }, (_, i) => ({ id: 'row' + i, label: 'Row ' + i })) }]
      const calls = window.calls = { closed: 0, from: 0, action: 0 }
      function Host() {
        const [open, show] = useState(true), [section, pick] = useState(null), [child, setChild] = useState(false)
        const sheet = location.hash === '#channel'
        return <>
          {!sheet && <div className="sheet-layer phone"><div className="self-sheet" style={{ height: 300, overflowY: 'auto' }}>
            <div style={{ minHeight: 1000 }}>Profile</div></div></div>}
          {open && <Shell label="Settings" title="Options" groups={groups} section={section} onSection={pick}
            sheet={sheet} from={sheet ? () => calls.from++ : undefined} onClose={() => { calls.closed++; show(false) }}>
            <div style={{ display: 'flex', gap: 6, height: 48 }}>
              <input aria-label="Name" defaultValue="Maple" style={{ width: 60 }} />
              <textarea aria-label="Notes" defaultValue="Cedar" style={{ width: 60 }} />
              <div role="slider" style={{ width: 64 }}>Size</div>
              <button id="open-child" onClick={() => setChild(true)}>Options</button>
            </div>
            <div style={{ minHeight: 1850 }}>Section</div>
            {child && <Sheet spec={{ title: 'Choose', groups: [[{ label: 'Select', run: () => calls.action++ }]] }} onClose={() => setChild(false)} />}
          </Shell>}
        </>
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

const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const settled = async () => {
  await frame()
  await p.waitForFunction(() => !document.querySelector('.settings-layer')?.getAnimations({ subtree: true })
    .some(a => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity))
}
const position = (q: string, top?: number) => p.locator(q).evaluate((el, y) => {
  if (y !== undefined) el.scrollTop = y
  return el.scrollTop
}, top)
const enter = async () => {
  await p.getByRole('button', { name: 'Row 5', exact: true }).tap()
  await p.locator(body).waitFor()
  await settled()
}
async function open(theme: string, surface: 'menu' | 'section' | 'channel', reduced = false) {
  errors = []
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: reduced ? 'reduce' : 'no-preference', serviceWorkers: 'block' })
  p = await ctx.newPage()
  p.on('pageerror', e => errors.push(e.message))
  p.setDefaultTimeout(2500)
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', r => {
    const req = r.request()
    if (req.method() !== 'GET') errors.push(req.method())
    if (req.url() === url) return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html ${theme === 'dark' ? 'data-theme="dark"' : ''}><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>` })
    if (req.url() === url + 'shell.js') return r.fulfill({ contentType: 'application/javascript', body: script })
    if (req.url() === url + 'shell.css') return r.fulfill({ contentType: 'text/css', body: css })
    return r.abort()
  })
  await p.goto(url + '#' + surface)
  await p.evaluate(() => {
    document.addEventListener('touchmove', e => {
      const f = e.touches[0]!
      document.body.dataset.point = `${Math.round(f.clientX)},${Math.round(f.clientY)}`
    }, { passive: true, capture: true })
  })
  await p.addStyleTag({ url: '/shell.css' })
  await p.addScriptTag({ url: '/shell.js' })
  await p.locator(menu).waitFor()
  await settled()
  if (surface !== 'channel') expect(await position('.self-sheet', 47)).toBe(47)
  if (surface !== 'menu') {
    expect(await position(menu, 84)).toBe(84)
    await frame()
    await enter()
  }
  client = await ctx.newCDPSession(p)
  return surface === 'menu' ? menu : body
}

const snapshot = () => p.evaluate(() => {
  const shell = document.querySelector('.settings-layer'), profile = document.querySelector('.self-sheet')
  return { y: shell ? Math.round(new DOMMatrix(getComputedStyle(shell).transform).m42) : null,
    menu: document.querySelector('.settings-phone-list')?.scrollTop, section: document.querySelector('.settings-content')?.scrollTop,
    profile: profile?.scrollTop, inert: !!profile?.closest('[data-away]'), ...Reflect.get(window, 'calls') as { closed: number; from: number; action: number } }
})
async function finger(selector: string, centre = false, edge = false, through = false) {
  const { x, y } = await p.locator(selector).evaluate((el, [centre, edge, through]) => {
    const r = el.getBoundingClientRect(), x = edge ? 8 : Math.round(r.left + r.width / 2), y = Math.round(r.top + (centre ? r.height / 2 : 118))
    if (el.contains(document.elementFromPoint(x, y)) === through) throw Error((through ? 'Still under the finger: ' : 'Start outside ') + el.className)
    return { x, y }
  }, [centre, edge, through])
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  return async (dy: number, dx = 0) => {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] })
    // Chromium can acknowledge a native pan before delivering its move to the document.
    if (!through && (selector === menu || selector === body)) {
      await p.waitForFunction(point => document.body.dataset.point === point, `${x + dx},${y + dy}`)
    }
    await frame()
    return snapshot()
  }
}
async function lift(cancel = false) {
  await client.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(425)
  return snapshot()
}
const save = (name: string, data: unknown) => {
  if (proof) fs.writeFileSync(path.join(proof, name + '.json'), JSON.stringify(data, null, 2) + '\n')
}

// Sample the painted layer, not the inline target obscured by a still-running animation.
const top = (host: string) => p.locator(host).evaluate(el => el.getBoundingClientRect().top)
async function interrupt(host: string, cancel: boolean, fraction = 0.18) {
  await client.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
  await p.locator(host).evaluate((el, fraction) => {
    const spring = el.getAnimations().find(a => (a.effect as KeyframeEffect).getKeyframes().some(f => 'transform' in f))!
    spring.pause()
    spring.currentTime = Number(spring.effect!.getTiming().duration) * fraction
    Reflect.set(window, 'interrupted', spring)
  }, fraction)
  await frame()
}
async function oldDeadline() {
  await p.evaluate(() => {
    const animation = Reflect.get(window, 'interrupted') as Animation
    if (animation.playState === 'paused') animation.finish()
  })
  await frame()
}

for (const theme of ['vocorum', 'dark']) {
  for (const surface of ['menu', 'section', 'channel', 'child'] as const) for (const cancel of [false, true]) {
    check(`regrab ${surface} during ${cancel ? 'cancellation' : 'short return'}: ${theme}`, async () => {
      const child = surface === 'child'
      const q = await open(theme, child ? 'section' : surface)
      if (child) {
        await p.locator('#open-child').tap()
        await p.locator('.sheet-item').waitFor()
        await settled()
      }
      const host = child ? '.settings-layer .sheet' : '.settings-layer'
      const touch = () => finger(child ? '.sheet-item' : q, child)
      const origin = await top(host), before = await snapshot()
      const move = await touch()
      await move(child ? 46 : 132)
      if (!cancel) await p.waitForTimeout(130)
      await interrupt(host, cancel)
      const at = async () => Math.round(await top(host) - origin)
      const caught = await at(), next = await touch(), down = await at()
      await next(32)
      const first = await at()
      await oldDeadline()
      const held = await at(), parent = await snapshot()
      await next(48)
      const further = await at()
      const after = await lift(true)
      const name = `regrab-${theme}-${surface}-${cancel ? 'cancel' : 'short'}`
      save(name, { origin, before, caught, down, first, held, further, parent, after })
      expect(caught).toBeGreaterThan(5)
      expect.soft([down, first, held, further]).toEqual([caught, caught + 32, caught + 32, caught + 48])
      expect(after).toEqual(before)
      if (child) {
        expect(parent).toEqual(before)
        await p.locator('.sheet-item').tap()
        await p.waitForFunction(() => Reflect.get(window, 'calls').action === 1)
      }
    })
  }

  check(`regrab a live return and reverse through rest: ${theme}`, async () => {
    const q = await open(theme, 'section')
    const origin = await top('.settings-layer')
    await position(q, 96)
    const move = await finger(q)
    await move(54); await move(268)
    // Where he sees it as his finger comes down: by the clock. The page itself says where it stood at its last frame, which on a busy
    // computer is a good way back. The clock stands still while the page hears of that finger, so both read one moment.
    await p.evaluate(() => document.addEventListener('touchstart', () => {
      const layer = document.querySelector('.settings-layer')!, now = performance.now()
      performance.now = () => now
      setTimeout(() => { Reflect.deleteProperty(performance, 'now') })
      const back = layer.getAnimations().filter(a => a.startTime !== null).map(a => {
        const began = Number(a.startTime)
        a.pause()
        a.currentTime = now - began
        return () => { a.play(); a.startTime = began }
      })
      document.body.dataset.caught = String(layer.getBoundingClientRect().top)
      for (const go of back) go()
    }, { capture: true, once: true }))
    await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    const next = await finger(q)
    const caught = await p.evaluate(() => Number(document.body.dataset.caught)) - origin
    await p.waitForTimeout(310)
    const held = await snapshot(), moved = await next(34), reversed = await next(-Math.round(caught) - 24)
    const after = await lift(true)
    save(`regrab-${theme}-live`, { caught, held, moved, reversed, after })
    expect(caught).toBeGreaterThan(0)
    expect.soft(Math.abs(held.y! - caught)).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(moved.y! - caught - 34)).toBeLessThanOrEqual(1)
    expect(reversed.y).toBe(0)
    expect(Math.abs(reversed.section! - 24)).toBeLessThanOrEqual(1)
    expect(after).toMatchObject({ menu: 84, profile: 47, closed: 0 })
  })

  check(`regrab cannot start a second committed channel dismissal: ${theme}`, async () => {
    const q = await open(theme, 'channel')
    const move = await finger(q)
    await move(260)
    await interrupt('.settings-layer', false, 0.02)
    // Let go of for good it takes no finger, and one that comes down on what is still drawn of it reaches nothing else.
    const point = () => p.evaluate(() => document.body.dataset.point), last = await point()
    const next = await finger(q, false, false, true)
    await next(252)
    expect(await point()).toBe(last)
    const released = await lift()
    await oldDeadline()
    const after = await snapshot()
    save(`regrab-${theme}-exit`, { released, after })
    expect(after).toMatchObject({ closed: 1, from: 1, y: null })
  })

  check(`regrab without a drag remains a tap: ${theme}`, async () => {
    const q = await open(theme, 'section')
    const move = await finger(q)
    await move(120)
    await interrupt('.settings-layer', true)
    await finger('#open-child', true)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await oldDeadline()
    const item = p.locator('.sheet-item')
    await item.waitFor()
    await settled()
    await item.tap()
    await p.waitForFunction(() => Reflect.get(window, 'calls').action === 1)
    const after = await snapshot()
    save(`regrab-${theme}-tap`, after)
    expect(after).toMatchObject({ y: 0, menu: 84, section: 0, profile: 47, action: 1, closed: 0 })
  })

  for (const reduced of [false, true]) check(`regrab then dismiss once, reduced ${reduced}: ${theme}`, async () => {
    const q = await open(theme, 'channel', reduced)
    const first = await finger(q)
    await first(92)
    if (reduced) await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    else await interrupt('.settings-layer', true)
    const next = await finger(q), held = await next(250)
    if (!reduced) await oldDeadline()
    const after = await lift()
    save(`regrab-${theme}-dismiss-${reduced}`, { held, after })
    if (reduced) expect(held.y).toBe(250)
    expect(after).toMatchObject({ closed: 1, from: 1, y: null })
  })
}

for (const theme of ['vocorum', 'dark']) {
  for (const surface of ['menu', 'section', 'channel'] as const) check(`scrolled ${surface} follows through the top and back: ${theme}`, async () => {
    const q = await open(theme, surface), key = q === menu ? 'menu' : 'section'
    expect(await position(q, 96)).toBe(96)
    const before = await snapshot(), move = await finger(q), trace = []
    for (const distance of [32, 64, 128, 232, 176, 64]) trace.push({ distance, ...await move(distance) })
    const after = await lift(true)
    save(`${theme}-${surface}-reversal`, { before, trace, after })
    expect(trace[1]![key]).toBeLessThan(96)
    expect(trace.map(m => m.y)).toEqual([0, 0, 32, 136, 80, 0])
    expect(trace.slice(2).map(m => m[key])).toEqual([0, 0, 0, 32])
    expect(after).toEqual({ ...before, [key]: 32 })
    expect(await p.locator(q).evaluate(el => el.style.overflowY)).toBe('')
  })

  for (const surface of ['menu', 'section', 'channel'] as const) check(`cancel past threshold then release from scrolled ${surface}: ${theme}`, async () => {
    const q = await open(theme, surface)
    const distance = await p.locator('.settings-layer').evaluate(el => Math.ceil(el.clientHeight / (el.classList.contains('as-sheet') ? 4 : 2)) + 42)
    const cross = async () => {
      expect(await position(q, 96)).toBe(96)
      const move = await finger(q)
      await move(48); await move(128)
      const pulled = await move(96 + distance)
      await p.waitForTimeout(130) // A distance decision, not a flick.
      return pulled
    }
    const first = await cross(), cancelled = await lift(true), second = await cross(), released = await lift()
    save(`${theme}-${surface}-end`, { distance, first, cancelled, second, released })
    expect.soft([first.y, second.y]).toEqual([distance, distance])
    expect(cancelled).toMatchObject({ y: 0, closed: 0, from: 0, action: 0 })
    expect(released).toMatchObject({ y: null, closed: 1, from: surface === 'channel' ? 1 : 0, action: 0, inert: false })
    if (surface !== 'channel') expect(released.profile).toBe(47)
  })

  check(`ordinary scroll and horizontal Back retain both positions: ${theme}`, async () => {
    const q = await open(theme, 'section')
    await position(q, 150)
    const scroll = await finger(q)
    const up = await scroll(-80)
    expect(up.y).toBe(0)
    expect(up.section).toBeGreaterThan(150)
    await lift(true)
    await position(q, 170)
    const edge = await finger(q, false, true)
    const during = await edge(4, 220)
    expect(during).toMatchObject({ y: 0, menu: 84, section: 170, closed: 0 })
    const back = await lift()
    expect(back).toMatchObject({ y: 0, menu: 84, profile: 47, closed: 0 })
    expect(back.section).toBeUndefined()
    await enter()
    const restored = await snapshot()
    save(`${theme}-back`, { up, during, back, restored })
    expect(restored).toEqual(during)
  })

  check(`fields and a child sheet retain their gestures: ${theme}`, async () => {
    await open(theme, 'section')
    const before = await snapshot()
    for (const field of ['input', 'textarea', '[role=slider]']) {
      const move = await finger(`${body} ${field}`, true)
      expect(await move(152)).toEqual(before)
      await lift(true)
    }
    expect(await p.getByLabel('Name').inputValue()).toBe('Maple')
    expect(await p.getByLabel('Notes').inputValue()).toBe('Cedar')
    await p.locator('#open-child').tap()
    const item = p.locator('.sheet-item')
    await item.waitFor()
    await p.waitForTimeout(340)
    const move = await finger('.sheet-item', true)
    const held = await move(68)
    const child = await item.evaluate(el => new DOMMatrix(getComputedStyle(el.closest('.sheet')!).transform).m42)
    await lift(true)
    await item.tap()
    await p.waitForFunction(() => Reflect.get(window, 'calls').action === 1)
    const after = await snapshot()
    save(`${theme}-controls`, { before, held, child, after })
    expect(held).toEqual(before)
    expect(child).toBe(68)
    expect(after).toEqual({ ...before, action: 1 })
  })

  for (const reduced of [false, true]) check(`at-top cancellation and partial pull: ${theme}, reduced ${reduced}`, async () => {
    const q = await open(theme, 'section', reduced)
    const before = await snapshot(), pull = await finger(q)
    const beyond = await pull(470)
    await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await frame()
    // With motion reduced it is the finger that moves it, and nothing after it: back at once.
    if (reduced) expect(await snapshot()).toEqual(before)
    await p.waitForTimeout(425)
    const cancel = await snapshot()
    const again = await finger(q), partial = await again(56)
    await p.waitForTimeout(130)
    const released = await lift()
    save(`${theme}-top-${reduced}`, { before, beyond, cancel, partial, released })
    expect([beyond.y, partial.y]).toEqual([470, 56])
    expect([cancel, released]).toEqual([before, before])
  })

  check(`reduced motion leaves the shell under the finger, from a scrolled list too, and gone at once: ${theme}`, async () => {
    const q = await open(theme, 'section', true)
    await position(q, 96)
    const pull = await finger(q)
    await pull(64)
    const crossed = await pull(232), reversed = await pull(64)
    await lift(true)
    await position(q, 96)
    const next = await finger(q)
    await next(64)
    const held = await next(558)
    await p.waitForTimeout(130)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await frame()
    const released = await snapshot()
    save(`${theme}-reduced`, { crossed, reversed, held, released })
    expect([crossed.y, reversed.y, held.y]).toEqual([136, 0, 462])
    expect.soft(reversed.section).toBe(32)
    expect(released).toMatchObject({ y: null, closed: 1, profile: 47, inert: false })
  })
}
