// The first screens (web/src/first/): adding a device, signing in, and what else has the window to itself. One picture says
// how it stands, the V of a start is the one it has, and a step is one move from where things were. What the app says of a
// code is in app-first-screen.browser.test.ts, a hub that does not answer in hub-unreachable.browser.test.ts.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { weakInk } from './contrast-kit.ts'
import { appKeyboard, behaviour, engine, IOS_USER_AGENT, overlayOn, safeArea, signedContext, startFold, type Fold } from './fold-kit.ts'
import { LOGIN, pairedDevice } from './helpers.ts'

let f: Fold, cookie: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  cookie = (await pairedDevice(f.hub, 'first')).cookie!
}, 120_000)
afterAll(async () => { await f?.stop() })
const check = test.skipIf(!behaviour)

// `keys`: what the keyboard of such a device takes of it. An iPad in halves gives the app half of its screen.
const SIZES = {
  phone: { width: 440, height: 956, top: 62, bottom: 34, keys: 336, app: 'phone' },
  small: { width: 320, height: 568, top: 20, bottom: 0, keys: 253, app: 'phone' },
  side: { width: 844, height: 390, top: 0, bottom: 21, keys: 209, app: 'phone' },
  half: { width: 516, height: 1376, top: 24, bottom: 20, keys: 420, app: 'tablet' },
  tablet: { width: 1180, height: 820, top: 24, bottom: 20, keys: 420, app: 'tablet' },
  computer: { width: 1280, height: 820, top: 0, bottom: 0, keys: 0, app: 'computer' },
} as const
type Where = keyof typeof SIZES

// The app around the page. A command that adds this device waits until the test answers for the hub (`answer`), and what
// each was given is kept (`asked`). The hub's events come over a socket of the page.
const APP = `(() => {
  const calls = new Map(); let next = 1
  window.asked = []; window.windowAsked = []
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {
    transformCallback: (heard) => { const id = next++; calls.set(id, heard); return id },
    unregisterCallback: (id) => calls.delete(id),
    invoke: async (cmd, said) => {
      if (/^pair|^sign_in$|^scan/.test(cmd)) {
        window.asked.push([cmd, said])
        return new Promise((yes, no) => { window.answer = (why, gives = null) => { if (why) return no(why); if (!/^scan/.test(cmd)) window.paired = true; yes(gives) } })
      }
      if (cmd === 'events_subscribe') {
        const ws = new WebSocket('ws://' + location.host + '/client/events'); let i = 0
        ws.onmessage = (m) => calls.get(said.channel.id)?.({ index: i++, message: JSON.parse(m.data) })
      }
      if (cmd === 'window_control') window.windowAsked.push(said.action)
      return cmd === 'window_maximized' ? false : null
    },
  } })
})()`
type App = { asked: Array<[string, Record<string, unknown>]>; windowAsked: string[]; paired?: boolean; answer: (why?: string | null, gives?: unknown) => void }

/** `clock`: the page's own clock stands still, but for what the test lets go by (`p.clock.runFor`). */
type Opts = { moves?: boolean; clock?: boolean; kept?: Record<string, string>; info?: object; script?: string; signedIn?: boolean; status?: (r: Route) => unknown; state?: (r: Route) => unknown }
async function open(where: Where, { moves = false, clock = false, kept = {}, info, script, signedIn = false, status, state }: Opts = {}) {
  const { width, height, top, bottom, app } = SIZES[where], touch = app !== 'computer'
  const ctx = await f.browser.newContext({
    viewport: { width, height }, ...(where === 'half' && { screen: { width: 1032, height: 1376 } }), hasTouch: touch, ...(engine === 'chromium' && { isMobile: touch }), serviceWorkers: 'block',
    reducedMotion: moves ? 'no-preference' : 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
    userAgent: touch ? IOS_USER_AGENT[app] : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  })
  await signedContext(ctx, cookie, f.origin)
  if (touch) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 }))
  await ctx.addInitScript((all) => { for (const [name, value] of Object.entries(all)) localStorage.setItem(name, value) }, kept)
  await ctx.addInitScript(APP)
  if (script) await ctx.addInitScript(script)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.112', platform: touch ? 'ios' : 'windows', paired: signedIn, signedOut: false, origin: null, device: null, pendingLink: null, features: ['scan', 'pair-code', 'pair-advanced', ...(touch ? ['keyboard', 'keyboard-overlay'] : [])], ...info } }))
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  const isIn = async () => signedIn || await p.evaluate(() => (window as unknown as App).paired).catch(() => false)
  // Until it is added the hub tells this device nothing.
  await ctx.route('**/client/auth/status', async (r) => (status && !(await isIn()) ? status(r) : await isIn() ? r.fallback() : r.fulfill({ json: { signedIn: false, device: null } })))
  await ctx.route(/\/client\/state(\?|$)/, async (r) => (!(await isIn()) ? r.fulfill({ status: 401, json: { error: 'Not signed in' } }) : state ? state(r) : r.fallback()))
  if (engine === 'chromium' && touch) await safeArea(p, { top, bottom, ...(where === 'side' && { left: 47, right: 47 }) })
  if (clock) await p.clock.install()
  await p.goto(`${f.origin}/`)
  await p.locator('.first').waitFor()
  await p.waitForFunction(() => !document.querySelector('.first[data-arrives]'))
  if (clock) await p.clock.pauseAt(await p.evaluate(() => Date.now()) + 10_000)
  return p
}
const done = (p: Page) => p.context().close()
const press = (p: Page, name: string | RegExp) => p.locator('.first:not([data-left])').getByRole('button', { name, exact: typeof name === 'string' }).click()
const answer = (p: Page, why: string | null = null, gives: unknown = null) => p.evaluate(([why, gives]) => (window as unknown as App).answer(why as string | null, gives), [why, gives] as const)
const stateOf = (p: Page) => p.locator('.first:not([data-left]) .stage').getAttribute('data-state')
const sent = (p: Page) => p.evaluate(() => (window as unknown as App).asked.map(([, said]) => [said['code'], said['hub']]))
const code = async (p: Page, typed: string) => { await press(p, 'Enter code'); await p.locator('#pairing-code').pressSequentially(typed) }
const keyboard = async (p: Page, where: Where) => { await overlayOn(p); await appKeyboard(p, SIZES[where].keys); await p.waitForTimeout(300) }
const LINK = 'vocorum://pair?h=studio.example.net&a=203.0.113.7&p=47443&fp=ab&c=ABCDEFGHJK'
const NO_HUB = { status: 502, headers: { 'x-vocorum-app': 'no-connection' }, json: { error: "Can't reach the hub. Check the connection and try again." } }

