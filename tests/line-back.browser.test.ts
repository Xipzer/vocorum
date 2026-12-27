// The line to the hub comes back without a word: a weak one keeps its name, so no system says so, and the tries for the hub's
// events come ever further apart. The page knew of it up to twenty seconds late, under "Couldn't connect to the hub", while
// the hub answered. Now it asks small questions while the events are gone, and any answer is the sign (web/src/line-back.ts).
// Whatever tells the page first that there is a line again, he sees the same: red until the hub has answered, then green, once.
// Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const APP = [...IOS_APP_FEATURES, 'hub-fresh']
const alarm = '.offline-notice:not(.restarting):not(.leaving):not([data-says="back"])'

async function open(app: boolean, more: string[] = [], moves?: true) {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ...(moves && { motion: true }), ...(app && { ios: [...APP, ...more] }) })
  await p.addInitScript(() => {
    const w = window as any
    w.__fresh = [], w.__told = [], w.__view = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => w.__view })
    const was = w.__TAURI_INTERNALS__?.invoke
    if (was) w.__TAURI_INTERNALS__.invoke = (cmd: string, args: unknown) => { if (cmd === 'hub_fresh') w.__fresh.push(Date.now()); return was(cmd, args) }
    // When the alarm came and went, on the clock the test reads too.
    const look = () => {
      const up = Boolean(document.querySelector('.offline-notice:not(.restarting, .leaving)'))
      if ((w.__told.at(-1)?.up ?? false) !== up) w.__told.push({ at: Date.now(), up })
    }
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true })
  })
  const hub = await hubGap(f, p, app ? [...APP, ...more] : false, { refuse: true })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  const told = () => p.evaluate(() => (window as any).__told as { at: number; up: boolean }[])
  /** ms from `at` until the alarm was gone. */
  const gone = async (at: number) => { await p.locator(alarm).waitFor({ state: 'detached', timeout: 25_000 }); return (await told()).at(-1)!.at - at }
  return { p, hub, told, gone, fresh: () => p.evaluate(() => (window as any).__fresh as number[]) }
}
const view = (p: Page, state: 'hidden' | 'visible') => p.evaluate((state) => { (window as any).__view = state; document.dispatchEvent(new Event('visibilitychange')) }, state)
const say = async (content: string) => (await pairedDevice(f.hub, 'other')).json(`/client/channels/${f.demo.thread.id}/messages`, { method: 'POST', json: { content } })

