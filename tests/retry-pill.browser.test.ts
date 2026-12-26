// "Couldn't connect to the hub" (R156, on an iPhone): Retry looked as if it had not been pressed, in an app it
// tried nothing, and a finger on the pill's words reached what lay under it. Now a press shows its try until that has ended,
// the pill takes every touch on it, and it stands where it covers no control (notice-spot.ts). Both engines
// (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const PHONE = { width: 440, height: 956 }
const APP = [...IOS_APP_FEATURES, 'hub-fresh']
const pill = '.offline-notice:not(.restarting, .leaving)'

/** A window whose hub is out of reach, the pill with Retry up; what the page asks of the app is written down. */
async function open(size: { width: number; height: number }, app: boolean, touch = true) {
  const p = await f.page(size, { theme: 'dark' }, { touch, ...(app && { ios: APP }) })
  if (app) await p.addInitScript(() => {
    const w = window as any, was = w.__TAURI_INTERNALS__.invoke
    w.__asked = []
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args: unknown) => { w.__asked.push(cmd); return was(cmd, args) }
  })
  const hub = await hubGap(f, p, app ? APP : false, { refuse: true })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  await hub.away()
  await p.locator(pill).waitFor({ timeout: 15_000 })
  return { p, hub, fresh: () => p.evaluate(() => ((window as any).__asked as string[]).filter((c) => c === 'hub_fresh').length) }
}
const mark = (p: Page) => p.evaluate((pill) => {
  const m = document.querySelector(`${pill} .send-mark`)
  return !m ? 'retry' : m.classList.contains('pending') ? 'ring' : m.classList.contains('failed') ? 'cross' : 'tick'
}, pill)
/** Presses Retry; what its button shows in the next frame. */
const press = (p: Page) => p.evaluate((pill) => new Promise<string>((done) => {
  const b = document.querySelector<HTMLElement>(`${pill} [aria-label="Retry"]`)!
  b.click()
  requestAnimationFrame(() => done(b.querySelector('.send-mark.pending') ? 'ring' : 'nothing'))
}), pill)

test.skipIf(!behaviour)('a keyboard comes to one Retry, the one he sees', async () => {
  const { p } = await open(PHONE, true)
  try {
    const reached = () => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.offline-pill .offline-act')].filter((b) => { b.focus(); return b.tabIndex >= 0 && document.activeElement === b }).map((b) => b.closest('.offline-notice') !== null))
    expect(await p.locator('.offline-pill .offline-act').count(), 'one in each of its places').toBeGreaterThan(1)
    expect(await reached()).toEqual([true])
  } finally { await p.context().close() }
}, 60_000)

for (const app of [true, false]) test.skipIf(!behaviour)(`${app ? 'the app' : 'a browser'}: Retry tries at once and shows it until the try has ended; a press meanwhile starts nothing`, async () => {
  const { p, hub, fresh } = await open(PHONE, app)
  try {
    const width = () => p.locator(pill).evaluate((el) => (el as HTMLElement).offsetWidth), was = await width()
    const tried = async () => (app ? await fresh() : hub.tries().length)
    if (!app) {
      // Its own tries are far apart by now (0.5, 1, 2, 4 and 8 s), so what comes with a press is the press's.
      await expect.poll(() => hub.tries().length, { timeout: 20_000 }).toBe(4)
      await p.waitForTimeout(300)
    }
    const before = await tried()
    expect(await press(p), 'the frame after the press').toBe('ring')
    await press(p); await press(p)
    await p.waitForTimeout(200)
    expect(await tried() - before, 'tries of three presses').toBe(1)
    expect(await width(), 'its width while it tries').toBe(was)
    if (app) {
      // However long it takes, the ring turns.
      await p.waitForTimeout(1500)
      expect(await mark(p)).toBe('ring')
      hub.failed()
    }
    await expect.poll(() => mark(p), { timeout: 3000 }).toBe('cross')
    await expect.poll(() => mark(p), { timeout: 4000 }).toBe('retry')
    // And one that gets through: the pill goes.
    if (app) { expect(await press(p)).toBe('ring'); await hub.back() }
    else { await hub.back(); if (await p.locator(pill).count()) await press(p) }
    await p.locator(pill).waitFor({ state: 'detached', timeout: 10_000 })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the app: a try that fails at once is still seen', async () => {
  const { p, hub } = await open(PHONE, true)
  try {
    await p.evaluate((pill) => {
      const at: { t: number; m: string }[] = ((window as any).__marks = []), look = () => {
        const m = document.querySelector(`${pill} .send-mark`), now = !m ? 'retry' : m.classList.contains('failed') ? 'cross' : 'ring'
        if (at.at(-1)?.m !== now) at.push({ t: performance.now(), m: now })
        requestAnimationFrame(look)
      }
      look()
    }, pill)
    await press(p)
    hub.failed()
    await expect.poll(() => mark(p), { timeout: 3000 }).toBe('cross')
    const at = await p.evaluate(() => (window as any).__marks as { t: number; m: string }[])
    expect(at.map((x) => x.m)).toEqual(['retry', 'ring', 'cross'])
    expect(at[2]!.t - at[1]!.t).toBeGreaterThan(450)
  } finally { await p.context().close() }
}, 60_000)

/** What a finger or a pointer reaches at five points along the pill's words. */
const reached = (p: Page, what: string) => p.evaluate((what) => {
  const el = document.querySelector<HTMLElement>(what)!, r = el.getBoundingClientRect()
  return [0.1, 0.3, 0.5, 0.7, 0.9].map((x) => el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2)))
}, what)

