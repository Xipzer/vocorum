// The line to the hub comes back without a word: a weak one keeps its name, so no system says so, and the tries for the hub's
// events come ever further apart. The page knew of it up to twenty seconds late, under "Couldn't connect to the hub", while
// the hub answered. Now it asks small questions while the events are gone, and any answer is the sign (web/src/line-back.ts).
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

async function open(app: boolean, more: string[] = []) {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ...(app && { ios: [...APP, ...more] }) })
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