// What the window's own bar has: the ways back and on, the place, what waits for him; and its buttons.
const bar = (p: Page) => p.evaluate(() => {
  const seen = (what: string) => [...document.querySelectorAll(`.titlebar ${what}`)].filter((el) => el.checkVisibility()).length
  return { arrows: seen('.history-buttons button'), place: seen('.titlebar-place'), alerts: seen('#desktop-alerts'), window: seen('.titlebar-controls button') }
})
check('in the window’s bar there is nothing of the app before the app is there: no arrows, no place, no alerts', async () => {
  const nothing = { arrows: 0, place: 0, alerts: 0, window: 3 }
  for (const [name, opts, go] of [
    ['signed out', { info: { paired: true, signedOut: true, origin: 'https://203.0.113.7' } }],
    ['away', { status: (r: Route) => r.fulfill(NO_HUB) }],
    ['another certificate', { status: (r: Route) => r.fulfill({ status: 502, json: { error: 'x', reason: 'certificate' } }) }],
    ['no servers', { signedIn: true, state: async (r: Route) => { const s = await (await r.fetch()).json(); await r.fulfill({ json: { ...s, guild: null, guilds: [] } }) } }],
    ['adding', {}, async (p: Page) => {
      expect(await bar(p), 'start').toEqual(nothing)
      await code(p, 'ABC123')
      await p.locator('.stage[data-state="adding"]').waitFor()
    }],
  ] as Array<[string, Opts, ((p: Page) => Promise<unknown>)?]>) {
    const p = await open('computer', opts)
    await go?.(p)
    expect(await bar(p), name).toEqual(nothing)
    // The window is still moved by it.
    await p.mouse.move(600, 12)
    await p.mouse.down()
    await p.mouse.up()
    expect(await p.evaluate(() => (window as unknown as App).windowAsked), name).toEqual(['drag'])
    if (go) {
      await answer(p)
      await p.locator('.titlebar-place').waitFor()
      expect(await bar(p)).toEqual({ arrows: 2, place: 1, alerts: 1, window: 3 })
    }
    await done(p)
  }
}, 90_000)

// Where the middle of the V is, from the loading mark's last frame and as the picture takes it on.
const HANDS_OVER = `(() => {
  const at = (el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2, size: height } }
  const seen = window.seen = {}
  new MutationObserver(() => {
    const page = document.querySelector('.first[data-arrives]')
    if (!page || seen.first) return
    // As its moves begin: how long this page takes to its first frame is not counted.
    const others = [...page.querySelectorAll('.stage-way .stage-device, .first-side button')]
    seen.first = { ...at(page.querySelector('.v-tile')), early: others.filter((el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= getComputedStyle(e).opacity; return o > 0.01 }).length, others: others.length }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-arrives'] })
  const look = () => { const mark = document.querySelector('.splash .mark'); if (mark?.checkVisibility()) seen.mark = at(mark.parentElement); requestAnimationFrame(look) }
  requestAnimationFrame(look)
})()`
type Seen = { x: number; y: number; size: number }
for (const where of ['phone', 'computer'] as const)
  check(`${where}: the V of a start goes to its place in the picture from where it was drawn, before all else`, async () => {
    const p = await open(where, { moves: true, script: HANDS_OVER })
    const { mark, first } = await p.evaluate(() => (window as unknown as { seen: { mark: Seen; first: Seen & { early: number; others: number } } }).seen)
    for (const side of ['x', 'y', 'size'] as const) expect(Math.abs(first[side] - mark[side]), side).toBeLessThanOrEqual(1)
    expect(first.others).toBeGreaterThan(6)
    expect(first.early).toBe(0)
    // Then it stands in its place, of the size it has there, and nothing holds it.
    const rest = await p.evaluate(() => { const el = document.querySelector('.v-tile')!, r = el.getBoundingClientRect(), page = document.querySelector<HTMLElement>('.first')!; return { size: r.height, moving: page.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime)).length } })
    expect(rest.size).toBeLessThan(mark.size * 0.7)
    expect(rest.moving).toBe(0)
    await done(p)
  }, 60_000)