test.skipIf(!behaviour)('a browser: after nine seconds without it, the hub is known and the chat up to date at once', async () => {
  const { p, hub, gone } = await open(false)
  try {
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    await say('written in the gap')
    // Its own tries are 4 and 8 s apart by now.
    await p.waitForTimeout(6000)
    const at = Date.now()
    await hub.back()
    expect(await gone(at), 'ms until the notice is gone').toBeLessThan(1500)
    await p.locator('.message.you', { hasText: 'written in the gap' }).waitFor()
    expect(Date.now() - at, 'ms until the message of the gap is there').toBeLessThan(4000)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('an answer from before the loss that comes just after it is no sign: red stays red', async () => {
  const { p, hub } = await open(false)
  const says = () => p.evaluate(() => (window as any).__says as string[])
  try {
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    // What the page reads as the hub is back is answered, and the page has that only as the line has gone again.
    await p.evaluate(() => {
      const w = window as any, was = window.fetch
      w.__held = 0
      const free = new Promise<void>((go) => { w.__free = go })
      window.fetch = async (...asked) => { const answer = await was(...asked); if (answer.ok && asked[1]?.method !== 'HEAD') { w.__held++; await free } return answer }
    })
    await hub.back()
    await p.waitForFunction(() => (window as any).__held > 0 && document.querySelector('.offline-notice[data-says="back"]'), undefined, { polling: 'raf', timeout: 10_000 })
    await hub.away()
    await p.locator('.offline-notice[data-says="failed"]').waitFor({ timeout: 2000 })
    await p.evaluate(() => {
      const w = window as any, look = () => { const now = document.querySelector<HTMLElement>('.offline-notice')?.dataset['says'] ?? 'none'; if (w.__says.at(-1) !== now) w.__says.push(now) }
      w.__says = []
      look()
      new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true })
      w.__free()
    })
    await p.waitForTimeout(1500)
    expect(await says()).toEqual(['failed'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the app: an answer takes the notice away and asks the app for the events, before they are there', async () => {
  const { p, hub, told, gone, fresh } = await open(true)
  try {
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    // No word for three seconds: the line itself may be dead, and the app is asked for another, now and then.
    await p.waitForTimeout(7000)
    const asked = await fresh()
    expect(asked.length, 'new lines asked of the app').toBeGreaterThan(0)
    expect(asked.slice(1).every((at, i) => at - asked[i]! >= 5900), `apart: ${asked}`).toBe(true)
    const at = Date.now()
    await hub.near()
    expect(await gone(at), 'ms until the notice is gone').toBeLessThan(1500)
    await expect.poll(async () => (await fresh()).filter((t) => t > at).length, { timeout: 2000 }).toBeGreaterThan(0)
    // The events stay away while the hub answers: it is not said to be out of reach.
    await p.waitForTimeout(8000)
    expect((await told()).at(-1)!.up, 'the notice while the hub answers').toBe(false)
    // And a line that is lost once more is said again.
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 12_000 })
    await hub.back()
    await p.locator(alarm).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('an app that looks for the line itself is asked, and never told to begin anew', async () => {
  const { p, hub, gone, fresh } = await open(true, ['line-back'])
  try {
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    await p.waitForTimeout(4000)
    const at = Date.now()
    await hub.near()
    expect(await gone(at), 'ms until the notice is gone').toBeLessThan(1500)
    await p.waitForTimeout(1500)
    expect(await fresh()).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the app: he comes back to it, and what the notice said before is not said until it is asked', async () => {
  const { p, hub, told } = await open(true)
  try {
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    await view(p, 'hidden')
    await hub.near()
    await p.waitForTimeout(1500)
    const at = await p.evaluate(() => Date.now())
    await view(p, 'visible')
    await p.locator(alarm).waitFor({ state: 'detached', timeout: 5000 })
    expect((await told()).at(-1)!.at - at, 'ms until the notice is gone').toBeLessThan(500)
    await p.waitForTimeout(3000)
    expect((await told()).at(-1)!.up).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the app: with no network at all nothing is asked, and with the next one it is at once', async () => {
  const { p, hub } = await open(true)
  try {
    let asked = 0
    p.on('request', (r) => { if (r.method() === 'HEAD' && r.url().endsWith('/client/auth/status')) asked++ })
    const path = (path: string) => p.evaluate((path) => void window.dispatchEvent(new CustomEvent('vocorum:network', { detail: { path } })), path)
    await hub.away()
    await expect.poll(() => asked, { timeout: 5000 }).toBeGreaterThan(1)
    await path('down wifi')
    await p.waitForTimeout(700)
    const was = asked
    await p.waitForTimeout(2500)
    expect(asked - was).toBe(0)
    await path('up cellular')
    await expect.poll(() => asked - was, { timeout: 1000 }).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat this device has not, opened without the hub: its outlines, no error, and its messages with the first answer', async () => {
  const { p, hub } = await open(true)
  try {
    const failed = () => p.locator('.not-loaded').locator('visible=true').count()
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.website.id)
    const outlines = p.locator('.chat:not([data-covered]) .history-skeleton')
    await outlines.waitFor()
    await p.waitForTimeout(3000)
    expect([await outlines.count(), await failed()], 'its outlines, its errors').toEqual([1, 0])
    // Nor does another place say that something failed.
    await p.locator('.chat-header .chat-title').click()
    await p.getByRole('tab', { name: 'Media' }).click()
    await p.waitForTimeout(3000)
    expect(await failed(), 'errors on its page').toBe(0)
    expect(await p.locator('.outlines[data-of=tile]').locator('visible=true').count()).toBe(1)
    await p.evaluate(() => history.back())
    // The hub answers, its events are not there yet.
    await hub.near()
    await p.locator('.chat:not([data-covered]) .message').first().waitFor({ timeout: 4000 })
    expect(await failed()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a browser: a line on which the events need seven seconds gets them, though the hub answers all the while', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true })
  let slow = false, cut = async () => {}, came = 0
  await p.routeWebSocket('**/client/events', async (client) => {
    if (slow) {
      let gone = false
      client.onClose(() => { gone = true; void client.close() })
      await new Promise((r) => setTimeout(r, 7000))
      if (gone) return
      came = Date.now()
    }
    const server = client.connectToServer()
    cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
  })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.message').last().waitFor()
    slow = true
    const at = Date.now()
    await cut()
    await expect.poll(() => came, { timeout: 45_000 }).toBeGreaterThan(0)
    expect(came - at, 'ms until the events are there').toBeLessThan(12_000)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the app: a hub that answers for half a minute and sends no events is said to be out of reach, and stays so', async () => {
  const { p, hub, told, fresh } = await open(true)
  try {
    await hub.away()
    await p.locator(alarm).waitFor({ timeout: 8000 })
    const at = Date.now()
    await hub.near()
    await p.locator(alarm).waitFor({ state: 'detached' })
    await p.locator(alarm).waitFor({ timeout: 45_000 })
    await p.waitForTimeout(8000)
    expect((await told()).filter((t) => t.at > at).map((t) => t.up)).toEqual([false, true])
    // Each ends the try that is on its way.
    expect((await fresh()).filter((t) => t > at).length, 'new lines asked of the app').toBeLessThanOrEqual(3)
  } finally { await p.context().close() }
}, 120_000)

/** The device has kept the start and this chat (kept-start.ts, message-cache.ts). */
const kept = (p: Page, id: string) => p.evaluate(async (id) => {
  const there = (await indexedDB.databases()).map((d) => d.name)
  const keys = async (name: string, store: string): Promise<string[]> => !there.includes(name) ? [] : new Promise((done) => {
    const open = indexedDB.open(name)
    open.onsuccess = () => {
      const db = open.result, rows = db.objectStoreNames.contains(store) ? db.transaction(store).objectStore(store).getAllKeys() : null
      if (!rows) { db.close(); return done([]) }
      rows.onsuccess = () => { db.close(); done(rows.result.map(String)) }
    }
  })
  return (await keys('vocorum-start', 'start')).includes('last') && (await keys('vocorum-messages', 'pages')).some((key) => key.endsWith(`:${id}`))
}, id)

/** A page that has lost its hub. `near`: the hub answers again; `events`: and its events are there too. */
type Lost = { p: Page; near: () => Promise<unknown>; events?: () => Promise<unknown> }
const lost = (app: boolean) => async (): Promise<Lost> => {
  const { p, hub } = await open(app, [], true)
  await hub.away()
  return { p, near: hub.near, events: hub.back }
}
/** Opened with no hub in reach, on what the device kept. `late`: how long what the hub has takes after its first word. */
const opened = (late = 0) => async (): Promise<Lost> => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, motion: true }), all = '**/client/**'
  let away = false
  await p.routeWebSocket('**/client/events', (client) => { if (away) void client.close(); else client.connectToServer() })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
  await expect.poll(() => kept(p, f.demo.thread.id), { timeout: 12_000 }).toBe(true)
  away = true
  await p.route(all, (r) => r.abort())
  await p.reload()
  return { p, near: async () => {
    away = false
    if (late) await p.route('**/client/state', async (r) => { await new Promise((done) => setTimeout(done, late)); await r.continue() })
    await p.unroute(all)
  } }
}
const network = (p: Page, path: string) => p.evaluate((path) => void window.dispatchEvent(new CustomEvent('vocorum:network', { detail: { path } })), path)
const online = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event('online')))

/** Each way in which the line comes back while he looks at the red notice. `sign`: what the page is told, `before` ms before the
 *  hub answers; `then`: what it is told in the middle of the green, as of a VPN that comes up after the mobile network; `left`:
 *  what there is to say after the green. */
type Way = { lose: () => Promise<Lost>; sign?: (p: Page) => Promise<unknown>; before?: number; then?: (p: Page) => Promise<unknown>; left?: RegExp }
const WAYS: Record<string, Way> = {
  'the hub just answers again': { lose: lost(true) },
  'out of a tunnel, or from Wi-Fi to the mobile network: iOS tells of a network, then the hub answers': { lose: lost(true), sign: (p) => network(p, 'up cellular'), before: 400, then: (p) => network(p, 'up cellular,other') },
  'iOS tells of a network, and no hub answers for four seconds': { lose: lost(true), sign: (p) => network(p, 'up cellular'), before: 4000 },
  'a browser says that it is online, then the hub answers': { lose: lost(false), sign: online, before: 400, then: online },
  'the app was opened with no hub in reach': { lose: opened() },
  'the same, and what the hub has comes five seconds after its first word': { lose: opened(5000), left: /^The connection is slow\. Last updated \d/ },
}
type Seen = { at: number; pills: number; says: string; leaves: boolean }
for (const [name, { lose, sign, before = 0, then, left }] of Object.entries(WAYS)) test.skipIf(!behaviour)(`red until the hub answers, then green, once: ${name}`, async () => {
  const { p, near, events } = await lose()
  try {
    await p.locator(alarm).waitFor({ timeout: 20_000 })
    await p.waitForTimeout(1200)
    // Every frame from here on: how many pills he sees, and what the first one says.
    await p.evaluate(() => {
      const seen: Seen[] = ((window as any).__seen = [])
      const look = () => {
        const pills = [...document.querySelectorAll<HTMLElement>('.offline-pill')].filter((el) => { const s = getComputedStyle(el); return s.visibility === 'visible' && s.clipPath === 'none' && Number(s.opacity) >= 0.03 })
        seen.push({ at: performance.now(), pills: pills.length, says: ({ failed: 'red', back: 'green', away: 'grey' } as Record<string, string>)[pills[0]?.dataset['says'] ?? ''] ?? 'nothing', leaves: Boolean(pills[0]?.classList.contains('leaving')) })
        requestAnimationFrame(look)
      }
      look()
    })
    await sign?.(p)
    await p.waitForTimeout(before)
    const answers = await p.evaluate(() => performance.now())
    await near()
    await p.waitForFunction(() => ((window as any).__seen as Seen[]).some((x) => x.says === 'green'), undefined, { timeout: 10_000 }).catch(() => {})
    await then?.(p)
    if (left) await p.locator('.offline-notice.restarting', { hasText: left }).waitFor({ timeout: 10_000 })
    await p.locator('.offline-pill').first().waitFor({ state: 'detached', timeout: 15_000 })
    await events?.()
    await p.waitForTimeout(700)
    const seen = await p.evaluate(() => (window as any).__seen as Seen[]), of = (says: string, leaves = false) => seen.find((x) => x.says === says && (!leaves || x.leaves))?.at ?? NaN
    expect(seen.map((x) => x.says).filter((says) => !left || says !== 'nothing').filter((says, i, all) => says !== all[i - 1])).toEqual(left ? ['red', 'green', 'grey'] : ['red', 'green', 'nothing'])
    expect(of('green'), 'when it is green, and when the hub answers').toBeGreaterThan(answers)
    expect(seen.filter((x) => x.pills > 1), 'two of them').toEqual([])
    // The green one leaves by itself before the next one comes.
    if (left) expect(of('grey') - of('green', true), 'ms for the way out of the green').toBeGreaterThan(300)
  } finally { await p.context().close() }
}, 60_000)
