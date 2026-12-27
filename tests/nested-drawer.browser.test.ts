// Fresh phone documents: real PanelFrame, Sheet, HoldRow and browser history, synthetic mentions.
// A phone's Inbox is Discord's Notifications page: its rows are `.notif-open`, with no buttons or
// swipe on them; a hold (or the menu key) opens the row's menu, Remove Notification first.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const proof = process.env['DRAWER_PROOF']
const url = 'http://127.0.0.1:9876/'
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
      import { byTheClock } from './motion.ts'
      import './stylesheets.ts'
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { store } from './store.ts'
      import { api } from './api.ts'
      import { drawerPull } from './gesture.ts'
      import { InboxPanel } from './Panels.tsx'
      import { DashboardPanel } from './Dashboard.tsx'
      window.decline = () => drawerPull(document.querySelector('.notif'), () => null)
      window.topAt = (el, at) => byTheClock(el.getAnimations(), () => el.getBoundingClientRect().top, at)
      const permissions = '1099511627775', guild = { id: '11', name: 'Example', permissions }
      const channel = { id: '71', guild_id: guild.id, name: 'Notes', type: 0, permissions }
      const me = { id: '31', username: 'Reader' }, author = { id: '32', username: 'Writer' }
      store.data.state = { guild, guilds: [guild], me, users: [me, author], device: { id: 'fixture' }, bot: { id: '12' },
        channels: [channel], threads: [], machines: [], roles: [], members: [], features: ['mentions-dismiss'], favourites: [], commands: [], read: {} }
      api.inbox = async () => ({ mentions: Array.from({ length: 24 }, (_, i) => ({ channel, message: {
        id: String(900 - i), author, channel_id: channel.id, content: 'Garden ' + i, timestamp: '2026-11-01T10:00:00Z',
        type: 0, attachments: [], embeds: [], mentions: [me] } })) })
      const agents = location.hash === '#agents'
      if (agents) {
        const sessions = Array.from({ length: 32 }, (_, i) => ({ id: String(800 + i), title: 'Studio ' + i,
          state: 'busy', since: new Date().toISOString() }))
        store.data.state.threads = sessions.map(s => ({ ...channel, id: s.id, name: s.title, parent_id: channel.id, type: 11 }))
        store.data.sessions = Object.fromEntries(sessions.map(s => [s.id, s]))
        store.data.sessionsRead = true
      }
      window.closes = 0
      function Host() {
        const [open, show] = useState(false)
        const close = () => { window.closes++; show(false) }
        return <><button className={agents ? 'agents-button' : 'inbox-button'} onClick={() => show(true)}>{agents ? 'Agents' : 'Inbox'}</button>
          {open && (agents ? <DashboardPanel view={{kind: 'agents'}} onClose={close} onOpen={id => document.body.dataset.jump = id} show={() => {}} />
            : <InboxPanel onClose={close} onJump={(_, id) => document.body.dataset.jump = id} onOpen={() => {}} />)}</>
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
async function settled() {
  // Include the exit transition, the history traversal it starts and any second dismissal.
  await p.waitForTimeout(430)
  await frame()
}
type Panel = 'inbox' | 'agents'
async function launch(theme: string, kind: Panel, reduced: boolean) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    serviceWorkers: 'block', reducedMotion: reduced ? 'reduce' : 'no-preference' })
  errors = []
  p = await ctx.newPage()
  p.on('pageerror', e => errors.push(e.stack?.slice(0, 500) ?? e.message))
  p.setDefaultTimeout(2800)
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', r => {
    const req = r.request()
    if (req.method() !== 'GET') errors.push(req.method())
    if (req.url() === url) return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html ${theme === 'dark' ? 'data-theme="dark"' : ''}><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>` })
    if (req.url() === url + 'row.js') return r.fulfill({ contentType: 'application/javascript', body: script })
    if (req.url() === url + 'row.css') return r.fulfill({ contentType: 'text/css', body: css })
    return r.abort()
  })
  await p.goto(kind === 'agents' ? url + '#agents' : url)
  await p.addStyleTag({ url: '/row.css' })
  await p.addScriptTag({ url: '/row.js' })
  await p.locator(`.${kind}-button`).tap()
  await p.locator(kind === 'inbox' ? '.notif-open' : '.agents-panel .ov-main').first().waitFor({ state: 'attached' })
}
async function open(theme: string, menu: 'Notifications' | 'Mention') {
  await launch(theme, 'inbox', theme !== 'dark')
  const row = p.locator('.notif-open').first()
  await row.waitFor()
  await settled()
  if (menu === 'Notifications') await p.getByRole('button', { name: 'More', exact: true }).tap()
  else await row.dispatchEvent('contextmenu', { clientX: 152, clientY: 200 })
  const item = p.locator('.sheet-layer.phone .sheet-item').first()
  await item.waitFor()
  await settled()
  expect(await item.innerText()).toMatch(menu === 'Notifications' ? /Show Role Mentions/ : /Remove Notification/)
  await p.evaluate(() => {
    document.addEventListener('click', () => { document.body.dataset.click = 'yes' }, true)
  })
  return item
}

async function finger(selector: string) {
  const item = p.locator(selector).first()
  const { x, y, top } = await item.evaluate(el => {
    const r = el.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2)
    if (!el.contains(document.elementFromPoint(x, y))) throw Error('Target is covered')
    return { x, y, top: r.top }
  })
  const client = await p.context().newCDPSession(p)
  const start = () => client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  const move = async (dy: number, dx = 0) => {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] })
    await frame()
    return p.evaluate(({ selector, top }) => {
      const shift = (q: string) => {
        const el = document.querySelector(q)
        return el ? Math.round(new DOMMatrix(getComputedStyle(el).transform).m42) : null
      }
      const row = document.querySelector(selector)
      return { outer: shift('.inbox-panel'), inner: shift('.sheet'), row: row ? Math.round(row.getBoundingClientRect().top - top) : null }
    }, { selector, top })
  }
  const end = async (cancel = false) => {
    await client.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
    await settled()
  }
  return { start, move, end }
}
const state = () => p.evaluate(() => ({ url: location.href, inbox: !!document.querySelector('.inbox-panel'),
  sheet: !!document.querySelector('.sheet'), layers: history.state?.layers?.length ?? 0,
  click: !!document.body.dataset.click, jump: document.body.dataset.jump ?? null }))
const save = (name: string, data: unknown) => {
  if (proof) fs.writeFileSync(path.join(proof, name + '.json'), JSON.stringify(data, null, 2) + '\n')
}

// Where the panel is at contact, before its own capture handler: by the clock, as he sees it, and where it would be a frame on.
async function panelTouch() {
  const client = await p.context().newCDPSession(p)
  await p.evaluate(() => {
    const panel = document.querySelector('.side-panel')!
    document.addEventListener('touchstart', () => {
      const now = performance.now(), topAt = Reflect.get(window, 'topAt') as (el: Element, at: number) => number
      document.body.dataset.down = `${topAt(panel, now)} ${topAt(panel, now + 17)}`
    }, { capture: true, passive: true })
    document.addEventListener('touchmove', e => {
      document.body.dataset.moved = String(Math.round(e.touches[0]!.clientY))
    }, { capture: true, passive: true })
  })
  const read = () => p.evaluate(() => {
    const panel = document.querySelector('.side-panel'), rect = panel?.getBoundingClientRect()
    return { top: rect?.top, left: rect?.left, height: rect?.height, scroll: panel?.querySelector('.panel-body')?.scrollTop,
      down: (document.body.dataset.down ?? '0 0').split(' ').map(Number), closes: Reflect.get(window, 'closes') as number, jump: document.body.dataset.jump }
  })
  let point: { x: number; y: number }
  // `gone`: a panel on its way out has let go of touches too: the point over its body is
  // no longer its own. What is still drawn of it holds the finger, and the page hears nothing of it.
  const down = async (same = false, gone = false) => {
    if (!same) point = await p.locator('.side-panel .panel-body').first().evaluate((el, gone) => {
      const r = el.getBoundingClientRect(), x = Math.round((r.left + innerWidth) / 2), y = Math.round(r.top + 226)
      if (el.contains(document.elementFromPoint(x, y)) === gone) throw Error(gone ? 'A panel on its way out took the touch' : 'Panel body covered')
      return { x, y }
    }, gone)
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  }
  const dispatch = (dy: number) => client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y + dy }] })
  const move = async (dy: number) => {
    const y = point.y + dy
    await dispatch(dy)
    await p.waitForFunction(y => document.body.dataset.moved === String(y), y)
    await frame()
    return read()
  }
  const lift = (cancel = false) => client.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
  return { read, down, move, lift, dispatch }
}

for (const kind of ['inbox', 'agents'] as const) for (const theme of ['vocorum', 'dark']) {
  check(`panel contact is retired on resize: ${kind}, ${theme}`, async () => {
    await launch(theme, kind, false)
    await settled()
    const { read, down, move, lift, dispatch } = await panelTouch()
    await down()
    await move(135)
    await lift(true)
    await down(true)
    await settled()
    const held = await read()
    await p.setViewportSize({ width: 412, height: 932 })
    await settled()
    const resized = await read()
    // The original touch target may now be detached. Its late events
    // still reach that node even when they cannot bubble to the page.
    await dispatch(175)
    await frame()
    await lift()
    await settled()
    const after = await read()
    save(`resize-${theme}-${kind}`, { held, resized, after })
    expect.soft(held.top! + held.height! - 844).toBeGreaterThan(1)
    expect.soft(Math.abs(resized.top! + resized.height! - 932)).toBeLessThanOrEqual(1)
    expect(after).toMatchObject({ top: resized.top, closes: 0, jump: undefined })
  })

  for (const cancel of [false, true]) check(`panel contact during ${kind} ${cancel ? 'cancel' : 'return'}: ${theme}`, async () => {
    await launch(theme, kind, false)
    await settled()
    const { read, down, move, lift } = await panelTouch()
    const rest = await read()
    await down()
    const pulled = await move(134)
    if (!cancel) await p.waitForTimeout(130)
    await lift(cancel)
    await down(true)
    await settled() // Keep this finger still beyond the original return's finish.
    const held = await read(), caught = Math.round(held.top! - rest.top!)
    const first = await move(38), reversed = await move(-caught - 32)
    await lift()
    await settled()
    const after = await read()
    save(`panel-${theme}-${kind}-${cancel ? 'cancel' : 'return'}`, { rest, pulled, caught, held, first, reversed, after })
    expect(Math.round(pulled.top! - rest.top!)).toBe(134)
    expect(caught).toBeGreaterThan(0)
    expect.soft(held.top!).toBeLessThanOrEqual(held.down[0]! + 1)
    expect.soft(held.top!).toBeGreaterThanOrEqual(held.down[1]! - 1)
    expect.soft(Math.abs(first.top! - held.top! - 38)).toBeLessThanOrEqual(1)
    expect(reversed.top).toBe(rest.top)
    expect(Math.abs(reversed.scroll! - 32)).toBeLessThanOrEqual(1)
    expect(after).toMatchObject({ top: rest.top, scroll: reversed.scroll, closes: 0, jump: undefined })
  })

  check(`panel contact preserves ${kind} entrance and committed close: ${theme}`, async () => {
    await launch(theme, kind, false)
    const pause = (part: number) => p.locator('.side-panel').evaluate((el, part) => {
      const a = el.getAnimations().find(a => (a.effect as KeyframeEffect).getKeyframes().some(f => 'transform' in f))!
      a.pause()
      a.currentTime = Number(a.effect!.getTiming().duration) * part
      Reflect.set(window, 'motion', a)
    }, part)
    const finish = () => p.evaluate(() => {
      const a = Reflect.get(window, 'motion') as Animation
      if (a.playState === 'paused') a.finish()
    })
    await pause(0.36)
    await frame()
    const { read, down, dispatch, move, lift } = await panelTouch()
    const entering = await read()
    await down()
    await finish()
    await frame()
    const opened = await read()
    await lift(true)
    await settled()
    const rest = await read()
    await down()
    await move(250)
    await lift()
    await pause(0.02)
    await frame()
    await down(false, true)
    await dispatch(42)
    await lift(true)
    await finish()
    await settled()
    const after = await read()
    save(`panel-${theme}-${kind}-ends`, { entering, opened, rest, after })
    const axis = kind === 'inbox' ? 'left' : 'top'
    expect(entering[axis]!).toBeGreaterThan(rest[axis]! + 5)
    expect(opened).toMatchObject({ top: rest.top, left: rest.left, closes: 0 })
    expect(after).toMatchObject({ top: undefined, closes: 1, jump: undefined })
  })

  check(`panel contact keeps native scrolling and reduced motion in ${kind}: ${theme}`, async () => {
    await launch(theme, kind, true)
    await settled()
    const { read, down, move, lift } = await panelTouch()
    const rest = await read()
    await down()
    const scrolled = await move(-90)
    await lift(true)
    await settled()
    await p.locator('.side-panel .panel-body').first().evaluate(el => { el.scrollTop = 96 })
    await down()
    await move(64)
    const crossed = await move(192)
    await lift(true)
    await frame()
    const back = await read()
    await down()
    await move(248)
    await lift()
    await frame()
    const after = await read()
    save(`panel-${theme}-${kind}-reduced`, { rest, scrolled, crossed, back, after })
    expect(scrolled.top).toBe(rest.top)
    expect(scrolled.scroll).toBeGreaterThan(0)
    expect(crossed).toMatchObject({ top: rest.top! + 96, scroll: 0 })
    expect(back).toMatchObject({ top: rest.top, closes: 0 })
    expect(after).toMatchObject({ top: undefined, closes: 1 })
  })
}

for (const theme of ['vocorum', 'dark']) for (const menu of ['Notifications', 'Mention'] as const) {
  check(`first lift in ${menu} closes only the child: ${theme}`, async () => {
    await open(theme, menu)
    const { start, move, end } = await finger('.sheet-item')
    const before = await state(), deltas = [38, 76, 120, 166], moves = []
    await start()
    for (const dy of deltas) moves.push(await move(dy))
    await end()
    const after = await state()
    save(`${menu}-${theme}-first`, { before, deltas, moves, after })
    expect.soft(moves).toEqual(deltas.map(dy => ({ outer: 0, inner: dy, row: dy })))
    // Two Back entries: the phone Inbox's own (Back closes a side panel first) and the menu's over it.
    expect(before).toEqual({ url, inbox: true, sheet: true, layers: 2, click: false, jump: null })
    expect(after).toEqual({ ...before, sheet: false, layers: 1 })
  })

  check(`cancel and reverse in ${menu} leave both drawers usable: ${theme}`, async () => {
    await open(theme, menu)
    const { start, move, end } = await finger('.sheet-item')
    const before = await state()
    await start()
    const down = await move(166)
    await end(true)
    const cancel = await state()
    await start()
    const again = await move(166), reversed = await move(56)
    await end()
    const after = await state()
    save(`${menu}-${theme}-interrupt`, { down, cancel, again, reversed, after })
    expect.soft([down, again, reversed]).toEqual([166, 166, 56].map(dy => ({ outer: 0, inner: dy, row: dy })))
    expect(cancel).toEqual(before)
    expect(after).toEqual(before)
    // The row's sheet has no Jump (the row itself opens the message): the sheet goes by Back, then the row still opens it.
    if (menu === 'Mention') {
      await p.evaluate(() => history.back())
      await p.locator('.sheet').waitFor({ state: 'detached' })
      await p.locator('.notif-open').first().tap()
      await p.waitForFunction(() => document.body.dataset.jump === '900')
    }
  })
}

for (const theme of ['vocorum', 'dark']) {
  check(`a scrolling child consumes the list offset before pulling: ${theme}`, async () => {
    await open(theme, 'Notifications')
    const sheet = p.locator('.sheet')
    // Constrain the real menu to a short viewport, retaining its native list and actions.
    await sheet.evaluate(el => { el.style.maxHeight = '225px'; el.scrollTop = 64 })
    const offset = () => sheet.evaluate(el => el.scrollTop)
    await frame()
    expect(await offset()).toBe(64)
    const { start, move, end } = await finger('.sheet-item.two-line')
    await start()
    const moves = []
    for (const dy of [32, 80, 136, 104, 36]) moves.push({ dy, ...await move(dy), scroll: await offset() })
    await end(true)
    const after = await state()
    save(`scroll-${theme}`, { moves, after })
    expect.soft(moves.map(m => m.outer)).toEqual([0, 0, 0, 0, 0])
    expect(moves.map(m => m.inner)).toEqual([0, 16, 72, 40, 0])
    expect(moves[0]!.scroll).toBeLessThan(64)
    expect(moves.slice(1).map(m => m.scroll)).toEqual([0, 0, 0, 28])
    expect(await sheet.evaluate(el => el.style.overflowY)).toBe('')
    expect(after).toMatchObject({ inbox: true, sheet: true, click: false })
  })

  check(`unmount never transfers a live pull; next row touches still work: ${theme}`, async () => {
    await open(theme, 'Notifications')
    const child = await finger('.sheet-item')
    await child.start()
    const first = await child.move(48)
    await p.evaluate(() => history.back())
    await p.locator('.sheet').waitFor({ state: 'detached' })
    const removed = await child.move(120)
    await child.end(true)
    const after = await state()
    save(`unmount-${theme}`, { first, removed, after })
    expect.soft([first.outer, removed.outer]).toEqual([0, 0])
    expect(after).toEqual({ url, inbox: true, sheet: false, layers: 1, click: false, jump: null })
    await p.evaluate('window.unregister = window.decline()')
    const row = await finger('.notif-open')
    await row.start()
    expect((await row.move(48)).outer).toBe(48)
    await row.end(true)
    await p.evaluate('window.unregister()')
    await row.start()
    expect((await row.move(4, -110)).outer).toBe(0)
    await row.end()
    // A sideways stroke reveals nothing on a notification and opens nothing; the next tap opens it.
    expect((await state()).jump).toBe(null)
    await p.locator('.notif-open').first().tap()
    expect((await state()).jump).toBe('900')
  })
}