// What `go` sends off: where the V stood before it, where its move begins, and where it ends. Each move is held as it is
// made: on a busy computer one frame can be longer than all of it.
const step = (p: Page, go: string) => p.evaluate(async (go) => {
  const page = () => document.querySelector('.first:not([data-left])')!, middle = () => { const r = page().querySelector('.v-tile')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, size: r.width } }
  const before = middle(), frame = () => new Promise(requestAnimationFrame), runs: Animation[] = [], { animate } = Element.prototype
  Element.prototype.animate = function (...how) {
    const run = animate.apply(this, how)
    if (this.matches('.stage-in, .login-card, .first-name')) { run.pause(); runs.push(run) }
    return run
  }
  ;(0, eval)(go)
  await frame(); await frame()
  Element.prototype.animate = animate
  // How far the name stands under the picture, where it is there.
  const under = () => { const name = page().querySelector<HTMLElement>('.first-name')!; return name.offsetWidth ? name.getBoundingClientRect().top - page().querySelector('.own .stage-device')!.getBoundingClientRect().bottom : null }
  const from = middle(), nameFrom = under()
  for (const a of runs) a.finish()
  return { before, from, to: middle(), nameFrom, nameTo: under(), pages: document.querySelectorAll('.first').length }
}, go)
const click = (name: string) => `[...document.querySelectorAll('.first:not([data-left]) button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === '${name}').click()`
check('on a phone a step sends the picture to its new place in one move, from where it stood', async () => {
  const p = await open('phone', { moves: true })
  for (const name of ['Enter code', 'Back']) {
    const { before, from, to, nameFrom, nameTo } = await step(p, click(name))
    for (const side of ['x', 'y', 'size'] as const) expect(Math.abs(from[side] - before[side]), `${name} ${side}`).toBeLessThanOrEqual(1)
    expect(Math.abs(to.y - before.y), name).toBeGreaterThan(20)
    // The name comes under the picture, not through it.
    if (name === 'Back') expect(Math.abs(nameFrom! - nameTo!)).toBeLessThan(8)
    else expect(nameTo).toBe(null)
    await p.waitForTimeout(400)
  }
  await done(p)
}, 60_000)

check('on a phone Advanced setup is pushed over the step before and Back takes it off; on a computer the picture stays', async () => {
  const p = await open('phone', { moves: true })
  const pages = () => p.locator('.first').evaluateAll((all) => all.map((el) => [el.hasAttribute('data-page') ? 'advanced' : 'step', getComputedStyle(el).animationName, el.hasAttribute('data-left') && (el as HTMLElement).inert && el.getAttribute('aria-hidden') === 'true']))
  await p.addStyleTag({ content: '.first { animation-play-state: paused !important }' })
  await press(p, 'Advanced setup')
  expect(await pages()).toEqual([['step', 'first-page-under', true], ['advanced', 'first-page-in', false]])
  // Only one of them can be pressed or read.
  expect(await p.getByRole('heading', { level: 1 }).allInnerTexts()).toEqual(['Advanced setup'])
  await p.evaluate(() => { for (const el of document.querySelectorAll('.first')) for (const a of el.getAnimations()) a.finish() })
  await expect.poll(pages).toEqual([['advanced', 'none', false]])
  await press(p, 'Back')
  expect(await pages()).toEqual([['advanced', 'first-page-out', true], ['step', 'first-page-back', false]])
  await done(p)

  const wide = await open('computer', { moves: true })
  for (const name of ['Advanced setup', 'Back', 'Enter code', 'Back']) {
    const { before, from, to, pages } = await step(wide, click(name))
    expect([from, to, pages], name).toEqual([before, before, 1])
  }
  await done(wide)
}, 60_000)

