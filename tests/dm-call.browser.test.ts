// A call in a direct message between two people's windows on one hub (friends-app-contract.md section 3): it rings,
// is answered, declined, missed and rung again; on a computer above the messages, on a phone the whole screen.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, signedContext, soundless, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { memberDevice, waitFor } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
let sam: Awaited<ReturnType<typeof memberDevice>>
let dm: string
const open: Page[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ args: engine === 'webkit' ? [] : ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  sam = await memberDevice(f.hub, 'Sam')
  dm = (await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: f.owner } })).id
}, 120_000)
afterEach(async () => { for (const p of open.splice(0)) { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() } })
afterAll(async () => { if (f) await f.stop() })

const light: Record<string, string> = process.env['FOLD_LIGHT'] ? { theme: 'light' } : {}
// The worklet's script is asked for without the session: from the file.
const worklet = (p: Page) => p.context().route('**/voice-worklet.js', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/voice-worklet.js'), 'utf8') }))
// The ringing is heard by what it asks the browser to play.
const ears = async (p: Page) => {
  await soundless(p.context())
  await p.addInitScript(() => {
    const w = window as unknown as { rang: number }
    w.rang = 0
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (when) { w.rang++; return start.call(this, when) }
  })
}
const rang = (p: Page) => p.evaluate(() => (window as unknown as { rang: number }).rang)
async function mine(size: Size = 'desktop', at = `#/c/${dm}`) {
  const p = await f.page(size, light, typeof size === 'object' ? { touch: true } : {})
  open.push(p)
  await worklet(p); await ears(p)
  await f.go(p, at)
  return p
}
async function his(size: 'desktop' | 'phone' = 'desktop', at = `#/c/${dm}`) {
  const phone = size === 'phone', login = sam.device.tailscaleLogin!
  const context = await f.browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone && { isMobile: true, hasTouch: true }), serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  await signedContext(context, sam.device.cookie!, f.origin, login)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  open.push(p)
  await worklet(p); await ears(p)
  await f.go(p, at)
  return p
}
const card = (p: Page) => p.locator('.incoming-call')
const stage = (p: Page) => p.locator('.dm-call')
const start = (p: Page) => p.getByRole('button', { name: 'Start voice call' })

test.skipIf(!ready)('he calls: it rings at the other’s window wherever that is, is answered there, and ends for both', async () => {
  const me = await mine(), sams = await his('desktop', '#/dms')
  await start(me).click()
  await stage(me).getByText('Ringing').waitFor()
  await card(sams).getByText('Incoming call').waitFor()
  if (engine !== 'webkit') for (const p of [me, sams]) await expect.poll(() => rang(p)).toBeGreaterThan(0)
  // It takes no focus: a key he is typing does not answer.
  expect(await card(sams).evaluate((el) => el.contains(document.activeElement))).toBe(false)
  await still(me, 'call-calling'); await still(sams, 'call-incoming')
  await card(sams).getByRole('button', { name: 'Answer' }).click()
  await card(sams).waitFor({ state: 'detached' })
  await stage(sams).waitFor()
  for (const p of [me, sams]) {
    await expect.poll(() => stage(p).locator('.voice-tile').count()).toBe(2)
    await expect.poll(() => stage(p).locator('.voice-tile.ringing').count()).toBe(0)
    // The microphone is on, as in any call to a person.
    if (engine !== 'webkit') await stage(p).getByRole('button', { name: 'Mute' }).waitFor()
    // One way to end it, and nothing to start.
    expect(await start(p).count()).toBe(0)
  }
  await still(me, 'call-both')
  const rings = await rang(sams)
  await sams.waitForTimeout(3500)
  expect(await rang(sams)).toBe(rings)
  await stage(me).getByRole('button', { name: 'Leave call' }).click()
  await stage(sams).getByRole('button', { name: 'Leave call' }).click()
  await stage(me).waitFor({ state: 'detached' })
  await me.getByText('started a call that lasted a few seconds.').last().waitFor()
  await start(me).waitFor()
}, 90_000)