test.skipIf(!behaviour)('a touch on the pill is the pill’s; as it leaves it takes none', async () => {
  const { p, hub } = await open(PHONE, true)
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    expect(await reached(p, pill)).toEqual([true, true, true, true, true])
    if (engine === 'chromium') {
      // Back's swipe, begun on its words: nothing under it moves.
      const r = (await p.locator(`${pill} .offline-words`).boundingBox())!, cdp = await p.context().newCDPSession(p)
      const y = r.y + r.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + 10, y }] })
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: r.x + 10 + i * 20, y }] })
      expect(await p.locator('.app > .chat[data-swiping]').count(), 'the chat under its swipe').toBe(0)
      const top = () => p.locator('.messages').first().evaluate((el) => Math.round(el.scrollTop)), was = await top()
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: r.x + 170, y: y + i * 20 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      expect(await top(), 'the messages under its stroke').toBe(was)
      expect(await p.locator('.sidebar.open').count()).toBe(0)
    }
    await p.addStyleTag({ content: '.offline-notice.leaving { transition-duration: 60s !important }' })
    await hub.back()
    await p.locator('.offline-notice.leaving').waitFor()
    expect(await reached(p, '.offline-notice.leaving')).toEqual([false, false, false, false, false])
  } finally { await p.context().close() }
}, 60_000)

for (const [name, size, touch] of [['a phone', PHONE, true], ['a computer', { width: 1440, height: 900 }, false]] as const) test.skipIf(!behaviour)(`${name}: it stands below the bar of new messages, for as long as there is one`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: `A few new, ${name}` }), sent = []
  for (let i = 0; i < 60; i++) sent.push(await th.send(`Message ${i}`))
  await f.hub.store.setRead(f.owner, [[th.id, sent[15]!.id]])
  const p = await f.page(size, { theme: 'dark' }, { touch, ...(touch && { ios: APP }) }), hub = await hubGap(f, p, touch ? APP : false, { refuse: true })
  try {
    // At the newest, as from an alert: the line of what is new is far above, and the bar says so.
    await f.go(p, `#/c/${th.id}/${sent.at(-1)!.id}`)
    await p.locator('.new-bar').waitFor()
    await hub.away()
    await p.locator(pill).waitFor({ timeout: 15_000 })
    const below = (what: string) => p.evaluate(([pill, what]) => Math.round(document.querySelector(pill!)!.getBoundingClientRect().top - document.querySelector(what!)!.getBoundingClientRect().bottom), [pill, what])
    expect(await below('.app > .chat .new-bar'), 'px below the bar').toBeGreaterThanOrEqual(7)
    expect(await below('.app > .chat .new-bar'), 'px below the bar').toBeLessThanOrEqual(9)
    await p.locator('.new-bar :is(.new-bar-read, .new-bar-close)').locator('visible=true').last().click()
    await p.locator('.new-bar').waitFor({ state: 'detached' })
    await expect.poll(() => below('.app > .chat > .chat-header'), { timeout: 3000, message: 'px below the header, once it has gone' }).toBeLessThanOrEqual(8)
  } finally { await p.context().close() }
}, 60_000)