check('while it is added there is the picture, the code and what goes on; then its line closes, and the app is there once the hub has answered', async () => {
  let release = () => {}
  const held = new Promise<void>((go) => { release = go })
  const p = await open('phone', { moves: true, state: async (r) => { await held; await r.fallback() } })
  await code(p, 'ABC12')
  expect(await stateOf(p)).toBe('open')
  await p.locator('#pairing-code').press('3')
  const page = p.locator('.first')
  await page.and(p.locator('[data-busy]')).waitFor()
  await p.waitForTimeout(300)
  expect(await p.evaluate(() => (window as unknown as App).asked)).toEqual([['pair_by_code', { code: 'ABC123', hub: null }]])
  // Nothing on it can be pressed, and the keyboard is gone.
  expect(await page.getByRole('button').count()).toBe(0)
  expect(await p.evaluate(() => document.activeElement!.localName)).toBe('body')
  const looks = () => p.evaluate(() => {
    const css = (s: string) => getComputedStyle(document.querySelector(s)!), middle = (s: string) => { const r = document.querySelector(s)!.getBoundingClientRect(); return r.x + r.width / 2 }
    return {
      says: [...document.querySelectorAll('.first h1')].filter((el) => el.checkVisibility()).map((el) => el.textContent), state: document.querySelector('.stage')!.getAttribute('data-state'),
      light: css('.own .stage-light').animationName, turns: css('.stage-ring').animationPlayState, whole: css('.own .stage-whole').opacity, tick: css('.stage .tick').strokeDashoffset, colour: css('.stage-ring .arc').stroke, ok: css('.own').getPropertyValue('--ok'),
      off: Math.max(Math.abs(middle('.code-places') - innerWidth / 2), Math.abs(middle('.v-tile') - innerWidth / 2)), app: document.querySelectorAll('.sidebar').length,
    }
  })
  expect(await looks()).toMatchObject({ says: ['Adding this device'], state: 'adding', light: 'stage-send', turns: 'running', whole: '0', tick: '1px', app: 0 })
  expect((await looks()).off, 'the places stand under the V').toBeLessThanOrEqual(0.5)
  // The hub takes the code. The list is not there yet: what he sees is that it is done.
  await answer(p)
  await expect.poll(looks).toMatchObject({ says: ['Connected'], state: 'added', turns: 'paused', whole: '1', tick: '0px', app: 0 })
  const end = await looks()
  expect(end.colour).toBe(await p.evaluate((ok) => { const el = document.body.appendChild(document.createElement('i')); el.style.color = ok; const c = getComputedStyle(el).color; el.remove(); return c }, end.ok))
  // One layer over the app, and it goes.
  const still = await p.addStyleTag({ content: '.first[data-gone] { animation-play-state: paused !important }' })
  release()
  await p.locator('.sidebar').first().waitFor({ state: 'attached' })
  expect(await page.evaluateAll((all) => all.map((el) => [el.hasAttribute('data-gone'), getComputedStyle(el).position, getComputedStyle(el).animationName]))).toEqual([[true, 'fixed', 'first-goes']])
  await still.evaluate((el) => (el as Element).remove())
  await page.waitFor({ state: 'detached' })
  expect(await p.locator('.offline-pill').count()).toBe(0)
  await done(p)
}, 60_000)

check('a hub that took the code and then says nothing for some seconds has the card that a start has', async () => {
  const p = await open('phone', { state: () => new Promise(() => {}) })
  await code(p, 'ABC123')
  await p.locator('.first[data-busy]').waitFor()
  await answer(p)
  await p.getByRole('heading', { name: 'Connected' }).waitFor()
  await p.locator('.hub-unreachable .stage[data-tries="now"]').waitFor({ timeout: 6_000 })
  await done(p)
}, 60_000)

check('what comes to nothing is red until he goes on, and he is told why', async () => {
  const p = await open('phone')
  await code(p, 'ABC123')
  await p.locator('.first[data-busy]').waitFor()
  await answer(p, 'BAD_CODE: Unknown pairing code')
  await p.locator('.error-pill').waitFor()
  const looks = () => p.evaluate(() => ({ state: document.querySelector('.stage')!.getAttribute('data-state'), bad: document.querySelector('.code-field')!.hasAttribute('data-bad'), said: document.querySelector('#pairing-code')!.getAttribute('aria-invalid'), cross: getComputedStyle(document.querySelector('.stage .cross')!).opacity }))
  expect(await looks()).toEqual({ state: 'failed', bad: true, said: 'true', cross: '1' })
  await p.locator('#pairing-code').fill('ABC12')
  expect(await looks()).toEqual({ state: 'open', bad: false, said: null, cross: '0' })
  // What the code is not to blame for does not mark it.
  await p.locator('#pairing-code').fill('ABC124')
  await press(p, 'Add this device')
  await answer(p, 'NO_NETWORK: x')
  await p.locator('.error-pill').waitFor()
  expect(await looks()).toMatchObject({ state: 'failed', bad: false })
  await done(p)
}, 60_000)