test.skipIf(!ready)('a call opens over the messages and closes again in one move, and the last message stays in sight', async () => {
  const me = await f.page('desktop', light, { motion: true })
  open.push(me)
  await worklet(me); await ears(me)
  await f.go(me, `#/c/${dm}`)
  await me.waitForTimeout(800)
  // Frame by frame: how tall the call is, and where the box under the messages stands.
  const tall = (run: () => Promise<unknown>, over: () => Promise<unknown>) => me.evaluate(() => {
    const w = window as unknown as { tall: number[]; on: boolean }
    w.tall = []; w.on = true
    const look = () => { if (!w.on) return; w.tall.push(Math.round(document.querySelector('.dm-call')?.getBoundingClientRect().height ?? 0)); requestAnimationFrame(look) }
    look()
  }).then(run).then(over).then(() => me.waitForTimeout(500)).then(() => me.evaluate(() => { const w = window as unknown as { tall: number[]; on: boolean }; w.on = false; return w.tall }))
  await watchLeaps(me, '.chat')
  const opens = await tall(() => start(me).click(), () => stage(me).waitFor())
  const opened = await leaps(me)
  expect(opened.found, 'opened').toEqual([])
  const full = opens.at(-1)!
  expect(full).toBeGreaterThan(200)
  expect(opens.some((h) => h > 0 && h < full), 'on its way').toBe(true)
  await watchLeaps(me, '.chat')
  const closes = await tall(() => stage(me).getByRole('button', { name: 'Leave call' }).click(), () => stage(me).waitFor({ state: 'detached' }))
  const closed = await leaps(me)
  // The line of the call says from now on how long it was, and the time at its end goes along.
  expect(closed.found.filter(({ what }) => !/^time\.message-time "[^"|]*"$/.test(what)), 'closed').toEqual([])
  expect(closes.some((h) => h > 0 && h < full), 'on its way back').toBe(true)
}, 60_000)

test.skipIf(!ready || engine === 'webkit')('muted and unmuted in a call: a voice channel opens after it as he had chosen before', async () => {
  const me = await mine()
  await start(me).click()
  await stage(me).getByRole('button', { name: 'Mute' }).click()
  await stage(me).getByRole('button', { name: 'Unmute' }).click()
  await stage(me).getByRole('button', { name: 'Mute' }).waitFor()
  await stage(me).getByRole('button', { name: 'Leave call' }).click()
  await stage(me).waitFor({ state: 'detached' })
  expect(await me.evaluate(() => localStorage.getItem('voice:mute'))).toBe(null)
  await me.locator('.user-panel').getByRole('button', { name: 'Unmute' }).waitFor()
}, 60_000)

test.skipIf(!ready)('a call that rings is not kept for a start without the hub, where it would ring again', async () => {
  const sams = await his()
  await start(sams).click()
  const me = await mine('desktop', '#/dms')
  await card(me).waitFor()
  const kept = () => me.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'vocorum-start') && new Promise<unknown>((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('start')) { db.close(); return done(null) }
      const last = db.transaction('start').objectStore('start').get('last')
      last.onsuccess = () => { db.close(); done(last.result ? last.result.rest.dm_calls : null) }
    }
  }))
  await expect.poll(kept, { timeout: 25_000 }).toBeTruthy()
  expect(await kept()).toEqual([])
  await stage(sams).getByRole('button', { name: 'Leave call' }).click()
}, 60_000)

test.skipIf(!ready)('declined: the caller stays, can ring again once it may, and the other can still join', async () => {
  const me = await mine(), sams = await his()
  await start(me).click()
  await card(sams).getByRole('button', { name: 'Decline' }).click()
  await card(sams).waitFor({ state: 'detached' })
  // The hub rings at most once in 10 s: until then it is there and takes no press.
  const again = stage(me).getByRole('button', { name: 'Ring again' })
  expect(await again.isDisabled()).toBe(true)
  await still(me, 'call-alone')
  // Declined, not gone: the call stands above his messages.
  await stage(sams).getByRole('button', { name: 'Join call' }).waitFor()
  expect(await stage(sams).locator('.voice-button').count()).toBe(0)
  await still(sams, 'call-join')
  // A ring that did not go out is a failure, never one with the tick of what is done.
  await me.route('**/client/**/ring', (r) => r.fulfill({ status: 503, json: { error: 'Not now.' } }), { times: 1 })
  await again.click({ timeout: 12_000 })
  await me.getByRole('alert').getByText('It did not ring. Try again.').waitFor()
  await again.click()
  await card(sams).waitFor()
  await stage(me).getByText('Ringing').waitFor()
  await stage(me).getByRole('button', { name: 'Leave call' }).click()
  await card(sams).waitFor({ state: 'detached' })
  await stage(sams).waitFor({ state: 'detached' })
  // Nobody took it: a missed call for him.
  await sams.getByText('You missed a call from').last().waitFor()
}, 90_000)

