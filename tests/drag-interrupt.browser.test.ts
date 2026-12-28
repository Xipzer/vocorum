// Phones, as the app: a drag a finger is making (a swipe back from a chat, a sheet drawn down, the
// + drawer drawn) is never left part-way. Whatever ends the touch other than the finger's own lift
// (the touch cancelled, a second finger, the app sent to the background) settles it by itself
// within a frame: it finishes or goes back by where it is and how fast it was going, as a lift
// would. And a banner that drops in while the finger moves takes nothing from it: the swipe goes on
// following the finger and settles on the lift. On an iPhone an in-app banner came in during a
// swipe back and the chat stayed a fifth of the way across, over the list (item 128).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { touchLine } from './touch-kit.ts'

let f: Fold
let chat = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const ch = await f.demo.kimaki.guild.channels.create({ name: 'drags', parent: f.demo.kimaki.parentId })
  for (let i = 0; i < 14; i++) await ch.send(`Note ${i}\nA second line, so the chat fills the screen.`)
  await ch.send('The last note, a plain place to start a swipe.')
  chat = ch.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function phone() {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${chat}`)
  await p.locator('.chat-history .message', { hasText: 'The last note' }).waitFor()
  await p.waitForTimeout(600)
  return p
}

// One finger, as the phone sends it (in Chromium by the page's own touch pipeline).
async function finger(p: Page, from: [number, number]) {
  const cdp = await touchLine(p)
  let at = from
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at[0], y: at[1] }] })
  return {
    cdp,
    async to(next: [number, number], { steps = 10, ms = 300 } = {}) {
      const [x0, y0] = at
      for (let i = 1; i <= steps; i++) {
        await p.waitForTimeout(ms / steps)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((next[0] - x0) * i) / steps, y: y0 + ((next[1] - y0) * i) / steps }] })
      }
      at = next
    },
    lift: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
    cancel: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }),
    second: (x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at[0], y: at[1], id: 0 }, { x, y, id: 1 }] }),
  }
}
const lastNote = async (p: Page) => {
  const r = (await p.locator('.message', { hasText: 'The last note' }).boundingBox())!
  return Math.round(r.y + r.height / 2)
}
const chatX = (p: Page) => p.evaluate(() => Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x))
// Two frames from now: where the chat is, and whether a slide is moving it (a settle set off).
const settling = (p: Page) => p.evaluate(() => new Promise<{ x: number; sliding: boolean }>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const chat = document.querySelector('.app > .chat')!
  done({ x: Math.round(chat.getBoundingClientRect().x), sliding: chat.getAnimations().some((a) => a.playState === 'running' && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) })
}))))
// At rest: nothing moving the chat or the list, nothing the finger left on either, the list shown
// or not shown with the chat where that says.
const rested = (p: Page) => p.waitForFunction(() => {
  const chat = document.querySelector<HTMLElement>('.app > .chat')!
  const list = document.querySelector<HTMLElement>('.sidebar')!
  const moving = [chat, list].some((el) => el.getAnimations().some((a) => a.playState === 'running' && !(a instanceof CSSAnimation)))
  return !moving && !chat.style.transform && !list.style.transform && document.documentElement.dataset['stack'] === undefined
}, undefined, { timeout: 3000 })
const listShown = (p: Page) => p.evaluate(() => Boolean(document.querySelector('.sidebar.open')))

test.skipIf(!behaviour)('phone, as the app: a banner that drops in during a swipe back takes nothing from it: the chat follows the finger and settles on the lift', async () => {
  const p = await phone()
  try {
    const W = await p.evaluate(() => innerWidth)
    const y = await lastNote(p)
    for (const [to, list] of [[0.25, false], [0.7, true]] as const) {
      if (await listShown(p)) {
        await p.locator('.sidebar .channel', { hasText: 'drags' }).first().tap()
        await rested(p)
        await p.waitForTimeout(400)
      }
      const fg = await finger(p, [60, y])
      await fg.to([60 + 0.2 * W, y])
      expect(Math.abs((await chatX(p)) - 0.2 * W), 'the chat a fifth of the way across').toBeLessThan(6)
      // A mention elsewhere: the hub's banner drops in at the top while the finger is down.
      const said = `<@${f.owner}> a mention while you swipe ${to}`
      await f.demo.website.send(said)
      await p.locator('.notice', { hasText: `a mention while you swipe ${to}` }).waitFor()
      // What came with it drew again what the finger is on (on a phone, a relay's preview of a
      // message elsewhere): the node the touch began on is replaced by a new one, as a render does.
      await p.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y)!.closest('.message')!.querySelector('.markdown')!; el.replaceWith(el.cloneNode(true)) }, { x: 60 + 0.2 * W, y })
      await p.waitForTimeout(200)
      // Still the finger's: it follows, slowly, to where it is let go.
      await fg.to([60 + to * W, y], { steps: 12, ms: 900 })
      expect(Math.abs((await chatX(p)) - to * W), `the chat follows the finger to ${to} of the way`).toBeLessThan(6)
      await p.waitForTimeout(150)
      await fg.lift()
      await rested(p)
      expect([await listShown(p), await chatX(p)], `let go at ${to} of the way`).toEqual([list, 0])
      await p.locator('.notice').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone, as the app: a swipe back whose touch is cancelled, or met by a second finger, or whose app goes to the background, settles by itself', async () => {
  const p = await phone()
  try {
    const W = await p.evaluate(() => innerWidth)
    const y = await lastNote(p)
    const back = async () => {
      if (!(await listShown(p))) return
      await p.locator('.sidebar .channel', { hasText: 'drags' }).first().tap()
      await rested(p)
      await p.waitForTimeout(400)
    }
    // What ends the touch: each with the chat a fifth across and slow (it goes back), past half
    // (it goes on to the list), and a fifth across but thrown (it goes on).
    const ends: Array<[string, (fg: Awaited<ReturnType<typeof finger>>) => Promise<unknown>]> = [
      ['the touch cancelled', (fg) => fg.cancel()],
      ['a second finger', (fg) => fg.second(300, 200)],
      ['the app sent to the background', () => p.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
      })],
    ]
    for (const [what, end] of ends) {
      for (const [to, fast, list] of [[0.2, false, false], [0.6, false, true], [0.25, true, true]] as const) {
        await back()
        const fg = await finger(p, [40, y])
        await fg.to([40 + (to - (fast ? 0.2 : 0)) * W, y])
        if (!fast) await p.waitForTimeout(150)
        const before = await chatX(p)
        // Thrown: the end comes straight after the throw, with the finger still moving.
        if (fast) await fg.to([40 + to * W, y], { steps: 2, ms: 16 })
        await end(fg)
        // Within two frames it is on its way: sliding, or moved already the way it is going.
        const after = await settling(p)
        expect(after.sliding || (list ? after.x > before : after.x < before), `${what} at ${to}${fast ? ', thrown' : ''}: settling within two frames (${before}, then ${JSON.stringify(after)})`).toBe(true)
        await rested(p)
        expect([await listShown(p), await chatX(p)], `${what} at ${to}${fast ? ', thrown' : ''}`).toEqual([list, 0])
        // The page comes back to the front.
        await p.evaluate(() => {
          if (document.visibilityState !== 'hidden') return
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        // Every finger up, whatever is left of the touch.
        await fg.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).catch(() => {})
        await p.waitForTimeout(200)
      }
    }
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('phone app: reopening a thread after an edge swipe slides again and keeps its parent', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    // Playwright locators add a blocking touchstart listener which masks native Back.
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    const card = () => p.evaluate(() => !!document.querySelector('.app > .chat .thread-card'))
    await expect.poll(card).toBe(true)
    const idle = () => p.evaluate(() => !document.documentElement.hasAttribute('data-stack'))
    const parent = p.url()
    const width = await p.evaluate(() => innerWidth)
    for (const entry of ['first', 'repeat']) {
      await p.evaluate(() => {
        const xs: number[] = []
        Object.assign(window, { xs, slid: false })
        // On a busy computer no frame may fall in the slide: that it set off is told too.
        new MutationObserver(() => Object.assign(window, { slid: true })).observe(document.documentElement, { attributeFilter: ['data-stack'] })
        requestAnimationFrame(function tick() {
          if (xs !== (window as unknown as { xs: number[] }).xs) return
          xs.push(document.querySelector('.app > .chat')!.getBoundingClientRect().x)
          requestAnimationFrame(tick)
        })
      })
      const pt = await p.evaluate(() => {
        const el = document.querySelector('.app > .chat .thread-card')!
        el.scrollIntoView({ block: 'nearest' })
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })
      await p.touchscreen.tap(pt.x, pt.y)
      await expect.poll(card).toBe(false)
      await expect.poll(idle).toBe(true)
      const { xs, slid } = await p.evaluate(() => { const w = window as unknown as { xs: number[]; slid: boolean }; return { xs: w.xs, slid: w.slid } })
      expect(slid && (xs.length < 5 || xs.some(x => x > 1 && x < width - 1)), `${entry} push moves: ${xs}`).toBe(true)
      expect(await chatX(p)).toBe(0)
      const fg = await finger(p, [12, 377])
      await fg.to([300, 377], { steps: 10, ms: 360 })
      expect(await chatX(p)).toBeGreaterThan(width / 2)
      await fg.lift()
      await expect.poll(card).toBe(true)
      await expect.poll(idle).toBe(true)
      expect(p.url()).toBe(parent)
      expect(await listShown(p)).toBe(false)
    }
  } finally { await p.context().close() }
}, 60_000)

// A sheet drawn down (a message's), and the + drawer drawn down: each ended by something
// other than the lift settles by itself at once, back where it rested, however far it was drawn.
// Only a lift commits a pull on a sheet or a drawer, as iOS's own sheets: a touch the system takes
// away never closes one (drawerPull in gesture.ts, Sheet.tsx, AttachSheet.tsx).
const hide = (p: Page) => p.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
})
const show = (p: Page) => p.evaluate(() => {
  if (document.visibilityState !== 'hidden') return
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
})
const top = (p: Page, sel: string) => p.evaluate((sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().top) : null }, sel)

// Each way a touch can end other than by its lift, with the surface drawn a little way down and
// far down, past where a lift would close it: either way it goes back where it rests.
async function settles(p: Page, surface: string, sel: string, open: () => Promise<unknown>, grip: string, shut: () => Promise<unknown>) {
  const ends: Array<[string, (fg: Awaited<ReturnType<typeof finger>>, on: number) => Promise<unknown>]> = [
    ['the touch cancelled', (fg) => fg.cancel()],
    // On the surface itself (a finger on the dim around a sheet is a tap that shuts it).
    ['a second finger', (fg, on) => fg.second(100, on)],
    ['the app sent to the background', () => hide(p)],
  ]
  for (const [what, end] of ends) {
    for (const by of [40, 220]) {
      await open()
      await p.locator(sel).waitFor()
      // The composer carries the drawer up in overlay mode. Wait for the
      // grip to be on screen and its ancestors to finish moving before
      // recording the position a short drag must return to.
      await p.waitForFunction(grip => {
        const handle = document.querySelector(grip)
        if (!handle) return false
        const r = handle.getBoundingClientRect()
        if (r.top < 0 || r.bottom > innerHeight) return false
        for (let el: Element | null = handle; el; el = el.parentElement) {
          if (el.getAnimations().some(a => (a.pending || a.playState === 'running') && a.effect?.getTiming().iterations !== Infinity)) return false
        }
        return true
      }, grip)
      const rest = (await top(p, sel))!
      const g = (await p.locator(grip).first().boundingBox())!
      const x = Math.round(g.x + g.width / 2), y = Math.round(g.y + g.height / 2)
      const fg = await finger(p, [x, y])
      // Moves of 20 px: past the browser's own slop from the first, so a sheet's hold on its scroll
      // (Sheet.tsx) has the first move it hears.
      await fg.to([x, y + by], { steps: by / 20, ms: by * 4 })
      await p.waitForTimeout(150)
      // (The drawer takes the finger from its first move past its slop, the sheet from its fall.)
      expect((await top(p, sel))! - rest, `${surface} follows the finger ${by} down`).toBeGreaterThanOrEqual(by - 22)
      await end(fg, rest + by + 40)
      // Settled without the lift: back where it rests.
      await p.waitForFunction(({ sel, rest }) => {
        const el = document.querySelector(sel)
        return el && Math.round(el.getBoundingClientRect().top) === rest
      }, { sel, rest }, { timeout: 3000 }).catch(() => {})
      expect(await top(p, sel), `${surface}, ${what}, ${by} down`).toBe(rest)
      await show(p)
      await fg.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).catch(() => {})
      await fg.cdp.detach().catch(() => {})
      await p.waitForTimeout(300)
      await shut()
      await p.locator(sel).waitFor({ state: 'detached', timeout: 3000 })
      await p.waitForTimeout(300)
    }
  }
}

test.skipIf(!behaviour)('phone, as the app: a message\'s sheet drawn down and then cancelled, met by a second finger or sent to the background settles by itself', async () => {
  const p = await phone()
  try {
    await settles(p, 'a message\'s sheet', '.sheet-layer .sheet', async () => {
      // Held on a message: its sheet.
      const y = await lastNote(p)
      const cdp = await touchLine(p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y }] })
      await p.waitForTimeout(700)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await cdp.detach()
    }, '.sheet-layer .grab', () => p.keyboard.press('Escape'))
  } finally { await p.context().close() }
}, 240_000)

// The + drawer with its photo grid, as in the app (the photo bridge stood in for, as in
// phone-attach-drawer.browser.test.ts).
const bridge = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const newest = Date.UTC(2026, 11, 12, 3)
  const all = Array.from({ length: 40 }, (_, i) => ({ id: 'P' + String(i).padStart(3, '0'), kind: 'image', width: 3024, height: 4032, created: newest - i * 600000, name: 'IMG_' + (4150 - i) + '.jpg' }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'photos_status') return 'granted'
    if (cmd === 'photos_recent') return all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit)
    return base(cmd, args)
  }
})()`

test.skipIf(!behaviour)('phone, as the app: the + drawer drawn down and then cancelled, met by a second finger or sent to the background settles by itself', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick'] })
  try {
    await p.context().addInitScript(bridge)
    await p.context().route('**/app/photos/thumb/**', (route) => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }))
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${chat}`)
    await p.locator('.composer textarea').waitFor()
    const plus = p.getByRole('button', { name: 'Add to message' })
    await settles(p, 'the + drawer', '.attach-sheet', async () => {
      await plus.tap()
      await expect.poll(() => p.locator('.attach-grid img').count()).toBeGreaterThan(0)
    }, '.attach-grab', () => plus.tap())
  } finally { await p.context().close() }
}, 240_000)