// Beside the arrow, under it or at the foot, as long as its words were: he looked for it anew each time.
for (const where of ['phone', 'small', 'side'] as const)
  check(`${where}: what went wrong stands in one place, whatever it says: beside the way back, on its line, and as high where there is none`, async () => {
    const p = await open(where), { width, top } = SIZES[where], line = (engine === 'chromium' ? top : 0) + 28
    const stands = async (name: string) => {
      const pill = p.locator('.error-pill:not([data-gone])')
      await pill.waitFor()
      const { box, arrow, under, lines, read } = await pill.evaluate((el, small) => {
        const at = (e: Element) => { const { left, right, top, bottom } = e.getBoundingClientRect(); return { left, right, top, bottom } }, box = at(el), back = document.querySelector('.first:not([data-left]) .first-head button')
        // Its words as they break, in an element that can be asked.
        const words = el.cloneNode(true) as HTMLElement, span = words.querySelector<HTMLElement>('[data-words]')!, range = document.createRange()
        span.textContent = span.dataset['words']!
        span.dataset['words'] = ''
        el.parentElement!.append(words)
        const lines: string[] = []
        let last = -1
        for (const word of span.textContent.matchAll(/\S+/g)) {
          range.setStart(span.firstChild!, word.index)
          range.setEnd(span.firstChild!, word.index + word[0].length)
          const { top } = range.getBoundingClientRect()
          if (top > last + 4) lines.push(word[0]); else lines[lines.length - 1] += ` ${word[0]}`
          last = top
        }
        words.remove()
        // The smallest phone has room for all of it or for the pill beside the picture, not for both.
        const under = [...document.querySelectorAll(`.first:not([data-left]) :is(.first-head button, .code-field, .first-field, .button, .first-row${small ? '' : ', .stage-device, .v-tile'})`)].filter((e) => { const r = at(e); return r.top < box.bottom && r.bottom > box.top && r.left < box.right && r.right > box.left }).map((e) => e.className)
        const side = at(document.querySelector('.first:not([data-left]) .first-side')!)
        return { box, arrow: back && at(back), under, lines, read: (side.left + side.right) / 2 }
      }, where === 'small')
      const tall = box.bottom - box.top, high = Math.max(line - tall / 2, line - 22)
      expect(Math.abs(box.top - high), `${name}: ${box.top}, not ${high}`).toBeLessThanOrEqual(0.5)
      if (arrow) expect(Math.abs((arrow.top + arrow.bottom) / 2 - line), name).toBeLessThanOrEqual(0.5)
      expect(box.left, name).toBeGreaterThanOrEqual((arrow?.right ?? 4) + 7.5)
      expect(box.right, name).toBeLessThanOrEqual(width - 11.5)
      expect(under, name).toEqual([])
      if (lines.length > 1) expect(lines.at(-1), `${name}: ${lines.join(' / ')}`).toContain(' ')
      // Over the middle of what he reads where it fits there beside the arrow.
      const free = 2 * Math.min(read - (arrow?.right ?? 4) - 8, width - 12 - read)
      if (box.right - box.left < free) expect(Math.abs((box.left + box.right) / 2 - read), name).toBeLessThanOrEqual(0.5)
    }
    const scan = async (why: string | null, gives: unknown = null) => { await press(p, 'Scan QR Code'); await p.waitForFunction(() => (window as unknown as App).asked.at(-1)?.[0].startsWith('scan')); await answer(p, why, gives) }
    await scan(null, 'See you at ten, Sam')
    await stands('one line, no arrow')
    await scan('NO_CAMERA: x')
    await stands('a short one, no arrow')
    await scan(null, LINK)
    await p.locator('.stage[data-state="adding"]').waitFor()
    await answer(p, 'CERT_MISMATCH: x')
    await stands('with a button, no arrow')
    await press(p, 'Enter code')
    await p.locator('#pairing-code').fill('')
    await p.locator('#pairing-code').pressSequentially('ABC123')
    for (const why of ['BAD_CODE: Unknown pairing code', 'NO_HUB: x', 'HUB_UNREACHABLE: x', 'NO_NETWORK: x', 'BAD_CODE: Forbidden: this Tailscale account belongs to someone else']) {
      await press(p, 'Add this device')
      await p.locator('.stage[data-state="adding"]').waitFor()
      await answer(p, why)
      await stands(why)
    }
    await press(p, 'Back')
    await press(p, 'Advanced setup')
    await expect.poll(() => p.locator('.first').count()).toBe(1)
    await p.locator('#adv-code').fill('ABC123')
    await p.locator('#adv-hub').fill('studio')
    for (const why of ['HUB_UNREACHABLE: x', 'BAD_CODE: Pairing code expired']) {
      await press(p, 'Add this device')
      await p.locator('.stage[data-state="adding"]').waitFor()
      await answer(p, why)
      await expect.poll(() => p.locator('.first').count()).toBe(1)
      await stands(`Advanced setup, ${why}`)
    }
    await done(p)
  }, 60_000)

check('all that stands at the right ends on one line: the arrows of the rows with each sign to paste in a field, and Paste beside the code with the button under it', async () => {
  for (const where of ['phone', 'small', 'tablet'] as const) {
    const p = await open(where)
    // How far before the edge of the cards.
    const ends = (what: string) => p.locator(`.first:not([data-left]) ${what}`).evaluateAll((all) => all.map((el) => Math.round(2 * (document.querySelector('.first:not([data-left]) .first-rows')!.getBoundingClientRect().right - el.getBoundingClientRect().right)) / 2))
    expect(new Set(await ends('.first-row > svg:last-child')), where).toEqual(new Set([12]))
    await code(p, 'ABC123')
    await p.locator('.first[data-busy]').waitFor()
    await answer(p, 'NO_HUB: x')
    await p.locator('#pairing-hub').waitFor()
    expect(await ends('.first-field [aria-label=Paste] svg'), where).toEqual([12])
    // Its ground may be larger than the button.
    const room = await p.locator('.code-field > .icon-button').evaluate((el) => parseFloat(getComputedStyle(el, '::after').right))
    expect([await ends('.code-field'), (await ends('.code-field > .icon-button')).map((end) => end + room), await ends('.button.success')], where).toEqual([[0], [0], [0]])
    await press(p, 'Back')
    await press(p, 'Advanced setup')
    await expect.poll(() => p.locator('.first').count()).toBe(1)
    expect(new Set(await ends('[aria-label=Paste] svg')), where).toEqual(new Set([12]))
    await done(p)
  }
}, 60_000)