test.skipIf(!ready || engine === 'webkit')('Decline is quiet at once, also where the hub does not hear of it; and one whose line broke does not ring on without its card', async () => {
  const me = await mine(), sams = await his('desktop', '#/dms')
  await sams.route('**/client/**/decline', (r) => r.abort())
  await start(me).click()
  await card(sams).waitFor()
  await expect.poll(() => rang(sams)).toBeGreaterThan(0)
  await card(sams).getByRole('button', { name: 'Decline' }).click()
  await card(sams).waitFor({ state: 'detached' })
  const quiet = async () => { await sams.waitForTimeout(100); const n = await rang(sams); await sams.waitForTimeout(3500); return (await rang(sams)) - n }
  expect(await quiet()).toBe(0)
  // Rung again it is a new call, seen and heard.
  await stage(me).getByRole('button', { name: 'Leave call' }).click()
  await start(me).click()
  await card(sams).waitFor()
  const before = await rang(sams)
  await expect.poll(() => rang(sams)).toBeGreaterThan(before)
  await stage(me).getByRole('button', { name: 'Leave call' }).click()
  await card(sams).waitFor({ state: 'detached' })
  // The word that it is over does not reach him: the card goes after its time, and the sound with it.
  await sams.clock.install()
  await start(me).click()
  await card(sams).waitFor()
  await sams.context().setOffline(true)
  await stage(me).getByRole('button', { name: 'Leave call' }).click()
  await sams.clock.runFor(61_000)
  await card(sams).waitFor({ state: 'detached' })
  const then = await rang(sams)
  await sams.clock.runFor(10_000)
  expect(await rang(sams)).toBe(then)
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready || engine === 'webkit')(`${size}: a call whose connection never opens does not say that it rings, and ends with the reason`, async () => {
  const me = await mine(size)
  await me.evaluate(() => {
    const Real = WebSocket
    window.WebSocket = new Proxy(Real, { construct: (T, [url, ...rest]: [string]) => String(url).includes('/client/voice') ? { readyState: 0, send() {}, close() {} } : Reflect.construct(T, [url, ...rest]) })
  })
  await me.clock.install()
  await start(me).click()
  await me.getByText('Connecting', { exact: true }).filter({ visible: true }).first().waitFor()
  await me.locator('.voice-tile').nth(1).waitFor()
  await still(me, `call-connecting-${size}`)
  expect(await me.getByText('Ringing').count()).toBe(0)
  await me.clock.runFor(21_000)
  await me.getByText('The call could not start. Try again.').waitFor({ timeout: 3000 })
  await start(me).waitFor()
}, 60_000)

test.skipIf(!ready)('on a phone the call is the whole screen, its messages one press away, and a line elsewhere', async () => {
  const me = await mine('phone'), sams = await his('phone', '#/dms')
  await start(me).tap()
  await me.locator('.voice-view').getByText('Ringing').waitFor()
  await card(sams).waitFor()
  await still(me, 'call-phone-calling'); await still(sams, 'call-phone-incoming')
  await card(sams).getByRole('button', { name: 'Answer' }).tap()
  await sams.locator('.voice-view').waitFor()
  await expect.poll(() => me.locator('.voice-tile').count()).toBe(2)
  await expect.poll(() => me.locator('.voice-tile.ringing').count()).toBe(0)
  await still(me, 'call-phone-both')
  await me.getByRole('button', { name: 'Show chat' }).first().tap()
  await me.locator('.voice-chat .composer').waitFor()
  await me.getByRole('button', { name: 'Close panel' }).tap()
  // Elsewhere: the call under the header, by the person's name.
  await me.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.thread.id)
  await me.getByRole('button', { name: 'Return to Sam' }).waitFor()
  await still(me, 'call-phone-elsewhere')
  await me.getByRole('button', { name: 'Return to Sam' }).tap()
  await me.locator('.voice-view').getByRole('button', { name: 'Leave call' }).tap()
  await me.locator('.voice-view').waitFor({ state: 'detached' })
  await me.locator('.composer').waitFor()
  await sams.locator('.voice-view').getByRole('button', { name: 'Leave call' }).tap()
  await waitFor(() => (f.hub.voice.peopleIn(dm).length ? undefined : true))
}, 90_000)

test.skipIf(!ready)('on an iPad the call stands above the messages, upright and lying', async () => {
  for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
    const me = await mine(size), sams = await his('desktop', '#/dms')
    await start(me).tap()
    await card(sams).getByRole('button', { name: 'Answer' }).click()
    await expect.poll(() => stage(me).locator('.voice-tile').count()).toBe(2)
    await expect.poll(() => stage(me).locator('.voice-tile.ringing').count()).toBe(0)
    const box = (await stage(me).locator('.voice-controls').boundingBox())!, all = (await stage(me).boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(all.y + all.height)
    await me.locator('.composer').waitFor()
    await still(me, `call-ipad-${size.width}`)
    for (const p of [me, sams]) await stage(p).getByRole('button', { name: 'Leave call' }).click()
    await stage(me).waitFor({ state: 'detached' })
  }
}, 90_000)

test.skipIf(!ready)('no call with an agent, and none on a hub that carries none', async () => {
  const p = await mine('desktop', '#/dms')
  const agent = await p.evaluate(() => fetch('/client/dms').then((r) => r.json()).then((d: { channels: { id: string; machine?: string }[] }) => d.channels.find((c) => c.machine)?.id))
  if (agent) {
    await f.go(p, `#/c/${agent}`)
    await p.locator('.chat-header').waitFor()
    expect(await start(p).count()).toBe(0)
  }
  await p.route((url) => url.pathname === '/client/state', async (r) => {
    const response = await r.fetch({ headers: { ...(await r.request().allHeaders()), 'x-vocorum-state': '' } }), json = await response.json()
    await r.fulfill({ response, json: { ...json, features: json.features.filter((x: string) => x !== 'dm-call-v1') } })
  })
  await f.go(p, `#/c/${dm}`)
  await p.reload()
  await p.locator('.chat-title', { hasText: 'Sam' }).waitFor()
  expect(await start(p).count()).toBe(0)
}, 60_000)