/** The controls under the pill. A row of a list that scrolls is none: it comes out from under it. */
const under = (p: Page) => p.evaluate((what) => {
  const pill = document.querySelector<HTMLElement>(what)!, r = pill.getBoundingClientRect(), hit = new Set<string>()
  const parts = [pill, ...pill.querySelectorAll<HTMLElement>('*')]
  for (const el of parts) el.style.pointerEvents = 'none'
  const scrolls = (el: Element | null): boolean => Boolean(el) && ((el!.scrollHeight > el!.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el!).overflowY)) || scrolls(el!.parentElement))
  for (let x = r.left + 1; x < r.right; x += 6) for (let y = r.top + 1; y < r.bottom; y += 5) {
    const el = document.elementFromPoint(x, y)?.closest('button, a, input, textarea, [role=button], [role=tab], [data-nav]')
    if (el && !scrolls(el)) hit.add(el.getAttribute('aria-label') ?? el.textContent ?? el.tagName)
  }
  for (const el of parts) el.style.pointerEvents = ''
  return { spot: pill.dataset['spot'], inside: r.top >= 0 && r.bottom <= innerHeight, hit: [...hit] }
}, pill)
const back = async (p: Page) => { await p.evaluate(() => history.back()); await p.waitForTimeout(500) }
const search = (p: Page) => p.locator('.chat-header').getByRole('button', { name: /^Search/ }).locator('visible=true').first()

test.skipIf(!behaviour)('a phone: it covers no control, in a chat, in the list and over every page', async () => {
  const { p } = await open(PHONE, true)
  try {
    await expect.poll(() => under(p), { message: 'a chat' }).toEqual({ spot: 'head', inside: true, hit: [] })
    await p.locator('.chat-header .chat-title').click()
    await expect.poll(() => under(p), { message: 'its page' }).toEqual({ spot: 'foot', inside: true, hit: [] })
    await back(p)
    await search(p).click()
    await expect.poll(() => under(p), { message: 'search in a chat' }).toEqual({ spot: 'foot', inside: true, hit: [] })
    await back(p)
    await p.locator('.chat-header .menu').click()
    await expect.poll(() => under(p), { message: 'the list' }).toEqual({ spot: 'list', inside: true, hit: [] })
    // The list's last row comes clear of it.
    const gap = await p.evaluate((pill) => {
      const list = document.querySelector('.side-main > .channel-list')!
      list.scrollTop = list.scrollHeight
      const last = [...list.querySelectorAll('.channel')].filter((el) => el.getClientRects().length).at(-1)!
      return document.querySelector(pill)!.getBoundingClientRect().top - last.getBoundingClientRect().bottom
    }, pill)
    expect(gap).toBeGreaterThanOrEqual(0)
    await p.locator('.user-panel .inbox-button').click()
    await expect.poll(() => under(p), { message: 'Notifications' }).toEqual({ spot: 'foot', inside: true, hit: [] })
    await back(p)
    await p.locator('.sidebar .user-panel-me').click()
    await expect.poll(() => under(p), { message: 'his own sheet' }).toMatchObject({ inside: true, hit: [] })
  } finally { await p.context().close() }
}, 120_000)

for (const [name, size, touch] of [['an iPad', { width: 1376, height: 1032 }, true], ['a computer', { width: 1440, height: 900 }, false]] as const) test.skipIf(!behaviour)(`${name}: it covers no control either`, async () => {
  const { p } = await open(size, touch, touch)
  try {
    await expect.poll(() => under(p), { message: 'a chat' }).toEqual({ spot: 'head', inside: true, hit: [] })
    await p.locator('.user-panel .inbox-button').click()
    await expect.poll(() => under(p), { message: 'Notifications' }).toMatchObject({ inside: true, hit: [] })
    if (touch) await back(p)
    else await p.keyboard.press('Escape')
    await p.locator('.sidebar .user-panel-me').click()
    await expect.poll(() => under(p), { message: 'his own card' }).toMatchObject({ inside: true, hit: [] })
    if (touch) return
    // A panel over the middle of the chat: the message box is still his, and is as it grows.
    await p.keyboard.press('Escape')
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    await expect.poll(() => under(p), { message: 'its threads' }).toEqual({ spot: 'foot', inside: true, hit: [] })
    const clear = () => p.evaluate((pill) => Math.round(document.querySelector('.chat .footer')!.getBoundingClientRect().top - document.querySelector(pill)!.getBoundingClientRect().bottom), pill)
    const near = async () => Math.abs((await clear()) - 8) <= 1
    await expect.poll(near).toBe(true)
    await p.locator('.composer textarea').first().evaluate((el: HTMLTextAreaElement) => { el.style.minHeight = '120px' })
    await expect.poll(near, { message: 'a taller box' }).toBe(true)
  } finally { await p.context().close() }
}, 90_000)