// As the app says it where two hubs of one computer have one name (which_hub in pairing.rs).
const TWO = 'WHICH_HUB: more than one hub answered.\nstudio (203.0.113.7:17080)\t203.0.113.7:17080\nstudio (203.0.113.7:47080)\t203.0.113.7:47080'
check('two hubs that answer are rows like those of the start, under the open picture, and one press sends the code there', async () => {
  const rows = (p: Page) => p.locator('.first-row').evaluateAll((all) => all.map((row) => {
    const sign = row.querySelector('.first-sign')!, css = getComputedStyle(row), of = getComputedStyle(sign), card = getComputedStyle(row.parentElement!)
    return { font: css.font, ink: css.color, card: card.backgroundColor, round: card.borderRadius, sign: [of.width, of.height, of.backgroundColor, of.color], after: row.lastElementChild!.localName, hit: row.getBoundingClientRect().height >= 44 }
  }))
  for (const where of ['phone', 'small', 'side', 'computer'] as const) {
    const p = await open(where), [choice] = await rows(p)
    await code(p, 'ABC123')
    await p.locator('.first[data-busy]').waitFor()
    await answer(p, TWO)
    const asks = p.getByText('More than one hub answered. Which one is your code from?')
    await asks.waitFor()
    // It is a question, not a fault: nothing is red, and a hub is all there is to press.
    expect(await stateOf(p), where).toBe('open')
    expect(await p.locator('.error-pill, .code-field[data-bad], .first .button').count(), where).toBe(0)
    expect(await rows(p), where).toEqual([choice, choice])
    // Each is in sight and named in full: here the address alone tells them apart.
    const { height, bottom } = SIZES[where], ends = height - (engine === 'chromium' ? bottom : 0)
    for (const [i, row] of (await p.locator('.first-row').all()).entries()) {
      const box = (await row.boundingBox())!
      expect(box.y + box.height, where).toBeLessThanOrEqual(ends)
      expect(await row.evaluate((el) => { const words = document.createRange(), box = el.querySelector('span')!; words.selectNodeContents(box); return words.getBoundingClientRect().right <= box.getBoundingClientRect().right + 0.5 }), where).toBe(true)
      expect(await row.textContent()).toBe(['studio (203.0.113.7:17080)', 'studio (203.0.113.7:47080)'][i])
    }
    // The question breaks evenly, as what is said above it.
    const lines = await asks.evaluate((el) => { const words = document.createRange(); words.selectNodeContents(el); return [...words.getClientRects()].map((line) => line.width) })
    expect(lines.at(-1)!, `${where} ${lines}`).toBeGreaterThan(Math.max(...lines) / 2)
    await p.locator('.first-row').nth(1).click()
    await p.locator('.stage[data-state="adding"]').waitFor()
    expect(await sent(p), where).toEqual([['ABC123', null], ['ABC123', '203.0.113.7:47080']])
    await done(p)
  }
}, 90_000)

check('it is being added once the camera has read a code, not while he looks for one', async () => {
  const p = await open('phone')
  await press(p, 'Scan QR Code')
  await p.waitForFunction(() => (window as unknown as App).asked.length)
  expect(await stateOf(p)).toBe('open')
  expect(await p.getByRole('button', { name: 'Enter code' }).isDisabled()).toBe(true)
  await answer(p, null, LINK)
  await p.locator('.stage[data-state="adding"]').waitFor()
  expect(await p.evaluate(() => (window as unknown as App).asked.at(-1))).toEqual(['pair', { link: LINK }])
  await done(p)
}, 60_000)

check('signing in on a computer is said where he pressed, and nothing moves', async () => {
  const p = await open('computer', { info: { paired: true, signedOut: true, origin: 'https://203.0.113.7' } })
  const middle = (el: Element) => { const r = el.getBoundingClientRect(); return r.y + r.height / 2 }
  const button = p.locator('.first .button.success'), was = await button.evaluate(middle)
  await press(p, 'Sign in')
  const says = p.getByRole('heading', { name: 'Signing in' })
  await says.waitFor()
  expect([await says.evaluate(middle), await button.evaluate(middle)]).toEqual([was, was])
  await done(p)
}, 60_000)

// On an iPad and a computer the card stands in the middle, with room round it.
check('a card taller than the window, or than what a keyboard leaves of it, is scrolled to its end with the room under it', async () => {
  for (const where of ['tablet', 'computer'] as const) {
    const p = await open(where), { width, keys } = SIZES[where]
    await press(p, 'Advanced setup')
    await expect.poll(() => p.locator('.first').count()).toBe(1)
    if (keys) await p.locator('#adv-code').focus().then(() => keyboard(p, where))
    else await p.setViewportSize({ width, height: 420 })
    const { tall, under } = await p.evaluate((keys) => {
      const page = document.querySelector('.first')!, card = page.querySelector('.login-card')!
      page.scrollTo({ top: page.scrollHeight, behavior: 'instant' })
      const { height, bottom } = card.getBoundingClientRect()
      return { tall: height - (innerHeight - keys), under: Math.round(innerHeight - keys - bottom) }
    }, keys)
    expect(tall, `${where}: taller than its room`).toBeGreaterThan(-48)
    expect(under, where).toBe(24)
    await done(p)
  }
}, 60_000)

// The keyboard lies over the page. What he types in and what he presses then are whole, over it.
for (const where of ['phone', 'small', 'side'] as const)
  check(`${where}: with the keyboard up the field he is in and the button are whole over it, on every step`, async () => {
    const p = await open(where), { height, keys } = SIZES[where]
    const whole = async (name: string, field: string) => {
      await p.waitForTimeout(100)
      const { over, foot, box } = await p.evaluate((field) => {
        const r = (el: Element) => { const { top, bottom } = el.getBoundingClientRect(); return { top, bottom } }, el = document.querySelector(field)!
        return { box: r(el.closest('.code-field, .first-field')!), foot: r(document.querySelector('.first:not([data-left]) .button.success')!), over: innerHeight }
      }, field)
      expect(over).toBe(height)
      expect(foot.bottom, `${name}: the button`).toBeLessThanOrEqual(height - keys)
      expect(foot.top, `${name}: the button`).toBeGreaterThan(0)
      expect(box.top, name).toBeGreaterThanOrEqual(0)
      expect(box.bottom, name).toBeLessThanOrEqual(foot.top)
    }
    await code(p, 'ABC')
    await keyboard(p, where)
    await whole('the code', '#pairing-code')
    await p.locator('#pairing-code').pressSequentially('123')
    await p.locator('.first[data-busy]').waitFor()
    await answer(p, 'NO_HUB: hub-not-found')
    await p.locator('#pairing-hub').click()
    await keyboard(p, where)
    await whole('the code with a hub', '#pairing-hub')
    await p.evaluate(() => (document.activeElement as HTMLElement).blur())
    await appKeyboard(p, 0)
    await press(p, 'Back')
    await press(p, 'Advanced setup')
    await expect.poll(() => p.locator('.first').count()).toBe(1)
    for (const field of ['#adv-code', '#adv-hub', '#adv-http', '#adv-name']) {
      await p.locator(field).focus()
      await keyboard(p, where)
      await whole(field, field)
    }
    await done(p)
  }, 60_000)

check('the picture has the device in his hand under the V, an iPad also in half of its screen, and the others round it', async () => {
  const signs = async (where: Where) => {
    const p = await open(where)
    const all = await p.evaluate(() => ({ own: document.querySelector('.own .stage-sign path')!.getAttribute('d')!, others: [...document.querySelectorAll('.stage-way:not(.own) svg path')].map((el) => el.getAttribute('d')!) }))
    await done(p)
    return all
  }
  const [phone, tablet, computer] = [await signs('phone'), await signs('half'), await signs('computer')]
  expect(new Set([phone.own, tablet.own, computer.own]).size).toBe(3)
  // Round a phone are the hub's computer, a tablet, a screen and a laptop; and so on.
  expect(phone.others.slice(1, 3)).toEqual([tablet.own, computer.own])
  expect(tablet.others.at(-1)).toBe(phone.own)
  expect(new Set([phone, tablet, computer].map(({ others }) => others[0])).size).toBe(1)
}, 60_000)

// A letter each `gap` ms, by the page's clock: a busy computer is no slow typist.
const type = async (p: Page, letters: string, gap: number) => {
  for (const letter of letters) { await p.locator('#pairing-code').press(letter); await p.clock.runFor(gap) }
}
// A wrong code is one of the ten a device has in ten minutes (auth.ts), so what goes without his press goes once.
check('a code goes by itself after its last letter, once: whatever comes of it, the next one waits for his press', async () => {
  // He has seen it whole; and who types slowly has twice his slowest gap for one more letter, up to two seconds.
  for (const [gap, waits] of [[5000, 2000], [650, 1300], [80, 450]] as const) {
    const p = await open('phone', { clock: true }), field = p.locator('#pairing-code')
    await press(p, 'Enter code')
    await type(p, 'ABC12', gap)
    await field.press('3')
    await p.clock.runFor(waits - 10)
    expect(await sent(p), `a letter each ${gap} ms`).toEqual([])
    await p.clock.runFor(20)
    expect(await sent(p), `a letter each ${gap} ms`).toEqual([['ABC123', null]])
    await answer(p, 'BAD_CODE: Pairing code expired')
    await p.locator('.error-pill').waitFor()
    await field.fill('')
    await type(p, 'ABC124', gap)
    await p.clock.runFor(5000)
    expect(await sent(p)).toHaveLength(1)
    await press(p, 'Add this device')
    expect(await sent(p)).toEqual([['ABC123', null], ['ABC124', null]])
    await done(p)
  }
}, 60_000)

check('a code of ten letters does not go at its sixth: with one more in time it waits for his press, also where he types slowly', async () => {
  for (const gap of [80, 650]) {
    const p = await open('phone', { clock: true })
    await press(p, 'Enter code')
    await type(p, 'ABCDEFGHJK', gap)
    await p.clock.runFor(5000)
    expect(await sent(p), `a letter each ${gap} ms`).toEqual([])
    await press(p, 'Add this device')
    expect(await sent(p)).toEqual([['ABCDEFGHJK', null]])
    await done(p)
  }
}, 60_000)

check('no code goes by itself out of Advanced setup, beside a hub he names, or where this device is added again', async () => {
  const p = await open('phone')
  await press(p, 'Advanced setup')
  await p.locator('#adv-code').pressSequentially('ABC123')
  await p.waitForTimeout(900)
  await press(p, 'Back')
  // It stands there whole, but he did not type it here.
  await press(p, 'Enter code')
  expect(await p.locator('#pairing-code').inputValue()).toBe('ABC 123')
  await p.waitForTimeout(900)
  expect(await sent(p)).toEqual([])
  await press(p, 'Add this device')
  await answer(p, 'NO_HUB: hub-not-found')
  await p.locator('#pairing-hub').fill('studio')
  await p.locator('#pairing-code').fill('ABC12')
  await p.locator('#pairing-code').press('4')
  await p.waitForTimeout(900)
  expect(await sent(p)).toEqual([['ABC123', null]])
  await done(p)

  const again = await open('phone', { info: { paired: true, origin: 'https://203.0.113.7' }, status: (r) => r.fulfill({ status: 502, json: { error: 'x', reason: 'certificate' } }) })
  await press(again, 'Add this device again')
  await code(again, 'ABC123')
  await again.waitForTimeout(900)
  expect(await sent(again)).toEqual([])
  // Added again, it stays so until the page is loaded anew for the hub as it is now.
  await again.evaluate(() => new MutationObserver(() => sessionStorage.setItem('last', document.querySelector('.stage')?.getAttribute('data-state') ?? '')).observe(document.body, { subtree: true, childList: true, attributes: true }))
  await press(again, 'Add this device')
  const anew = again.waitForEvent('load')
  await answer(again)
  await anew
  expect(await again.evaluate(() => sessionStorage.getItem('last'))).toBe('added')
  await done(again)
}, 60_000)

check('nothing of a code stands anywhere but in its field and in the one command', async () => {
  const p = await open('phone'), requests: string[] = [], said: string[] = []
  p.on('request', (r) => requests.push(`${r.url()} ${r.postData() ?? ''}`))
  p.on('console', (m) => said.push(m.text()))
  await code(p, 'QRS789')
  await p.locator('.first[data-busy]').waitFor()
  await answer(p, 'BAD_CODE: Unknown pairing code')
  await p.locator('.error-pill').waitFor()
  await p.waitForTimeout(500)
  const kept = await p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, history.state, document.title, (window as unknown as App).asked.length]))
  expect([kept, ...requests, ...said].filter((text) => /QRS ?789/i.test(text))).toEqual([])
  expect(JSON.parse(kept).at(-1)).toBe(1)
  // Nor in the page once he is in.
  await press(p, 'Add this device')
  await answer(p)
  await p.locator('.sidebar').first().waitFor({ state: 'attached' })
  await expect.poll(() => p.locator('.first').count()).toBe(0)
  expect(await p.evaluate(() => /QRS ?789/i.test(document.documentElement.outerHTML))).toBe(false)
  await done(p)
}, 60_000)

// At rest only what a screen can move by itself goes on, and with motion reduced nothing.
check('only places and light go on while he looks at it, and nothing where motion is reduced', async () => {
  const going = (p: Page) => p.evaluate(() => document.querySelector('.first')!.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').map((a) => [...new Set((a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k).filter((name) => !['offset', 'computedOffset', 'easing', 'composite'].includes(name))))].sort().join(' ')))
  const p = await open('phone', { moves: true })
  await p.waitForTimeout(500)
  expect([...new Set(await going(p))]).toEqual(['opacity transform'])
  await done(p)
  const still = await open('phone')
  expect(await going(still)).toEqual([])
  await code(still, 'ABC123')
  await still.locator('.first[data-busy]').waitFor()
  expect(await going(still)).toEqual([])
  await done(still)
}, 60_000)

// Every word, over what really lies under it: the picture's light too.
const THEMES: Array<Record<string, string>> = [{ theme: 'dark' }, { theme: 'light' }, { theme: 'ash' }, { theme: 'onyx' }, { theme: 'vocorum' }, { theme: 'light', themeGradient: 'mint-apple' }, { theme: 'dark', themeGradient: 'sunset' }]
test.skipIf(!behaviour || engine === 'webkit')('every word on them can be read, in every theme', async () => {
  const weak = new Set<string>()
  const reads = async (p: Page, name: string) => { for (const w of await weakInk(p)) weak.add(`${name}: ${w.ratio} "${w.what}" ${w.ink} on ${w.ground}, ${w.at}`) }
  await Promise.all(THEMES.map(async (kept, i) => {
    const name = Object.values(kept).join(' '), where = i % 2 ? 'computer' : 'phone'
    const p = await open(where, { kept })
    await reads(p, `${name}, start`)
    await code(p, 'ABC123')
    await p.locator('.first[data-busy]').waitFor()
    await reads(p, `${name}, adding`)
    await answer(p, TWO)
    const hub = p.locator('.first-row').first()
    await hub.waitFor()
    await reads(p, `${name}, two hubs`)
    await hub.click()
    await p.locator('.first[data-busy]').waitFor()
    await answer(p, 'NO_HUB: hub-not-found')
    await p.locator('.error-pill').waitFor()
    await reads(p, `${name}, no hub`)
    await press(p, 'Back')
    await press(p, 'Advanced setup')
    await expect.poll(() => p.locator('.first').count()).toBe(1)
    await reads(p, `${name}, advanced`)
    await done(p)
    const away = await open(where, { kept, status: (r) => r.fulfill(NO_HUB) })
    await reads(away, `${name}, away`)
    await done(away)
  }))
  expect([...weak]).toEqual([])
}, 120_000)
